// Project context: the spec files (Markdown that people and the AI write) and the sources behind them (uploads and links).
// Used by the server (what it stores) and the apps (names and summaries).

export type ContextKind = "spec" | "file" | "link";

export const CONTEXT_LIMITS = {
  /** One spec's text. */
  specChars: 40_000,
  /** Text kept from one uploaded file. */
  textChars: 400_000,
  nameChars: 60,
  sourceNameChars: 120,
  summaryChars: 160,
  urlChars: 2_000,
  fileBytes: 25 * 1024 * 1024,
  /** Everything one project keeps uploaded. */
  projectBytes: 1024 * 1024 * 1024,
  perProject: 300,
  versions: 100,
} as const;

/** The spec every project starts from, and the one the AI always reads. */
export const PROJECT_SPEC = "project.md";

/** One line of the list, as members read it from the database. */
export type ContextFile = {
  id: string;
  project_id: string;
  kind: ContextKind;
  name: string;
  summary: string;
  version: number;
  url: string | null;
  bytes: number | null;
  /** Uploads: whether text could be read out of it. */
  readable: boolean;
  created_by: string | null;
  updated_by: string | null;
  by_ai: boolean;
  created_at: string;
  updated_at: string;
};

export type ContextContent = { id: string; name: string; kind: ContextKind; version: number; body: string; image: boolean };
export type ContextVersion = { version: number; by: string | null; byAi: boolean; at: string };
export type ContextVersionList = { current: number; versions: ContextVersion[] };

/** A spec's file name from what someone typed: "Payment rules" becomes "payment-rules.md". Null when nothing usable is left. */
export function specName(input: string): string | null {
  const base = input
    .trim()
    .replace(/\.(md|markdown|mdx)$/i, "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .slice(0, CONTEXT_LIMITS.nameChars - 3)
    .replace(/^-+|-+$/g, "");
  return base ? `${base}.md` : null;
}

const plain = (line: string) =>
  line
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~#>|]+/g, " ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** The one line a list shows for a spec, so the AI and people know what is in it: its section titles, else its first text. */
export function specSummary(body: string): string {
  const lines = body.slice(0, CONTEXT_LIMITS.specChars).split("\n");
  const sections: string[] = [];
  let section = "";
  let first = "";
  let fence = false;
  for (const raw of lines) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const heading = raw.match(/^(#{1,6})\s(.*)$/);
    if (heading) {
      section = heading[1]!.length === 2 ? plain(heading[2]!) : section;
      continue;
    }
    const text = plain(raw.replace(/^\s*(?:[-*+]|\d+[.)])\s/, ""));
    if (!text) continue;
    first ||= text;
    // A section counts once there is something in it: an empty template says nothing.
    if (section && !sections.includes(section)) sections.push(section);
  }
  return clip(sections.length > 0 ? sections.join(", ") : first, CONTEXT_LIMITS.summaryChars);
}

const GOAL = /\b(goals?|objectives?|purpose|aims?|mission|objetivos?|metas?|prop[oó]sito)\b/i;

/** What project.md says the project is for, in one line: the first text under its goal section, else its first text. */
export function projectGoal(body: string): string {
  let inGoal = false;
  let first = "";
  let fence = false;
  for (const raw of body.slice(0, CONTEXT_LIMITS.specChars).split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const heading = raw.match(/^#{1,6}\s(.*)$/);
    if (heading) {
      inGoal = GOAL.test(plain(heading[1]!));
      continue;
    }
    const text = plain(raw.replace(/^\s*(?:[-*+]|\d+[.)])\s/, ""));
    if (!text) continue;
    if (inGoal) return clip(text, CONTEXT_LIMITS.summaryChars);
    first ||= text;
  }
  return clip(first, CONTEXT_LIMITS.summaryChars);
}

/** The line kept beside a spec in the list. project.md shows the project's goal: the home screen reads it from there. */
export const specLine = (name: string, body: string) => (name === PROJECT_SPEC ? projectGoal(body) : specSummary(body));

/** A web link as it may be saved: https, no sign-in in it. Null when it is not one. */
export function contextUrl(input: string): string | null {
  const text = input.trim();
  if (text.length > CONTEXT_LIMITS.urlChars) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".")) return null;
    return url.href.length <= CONTEXT_LIMITS.urlChars ? url.href : null;
  } catch {
    return null;
  }
}

/** What one answer saved to one spec, kept on the message: the line under the answer, and what Undo takes back. */
export type ContextSave = {
  id: string;
  /** The file's name when it was saved. */
  n: string;
  /** The versions before and after. `from` 0: the AI made the file. */
  from: number;
  to: number;
  /** The first line saved, and with a change what it replaced. Left out when there was no room. */
  t?: string;
  was?: string;
  /** How many saves, when more than one. */
  c?: number;
  /** Taken back. */
  u?: true;
  /** Taken back because it belongs to the chat's task only. */
  k?: true;
};
