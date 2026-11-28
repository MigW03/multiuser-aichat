import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatMessage } from "@mc/shared";
import { mergeNewest, mergeOlder, OPTIMISTIC_SEQ, oldestLoadedSeq } from "./messagePaging.ts";

const msg = (seq: number, id = `m${seq}`): ChatMessage => ({ id, seq, content: `c${seq}` }) as ChatMessage;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => msg(from + i));
const seqs = (ms: ChatMessage[]) => ms.map((m) => m.seq);

describe("mergeNewest", () => {
  it("a chat shorter than a page is that page, with nothing older", () => {
    const r = mergeNewest([], range(1, 5), 10);
    assert.deepEqual(seqs(r.messages), [1, 2, 3, 4, 5]);
    assert.equal(r.hasMore, false);
  });
  it("a full first page says there may be more", () => {
    const r = mergeNewest([], range(11, 20), 10);
    assert.equal(r.hasMore, true);
    assert.equal(r.messages.length, 10);
  });
  it("a reconnect keeps older pages that were loaded and leaves hasMore alone", () => {
    const prev = [...range(1, 10), ...range(11, 20)];
    const r = mergeNewest(prev, range(11, 20).map((m) => ({ ...m, content: "fresh" })), 10);
    assert.deepEqual(seqs(r.messages), seqs(range(1, 20)));
    assert.equal(r.hasMore, null);
    assert.equal(r.messages.find((m) => m.seq === 15)!.content, "fresh");
  });
  it("a message deleted while the connection was down goes, one only seen live stays", () => {
    const prev = [...range(11, 20), msg(21)];
    const saved = range(11, 20).filter((m) => m.seq !== 13);
    const r = mergeNewest(prev, [...saved, msg(22)].slice(0, 10), 10);
    assert.ok(!seqs(r.messages).includes(13));
    assert.ok(seqs(r.messages).includes(21) || seqs(r.messages).includes(22));
  });
  it("keeps a message that is not saved yet, and drops it once it is", () => {
    const sending = msg(OPTIMISTIC_SEQ, "x");
    assert.deepEqual(seqs(mergeNewest([sending], range(1, 3), 10).messages), [1, 2, 3, OPTIMISTIC_SEQ]);
    const saved = [...range(1, 2), { ...msg(3, "x") }];
    assert.deepEqual(seqs(mergeNewest([sending], saved, 10).messages), [1, 2, 3]);
  });
  it("starts again from the new page when nothing loaded reaches it", () => {
    const r = mergeNewest(range(1, 10), range(50, 59), 10);
    assert.deepEqual(seqs(r.messages), seqs(range(50, 59)));
    assert.equal(r.hasMore, true);
  });
});

describe("mergeOlder", () => {
  it("puts older messages first, without repeats", () => {
    const r = mergeOlder(range(11, 20), [...range(1, 10), msg(11)], 10);
    assert.deepEqual(seqs(r.messages), seqs(range(1, 20)));
    assert.equal(r.hasMore, true);
  });
  it("a short page means the start of the chat", () => {
    assert.equal(mergeOlder(range(11, 20), range(5, 10), 10).hasMore, false);
    assert.equal(mergeOlder(range(11, 20), [], 10).hasMore, false);
  });
});

describe("oldestLoadedSeq", () => {
  it("ignores a message that is not saved yet", () => {
    assert.equal(oldestLoadedSeq([msg(OPTIMISTIC_SEQ, "x"), ...range(7, 9)]), 7);
    assert.equal(oldestLoadedSeq([msg(OPTIMISTIC_SEQ, "x")]), null);
    assert.equal(oldestLoadedSeq([]), null);
  });
});
