import { canManagePeople, CARD_LIMITS, DEFAULT_CHAT_TITLE, IMAGE_LIMITS, IMAGE_ONLY_TEXT, isExcerptOf, isLocalProvider, isPlanProvider, keepMark, LIMITS, parseDesignMarker, PROVIDER_IDS, PROVIDER_LABELS, REASONING_LEVELS, splitCards, TASK_LIMITS, withCards, type EditMessageResponse, type MessageMeta, type ImageUrlsResponse, type Role, type SendMessageResponse, type SkipReason } from "@mc/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { rateLimit, type AuthVars } from "../auth.ts";
import { nameChat } from "../chat-title.ts";
import { dbError } from "../errors.ts";
import { claimImages, imagePathsOfChats, releaseImages, removeImageFiles, signedUrls, storeImage } from "../images.ts";
import { listKeyHints } from "../keys.ts";
import { decideEdit, EDIT_WAIT, type EditAnswer, type EditTarget } from "../message-edit.ts";
import { COMPACT_LOCK_SECONDS, compactChat } from "../compaction.ts";
import { ContextError, createProjectContext } from "../project-context.ts";
import { processChatQueue, stopRun } from "../run-queue.ts";
import { admin } from "../supabase.ts";
import { chatTask } from "../tasks.ts";
import { createInviteFor, listInvitesFor } from "./invites.ts";

const projectContext = createProjectContext();

export const chats = new Hono<AuthVars>();
export const messages = new Hono<AuthVars>();

const uuid = z.uuid();
const NOT_FOUND = "That doesn't exist, or you don't have access to it.";

const createBody = z.object({ projectId: z.uuid().nullish(), title: z.string().trim().max(LIMITS.titleChars).optional() });
const titleBody = z.object({ title: z.string().trim().min(1).max(LIMITS.titleChars) });
const inviteBody = z.object({ email: z.string().trim().min(3).max(254) });
const modelBody = {
  provider: z.enum(PROVIDER_IDS),
  model: z.string().regex(LIMITS.modelIdPattern),
  reasoning: z.enum(REASONING_LEVELS).optional(),
};
const sendBody = z
  .object({
    id: z.uuid(), // chosen by the client so its optimistic copy matches the saved row
    content: z.string().trim().max(LIMITS.messageChars),
    provider: modelBody.provider.optional(),
    model: modelBody.model.optional(),
    reasoning: modelBody.reasoning,
    mentions: z.array(z.uuid()).max(10).optional(),
    replyTo: z.uuid().optional(),
    quote: z.string().trim().min(1).max(LIMITS.quoteChars).optional(),
    images: z.array(z.uuid()).max(IMAGE_LIMITS.perMessage).optional(),
  })
  .refine((b) => b.content.length > 0 || (b.images?.length ?? 0) > 0);
// The new words only: a design marker at the start of the message stays as it was. No NUL: the database can't store it.
const editBody = z.object({ content: z.string().max(LIMITS.messageChars).refine((t) => !t.includes("\u0000")), regenerate: z.boolean().optional() });
const imageUrlsBody = z.object({ ids: z.array(z.uuid()).min(1).max(100) });
// For "unread" the client passes the read marker it had when the chat was opened (the live marker moves as it reads).
const summarizeBody = z.object({ id: z.uuid(), scope: z.enum(["unread", "day", "all"]), fromSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1).optional(), ...modelBody });

async function canAccess(userId: string, chatId: string): Promise<boolean> {
  const { data } = await admin.rpc("user_can_access_chat", { p_user: userId, p_chat: chatId });
  return data === true;
}

/** The database refuses to rename or delete a project's own chat with "forbidden". This says why, so the message makes sense. */
async function mainChatError(c: Context, chatId: string, error: { message?: string }, what: "renamed" | "deleted") {
  if ((error.message ?? "").trim() === "forbidden") {
    const { data } = await admin.from("chats").select("is_main").eq("id", chatId).maybeSingle();
    if (data?.is_main) return c.json({ error: `The project chat can't be ${what}.`, code: "main_chat" }, 403);
  }
  return dbError(c, error);
}

/** Ids of the people currently in the chat (project members, or the chat's own members). */
async function currentMemberIds(chat: { id: string; project_id: string | null }): Promise<Set<string>> {
  const { data } = chat.project_id
    ? await admin.from("project_members").select("user_id").eq("project_id", chat.project_id)
    : await admin.from("chat_members").select("user_id").eq("chat_id", chat.id);
  return new Set((data ?? []).map((r) => r.user_id as string));
}

chats.post("/", rateLimit("chat-create", 60, 60_000), async (c) => {
  const parsed = createBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid request" }, 400);
  const { data, error } = await admin.rpc("app_create_chat", {
    p_user: c.get("userId"),
    p_project: parsed.data.projectId ?? null,
    p_title: parsed.data.title ?? DEFAULT_CHAT_TITLE,
  });
  return error ? dbError(c, error) : c.json({ id: data as string });
});

chats.patch("/:id", async (c) => {
  const parsed = titleBody.safeParse(await c.req.json().catch(() => null));
  if (!uuid.safeParse(c.req.param("id")).success || !parsed.success) return c.json({ error: "Give the chat a title (80 characters at most)." }, 400);
  const { data, error } = await admin.rpc("app_rename_chat", { p_user: c.get("userId"), p_chat: c.req.param("id"), p_title: parsed.data.title });
  return error ? mainChatError(c, c.req.param("id"), error, "renamed") : c.json({ title: data as string });
});

chats.delete("/:id", async (c) => {
  if (!uuid.safeParse(c.req.param("id")).success) return c.json({ error: "Invalid request" }, 400);
  // The pictures' files are removed from storage once the database accepts the delete (it checks who may delete).
  const paths = await imagePathsOfChats([c.req.param("id")]);
  const { error } = await admin.rpc("app_delete_chat", { p_user: c.get("userId"), p_chat: c.req.param("id") });
  if (error) return mainChatError(c, c.req.param("id"), error, "deleted");
  void removeImageFiles(paths);
  return c.json({ ok: true });
});

chats.post("/:id/invites", rateLimit("invite", 20, 60 * 60_000), async (c) => {
  const parsed = inviteBody.safeParse(await c.req.json().catch(() => null));
  if (!uuid.safeParse(c.req.param("id")).success || !parsed.success) return c.json({ error: "Enter an email address." }, 400);
  return createInviteFor(c, { project: null, chat: c.req.param("id"), email: parsed.data.email, role: "member" });
});

chats.get("/:id/invites", async (c) => {
  if (!uuid.safeParse(c.req.param("id")).success) return c.json({ error: "Invalid request" }, 400);
  return listInvitesFor(c, { project: null, chat: c.req.param("id") });
});

chats.post("/:id/messages", rateLimit("send", 30, 60_000), async (c) => {
  const chatId = c.req.param("id");
  const parsed = sendBody.safeParse(await c.req.json().catch(() => null));
  if (!uuid.safeParse(chatId).success || !parsed.success) return c.json({ error: "Invalid message" }, 400);
  const userId = c.get("userId");
  const { id, provider, model, reasoning, replyTo, quote } = parsed.data;
  const imageIds = [...new Set(parsed.data.images ?? [])];
  // A message with pictures and no words is saved with a short placeholder so lists and the AI have something to show.
  const content = parsed.data.content || IMAGE_ONLY_TEXT;

  if (!(await canAccess(userId, chatId))) return c.json({ error: NOT_FOUND }, 404);
  const { data: chat } = await admin.from("chats").select("id, title, project_id").eq("id", chatId).single();
  if (!chat) return c.json({ error: NOT_FOUND }, 404);

  // People tagged with @ must be in this chat; a tag means the message is for them, not for the AI.
  const members = await currentMemberIds(chat);
  const mentions = [...new Set(parsed.data.mentions ?? [])].filter((m) => m !== userId);
  if (mentions.some((m) => !members.has(m))) return c.json({ error: "You can only tag people who are in this chat." }, 400);

  // An excerpt is kept only when it really comes from the answer being replied to, so it can't put words in the AI's mouth.
  let meta: MessageMeta = {};
  if (replyTo) {
    const { data: target } = await admin.from("messages").select("id, role, content").eq("id", replyTo).eq("chat_id", chatId).maybeSingle();
    if (!target) return c.json({ error: "The message you are replying to is gone." }, 400);
    // the meta column holds under 1 KB; 700 bytes of quote leaves room for the JSON around it
    if (quote && Buffer.byteLength(quote) <= 700 && target.role === "assistant" && isExcerptOf(quote, target.content)) meta = { quote };
  }

  // The AI answers only with the sender's own key. Without one the message is still delivered to the people.
  let skip: SkipReason | null = null;
  if (mentions.length > 0) skip = "mention";
  else if (!provider || !model || !(await listKeyHints(userId)).some((k) => k.provider === provider)) skip = "no_key";

  // The sender's own uploaded, unsent pictures of this chat are attached to this message.
  if (!(await claimImages(userId, chatId, id, imageIds))) return c.json({ error: "One of the pictures is no longer available. Add it again." }, 400);

  const { error } = await admin.from("messages").insert({
    id,
    chat_id: chatId,
    author_id: userId,
    role: "user",
    kind: "message",
    status: skip ? "done" : "pending",
    content,
    provider: provider ?? null,
    model: model ?? null,
    reasoning: reasoning ?? null,
    mentions,
    reply_to: replyTo ?? null,
    meta,
    skip_reason: skip,
    images: imageIds,
  });
  if (error) {
    await releaseImages(id);
    return c.json({ error: "Could not send the message" }, 400);
  }

  // A new chat is named after its first message: by the AI with the sender's key, or by its first words when that can't be done.
  if (chat.title === DEFAULT_CHAT_TITLE) {
    // Words name the chat; pictures alone give the AI nothing to name it from.
    const titleModel = skip || !provider || !model || content === IMAGE_ONLY_TEXT ? null : { provider, model };
    // A design marker is written by the app, not by the person: the chat is named from the words after it.
    const marked = parseDesignMarker(content);
    const words = marked ? marked.rest.trim() || (marked.ref.path ? `Design ${marked.ref.path.split("/").at(-1)}` : "Design") : content;
    void nameChat(chatId, userId, content === IMAGE_ONLY_TEXT ? "Image" : words, titleModel).catch((e) => console.error(`[title] chat ${chatId}:`, e));
  }

  if (!skip) void processChatQueue(chatId).catch((e) => console.error(`[run] chat ${chatId}:`, e));
  return c.json({ id, skipped: skip } satisfies SendMessageResponse);
});

// Uploads one picture to a chat (the raw file as the body). The client picks the id so the message that carries it can show
// the picture before the upload is done. It stays unsent until a message claims it.
chats.post("/:id/images", rateLimit("image-upload", 30, 60_000), async (c) => {
  const chatId = c.req.param("id");
  const id = c.req.query("id");
  if (!uuid.safeParse(chatId).success || !id || !uuid.safeParse(id).success) return c.json({ error: "Invalid request" }, 400);
  const userId = c.get("userId");
  if (!(await canAccess(userId, chatId))) return c.json({ error: NOT_FOUND }, 404);
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  const stored = await storeImage(userId, chatId, id, bytes);
  return stored.ok ? c.json({ id: stored.id }) : c.json({ error: stored.error }, stored.status);
});

// Addresses for showing pictures of a chat. Only members get them, and ids from other chats are left out.
chats.post("/:id/images/urls", async (c) => {
  const chatId = c.req.param("id");
  const parsed = imageUrlsBody.safeParse(await c.req.json().catch(() => null));
  if (!uuid.safeParse(chatId).success || !parsed.success) return c.json({ error: "Invalid request" }, 400);
  if (!(await canAccess(c.get("userId"), chatId))) return c.json({ error: NOT_FOUND }, 404);
  return c.json({ urls: await signedUrls(chatId, parsed.data.ids) } satisfies ImageUrlsResponse);
});

// Asks for a recap. It runs in the same queue as questions, with the requester's key, and posts for everyone.
chats.post("/:id/summarize", rateLimit("summarize", 10, 60_000), async (c) => {
  const chatId = c.req.param("id");
  const parsed = summarizeBody.safeParse(await c.req.json().catch(() => null));
  if (!uuid.safeParse(chatId).success || !parsed.success) return c.json({ error: "Invalid request" }, 400);
  const userId = c.get("userId");
  const { id, scope, provider, model, reasoning } = parsed.data;
  if (!(await canAccess(userId, chatId))) return c.json({ error: NOT_FOUND }, 404);
  if (!(await listKeyHints(userId)).some((k) => k.provider === provider)) {
    return c.json({ error: isLocalProvider(provider) ? `Switch on ${PROVIDER_LABELS[provider]} in the desktop app to summarize.` : isPlanProvider(provider) ? `Connect your ${PROVIDER_LABELS[provider]} in Settings to summarize.` : `Add your ${PROVIDER_LABELS[provider]} API key in Settings to summarize.` }, 400);
  }

  let fromSeq = 0;
  if (scope === "unread" && parsed.data.fromSeq !== undefined) {
    fromSeq = parsed.data.fromSeq;
  } else if (scope === "unread") {
    const { data } = await admin.from("chat_reads").select("last_seq").eq("chat_id", chatId).eq("user_id", userId).maybeSingle();
    fromSeq = Number(data?.last_seq ?? 0);
  } else if (scope === "day") {
    const { data } = await admin
      .from("messages")
      .select("seq")
      .eq("chat_id", chatId)
      .gte("created_at", new Date(Date.now() - 24 * 3600_000).toISOString())
      .order("seq")
      .limit(1);
    fromSeq = data?.[0] ? Number(data[0].seq) - 1 : Number.MAX_SAFE_INTEGER;
  }
  const { count } = await admin
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("chat_id", chatId)
    .in("kind", ["message", "summary"])
    .eq("status", "done")
    .gt("seq", fromSeq);
  if (!count) return c.json({ error: "There is nothing to summarize in that range." }, 400);

  const { error } = await admin.from("messages").insert({
    id,
    chat_id: chatId,
    author_id: userId,
    role: "user",
    kind: "summary_request",
    status: "pending",
    content: "Summarize",
    provider,
    model,
    reasoning: reasoning ?? null,
    meta: { scope, from_seq: fromSeq, count },
  });
  if (error) return c.json({ error: "Could not start the summary" }, 400);
  void processChatQueue(chatId).catch((e) => console.error(`[run] chat ${chatId}:`, e));
  return c.json({ id });
});

// Condenses the older part of the chat into a summary card now, with the caller's own key. Any member of the chat can.
const compactBody = z.object(modelBody);
chats.post("/:id/compact", rateLimit("compact", 6, 60_000), async (c) => {
  const chatId = c.req.param("id");
  const parsed = compactBody.safeParse(await c.req.json().catch(() => null));
  if (!uuid.safeParse(chatId).success || !parsed.success) return c.json({ error: "Invalid request" }, 400);
  const userId = c.get("userId");
  if (!(await canAccess(userId, chatId))) return c.json({ error: NOT_FOUND }, 404);
  if (!(await listKeyHints(userId)).some((k) => k.provider === parsed.data.provider)) return c.json({ error: "Add an AI key in Settings first." }, 400);
  // The chat's run lock keeps this from overlapping an answer being written (or another compaction).
  const { data: claimed } = await admin.rpc("claim_chat_run", { p_chat_id: chatId, p_seconds: COMPACT_LOCK_SECONDS });
  if (!claimed) return c.json({ error: "The AI is busy in this chat. Try again when it has finished.", code: "busy" }, 409);
  try {
    const out = await compactChat(admin, chatId, { userId, provider: parsed.data.provider, model: parsed.data.model }, true);
    if (out.status === "done") return c.json({ compacted: out.count });
    if (out.status === "skipped") return c.json({ error: "There aren't enough older messages to condense yet.", code: "not_enough" }, 409);
    return c.json({ error: out.text, code: out.code }, 502);
  } finally {
    await admin.from("chats").update({ run_lock_until: null }).eq("id", chatId);
    // A message that arrived while the chat was locked is answered now.
    void processChatQueue(chatId).catch((e) => console.error(`[run] chat ${chatId}:`, e));
  }
});

// Takes the newest summary card away, so the AI reads the original messages again. In a project: the host or an admin.
// A chat of your own: its creator.
chats.delete("/:id/compact", rateLimit("compact", 6, 60_000), async (c) => {
  const chatId = c.req.param("id");
  if (!uuid.safeParse(chatId).success) return c.json({ error: "Invalid request" }, 400);
  const userId = c.get("userId");
  if (!(await canAccess(userId, chatId))) return c.json({ error: NOT_FOUND }, 404);
  const { data: chat } = await admin.from("chats").select("project_id, created_by").eq("id", chatId).maybeSingle();
  if (!chat) return c.json({ error: NOT_FOUND }, 404);
  const allowed = chat.project_id ? canManagePeople(((await admin.rpc("project_role_of", { p_user: userId, p_project: chat.project_id })).data as Role | null) ?? null) : chat.created_by === userId;
  if (!allowed) return c.json({ error: "Only the host or an admin can undo a compaction.", code: "forbidden" }, 403);
  const { data: cards } = await admin.from("messages").select("id, status").eq("chat_id", chatId).eq("kind", "compact").order("seq", { ascending: false }).limit(5);
  if ((cards ?? []).some((x) => x.status === "streaming")) return c.json({ error: "The summary is still being written." }, 409);
  const card = (cards ?? []).find((x) => x.status === "done");
  if (!card) return c.json({ error: "There is no summary to undo." }, 404);
  const { error } = await admin.from("messages").delete().eq("id", card.id).eq("kind", "compact");
  if (error) return c.json({ error: "Could not undo the compaction." }, 500);
  return c.json({ ok: true });
});

// Stops the answer that is being written for the caller. What was written so far stays.
chats.post("/:id/stop", async (c) => {
  if (!uuid.safeParse(c.req.param("id")).success) return c.json({ error: "Invalid request" }, 400);
  return c.json({ stopped: stopRun(c.req.param("id"), c.get("userId")) });
});

// Runs the question(s) behind an answer again with the same person's key. Only the person it was for can do this.
messages.post("/:id/retry", rateLimit("retry", 20, 60_000), async (c) => {
  const id = c.req.param("id");
  if (!uuid.safeParse(id).success) return c.json({ error: "Invalid request" }, 400);
  const userId = c.get("userId");
  const { data: answer } = await admin
    .from("messages")
    .select("id, chat_id, role, status, for_user_id, run_id")
    .eq("id", id)
    .maybeSingle();
  if (!answer || !(await canAccess(userId, answer.chat_id as string))) return c.json({ error: NOT_FOUND }, 404);
  if (answer.role !== "assistant" || answer.for_user_id !== userId) return c.json({ error: "Only the person this answer was for can retry it." }, 403);
  if (answer.status !== "done" && answer.status !== "error") return c.json({ error: "That answer is still being written." }, 409);
  if (!answer.run_id) return c.json({ error: "This answer can't be retried." }, 400);
  if (!(await listKeyHints(userId)).length) return c.json({ error: "Add an AI key in Settings first." }, 400);

  // The questions keep their run_id: the run that follows finds this answer through it and writes the new attempt into the same message.
  await admin.from("messages").update({ status: "pending" }).eq("run_id", answer.run_id).eq("role", "user");
  void processChatQueue(answer.chat_id as string).catch((e) => console.error(`[run] chat ${answer.chat_id}:`, e));
  return c.json({ ok: true });
});

// The AI offered a side chat in the Project chat (mode "ask"). Only the person it was for can open it or say not now. The database
// re-checks that, the project's mode and the caps; the side chat's first answer then runs with that person's own key.
messages.post("/:id/open-side-chat", rateLimit("side-chat", 10, 60_000), async (c) => {
  const id = c.req.param("id");
  if (!uuid.safeParse(id).success) return c.json({ error: "Invalid request" }, 400);
  const userId = c.get("userId");
  const { data: card } = await admin.from("messages").select("id, chat_id, kind, provider").eq("id", id).maybeSingle();
  if (!card || card.kind !== "side_chat" || !(await canAccess(userId, card.chat_id as string))) return c.json({ error: NOT_FOUND }, 404);
  if (card.provider && !(await listKeyHints(userId)).some((k) => k.provider === card.provider)) return c.json({ error: "Add your AI key in Settings first." }, 400);
  const { data, error } = await admin.rpc("app_start_side_chat", { p_user: userId, p_main: card.chat_id, p_source: null, p_title: null, p_brief: null, p_provider: null, p_model: null, p_reasoning: null, p_card: id });
  if (error) return dbError(c, error);
  const row = (Array.isArray(data) ? data[0] : data) as { chat_id?: string } | null;
  if (!row?.chat_id) return c.json({ error: "Something went wrong" }, 500);
  void processChatQueue(row.chat_id).catch((e) => console.error(`[run] chat ${row.chat_id}:`, e));
  return c.json({ chatId: row.chat_id });
});

messages.post("/:id/dismiss-side-chat", rateLimit("side-chat", 10, 60_000), async (c) => {
  if (!uuid.safeParse(c.req.param("id")).success) return c.json({ error: "Invalid request" }, 400);
  const { error } = await admin.rpc("app_dismiss_side_chat", { p_user: c.get("userId"), p_card: c.req.param("id") });
  return error ? dbError(c, error) : c.json({ ok: true });
});

// Takes back what the AI saved to the project's Context in one answer: one file of it. Any member may, as with any edit there. What
// was saved is read from the message (which only the server writes), never from the request.
// With `task`, it belongs to the chat's task only: it moves there.
const undoBody = z.object({ file: z.uuid(), task: z.literal(true).optional() });
messages.post("/:id/undo-context", rateLimit("undo-context", 30, 60_000), async (c) => {
  const id = c.req.param("id");
  const parsed = undoBody.safeParse(await c.req.json().catch(() => null));
  if (!uuid.safeParse(id).success || !parsed.success) return c.json({ error: "Invalid request" }, 400);
  const userId = c.get("userId");
  const { data: row } = await admin.from("messages").select("id, chat_id, role, status, meta").eq("id", id).maybeSingle();
  if (!row || row.role !== "assistant" || !(await canAccess(userId, row.chat_id as string))) return c.json({ error: NOT_FOUND }, 404);
  if (row.status !== "done" && row.status !== "error") return c.json({ error: "That answer is still being written." }, 409);
  const { data: chat } = await admin.from("chats").select("project_id").eq("id", row.chat_id).maybeSingle();
  const projectId = chat?.project_id as string | null | undefined;
  const meta = row.meta as MessageMeta;
  const at = (meta.context ?? []).findIndex((s) => s.id === parsed.data.file && !s.u);
  const save = meta.context?.[at];
  if (!projectId || !save) return c.json({ error: NOT_FOUND }, 404);
  const task = parsed.data.task ? await chatTask(row.chat_id as string).catch(() => null) : null;
  if (parsed.data.task && !task) return c.json({ error: "This chat has no task." }, 409);
  try {
    // Written to the task first: if taking it out of Context fails after that, nothing is lost.
    if (task) {
      for (const line of (await projectContext.savedLines(userId, projectId, save.id, save.from, save.to)).slice(0, 5)) {
        if (task.brief.notes?.includes(line.slice(0, TASK_LIMITS.noteChars).trim())) continue;
        const { error } = await admin.rpc("app_task_note", { p_user: userId, p_task: task.id, p_note: line.slice(0, TASK_LIMITS.noteChars) });
        if (error) return dbError(c, error);
      }
    }
    // Saves to one file that others' saves came between are separate entries; each is taken back on its own.
    await projectContext.undoSave(userId, projectId, save.id, save.from, save.to);
  } catch (e) {
    if (e instanceof ContextError) return c.json({ error: e.message, code: e.code }, e.code === "not_found" ? 404 : 409);
    console.error("[context] undo:", e instanceof Error ? e.message : "unknown error");
    return c.json({ error: "That could not be undone. Try again in a moment." }, 502);
  }
  const { error } = await admin.from("messages").update({ meta: { ...meta, context: meta.context!.map((s, i) => (i === at ? { ...s, u: true, ...(task ? { k: true } : {}) } : s)) } }).eq("id", id);
  return error ? dbError(c, error) : c.json({ ok: true });
});

// A person picks which side of a conflict card is right. The card is read from the message (only the server writes answers, and it
// checked the card when it was made), so the request names just the card and the pick. When the source or other words win, Context
// is changed here, in the person's name, as if they had edited the file.
const pickBody = z.object({ card: z.number().int().min(0).max(20), pick: z.enum(["context", "source", "other"]), text: z.string().trim().min(1).max(CARD_LIMITS.textChars).optional() }).refine((b) => b.pick !== "other" || !!b.text);
/** Messages whose card is being picked right now: two people can tap at once. One server instance. */
const picking = new Set<string>();
messages.post("/:id/pick", rateLimit("pick", 30, 60_000), async (c) => {
  const id = c.req.param("id");
  const parsed = pickBody.safeParse(await c.req.json().catch(() => null));
  if (!uuid.safeParse(id).success || !parsed.success) return c.json({ error: "Invalid request" }, 400);
  const userId = c.get("userId");
  if (picking.has(id)) return c.json({ error: "Someone else is picking right now." }, 409);
  picking.add(id);
  try {
    const { data: row } = await admin.from("messages").select("id, chat_id, role, status, content").eq("id", id).maybeSingle();
    if (!row || row.role !== "assistant" || !(await canAccess(userId, row.chat_id as string))) return c.json({ error: NOT_FOUND }, 404);
    if (row.status !== "done") return c.json({ error: "That answer is still being written." }, 409);
    const { text, cards } = splitCards(row.content as string);
    const card = cards[parsed.data.card];
    if (card?.kind !== "conflict") return c.json({ error: NOT_FOUND }, 404);
    if (card.done) return c.json({ error: "Someone already picked.", code: "picked" }, 409);
    const { data: chat } = await admin.from("chats").select("project_id").eq("id", row.chat_id).maybeSingle();
    const projectId = chat?.project_id as string | null | undefined;
    if (!projectId) return c.json({ error: NOT_FOUND }, 404);
    const { pick } = parsed.data;
    const words = pick === "other" ? keepMark(card.old, parsed.data.text!.replace(/\s+/g, " ")) : card.now;
    if (pick !== "context") await projectContext.replaceText(userId, projectId, card.id, card.old, words);
    const done = { pick, by: userId, ...(pick === "other" ? { text: words } : {}) };
    const { error } = await admin.from("messages").update({ content: withCards(text, cards.map((x) => (x === card ? { ...card, done } : x))) }).eq("id", id);
    return error ? dbError(c, error) : c.json({ ok: true });
  } catch (e) {
    if (e instanceof ContextError) return c.json({ error: e.message, code: e.code }, e.code === "not_found" ? 404 : e.code === "secrets" ? 422 : 409);
    console.error("[context] pick:", e instanceof Error ? e.message : "unknown error");
    return c.json({ error: "That could not be saved. Try again in a moment." }, 502);
  } finally {
    picking.delete(id);
  }
});

// Changes the words of a message. Only its author can (the browser has no write access to messages), and only once the AI
// is done with it. Pictures stay; tags stay as they were, so an edit never notifies anyone or changes who is answered.
messages.patch("/:id", rateLimit("edit", 20, 60_000), async (c) => {
  const id = c.req.param("id");
  const parsed = editBody.safeParse(await c.req.json().catch(() => null));
  if (!uuid.safeParse(id).success || !parsed.success) return c.json({ error: "Invalid message" }, 400);
  const userId = c.get("userId");
  const { data: row } = await admin.from("messages").select("id, chat_id, author_id, role, kind, status, content, run_id, images").eq("id", id).maybeSingle();
  // Not a member: the same answer as for a message that doesn't exist.
  if (!row || !(await canAccess(userId, row.chat_id as string))) return c.json({ error: NOT_FOUND }, 404);
  const target = row as unknown as EditTarget;

  let answer: EditAnswer = null;
  if (parsed.data.regenerate && target.run_id) {
    const { data } = await admin.from("messages").select("id, status").eq("chat_id", target.chat_id).eq("role", "assistant").eq("kind", "message").eq("run_id", target.run_id).eq("for_user_id", userId).maybeSingle();
    answer = (data as EditAnswer) ?? null;
  }
  const hasKey = parsed.data.regenerate ? (await listKeyHints(userId)).length > 0 : true;
  const decision = decideEdit(target, userId, parsed.data.content, parsed.data.regenerate === true, answer, hasKey);
  if (!decision.ok) return c.json({ error: decision.error }, decision.status);

  let editedAt: string | null = null;
  if (decision.changed) {
    editedAt = new Date().toISOString();
    // The conditions repeat the rule so a message that started a run in the meantime is left alone.
    const { data: saved, error } = await admin
      .from("messages")
      .update({ content: decision.content, edited_at: editedAt })
      .eq("id", id)
      .eq("author_id", userId)
      .eq("role", "user")
      .eq("kind", "message")
      .in("status", ["done", "error"])
      .select("id");
    if (error) return dbError(c, error);
    if (!saved?.length) return c.json({ error: EDIT_WAIT }, 409);
  }

  if (decision.regenerate && target.run_id) {
    // Same path as Retry: the questions of that run wait again, and the new answer takes the place of the old one.
    await admin.from("messages").update({ status: "pending" }).eq("run_id", target.run_id).eq("author_id", userId).eq("role", "user").in("status", ["done", "error"]);
    void processChatQueue(target.chat_id).catch((e) => console.error(`[run] chat ${target.chat_id}:`, e));
  }
  return c.json({ id, content: decision.content, edited_at: editedAt, regenerating: decision.regenerate && !!target.run_id } satisfies EditMessageResponse);
});
