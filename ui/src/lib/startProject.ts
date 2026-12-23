import type { ChatSummary, SendMessageRequest } from "@mc/shared";
import { api } from "../api.ts";
import { fetchChats } from "../data.tsx";
import { mainChatOf } from "./mainChat.ts";

/** What someone gave the AI to read, as they see it: a file's name or a link. */
export type Given = { kind: "file"; file: File } | { kind: "link"; url: string };
export const givenName = (g: Given) => (g.kind === "file" ? g.file.name : g.url);
export const ABOUT_CHARS = 6_000;
export const GIVEN_MAX = 20;

export const FILL_MESSAGE = "Fill the Context from this project. Read our past chats, notes and designs, write the first spec files, and ask me about anything that is unclear.";

/** The message that starts a project: the person's own words, what they added, and what they want back. Null when they gave nothing. */
export function startMessage(about: string, added: readonly string[]): string | null {
  const words = about.trim();
  if (!words && added.length === 0) return null;
  return [
    words,
    added.length ? `I added to Context:\n${added.map((n) => `- ${n.replace(/\s+/g, " ").slice(0, 500)}`).join("\n")}` : "",
    `${added.length ? "Read it, write" : "Write"} the first spec files, then ask me what is missing.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Sends a message to the Project chat and gives that chat back. */
export async function sayInProjectChat(projectId: string, content: string, model: Pick<SendMessageRequest, "provider" | "model" | "reasoning">): Promise<ChatSummary> {
  const chat = mainChatOf(await fetchChats(projectId), projectId);
  if (!chat) throw new Error("The Project chat could not be opened.");
  await api.sendMessage(chat.id, { id: crypto.randomUUID(), content, ...model, mentions: [] });
  return chat;
}
