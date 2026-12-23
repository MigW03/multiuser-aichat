import type { AnswerChange } from "@mc/shared";
import { unlink } from "node:fs/promises";
import { commitStaged, diffOf, readForUndo, type Staged } from "./folder-changes.ts";

// What each answer changed in the shared files, so the owner can look at it and put it back in one click. Kept in memory
// only (file contents are never copied to another place on the disk), so it lasts until the app closes, for the newest
// answers. A file goes back only while it is still exactly what the AI left: if a person, a command or a later answer
// changed it since, it is left alone and said so.

/** Oldest answers are forgotten past either limit. */
export const UNDO_ANSWERS = 50;
export const UNDO_CHARS = 40_000_000;

type FileChange = {
  root: string;
  parts: string[];
  path: string;
  /** null: the answer created the file. */
  before: string | null;
  /** The text the AI left. */
  after: string;
  undone: boolean;
  /** Someone else changed the file between two of the answer's edits, so "before" is not what this answer alone changed. */
  mixed: boolean;
};

type Shared = (abs: string) => boolean;
type Answer = { projectId: string; files: Map<string, FileChange> };

const keyOf = (projectId: string, answer: string) => `${projectId}\n${answer}`;
const weight = (a: Answer) => [...a.files.values()].reduce((n, f) => n + (f.before?.length ?? 0) + f.after.length, 0);

export class UndoLog {
  private readonly answers = new Map<string, Answer>();
  /** One undo at a time: two clicks must not race on the same files. */
  private busy: Promise<unknown> = Promise.resolve();

  /** An AI change was written. */
  add(projectId: string, answer: string, s: Staged) {
    const k = keyOf(projectId, answer);
    const a = this.answers.get(k) ?? { projectId, files: new Map<string, FileChange>() };
    const old = a.files.get(s.abs);
    if (old && !old.undone) {
      if (old.after !== s.before || s.created) old.mixed = true;
      old.after = s.next;
    } else a.files.set(s.abs, { root: s.root, parts: s.parts, path: s.change.path, before: s.created ? null : s.before, after: s.next, undone: false, mixed: false });
    // Newest last.
    this.answers.delete(k);
    this.answers.set(k, a);
    let total = [...this.answers.values()].reduce((n, x) => n + weight(x), 0);
    for (const [old, x] of this.answers) {
      if (old === k || (this.answers.size <= UNDO_ANSWERS && total <= UNDO_CHARS)) break;
      total -= weight(x);
      this.answers.delete(old);
    }
  }

  /** Whether the file is still what the AI left (a folder that is no longer shared counts as not). */
  private async untouched(abs: string, f: FileChange, shared: Shared): Promise<Staged | null> {
    if (f.mixed || !shared(abs)) return null;
    const now = await readForUndo(f.root, f.parts).catch(() => null);
    if (!now || now.before !== f.after) return null;
    return { ...now, id: "undo", kind: "write", next: f.before ?? "", change: { id: "undo", kind: "write", path: f.path, created: false, added: 0, removed: 0, diff: "", cut: false } };
  }

  /** What the answer changed. `shared`: whether a path is still part of what this person shares. Empty when nothing is known. */
  async list(projectId: string, answer: string, shared: Shared): Promise<AnswerChange[]> {
    const a = this.answers.get(keyOf(projectId, answer));
    if (!a) return [];
    const out: AnswerChange[] = [];
    for (const [abs, f] of a.files) {
      if (f.before === f.after) continue; // changed and changed back
      out.push({ path: f.path, created: f.before === null, ...diffOf(f.path, f.before ?? "", f.after), state: f.undone ? "undone" : (await this.untouched(abs, f, shared)) ? "changed" : "kept" });
    }
    return out;
  }

  /** Puts back every file that is still what the AI left: the earlier text, or no file when the answer created it. */
  undo(projectId: string, answer: string, shared: Shared): Promise<{ undone: string[]; kept: string[] }> {
    const run = this.busy.then(async () => {
      const undone: string[] = [];
      const kept: string[] = [];
      for (const [abs, f] of this.answers.get(keyOf(projectId, answer))?.files ?? []) {
        if (f.undone || f.before === f.after) continue;
        try {
          const s = await this.untouched(abs, f, shared);
          if (!s) throw new Error("changed");
          if (f.before === null) await unlink(s.abs);
          else await commitStaged(s); // checks once more that the file is what was just read
          f.undone = true;
          undone.push(f.path);
        } catch {
          kept.push(f.path);
        }
      }
      return { undone, kept };
    });
    this.busy = run.catch(() => undefined);
    return run;
  }

  dropProject(projectId: string) {
    for (const [k, a] of this.answers) if (a.projectId === projectId) this.answers.delete(k);
  }

  clear() {
    this.answers.clear();
  }
}
