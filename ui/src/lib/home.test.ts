import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { withCards } from "@mc/shared";
import { projectLine, waitingByProject } from "./home.ts";
import { parseRoute, routeHref } from "./router.ts";

const ask = withCards("Hi", [{ kind: "questions", title: "Before I start", questions: [{ q: "Who?", options: [] }] }]);
const conflict = { kind: "conflict" as const, id: "a", file: "rules.md", old: "x", source: "Card", now: "y" };

describe("home", () => {
  test("counts open questions and conflicts, not answered ones", () => {
    const rows = [
      { chat_id: "c1", project_id: "p1", seq: 5, content: ask },
      { chat_id: "c2", project_id: "p1", seq: 9, content: ask },
      { chat_id: "c1", project_id: "p1", seq: 2, content: withCards("", [conflict, { ...conflict, id: "b", done: { pick: "context", by: "Ana" } }]) },
      { chat_id: "c3", project_id: "p2", seq: 1, content: "no card" },
    ];
    const got = waitingByProject(rows, new Map([["c1", 6]]));
    assert.deepEqual([...got], [["p1", 2]]);
  });
  test("the line says only what is there", () => {
    assert.equal(projectLine({ unread_people: 2, unread_ai: 1, member_count: 4 }, 1), "1 to check · 3 new messages · 4 people");
    assert.equal(projectLine({ unread_people: 0, unread_ai: 1, member_count: 1 }, 0), "1 new message · only you");
  });
  test("home and a new private chat have their own address", () => {
    assert.deepEqual(parseRoute("#/"), { name: "home" });
    assert.deepEqual(parseRoute("#/new"), { name: "home", draft: true });
    assert.equal(routeHref({ name: "home", draft: true }), "#/new");
  });
});
