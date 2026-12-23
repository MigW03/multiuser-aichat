// Brings two people's edits of one text together, line by line (a three-way merge): `base` is the text both started from.
// Lines only one of them touched take that change; lines both changed differently are a clash, which a person decides.

export type MergePart = { kind: "same"; lines: string[]; mine: number[] } | { kind: "clash"; mine: string[]; theirs: string[]; mineStart: number };
export type Merge = { parts: MergePart[]; clashes: number };

/** Above this many line pairs the middle of a text counts as one change, so a huge file can't freeze the page. */
const MAX_PAIRS = 4_000_000;

/** For each line of `a`: the line of `b` it stayed as, or -1. */
function matches(a: string[], b: string[]): Int32Array {
  const out = new Int32Array(a.length).fill(-1);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) out[start] = start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) out[--endA] = --endB;
  const n = endA - start;
  const m = endB - start;
  if (n === 0 || m === 0 || n * m > MAX_PAIRS) return out;
  // The longest common run of lines, counted from the end so it can be walked from the start.
  const w = m + 1;
  const len = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) len[i * w + j] = a[start + i] === b[start + j] ? len[(i + 1) * w + j + 1]! + 1 : Math.max(len[(i + 1) * w + j]!, len[i * w + j + 1]!);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[start + i] === b[start + j]) out[start + i++] = start + j++;
    else if (len[(i + 1) * w + j]! >= len[i * w + j + 1]!) i++;
    else j++;
  }
  return out;
}

const equal = (a: string[], b: string[]) => a.length === b.length && a.every((l, i) => l === b[i]);
const count = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);

export function merge3(base: string, mine: string, theirs: string): Merge {
  const [o, a, b] = [base.split("\n"), mine.split("\n"), theirs.split("\n")];
  const inA = matches(o, a);
  const inB = matches(o, b);
  const parts: MergePart[] = [];
  let clashes = 0;
  const same = (lines: string[], from: number[]) => {
    const last = parts.at(-1);
    if (last?.kind === "same") {
      last.lines.push(...lines);
      last.mine.push(...from);
    } else if (lines.length) parts.push({ kind: "same", lines: [...lines], mine: [...from] });
  };
  let [io, ia, ib] = [0, 0, 0];
  for (let k = 0; k <= o.length; k++) {
    // The next line that neither changed (or the end) closes the stretch before it.
    if (k < o.length && (inA[k]! < 0 || inB[k]! < 0)) continue;
    const [ea, eb] = k < o.length ? [inA[k]!, inB[k]!] : [a.length, b.length];
    const [was, my, their] = [o.slice(io, k), a.slice(ia, ea), b.slice(ib, eb)];
    if (equal(their, was) || equal(my, their)) same(my, count(ia, my.length));
    else if (equal(my, was)) same(their, count(ia, their.length).map((n, i) => (i < my.length ? n : -1)));
    else {
      parts.push({ kind: "clash", mine: my, theirs: their, mineStart: ia });
      clashes++;
    }
    if (k < o.length) same([o[k]!], [ea]);
    [io, ia, ib] = [k + 1, ea + 1, eb + 1];
  }
  return { parts, clashes };
}

export type Pick = "mine" | "theirs" | "both";

/** The merged text, with each clash decided by `picks` (in order). */
export function mergedText(m: Merge, picks: readonly Pick[] = []): string {
  let n = 0;
  return m.parts
    .flatMap((p) => {
      if (p.kind === "same") return p.lines;
      const pick = picks[n++] ?? "mine";
      return pick === "mine" ? p.mine : pick === "theirs" ? p.theirs : [...p.theirs, ...p.mine];
    })
    .join("\n");
}

/** Where a cursor at `offset` of my text stands in the merged text (a merge without clashes). */
export function movedCursor(m: Merge, mine: string, offset: number): number {
  const before = mine.slice(0, offset);
  const line = before.split("\n").length - 1;
  const column = offset - (before.lastIndexOf("\n") + 1);
  let at = 0;
  for (const p of m.parts) {
    if (p.kind !== "same") continue;
    for (let i = 0; i < p.lines.length; i++) {
      const from = p.mine[i]!;
      if (from >= line) return at + (from === line ? Math.min(column, p.lines[i]!.length) : 0);
      at += p.lines[i]!.length + 1;
    }
  }
  return Math.max(0, at - 1);
}
