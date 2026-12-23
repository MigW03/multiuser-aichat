/**
 * A task: one piece of work in a project, with its own brief and its own "done when". What lasts belongs to the project's Context;
 * what is only about this work belongs here. The AI writes the brief, a person starts it, and only then may the AI make a new design.
 */

export type TaskState = "draft" | "active" | "done" | "closed" | "dropped";
export type TaskMake = "canvas" | "code";
export type TaskCheckItem = { t: string; ok?: boolean; note?: string };
export type TaskBrief = {
  /** What gets made, in a few words. */
  scope: string;
  /** What is not part of it. */
  out?: string;
  done: TaskCheckItem[];
  /** Lines from Context that apply. */
  rules?: { f: string; t: string }[];
  guesses?: string[];
  /** Details people gave for this task only. */
  notes?: string[];
};
export type ProjectTask = { id: string; chat_id: string; title: string; brief: TaskBrief; make_in: TaskMake; state: TaskState; created_at: string };

export const TASK_LIMITS = { titleChars: 80, textChars: 300, done: 8, doneChars: 160, rules: 6, guesses: 5, lineChars: 200, noteChars: 300 } as const;

/** The task a chat is on: the one that runs, else a brief that waits, else the last one that got done. */
export function currentTask<T extends Pick<ProjectTask, "state" | "created_at">>(tasks: readonly T[]): T | null {
  const newest = [...tasks].sort((a, b) => b.created_at.localeCompare(a.created_at));
  return newest.find((t) => t.state === "active") ?? newest.find((t) => t.state === "draft") ?? newest.find((t) => t.state === "done") ?? null;
}

/** "Task · 2 of 3 done", for the chat's header and the chat list. */
export function taskLine(t: Pick<ProjectTask, "state" | "brief">): string {
  if (t.state === "draft") return "Task · waiting for Start";
  if (t.state === "done") return "Task · done";
  if (t.state !== "active") return "Task · ended";
  return `Task · ${t.brief.done.filter((d) => d.ok).length} of ${t.brief.done.length} done`;
}

export const MAKE_LABELS: Record<TaskMake, string> = { canvas: "Canvas", code: "Code" };

/** A brief in plain words: for the AI, copying and notes. */
export function briefText(b: TaskBrief): string {
  return [
    `Makes: ${b.scope}`,
    b.out ? `Not in this task: ${b.out}` : "",
    `This task is done when:\n${b.done.map((d, i) => `${i + 1}. ${d.t}${d.ok === undefined ? "" : d.ok ? " (checked)" : ` (not yet${d.note ? `: ${d.note}` : ""})`}`).join("\n")}`,
    b.rules?.length ? `From Context:\n${b.rules.map((r) => `- ${r.f}: ${r.t}`).join("\n")}` : "",
    b.guesses?.length ? `Assumptions:\n${b.guesses.map((g) => `- ${g}`).join("\n")}` : "",
    b.notes?.length ? `Only for this task:\n${b.notes.map((n) => `- ${n}`).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
