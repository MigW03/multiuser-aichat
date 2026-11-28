import type { ChatMessage } from "@mc/shared";

/** How many messages a chat opens with, and how many each "Load earlier messages" adds. */
export const PAGE_SIZE = 200;

/** `seq` of a message that is shown before the server has saved it. */
export const OPTIMISTIC_SEQ = Number.MAX_SAFE_INTEGER;

const bySeq = (a: ChatMessage, b: ChatMessage) => a.seq - b.seq;

/**
 * The newest page was (re)loaded: on open, and again each time the live connection comes back.
 * Older pages the person already loaded stay, and what was loaded is merged by id instead of replaced.
 * `hasMore`: whether older messages may exist (null: leave it as it is).
 */
export function mergeNewest(prev: ChatMessage[], saved: ChatMessage[], limit = PAGE_SIZE): { messages: ChatMessage[]; hasMore: boolean | null } {
  const savedIds = new Set(saved.map((m) => m.id));
  const optimistic = prev.filter((m) => m.seq === OPTIMISTIC_SEQ && !savedIds.has(m.id));
  const real = prev.filter((m) => m.seq !== OPTIMISTIC_SEQ);
  // The page holds the whole chat: it is the truth, older pages included.
  if (saved.length < limit) return { messages: [...saved, ...optimistic].sort(bySeq), hasMore: false };

  const oldest = saved[0]!.seq;
  const newest = saved[saved.length - 1]!.seq;
  const overlaps = real.some((m) => m.seq >= oldest);
  if (real.length > 0 && !overlaps) {
    // A lot happened while the connection was down: nothing loaded before reaches this page. Start again from it.
    return { messages: [...saved, ...optimistic].sort(bySeq), hasMore: true };
  }
  // Older pages stay; rows inside the page's range that are not in it were deleted; rows after it arrived live.
  const older = real.filter((m) => m.seq < oldest);
  const newer = real.filter((m) => m.seq > newest && !savedIds.has(m.id));
  return { messages: [...older, ...saved, ...newer, ...optimistic].sort(bySeq), hasMore: real.length === 0 ? true : null };
}

/** A page of older messages came back (any order): add them by id. `hasMore` is true when the page was full. */
export function mergeOlder(prev: ChatMessage[], page: ChatMessage[], limit = PAGE_SIZE): { messages: ChatMessage[]; hasMore: boolean } {
  const have = new Set(prev.map((m) => m.id));
  return { messages: [...page.filter((m) => !have.has(m.id)), ...prev].sort(bySeq), hasMore: page.length >= limit };
}

/** The `seq` to load older messages before: the oldest saved message on screen (null: nothing saved yet). */
export function oldestLoadedSeq(messages: ChatMessage[]): number | null {
  let oldest: number | null = null;
  for (const m of messages) if (m.seq !== OPTIMISTIC_SEQ && (oldest === null || m.seq < oldest)) oldest = m.seq;
  return oldest;
}
