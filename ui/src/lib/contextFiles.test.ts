import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContextFile } from "@mc/shared";
import { groupContext, sourceLine } from "./contextFiles.ts";

const file = (f: Partial<ContextFile>): ContextFile => ({ id: "1", project_id: "p", kind: "spec", name: "a.md", summary: "", version: 1, url: null, bytes: null, readable: true, created_by: null, updated_by: null, by_ai: false, created_at: "2026-01-01", updated_at: "2026-01-01", ...f });

test("project.md comes first, then the specs by name; sources are apart, newest first", () => {
  const { specs, sources } = groupContext([
    file({ name: "rules.md" }),
    file({ name: "old.pdf", kind: "file", created_at: "2026-01-01" }),
    file({ name: "look.md" }),
    file({ name: "CHK-41", kind: "link", created_at: "2026-02-01" }),
    file({ name: "project.md" }),
  ]);
  assert.deepEqual(specs.map((f) => f.name), ["project.md", "look.md", "rules.md"]);
  assert.deepEqual(sources.map((f) => f.name), ["CHK-41", "old.pdf"]);
});

test("a source always says something about itself", () => {
  assert.equal(sourceLine(file({ kind: "file", name: "a.pdf", summary: "12 interviews" })), "12 interviews");
  assert.equal(sourceLine(file({ kind: "file", name: "a.PNG", readable: false })), "Picture");
  assert.equal(sourceLine(file({ kind: "file", name: "a.xlsx", readable: false })), "Can't be read as text");
  assert.equal(sourceLine(file({ kind: "link", name: "x" })), "Link");
});
