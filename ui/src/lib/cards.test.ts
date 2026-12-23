import { currentTask, taskLine, type ProjectTask, type TaskCard, answerPreview, answersMessage, cardText, keepMark, plainCards, splitCards, withCards, withoutCards, type ConflictCard, type QuestionCard } from "@mc/shared";
import assert from "node:assert/strict";
import { test } from "node:test";

const ask: QuestionCard = { kind: "questions", title: "2 questions first", questions: [{ q: "Who is it for?", options: ["Guests", "Members"] }, { q: "Why ``` now?", options: [] }] };
const clash: ConflictCard = { kind: "conflict", id: "f1", file: "rules.md", old: "- Card only.\n```", source: "ClickUp CHK-41", now: "- Card or Pix." };

test("cards go in and come out as they were, whatever is in them", () => {
  const saved = withCards("Here is what I found.", [clash, ask]);
  assert.deepEqual(splitCards(saved), { text: "Here is what I found.", cards: [clash, ask] });
  assert.deepEqual(splitCards(withCards("", [ask])), { text: "A few questions first.", cards: [ask] });
  assert.equal(withCards("Plain", []), "Plain");
});
test("a card the model typed itself is dropped, closed or not", () => {
  const typed = "Sure.\n\n```nido-card\n" + JSON.stringify(clash) + "\n```\nMore";
  assert.deepEqual(splitCards(withCards(typed, [])).cards, []);
  assert.deepEqual(splitCards(withCards(typed, [ask])).cards, [ask]);
  assert.equal(withCards("Sure.\n```nido-card\n{\"kind\":", []), "Sure.");
  assert.deepEqual(splitCards("```nido-card\nnot json\n```"), { text: "", cards: [] });
  assert.deepEqual(splitCards('```nido-card\n{"kind":"questions","title":"x","questions":[null]}\n```').cards, []);
});
test("other code blocks stay", () => {
  const t = "```ts\nconst a = 1;\n```\ndone";
  assert.equal(withCards(t, []), t);
  assert.equal(splitCards(withCards(t, [ask])).text, t);
});
test("words for previews, lists and the AI hold no card code", () => {
  const saved = withCards("Look.", [ask, clash]);
  for (const s of [plainCards(saved), answerPreview(saved), withoutCards(saved.slice(0, 60))]) assert.ok(!s.includes("nido-card") && !s.includes('"kind"'), s);
  assert.match(plainCards(saved), /1\. Who is it for\? \(Guests \/ Members\)/);
  assert.match(cardText(clash), /Nobody has picked yet/);
  assert.match(cardText({ ...clash, done: { pick: "source", by: "u" } }), /Picked: ClickUp CHK-41\. Context now says: - Card or Pix\./);
});
test("answers read as a message, and a question left open says so", () => {
  assert.equal(answersMessage(ask, ["Guests", " "]), "Who is it for?\nGuests\n\nWhy ``` now?\n(no answer: use your best guess)");
});
test("a list mark stays when the line changes", () => {
  assert.equal(keepMark("- Card only", "Card or Pix"), "- Card or Pix");
  assert.equal(keepMark("- Card only", "* Card or Pix"), "* Card or Pix");
  assert.equal(keepMark("Card only", "Card or Pix"), "Card or Pix");
});
test("a long answer full of line breaks is split quickly", () => {
  const t = `a${"\n".repeat(200_000)}b`;
  const start = performance.now();
  splitCards(withCards(t, [ask]));
  assert.ok(performance.now() - start < 500);
});
test("a task's card survives, and reads as words", () => {
  const card: TaskCard = { kind: "task", id: "t", title: "Guest checkout", make: "canvas", brief: { scope: "Cart, pay", out: "coupons", done: [{ t: "Cart exists" }], guesses: ["Cost in cart"] } };
  assert.deepEqual(splitCards(withCards("", [card])), { text: "Here is the task. Start it when it looks right.", cards: [card] });
  assert.match(cardText(card), /Task: Guest checkout\nMakes: Cart, pay\nNot in this task: coupons\nThis task is done when:\n1\. Cart exists/);
  assert.match(cardText({ kind: "check", id: "t", title: "x", items: [{ t: "A", ok: true }, { t: "B", ok: false, note: "text" }] }), /\[x\] A\n\[ \] B: text/);
  assert.deepEqual(splitCards('```nido-card\n{"kind":"task","id":"t","title":"x","make":"canvas","brief":{}}\n```').cards, []);
});
test("the task a chat is on, and its line", () => {
  const t = (id: string, state: ProjectTask["state"], at: string): ProjectTask => ({ id, state, created_at: at, chat_id: "c", title: id, make_in: "canvas", brief: { scope: "", done: [{ t: "a", ok: true }, { t: "b" }] } });
  assert.equal(currentTask([t("a", "done", "1"), t("b", "active", "2"), t("c", "draft", "3")])?.id, "b");
  assert.equal(currentTask([t("a", "done", "1"), t("c", "draft", "3")])?.id, "c");
  assert.equal(currentTask([t("a", "closed", "1")]), null);
  assert.equal(taskLine(t("a", "active", "1")), "Task · 1 of 2 done");
  assert.equal(taskLine(t("a", "draft", "1")), "Task · waiting for Start");
});
