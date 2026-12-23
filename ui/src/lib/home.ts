import { splitCards, type ProjectSummary } from "@mc/shared";

export type CardRow = { chat_id: string; project_id: string; seq: number; content: string };

/**
 * How many things wait for a person in each project: conflicts nobody picked a side in, and questions nobody answered.
 * `replied`: the newest message a person wrote in each chat.
 */
export function waitingByProject(rows: readonly CardRow[], replied: ReadonlyMap<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    const n = splitCards(r.content).cards.filter((c) => (c.kind === "conflict" ? !c.done : (replied.get(r.chat_id) ?? 0) < r.seq)).length;
    if (n) out.set(r.project_id, (out.get(r.project_id) ?? 0) + n);
  }
  return out;
}

/** The small line on a project's card: only what is there. */
export function projectLine(p: Pick<ProjectSummary, "unread_people" | "unread_ai" | "member_count">, waiting: number): string {
  const unread = p.unread_people + p.unread_ai;
  return [waiting ? `${waiting} to check` : "", unread ? `${unread} new ${unread === 1 ? "message" : "messages"}` : "", p.member_count === 1 ? "only you" : `${p.member_count} people`].filter(Boolean).join(" · ");
}
