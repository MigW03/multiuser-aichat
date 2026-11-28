import { COMPACT_KEEP_MESSAGES, COMPACT_MIN_MESSAGES, type MessageMeta, type ProviderId } from "@mc/shared";
import { streamText } from "ai";
import { chatgptProviderOptions } from "./chatgpt.ts";
import {
  chunkTranscript,
  COMPACT_INSTRUCTIONS,
  cleanSummary,
  compactFailure,
  compactPrompt,
  type CompactFailure,
  MAX_ROWS_PER_PASS,
  overTrigger,
  planCompaction,
  rowChars,
} from "./compaction-core.ts";
import { getUserKey } from "./keys.ts";
import { promptName, type Row } from "./model-messages.ts";
import { languageModel } from "./providers.ts";
import type { Admin } from "./supabase.ts";

// Auto compaction. When the AI's view of a chat (the newest card plus the messages after it) grows past the trigger, the
// older messages are folded into one summary card (a message of kind "compact"). The card is rolling: the next one starts
// from the previous one's text. Nothing here may block the chat: a failure writes nothing and the next answer tries again.

const KINDS = ["message", "summary", "side_chat", "report"];
const ROW_COLUMNS = "id, role, author_id, kind, content, mentions, reply_to, skip_reason, meta, created_at, seq, images";
/** How long the chat stays locked for one compaction. */
export const COMPACT_LOCK_SECONDS = 300;
/** The whole compaction, and each model call inside it. */
const TOTAL_TIMEOUT_MS = 240_000;
const CALL_TIMEOUT_MS = 90_000;
/** After a failure, the chat's own answers do not retry for this long (a manual "Compact now" always tries). */
const RETRY_AFTER_MS = 10 * 60_000;
const failedAt = new Map<string, number>();

/** Who pays: the person whose answer just finished (or who clicked "Compact now"), with the model that answer used. */
export type Payer = { userId: string; provider: ProviderId; model: string };

export type CompactOutcome =
  | { status: "done"; count: number }
  | { status: "skipped"; why: "not_enough" | "below_trigger" | "recent_failure" }
  | { status: "failed"; code: CompactFailure; text: string };

export type Card = { id: string; seq: number; content: string; meta: MessageMeta };

/** The newest finished card of a chat, or null. */
export async function newestCard(db: Admin, chatId: string): Promise<Card | null> {
  const { data } = await db.from("messages").select("id, seq, content, meta").eq("chat_id", chatId).eq("kind", "compact").eq("status", "done").order("seq", { ascending: false }).limit(1).maybeSingle();
  return data ? ({ id: data.id, seq: Number(data.seq), content: data.content as string, meta: (data.meta ?? {}) as MessageMeta } as Card) : null;
}

const toSeqOf = (card: Card | null) => (card ? Number(card.meta.to_seq ?? 0) : 0);

async function countAfter(db: Admin, chatId: string, toSeq: number): Promise<number> {
  const { count, error } = await db.from("messages").select("id", { count: "exact", head: true }).eq("chat_id", chatId).in("kind", KINDS).eq("status", "done").gt("seq", toSeq);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/** Reads from the newest message back and stops as soon as the view is over the trigger. */
async function isOverTrigger(db: Admin, chatId: string, toSeq: number, summaryChars: number): Promise<boolean> {
  let chars = summaryChars;
  let before: number | null = null;
  for (;;) {
    let q = db.from("messages").select("seq, content").eq("chat_id", chatId).in("kind", KINDS).eq("status", "done").gt("seq", toSeq).order("seq", { ascending: false }).limit(100);
    if (before !== null) q = q.lt("seq", before);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    const page = (data ?? []) as { seq: number; content: string }[];
    for (const r of page) {
      chars += rowChars(r);
      if (overTrigger(chars)) return true;
    }
    if (page.length < 100) return false;
    before = Number(page[page.length - 1]!.seq);
  }
}

async function oldestRows(db: Admin, chatId: string, toSeq: number, n: number): Promise<Row[]> {
  const out: Row[] = [];
  let after = toSeq;
  while (out.length < n) {
    const take = Math.min(500, n - out.length);
    const { data, error } = await db.from("messages").select(ROW_COLUMNS).eq("chat_id", chatId).in("kind", KINDS).eq("status", "done").gt("seq", after).order("seq").limit(take);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as unknown as Row[];
    if (!rows.length) break;
    out.push(...rows.map((r) => ({ ...r, seq: Number(r.seq) })));
    after = Number(rows[rows.length - 1]!.seq);
    if (rows.length < take) break;
  }
  return out;
}

/** One model call: the notes so far and the next part of the chat go in, the updated notes come out. */
async function writeNotes(payer: Payer, apiKey: string, previous: string | null, transcript: string, signal: AbortSignal): Promise<string> {
  let streamError: unknown = null;
  const result = streamText({
    model: languageModel(payer.provider, apiKey, payer.model),
    instructions: COMPACT_INSTRUCTIONS,
    messages: [{ role: "user", content: compactPrompt(previous, transcript) }],
    ...(payer.provider === "chatgpt" ? { providerOptions: chatgptProviderOptions } : {}),
    abortSignal: signal,
    onError: ({ error }) => {
      streamError = error;
    },
  });
  let text = "";
  for await (const part of result.fullStream) if (part.type === "text-delta") text += part.text;
  if (streamError) throw streamError;
  const notes = cleanSummary(text);
  if (!notes) throw new Error("The model returned an empty summary.");
  return notes;
}

/**
 * Folds the older messages of a chat into one card, when the chat is over the trigger (or `force`). The caller holds the
 * chat's run lock. Never throws: the answer is a result, and a failure leaves the chat exactly as it was.
 */
export async function compactChat(db: Admin, chatId: string, payer: Payer, force: boolean): Promise<CompactOutcome> {
  let apiKey: string | null = null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TOTAL_TIMEOUT_MS);
  let cardId: string | null = null;
  try {
    if (!force && Date.now() - (failedAt.get(chatId) ?? 0) < RETRY_AFTER_MS) return { status: "skipped", why: "recent_failure" };
    const previous = await newestCard(db, chatId);
    const toSeq = toSeqOf(previous);
    const total = await countAfter(db, chatId, toSeq);
    if (!force && total < COMPACT_MIN_MESSAGES) return { status: "skipped", why: "not_enough" };
    if (!force && !(await isOverTrigger(db, chatId, toSeq, previous?.content.length ?? 0))) return { status: "skipped", why: "below_trigger" };

    // A message still waiting for the AI stays out of the card, with everything after it.
    const { data: open } = await db.from("messages").select("seq").eq("chat_id", chatId).eq("role", "user").in("status", ["pending", "processing"]).order("seq").limit(1).maybeSingle();
    const minOpenSeq = open ? Number(open.seq) : null;
    const n = Math.min(total - COMPACT_KEEP_MESSAGES, MAX_ROWS_PER_PASS);
    const rows = n < 1 ? null : planCompaction({ total, oldest: await oldestRows(db, chatId, toSeq, n), minOpenSeq, force });
    if (!rows) return { status: "skipped", why: "not_enough" };

    apiKey = await getUserKey(payer.userId, payer.provider);
    if (!apiKey) return { status: "failed", code: "no_key", text: "There is no AI key to write the summary with." };

    const { data: people } = await db.rpc("app_chat_people", { p_chat_id: chatId });
    const names = new Map<string, string>(((people ?? []) as { id: string; display_name: string }[]).map((m) => [m.id, promptName(m.display_name)]));

    const first = rows[0]!;
    const last = rows[rows.length - 1]!;
    const meta: MessageMeta = {
      from_seq: previous?.meta.from_seq ?? first.seq,
      to_seq: last.seq,
      count: (previous?.meta.count ?? 0) + rows.length,
      since: previous?.meta.since ?? first.created_at,
      until: last.created_at,
    };
    const { data: card, error: insertError } = await db
      .from("messages")
      .insert({ chat_id: chatId, role: "assistant", kind: "compact", status: "streaming", content: "", provider: payer.provider, model: payer.model, key_user_id: payer.userId, meta })
      .select("id")
      .single();
    if (insertError || !card) throw new Error(insertError?.message ?? "could not add the card");
    cardId = card.id as string;

    // Rolling: the first call starts from the previous card's notes; a big backlog goes in over several calls.
    let notes: string | null = previous?.content ?? null;
    for (const transcript of chunkTranscript(rows, names)) notes = await writeNotes(payer, apiKey, notes, transcript, AbortSignal.any([controller.signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]));
    const { error: saveError } = await db.from("messages").update({ content: notes!, status: "done" }).eq("id", cardId);
    if (saveError) throw new Error(saveError.message);
    failedAt.delete(chatId);
    return { status: "done", count: rows.length };
  } catch (err) {
    failedAt.set(chatId, Date.now());
    const detail = err instanceof Error ? err.message : String(err);
    console.error(`[compact] chat ${chatId}: ${apiKey ? detail.split(apiKey).join("***") : detail}`);
    // Nothing is left behind: the card that was being written goes, and the next answer tries again.
    if (cardId) await db.from("messages").delete().eq("id", cardId).then(undefined, () => undefined);
    const f = compactFailure(err, controller.signal.aborted);
    return { status: "failed", ...f };
  } finally {
    clearTimeout(timer);
  }
}
