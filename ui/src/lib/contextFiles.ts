import { PROJECT_SPEC, type ContextFile } from "@mc/shared";

// How the Context tab lists a project's files, and the unsaved edits of its spec files.

/** Specs first (project.md on top, the rest by name), then the sources, newest first. */
export function groupContext(files: readonly ContextFile[]): { specs: ContextFile[]; sources: ContextFile[] } {
  const first = (f: ContextFile) => (f.name === PROJECT_SPEC ? 0 : 1);
  return {
    specs: files.filter((f) => f.kind === "spec").sort((a, b) => first(a) - first(b) || a.name.localeCompare(b.name)),
    sources: files.filter((f) => f.kind !== "spec").sort((a, b) => b.created_at.localeCompare(a.created_at)),
  };
}

/** What the list says under a source that has no summary of its own. */
export function sourceLine(f: ContextFile): string {
  if (f.summary) return f.summary;
  if (f.kind === "link") return "Link";
  if (/\.(png|jpe?g|gif|webp)$/i.test(f.name)) return "Picture";
  return f.readable ? "File" : "Can't be read as text";
}

/** Text typed and not saved yet, by file. Kept while the app is open, so looking at another file or chat loses nothing. */
export type SpecDraft = {
  text: string;
  /** The version this was made from, and its text: what a merge with someone else's save starts from. */
  base: number;
  baseText: string;
};
const drafts = new Map<string, SpecDraft>();
export const specDraft = {
  get: (id: string) => drafts.get(id) ?? null,
  set: (id: string, d: SpecDraft) => void drafts.set(id, d),
  drop: (id: string) => void drafts.delete(id),
};
