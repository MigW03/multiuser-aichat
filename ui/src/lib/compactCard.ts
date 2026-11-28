import { AI_HISTORY_MESSAGES, type ChatMessage } from "@mc/shared";
import { OPTIMISTIC_SEQ } from "./messagePaging.ts";

// Summary cards ("compact" messages): which one the AI reads, what it covers, and where the AI's view of a chat starts.

const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const fmtDate = (iso: string) => shortDate.format(new Date(iso));

/** "Nov 3 to Nov 27", or "Nov 27" when it is one day, or "" when the card does not say. */
export function compactRange(since?: string, until?: string, fmt: (iso: string) => string = fmtDate): string {
  if (!since || !until) return since ? fmt(since) : "";
  const a = fmt(since);
  const b = fmt(until);
  return a === b ? a : `${a} to ${b}`;
}

/** The card the AI reads: the newest one that is finished. */
export function newestCompact(messages: ChatMessage[]): ChatMessage | null {
  let best: ChatMessage | null = null;
  for (const m of messages) if (m.kind === "compact" && m.status === "done" && m.seq !== OPTIMISTIC_SEQ && (!best || m.seq > best.seq)) best = m;
  return best;
}

/** Messages up to this `seq` are folded into the newest card (null: no card). */
export const compactBoundary = (card: ChatMessage | null): number | null => (card ? Number(card.meta.to_seq ?? 0) : null);

/** A card that failed is not shown: nothing was written. */
export const isHiddenCompact = (m: ChatMessage) => m.kind === "compact" && m.status === "error";

/** Whether a card is being written right now. */
export const isCompacting = (messages: ChatMessage[]) => messages.some((m) => m.kind === "compact" && m.status === "streaming");

/**
 * The first message the AI still reads when more than AI_HISTORY_MESSAGES come after the newest card (or after the start,
 * with no card): a line goes above it. Null when the AI sees everything that is loaded.
 */
export function cutLineBefore(messages: ChatMessage[], boundary: number | null): string | null {
  const read = messages.filter((m) => (m.kind === "message" || m.kind === "summary") && (m.status === "done" || m.status === "processing") && m.seq !== OPTIMISTIC_SEQ && (boundary === null || m.seq > boundary));
  return read.length > AI_HISTORY_MESSAGES ? read[read.length - AI_HISTORY_MESSAGES]!.id : null;
}
