import type { ChatMessage, ChatSummary } from "@mc/shared";

// Cards for side chats the AI opened (message kind "side_chat"). The card in the Project chat shows the side chat's live state,
// which comes from the chat list, so it stays right after the card was written.

export type SideCardStatus = "working" | "open" | "reported" | "deleted";

export const SIDE_STATUS_LABEL: Record<SideCardStatus, string> = { working: "Working", open: "Open", reported: "Reported", deleted: "Side chat deleted" };

/** Where the side chat stands: from the chat list when it is there, "deleted" when the chat is gone. */
export function sideCardStatus(m: ChatMessage, chat: ChatSummary | undefined): SideCardStatus {
  if (!chat) return "deleted";
  return chat.side_status ?? (m.meta.status === "reported" ? "reported" : m.meta.status === "open" ? "open" : "working");
}

/** An offer the person said "not now" to leaves nothing in the chat. */
export const isHiddenSideChat = (m: ChatMessage) => m.kind === "side_chat" && m.meta.status === "dismissed";

/** The first note inside a side chat the AI opened. */
export const isSideChatNote = (m: ChatMessage) => m.kind === "side_chat" && m.meta.status === "origin";

/** An offer that waits for an answer. */
export const isSideChatOffer = (m: ChatMessage) => m.kind === "side_chat" && m.meta.status === "proposed";

/** Who the AI used the key of: the person's own words, or "Someone" when they have left. */
export const keyOwner = (m: ChatMessage, names: Map<string, string>) => names.get(m.meta.paid_by ?? m.key_user_id ?? "") ?? "Someone";

/** The brief on the card, cut to a few lines. */
export function briefPreview(text: string, max = 280): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max).trimEnd()}…` : t;
}
