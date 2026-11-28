import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatMessage, ChatSummary } from "@mc/shared";
import { briefPreview, isHiddenSideChat, isSideChatNote, isSideChatOffer, keyOwner, sideCardStatus } from "./sideChat.ts";

const card = (meta: ChatMessage["meta"], extra: Partial<ChatMessage> = {}) => ({ kind: "side_chat", role: "assistant", status: "done", meta, ...extra }) as ChatMessage;
const chat = (side_status: ChatSummary["side_status"]) => ({ id: "c", side_status }) as ChatSummary;

describe("sideCardStatus", () => {
  it("follows the chat list, not what the card said when it was written", () => {
    assert.equal(sideCardStatus(card({ status: "working" }), chat("reported")), "reported");
    assert.equal(sideCardStatus(card({ status: "working" }), chat("open")), "open");
  });
  it("is deleted when the chat is gone", () => {
    assert.equal(sideCardStatus(card({ status: "working" }), undefined), "deleted");
  });
  it("falls back to the card when the list has no status yet", () => {
    assert.equal(sideCardStatus(card({ status: "reported" }), chat(null)), "reported");
    assert.equal(sideCardStatus(card({ status: "working" }), chat(null)), "working");
  });
});

describe("card kinds", () => {
  it("tells an offer, a declined offer and the opening note apart", () => {
    assert.equal(isSideChatOffer(card({ status: "proposed" })), true);
    assert.equal(isHiddenSideChat(card({ status: "dismissed" })), true);
    assert.equal(isHiddenSideChat(card({ status: "working" })), false);
    assert.equal(isSideChatNote(card({ status: "origin" })), true);
    assert.equal(isSideChatNote(card({ status: "working" })), false);
  });
  it("never hides an ordinary message", () => {
    assert.equal(isHiddenSideChat({ kind: "message", meta: { status: "dismissed" } } as ChatMessage), false);
  });
});

describe("keyOwner and briefPreview", () => {
  it("names the person whose key it is, or Someone", () => {
    assert.equal(keyOwner(card({ paid_by: "u1" }), new Map([["u1", "Ana"]])), "Ana");
    assert.equal(keyOwner(card({ paid_by: "gone" }), new Map()), "Someone");
  });
  it("cuts a long brief and joins its lines", () => {
    assert.equal(briefPreview("a\n\nb   c"), "a b c");
    assert.equal(briefPreview("x".repeat(400)).length, 281);
  });
});
