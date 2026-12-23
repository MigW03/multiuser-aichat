import assert from "node:assert/strict";
import { test } from "node:test";
import { merge3, mergedText, movedCursor } from "./merge3.ts";

const base = "# Rules\n\nPix first\n\nCard second\n\nEnd";

test("changes in different places both stay", () => {
  const m = merge3(base, base.replace("Card second", "Card and boleto"), base.replace("Pix first", "Pix always first\nNo fee"));
  assert.equal(m.clashes, 0);
  assert.equal(mergedText(m), "# Rules\n\nPix always first\nNo fee\n\nCard and boleto\n\nEnd");
});

test("only one side changed, or both did the same", () => {
  assert.equal(mergedText(merge3(base, base, "new")), "new");
  assert.equal(mergedText(merge3(base, "new", base)), "new");
  const both = base.replace("End", "Done");
  assert.deepEqual([merge3(base, both, both).clashes, mergedText(merge3(base, both, both))], [0, both]);
});

test("the same line changed twice is a clash, decided by a pick", () => {
  const m = merge3(base, base.replace("Pix first", "Pix only"), base.replace("Pix first", "Pix last"));
  assert.equal(m.clashes, 1);
  assert.match(mergedText(m, ["mine"]), /\nPix only\n/);
  assert.match(mergedText(m, ["theirs"]), /\nPix last\n/);
  assert.match(mergedText(m, ["both"]), /\nPix last\nPix only\n/);
});

test("a line one person deleted and the other changed is a clash", () => {
  assert.equal(merge3("a\nb\nc", "a\nc", "a\nB\nc").clashes, 1);
});

test("two people adding at the end of an empty file clash, nothing is lost", () => {
  const m = merge3("", "mine", "theirs");
  assert.equal(mergedText(m, ["both"]), "theirs\nmine");
});

test("the cursor stays on its words when lines come in above it", () => {
  const theirs = `New line\nAnother\n${base}`;
  const m = merge3(base, base, theirs);
  const at = base.indexOf("second");
  assert.equal(movedCursor(m, base, at), theirs.indexOf("second"));
  const mine = base.replace("Card second", "Card second, always");
  const both = merge3(base, mine, base.replace("Pix first", "Pix first\nNo fee"));
  assert.equal(mergedText(both).slice(movedCursor(both, mine, mine.indexOf("always"))), "always\n\nEnd");
});

test("random edits: no clash means both sides' new lines are there", () => {
  let seed = 7;
  const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let r = 0; r < 500; r++) {
    const o = Array.from({ length: rand(12) }, () => `l${rand(5)}`);
    const edit = (tag: string) => o.flatMap((l, i) => (rand(5) === 0 ? [`${tag}${i}`] : rand(6) === 0 ? [] : rand(6) === 0 ? [l, `${tag}+${i}`] : [l]));
    const [a, b] = [edit("a"), edit("b")];
    const m = merge3(o.join("\n"), a.join("\n"), b.join("\n"));
    const out = mergedText(m, Array(m.clashes).fill("both")).split("\n");
    for (const l of [...a, ...b]) if (/^[ab]/.test(l)) assert.ok(out.includes(l), `${l} lost`);
  }
});

test("a very long text does not hang", () => {
  const long = (t: string) => Array.from({ length: 20_000 }, (_, i) => `${t}${i % 7}`).join("\n");
  const started = Date.now();
  merge3(long("a"), long("b"), long("c"));
  assert.ok(Date.now() - started < 2000);
});
