import type { ChatSummary } from "@mc/shared";

/** The project's own chat in a list of chats (not one left over from another project while the list reloads). */
export function mainChatOf(chats: ChatSummary[] | undefined, projectId: string | null): ChatSummary | null {
  if (!chats || !projectId) return null;
  return chats.find((c) => c.is_main && c.project_id === projectId) ?? null;
}

/**
 * The left panel's two lists: the project chat on its own, and the side chats under it. The search box narrows both by title.
 * Outside a project there is no project chat and every chat is listed as before.
 */
export function chatSections(chats: ChatSummary[], query: string, inProject: boolean): { main: ChatSummary | null; side: ChatSummary[] } {
  const q = query.trim().toLowerCase();
  const matches = chats.filter((c) => !q || c.title.toLowerCase().includes(q));
  if (!inProject) return { main: null, side: matches };
  return { main: matches.find((c) => c.is_main) ?? null, side: matches.filter((c) => !c.is_main) };
}

/** Whether the person is looking at a project with nothing picked: they land in the project chat. */
export function landsOnMainChat(route: { name: string; chatId?: string | null; draft?: boolean; view?: string }): boolean {
  return route.name === "project" && !route.chatId && !route.draft && !route.view;
}
