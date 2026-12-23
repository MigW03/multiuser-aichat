import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChangePreview } from "@mc/shared";
import { askWhy, workOf, workSoFar } from "./answerWork.ts";

test("a finished answer: files from the totals, commands once, git add is not worth a word", () => {
  assert.equal(workOf({}), null);
  assert.equal(workOf({ edits: [{ p: "run: npm test", ok: false }, { p: "git add", ok: true }] }), null);
  assert.deepEqual(workOf({ changed: { n: 2, a: 5, r: 1 }, edits: [{ p: "src/a.ts", ok: true }, { p: "run: npm test", ok: true }, { p: "run: npm test", ok: true }, { p: "git commit", ok: true }] }), { files: 2, added: 5, removed: 1, ran: ["npm test"], committed: true });
});

test("while it works: only what is done without asking counts, a file once", () => {
  const c = (over: Partial<ChangePreview>): ChangePreview => ({ id: "1", kind: "edit", path: "a.ts", created: false, added: 1, removed: 1, diff: "", cut: false, auto: true, ...over });
  assert.equal(workSoFar([{ change: c({}) }, { change: c({ auto: false }), outcome: "applied" }]), null);
  assert.deepEqual(workSoFar([{ change: c({}), outcome: "applied" }, { change: c({ added: 3 }), outcome: "applied" }, { change: c({ kind: "exec", command: "npm  test" }), outcome: "applied" }]), { files: 1, added: 4, removed: 2, ran: ["npm test"], committed: false });
});

test("the reason beside a question", () => {
  assert.equal(askWhy("Asking because it installs packages."), "Installs packages");
  assert.equal(askWhy("Asking because one of its options does more than read."), "One of its options does more than read");
  assert.equal(askWhy(undefined), "");
});
