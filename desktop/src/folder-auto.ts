import { RUNS_BY_ITSELF } from "@mc/shared";
import { commandVerdict } from "./command-policy.ts";
import type { Staged } from "./folder-changes.ts";
import type { ExecStaged } from "./folder-exec.ts";
import type { GitStaged } from "./folder-git.ts";

// "Work freely": what happens without a click once the owner chose it for a project (Project settings; confirmed in a
// window the app itself shows). The rule is the same whoever asked in the chat: what can be undone just happens, what
// cannot be undone asks.
//
//  files     An edit, a new file or a whole file replaced is written at once, and the answer can be undone (folder-undo.ts).
//            Asks: files that run by themselves (CI, git hooks, package.json, editor tasks). What stageChange() refuses
//            (secrets, hidden files, links, binary, outside the folder) stays refused.
//  git       Staging, committing and a new branch happen at once. Throwing away uncommitted work asks.
//  commands  Decided by command-policy.ts: reading, tests, lint, builds and plain git run. Deleting, installing, the
//            network, sudo, anything outside the folder and anything it does not recognise ask.
//
// There is no sandbox. A test or a build runs code the AI may just have written, with the owner's rights: the window that
// turns this on says so.

export type AutoKind = "edit" | "git" | "read" | "check";
export type AutoDecision = { auto: true; kind: AutoKind } | { auto: false; reason?: string };

export function editDecision(s: Staged): AutoDecision {
  // The path as shown starts with the shared folder's own name; the path inside it is what tools look at.
  if (RUNS_BY_ITSELF.test(s.parts.join("/")) || RUNS_BY_ITSELF.test(s.change.path)) return { auto: false, reason: "Asking because this file can run by itself, for example on a commit, a push or an install." };
  return { auto: true, kind: "edit" };
}

export function gitDecision(s: GitStaged): AutoDecision {
  if (s.change.destructive) return { auto: false, reason: "Asking because it throws away work that is not committed." };
  return { auto: true, kind: "git" };
}

/** Whether a command the AI proposed may run now. Never throws: anything unexpected is "ask". */
export async function execDecision(s: ExecStaged): Promise<AutoDecision> {
  // A script the owner starts from the Scripts tab runs until it is stopped: that is their click to make.
  if (s.change.script) return { auto: false };
  try {
    const v = await commandVerdict(s.root, s.cwd, s.change.command ?? "");
    return v.free ? { auto: true, kind: v.kind } : { auto: false, reason: v.reason };
  } catch {
    return { auto: false };
  }
}
