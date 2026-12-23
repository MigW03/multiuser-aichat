import type { ChangePreview, MessageMeta } from "@mc/shared";

/** What an answer did in the shared folders, for the one line under it. */
export type AnswerWork = { files: number; added: number; removed: number; /** Commands that ran, in order, each once. */ ran: string[]; committed: boolean };

const RUN = "run: ";
const GIT = /^git (add|commit|restore|branch)$/;

/** An entry of `meta.edits` that is a command or a git action, not a file. */
export const isCommandEntry = (p: string) => p.startsWith(RUN) || GIT.test(p);
export const commandOf = (p: string) => (p.startsWith(RUN) ? p.slice(RUN.length) : p);

/** From a finished answer. null when it changed and ran nothing. */
export function workOf(meta: Pick<MessageMeta, "changed" | "edits">): AnswerWork | null {
  const done = (meta.edits ?? []).filter((e) => e.ok);
  const ran = [...new Set(done.filter((e) => e.p.startsWith(RUN)).map((e) => commandOf(e.p)))];
  const committed = done.some((e) => e.p === "git commit");
  const c = meta.changed;
  if (!c && ran.length === 0 && !committed) return null;
  return { files: c?.n ?? 0, added: c?.a ?? 0, removed: c?.r ?? 0, ran, committed };
}

/** While the answer is being written, from what its owner's app reported. Only what is done and did not ask counts; what asks has its own card. */
export function workSoFar(done: readonly { change: ChangePreview; outcome?: string }[]): AnswerWork | null {
  const files = new Map<string, { a: number; r: number }>();
  const ran = new Set<string>();
  let committed = false;
  for (const { change: c, outcome } of done) {
    if (outcome !== "applied" || !c.auto) continue;
    if (c.kind === "exec") ran.add((c.command ?? "").replace(/\s+/g, " ").slice(0, 50));
    else if (c.kind === "git") committed ||= c.path === "git commit";
    else {
      const f = files.get(c.path) ?? { a: 0, r: 0 };
      files.set(c.path, { a: f.a + c.added, r: f.r + c.removed });
    }
  }
  if (files.size === 0 && ran.size === 0 && !committed) return null;
  const sum = [...files.values()].reduce((t, f) => ({ a: t.a + f.a, r: t.r + f.r }), { a: 0, r: 0 });
  return { files: files.size, added: sum.a, removed: sum.r, ran: [...ran], committed };
}

/** "Asking because it installs packages." as the short words beside a question: "Installs packages". */
export function askWhy(reason: string | undefined): string {
  const t = (reason ?? "").replace(/^Asking because (it )?/, "").replace(/\.$/, "");
  return t ? t[0]!.toUpperCase() + t.slice(1) : "";
}
