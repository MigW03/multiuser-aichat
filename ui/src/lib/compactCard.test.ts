import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AI_HISTORY_MESSAGES, type ChatMessage } from "@mc/shared";
import { compactBoundary, compactRange, cutLineBefore, isCompacting, isHiddenCompact, newestCompact } from "./compactCard.ts";
import { OPTIMISTIC_SEQ } from "./messagePaging.ts";

const msg = (seq: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id: `m${seq}`, seq, kind: "message", status: "done", role: "user", meta: {}, ...extra }) as ChatMessage;
const card = (seq: number, to: number, extra: Partial<ChatMessage> = {}) => msg(seq, { kind: "compact", role: "assistant", meta: { to_seq: to }, ...extra });

describe("compactRange", () => {
  const f = (iso: string) => iso.slice(5, 10);
  it("shows a span, one day, or nothing", () => {
    assert.equal(compactRange("2026-11-03T10:00:00Z", "2026-11-27T10:00:00Z", f), "11-03 to 11-27");
    assert.equal(compactRange("2026-11-03T10:00:00Z", "2026-11-03T18:00:00Z", f), "11-03");
    assert.equal(compactRange("2026-11-03T10:00:00Z", undefined, f), "11-03");
    assert.equal(compactRange(undefined, undefined, f), "");
  });
});

describe("newestCompact", () => {
  it("is the newest finished card, not one still being written or failed", () => {
    const list = [card(10, 5), card(40, 30), card(60, 50, { status: "streaming" }), card(70, 60, { status: "error" }), msg(80)];
    assert.equal(newestCompact(list)?.seq, 40);
    assert.equal(compactBoundary(newestCompact(list)), 30);
  });
  it("is null with no card", () => {
    assert.equal(newestCompact([msg(1)]), null);
    assert.equal(compactBoundary(null), null);
  });
});

describe("card state", () => {
  it("hides a failed card and knows when one is being written", () => {
    assert.equal(isHiddenCompact(card(1, 0, { status: "error" })), true);
    assert.equal(isHiddenCompact(card(1, 0)), false);
    assert.equal(isCompacting([msg(1), card(2, 1, { status: "streaming" })]), true);
    assert.equal(isCompacting([card(2, 1)]), false);
  });
});

describe("cutLineBefore", () => {
  const many = (n: number, from = 1) => Array.from({ length: n }, (_, i) => msg(from + i));
  it("is null while the AI sees every message", () => {
    assert.equal(cutLineBefore(many(AI_HISTORY_MESSAGES), null), null);
  });
  it("goes above the oldest message the AI still reads", () => {
    const list = many(AI_HISTORY_MESSAGES + 5);
    assert.equal(cutLineBefore(list, null), "m6");
  });
  it("counts only what comes after the card, and ignores cards and unsent messages", () => {
    const list = [...many(100), card(101, 100), ...many(AI_HISTORY_MESSAGES, 102), msg(OPTIMISTIC_SEQ, { id: "x" })];
    assert.equal(cutLineBefore(list, 100), null);
    assert.equal(cutLineBefore([...list, msg(500)], 100), "m103");
  });
});
