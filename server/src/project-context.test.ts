import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CONTEXT_LIMITS, contextUrl, PROJECT_SPEC_TEMPLATE, specName, specSummary } from "@mc/shared";
import { zipSync, strToU8 } from "fflate";
import { Hono } from "hono";
import type { AuthVars } from "./auth.ts";
import type { ContextDb, ContextRow } from "./project-context.ts";
import type { ObjectStore } from "./r2.ts";

// The modules read the environment when they load.
process.env.SUPABASE_URL ??= "http://localhost:54399";
process.env.SUPABASE_SECRET_KEY ??= "test";
process.env.KEY_ENCRYPTION_SECRET ??= Buffer.alloc(32, 7).toString("base64");
process.env.APP_URL ??= "http://localhost:5173";

const { ContextError, contextPrefix, createProjectContext } = await import("./project-context.ts");
const { createContextRoutes } = await import("./routes/context.ts");
const { extractText, cleanText, textKind } = await import("./text-extract.ts");
const { StorageOffError } = await import("./r2.ts");

const MEMBER = "22222222-2222-4222-8222-222222222222";
const STRANGER = "33333333-3333-4333-8333-333333333333";
const PROJECT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const roles: Record<string, Record<string, string>> = { [PROJECT]: { [MEMBER]: "member" }, [OTHER]: { [STRANGER]: "host" } };
const FAKE_KEY = ["sk", "ant", "api03", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0"].join("-");

/** The database functions of migration 0032, in memory. */
function memory() {
  const rows = new Map<string, ContextRow & { gone?: boolean }>();
  const texts = new Map<string, string[]>();
  const live = (project: string) => [...rows.values()].filter((r) => r.project_id === project && !r.gone);
  const db: ContextDb = {
    role: async (u, p) => roles[p]?.[u] ?? null,
    file: async (p, id) => live(p).find((r) => r.id === id) ?? null,
    files: async (p) => live(p),
    bodiesWith: async (files, words) => files.map((f) => ({ id: f.id, body: texts.get(f.id)!.at(-1)! })).filter((f) => words.every((w) => f.body.toLowerCase().includes(w))),
    body: async (id, v) => texts.get(id)?.[v - 1] ?? null,
    versions: async (id) => (texts.get(id) ?? []).map((_, i) => ({ version: i + 1, created_by: MEMBER, by_ai: false, created_at: "2026-12-23T00:00:00Z" })).reverse(),
    async add(_u, p, f) {
      if (live(p).some((r) => r.name.toLowerCase() === f.name.toLowerCase())) throw new ContextError("exists", "exists");
      rows.set(f.id, { id: f.id, project_id: p, kind: f.kind, name: f.name, summary: f.summary, version: 1, url: f.url ?? null, bytes: f.bytes ?? null, readable: f.readable ?? true, object_key: f.key ?? null });
      texts.set(f.id, [f.body]);
    },
    async save(_u, id, base, body, summary) {
      const row = rows.get(id)!;
      if (row.version !== base) throw new ContextError("stale", "stale");
      texts.get(id)!.push(body);
      row.summary = summary;
      return ++row.version;
    },
    async rename(_u, id, name) {
      rows.get(id)!.name = name;
    },
    async remove(_u, id) {
      rows.get(id)!.gone = true;
      return [];
    },
  };
  const objects = new Map<string, Uint8Array>();
  const store = {
    put: async (k: string, b: Uint8Array) => void objects.set(k, b),
    get: async (k: string) => objects.get(k) ?? null,
    remove: async (k: string) => void objects.delete(k),
    usage: async () => ({ bytes: 0, files: objects.size }),
    downloadUrl: async (k: string, name: string) => `https://store.example/${k}?name=${name}`,
  } as unknown as ObjectStore;
  return { db, rows, objects, context: createProjectContext({ db, store: () => store }) };
}

const code = (c: string) => (e: unknown) => e instanceof ContextError && e.code === c;
const bytes = (s: string) => new TextEncoder().encode(s);

/** A one-page PDF that says `text`. */
function pdfOf(text: string): Uint8Array {
  const stream = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>", "<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>", `<</Length ${stream.length}>>stream\n${stream}\nendstream`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  let out = "%PDF-1.4\n";
  const at = objects.map((o, i) => {
    const pos = out.length;
    out += `${i + 1} 0 obj${o}endobj\n`;
    return pos;
  });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return bytes(out);
}
const docxOf = (xml: string) => zipSync({ "word/document.xml": strToU8(`<w:document><w:body>${xml}</w:body></w:document>`), "word/other.xml": strToU8("<w:t>no</w:t>") });

describe("names, summaries and links", () => {
  test("a spec's file name", () => {
    assert.equal(specName("Payment rules"), "payment-rules.md");
    assert.equal(specName("Preços & Condições.md"), "precos-condicoes.md");
    assert.equal(specName("../../etc/passwd"), "etc-passwd.md");
    assert.equal(specName("  ...  "), null);
    assert.ok(specName("a".repeat(300))!.length <= CONTEXT_LIMITS.nameChars);
  });
  test("a summary names the sections that have something in them", () => {
    assert.equal(specSummary(PROJECT_SPEC_TEMPLATE), "");
    assert.equal(specSummary("# Rules\n\n## Payment\n- Card only\n\n## Empty\n\n## **Delivery**\nFree over 50"), "Payment, Delivery");
    assert.equal(specSummary("# Rules\n\n- [Guests](https://x.y) can pay"), "Guests can pay");
    assert.ok(specSummary("a ".repeat(500)).length <= CONTEXT_LIMITS.summaryChars);
  });
  test("only https links with no sign-in", () => {
    assert.equal(contextUrl(" https://app.clickup.com/t/1 "), "https://app.clickup.com/t/1");
    for (const bad of ["http://a.b", "javascript:alert(1)", "https://user:pw@a.b", "https://localhost", "data:text/html,x", "nope"]) assert.equal(contextUrl(bad), null, bad);
  });
});

describe("reading text out of a file", () => {
  test("the type comes from the bytes", () => {
    assert.equal(textKind("a.txt", bytes("%PDF-1.4")), "pdf");
    assert.equal(textKind("a.pdf", bytes("hello")), "text");
    assert.equal(textKind("a.zip", docxOf("")), null);
    assert.equal(textKind("a.png", new Uint8Array([0x89, 0x50, 0, 0])), null);
  });
  test("plain text is cleaned and secrets are masked", () => {
    assert.equal(cleanText("a\r\nb\u0000\uD800"), "a\nb\uFFFD");
    assert.ok(!cleanText(`key ${FAKE_KEY}`).includes(FAKE_KEY));
  });
  test("a PDF", async () => assert.equal(await extractText("a.pdf", pdfOf("Guests pay first")), "[Page 1]\nGuests pay first"));
  test("a Word file", async () => {
    const xml = '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Rules</w:t></w:r></w:p><w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t xml:space="preserve">Card &amp; </w:t></w:r><w:r><w:t>Pix</w:t></w:r></w:p>';
    assert.equal(await extractText("a.docx", docxOf(xml)), "# Rules\n- Card & Pix");
  });
  test("a broken or slow file has no text, and never throws", async () => {
    assert.equal(await extractText("a.pdf", bytes("%PDF-1.4 broken")), null);
    assert.equal(await extractText("a.docx", bytes("PK broken")), null);
    assert.equal(await extractText("a.pdf", pdfOf("x"), 1), null);
  });
  test("a Word file that opens huge is refused", async () => {
    assert.equal(await extractText("bomb.docx", zipSync({ "word/document.xml": new Uint8Array(31 * 1024 * 1024) })), null);
  });
});

describe("the store", () => {
  test("add, read, save, restore; a stale save is refused", async () => {
    const { context } = memory();
    const { id, name } = await context.addSpec(MEMBER, PROJECT, "Rules", "one");
    assert.equal(name, "rules.md");
    assert.deepEqual(await context.save(MEMBER, PROJECT, id, "two", 1), { version: 2 });
    await assert.rejects(context.save(MEMBER, PROJECT, id, "three", 1), code("stale"));
    assert.deepEqual(await context.restore(MEMBER, PROJECT, id, 1, 2), { version: 3 });
    assert.equal((await context.read(MEMBER, PROJECT, id)).body, "one");
    assert.equal((await context.read(MEMBER, PROJECT, id, 2)).body, "two");
    assert.equal((await context.versions(MEMBER, PROJECT, id)).versions.length, 3);
  });
  test("a stranger, or a file of another project, finds nothing", async () => {
    const { context } = memory();
    const { id } = await context.addSpec(MEMBER, PROJECT, "Rules", "one");
    await assert.rejects(context.read(STRANGER, PROJECT, id), code("not_found"));
    await assert.rejects(context.read(STRANGER, OTHER, id), code("not_found"));
    await assert.rejects(context.save(STRANGER, OTHER, id, "x", 1), code("not_found"));
    await assert.rejects(context.addSpec(STRANGER, PROJECT, "x", ""), code("not_found"));
    await assert.rejects(context.upload(STRANGER, PROJECT, "x.txt", bytes("x")), code("not_found"));
    await assert.rejects(context.remove(STRANGER, OTHER, id), code("not_found"));
  });
  test("secrets are refused, in a spec, a file and a link", async () => {
    const { context, objects } = memory();
    await assert.rejects(context.addSpec(MEMBER, PROJECT, "x", FAKE_KEY), code("secrets"));
    await assert.rejects(context.upload(MEMBER, PROJECT, "x.txt", bytes(`k=${FAKE_KEY}`)), code("secrets"));
    await assert.rejects(context.upload(MEMBER, PROJECT, ".env", bytes("A=1")), code("secrets"));
    await assert.rejects(context.addLink(MEMBER, PROJECT, `https://a.b/?k=${FAKE_KEY}`), code("secrets"));
    assert.equal(objects.size, 0);
  });
  test("an uploaded .md is a spec; other files are sources kept under the project", async () => {
    const { context, objects, rows } = memory();
    assert.equal((await context.upload(MEMBER, PROJECT, "Rules.md", bytes("# Rules"))).kind, "spec");
    assert.equal((await context.upload(MEMBER, PROJECT, "rules.md", bytes("# More"))).name, "rules-2.md");
    assert.equal(objects.size, 0);
    const a = await context.upload(MEMBER, PROJECT, "../research.pdf", pdfOf("12 interviews"));
    assert.deepEqual([a.kind, a.name], ["file", "research.pdf"]);
    assert.deepEqual([...objects.keys()], [`context/${PROJECT}/${a.id}`]);
    assert.equal(rows.get(a.id)!.summary, "12 interviews");
    assert.equal((await context.upload(MEMBER, PROJECT, "research.pdf", pdfOf("b"))).name, "research 2.pdf");
    await assert.rejects(context.save(MEMBER, PROJECT, a.id, "x", 1), code("invalid"));
  });
  test("only a real picture is served as one", async () => {
    const { context } = memory();
    const png = await context.upload(MEMBER, PROJECT, "flow.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]));
    assert.equal((await context.read(MEMBER, PROJECT, png.id)).image, true);
    assert.equal((await context.picture(MEMBER, PROJECT, png.id)).type, "image/png");
    const html = await context.upload(MEMBER, PROJECT, "x.html", bytes("<script>alert(1)</script>"));
    await assert.rejects(context.picture(MEMBER, PROJECT, html.id), code("not_found"));
  });
  test("a project id that is not one never becomes a key", () => assert.throws(() => contextPrefix("../other"), code("invalid")));
});

describe("the routes", () => {
  function app(context: ReturnType<typeof memory>["context"], user = MEMBER) {
    const a = new Hono<AuthVars>();
    a.use(async (c, next) => {
      c.set("userId", user);
      await next();
    });
    a.route("/api/projects", createContextRoutes({ context, noRateLimits: true }));
    return a;
  }
  const json = (method: string, body: unknown) => ({ method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });

  test("a spec from start to end", async () => {
    const { context } = memory();
    const a = app(context);
    const base = `/api/projects/${PROJECT}/context`;
    const made = await a.request(`${base}/specs`, json("POST", { name: "Rules", body: "one" }));
    assert.equal(made.status, 200);
    const { id } = (await made.json()) as { id: string };
    assert.equal((await a.request(`${base}/specs`, json("POST", { name: "rules", body: "" }))).status, 409);
    assert.equal((await a.request(`${base}/${id}`, json("PUT", { body: "two", baseVersion: 1 }))).status, 200);
    assert.equal((await a.request(`${base}/${id}`, json("PUT", { body: "x", baseVersion: 1 }))).status, 409);
    assert.equal(((await (await a.request(`${base}/${id}?version=1`)).json()) as { body: string }).body, "one");
    assert.equal((await a.request(`${base}/${id}?version=x`)).status, 400);
    assert.equal((await a.request(`${base}/${id}`, json("PATCH", { name: "Pay" }))).status, 200);
    assert.equal((await a.request(`${base}/${id}`, { method: "DELETE" })).status, 200);
    assert.equal((await a.request(`${base}/${id}`)).status, 404);
  });
  test("bad ids and outsiders", async () => {
    const { context } = memory();
    const { id } = await context.addSpec(MEMBER, PROJECT, "Rules", "one");
    assert.equal((await app(context).request("/api/projects/nope/context/x")).status, 400);
    assert.equal((await app(context).request(`/api/projects/${PROJECT}/context/nope`)).status, 404);
    assert.equal((await app(context, STRANGER).request(`/api/projects/${PROJECT}/context/${id}`)).status, 404);
  });
  test("an upload, and storage that is off", async () => {
    const { context, db } = memory();
    const url = `/api/projects/${PROJECT}/context/upload?name=a.txt`;
    assert.equal((await app(context).request(url, { method: "POST", body: "hello" })).status, 200);
    assert.equal((await app(context).request(`/api/projects/${PROJECT}/context/upload`, { method: "POST", body: "hello" })).status, 400);
    const off = createProjectContext({
      db,
      store: () => {
        throw new StorageOffError(["R2_BUCKET"]);
      },
    });
    assert.equal((await app(off).request(url, { method: "POST", body: "hello" })).status, 503);
  });
});
