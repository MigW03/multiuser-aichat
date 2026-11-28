import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatSummary } from "@mc/shared";
import { chatSections, landsOnMainChat, mainChatOf } from "./mainChat.ts";

const mk = (id: string, title: string, extra: Partial<ChatSummary> = {}): ChatSummary => ({
  id,
  title,
  project_id: "p1",
  created_by: "u",
  created_at: "",
  last_message_at: "",
  preview: null,
  preview_role: null,
  preview_author: null,
  member_count: 0,
  pinned: false,
  unread_people: 0,
  unread_ai: 0,
  is_main: false,
  ...extra,
});

const chats = [mk("s1", "Launch plan", { pinned: true }), mk("m", "Project chat", { is_main: true }), mk("s2", "Budget")];

describe("mainChatOf", () => {
  it("finds the project chat of this project only", () => {
    assert.equal(mainChatOf(chats, "p1")?.id, "m");
    assert.equal(mainChatOf(chats, "p2"), null);
    assert.equal(mainChatOf(undefined, "p1"), null);
    assert.equal(mainChatOf(chats, null), null);
  });
});

describe("chatSections", () => {
  it("keeps the project chat out of the side chats", () => {
    const { main, side } = chatSections(chats, "", true);
    assert.equal(main?.id, "m");
    assert.deepEqual(side.map((c) => c.id), ["s1", "s2"]);
  });
  it("narrows both lists by title, ignoring case", () => {
    assert.deepEqual(chatSections(chats, " BUD ", true), { main: null, side: [chats[2]] });
    assert.equal(chatSections(chats, "project", true).main?.id, "m");
  });
  it("lists everything outside a project", () => {
    const { main, side } = chatSections([mk("h1", "Trip", { project_id: null }), mk("h2", "Notes", { project_id: null })], "", false);
    assert.equal(main, null);
    assert.equal(side.length, 2);
  });
});

describe("landsOnMainChat", () => {
  it("is true for a project with nothing picked", () => {
    assert.equal(landsOnMainChat({ name: "project", chatId: null }), true);
  });
  it("is false for a chat, a new chat, the settings or the home screen", () => {
    assert.equal(landsOnMainChat({ name: "project", chatId: "c" }), false);
    assert.equal(landsOnMainChat({ name: "project", chatId: null, draft: true }), false);
    assert.equal(landsOnMainChat({ name: "project", chatId: null, view: "settings" }), false);
    assert.equal(landsOnMainChat({ name: "home" }), false);
  });
});
