import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { commitStaged, stageChange } from "./folder-changes.ts";
import { nameItems, type Item } from "./folder-items.ts";
import { UNDO_ANSWERS, UndoLog } from "./folder-undo.ts";

const P = "11111111-1111-4111-8111-111111111111";
const A = "a1";
const all = () => true;
let root = "";
let base = "";
let items: Item[] = [];
let log = new UndoLog();
let n = 0;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "mc-undo-")));
  root = join(base, "app");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/a.ts"), "one\ntwo\n", { mode: 0o755 });
  items = nameItems([{ abs: root, kind: "dir", key: "k" }]);
  log = new UndoLog();
});

const file = (p: string) => join(root, p);
const text = (p: string) => readFileSync(file(p), "utf8");
async function change(answer: string, path: string, req: object) {
  const s = await stageChange(items, { id: `c${++n}`, path: `${items[0]!.name}/${path}`, ...req });
  await commitStaged(s);
  log.add(P, answer, s);
}
const edit = (answer: string, path: string, oldString: string, newString: string) => change(answer, path, { op: "edit", oldString, newString });
const write = (answer: string, path: string, content: string) => change(answer, path, { op: "write", content, hadRead: true });

describe("undo of one answer's file changes", () => {
  test("several edits to a file go back in one step, and a file the answer made goes away", async () => {
    await edit(A, "src/a.ts", "one", "1");
    await edit(A, "src/a.ts", "two", "2");
    await write(A, "src/new.ts", "x\n");
    const before = await log.list(P, A, all);
    assert.deepEqual(before.map((f) => [f.path, f.created, f.added, f.removed, f.state]), [["app/src/a.ts", false, 2, 2, "changed"], ["app/src/new.ts", true, 1, 0, "changed"]]);
    const r = await log.undo(P, A, all);
    assert.equal(r.undone.length, 2);
    assert.equal(text("src/a.ts"), "one\ntwo\n");
    assert.equal(statSync(file("src/a.ts")).mode & 0o777, 0o755, "keeps its mode");
    assert.equal(existsSync(file("src/new.ts")), false);
    assert.deepEqual((await log.list(P, A, all)).map((f) => f.state), ["undone", "undone"]);
    assert.deepEqual(await log.undo(P, A, all), { undone: [], kept: [] });
  });

  test("a file somebody changed since is left alone, the others go back", async () => {
    await edit(A, "src/a.ts", "one", "1");
    await write(A, "src/new.ts", "x\n");
    writeFileSync(file("src/new.ts"), "x\nmine\n");
    assert.deepEqual((await log.list(P, A, all)).map((f) => f.state), ["changed", "kept"]);
    const r = await log.undo(P, A, all);
    assert.deepEqual(r, { undone: ["app/src/a.ts"], kept: ["app/src/new.ts"] });
    assert.equal(text("src/new.ts"), "x\nmine\n");
  });

  test("a person's change between two edits of the answer is not lost", async () => {
    await edit(A, "src/a.ts", "one", "1");
    writeFileSync(file("src/a.ts"), "1\ntwo\nmine\n");
    await edit(A, "src/a.ts", "two", "2");
    assert.deepEqual((await log.undo(P, A, all)).kept, ["app/src/a.ts"]);
    assert.equal(text("src/a.ts"), "1\n2\nmine\n");
  });

  test("a later answer's change to the same file holds the earlier undo back until it is undone", async () => {
    await edit(A, "src/a.ts", "one", "1");
    await edit("a2", "src/a.ts", "two", "2");
    assert.equal((await log.undo(P, A, all)).kept.length, 1);
    assert.equal((await log.undo(P, "a2", all)).undone.length, 1);
    assert.equal((await log.undo(P, A, all)).undone.length, 1);
    assert.equal(text("src/a.ts"), "one\ntwo\n");
  });

  test("nothing is written through a link, or to what is not shared any more", async () => {
    await edit(A, "src/a.ts", "one", "1");
    assert.equal((await log.undo(P, A, () => false)).kept.length, 1);
    mkdirSync(join(base, "outside"));
    writeFileSync(join(base, "outside/a.ts"), "1\ntwo\n");
    rmSync(file("src"), { recursive: true });
    symlinkSync(join(base, "outside"), file("src"));
    assert.equal((await log.undo(P, A, all)).kept.length, 1);
    assert.equal(readFileSync(join(base, "outside/a.ts"), "utf8"), "1\ntwo\n");
  });

  test("another project or answer sees nothing, and old answers are forgotten", async () => {
    await edit(A, "src/a.ts", "one", "1");
    assert.deepEqual(await log.list("22222222-2222-4222-8222-222222222222", A, all), []);
    assert.deepEqual(await log.list(P, "other", all), []);
    for (let i = 0; i < UNDO_ANSWERS; i++) await write(`n${i}`, "src/b.ts", `${i}\n`);
    assert.deepEqual(await log.list(P, A, all), []);
    assert.equal((await log.list(P, `n${UNDO_ANSWERS - 1}`, all)).length, 1);
  });
});
