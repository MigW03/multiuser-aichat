import { CONTEXT_LIMITS, contextUrl, merge3, mergedText, PROJECT_SPEC, redactSecrets, specLine, specName, isHiddenName, type ContextContent, type ContextKind, type ContextVersionList, withoutMark } from "@mc/shared";
import { randomUUID } from "node:crypto";
import { attachmentName } from "./attachments.ts";
import { containsSecret } from "./file-scan.ts";
import { sniffImage } from "./image-sniff.ts";
import { objectStore, type ObjectStore } from "./r2.ts";
import { admin } from "./supabase.ts";
import { extractText, LONE_SURROGATE } from "./text-extract.ts";

// A project's context: the spec files the AI works from, and the sources behind them (uploads and links). The list and every
// version's text are rows in the database (migration 0032); an uploaded file itself is one object in R2 under
// context/<project>/<file>. Every member reads and changes it; membership is checked here and again by each database function.
//
// Everything stored comes from people or the AI: it is text only (never a page), and nothing that looks like a key or
// password is kept.

export type ContextErrorCode = "not_found" | "stale" | "exists" | "full" | "invalid" | "too_large" | "secrets" | "empty";

export class ContextError extends Error {
  constructor(
    readonly code: ContextErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type ContextRow = { id: string; project_id: string; kind: ContextKind; name: string; summary: string; version: number; url: string | null; bytes: number | null; readable: boolean; object_key: string | null };
export type ContextVersionRow = { version: number; created_by: string | null; by_ai: boolean; created_at: string };
export type ContextAdd = { id: string; kind: ContextKind; name: string; summary: string; body: string; url?: string; bytes?: number; readable?: boolean; key?: string; ai: boolean };

/** One file as the AI's list shows it. */
export type ContextBrief = Pick<ContextRow, "id" | "kind" | "name" | "summary" | "version" | "url" | "readable">;
export type ContextHit = { name: string; kind: ContextKind; lines: string[] };

/** The database side. Errors come out as ContextError. */
export interface ContextDb {
  role(userId: string, projectId: string): Promise<string | null>;
  file(projectId: string, fileId: string): Promise<ContextRow | null>;
  /** The project's files, last changed first. */
  files(projectId: string): Promise<ContextBrief[]>;
  /** The newest text of those files, where it has every one of `words`. */
  bodiesWith(files: ContextBrief[], words: string[]): Promise<{ id: string; body: string }[]>;
  body(fileId: string, version: number): Promise<string | null>;
  versions(fileId: string): Promise<ContextVersionRow[]>;
  add(userId: string, projectId: string, file: ContextAdd): Promise<void>;
  save(userId: string, fileId: string, base: number, body: string, summary: string, ai: boolean): Promise<number>;
  rename(userId: string, fileId: string, name: string): Promise<void>;
  remove(userId: string, fileId: string): Promise<string[]>;
}

const CODES: Record<string, [ContextErrorCode, string]> = {
  not_found: ["not_found", "That file doesn't exist, or you don't have access to it."],
  invalid_name: ["invalid", "That name isn't valid."],
  invalid_scope: ["invalid", "Invalid request."],
  context_exists: ["exists", "Context already has a file with that name. Pick another name."],
  context_full: ["full", `Context holds up to ${CONTEXT_LIMITS.perProject} files. Delete one first.`],
  context_stale: ["stale", "Someone changed this file since you opened it."],
};

function fromDb(error: { message?: string }): never {
  const code = (error.message ?? "").trim();
  const known = CODES[code];
  if (known) throw new ContextError(known[0], known[1]);
  throw new Error(`database: ${code || "unknown error"}`);
}

export function supabaseContextDb(): ContextDb {
  return {
    async role(userId, projectId) {
      const { data, error } = await admin.rpc("project_role_of", { p_user: userId, p_project: projectId });
      if (error) throw new Error(`database: ${error.message}`);
      return (data as string | null) ?? null;
    },
    async file(projectId, fileId) {
      const { data, error } = await admin.from("project_context_files").select("id, project_id, kind, name, summary, version, url, bytes, readable, object_key").eq("project_id", projectId).eq("id", fileId).is("deleted_at", null).maybeSingle();
      if (error) throw new Error(`database: ${error.message}`);
      return (data as ContextRow | null) ?? null;
    },
    async files(projectId) {
      const { data, error } = await admin.from("project_context_files").select("id, kind, name, summary, version, url, readable").eq("project_id", projectId).is("deleted_at", null).order("updated_at", { ascending: false }).limit(CONTEXT_LIMITS.perProject);
      if (error) throw new Error(`database: ${error.message}`);
      return (data ?? []) as ContextBrief[];
    },
    async bodiesWith(files, words) {
      // The ids are ours (uuids and numbers), so they can stand in the filter; the words go in as values.
      let q = admin.from("project_context_versions").select("file_id, body").or(files.map((f) => `and(file_id.eq.${f.id},version.eq.${f.version})`).join(","));
      for (const w of words) q = q.ilike("body", `%${w.replace(/[\\%_]/g, "\\$&")}%`);
      const { data, error } = await q;
      if (error) throw new Error(`database: ${error.message}`);
      return ((data ?? []) as { file_id: string; body: string }[]).map((r) => ({ id: r.file_id, body: r.body }));
    },
    async body(fileId, version) {
      const { data, error } = await admin.from("project_context_versions").select("body").eq("file_id", fileId).eq("version", version).maybeSingle();
      if (error) throw new Error(`database: ${error.message}`);
      return (data?.body as string | undefined) ?? null;
    },
    async versions(fileId) {
      const { data, error } = await admin.from("project_context_versions").select("version, created_by, by_ai, created_at").eq("file_id", fileId).order("version", { ascending: false }).limit(CONTEXT_LIMITS.versions);
      if (error) throw new Error(`database: ${error.message}`);
      return (data ?? []) as ContextVersionRow[];
    },
    async add(userId, projectId, f) {
      const { error } = await admin.rpc("app_context_add", {
        p_user: userId,
        p_project: projectId,
        p_id: f.id,
        p_kind: f.kind,
        p_name: f.name,
        p_summary: f.summary,
        p_body: f.body,
        p_url: f.url ?? null,
        p_bytes: f.bytes ?? null,
        p_readable: f.readable ?? true,
        p_key: f.key ?? null,
        p_ai: f.ai,
      });
      if (error) fromDb(error);
    },
    async save(userId, fileId, base, body, summary, ai) {
      const { data, error } = await admin.rpc("app_context_save", { p_user: userId, p_file: fileId, p_base: base, p_body: body, p_summary: summary, p_ai: ai });
      if (error) fromDb(error);
      return data as number;
    },
    async rename(userId, fileId, name) {
      const { error } = await admin.rpc("app_context_rename", { p_user: userId, p_file: fileId, p_name: name });
      if (error) fromDb(error);
    },
    async remove(userId, fileId) {
      const { data, error } = await admin.rpc("app_context_delete", { p_user: userId, p_file: fileId });
      if (error) fromDb(error);
      return (data as { purged: string[] | null }).purged ?? [];
    },
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Where a project's uploads live. Both ids are checked, so no key can reach outside its project. */
export function contextPrefix(projectId: string): string {
  if (!UUID.test(projectId)) throw new ContextError("invalid", "Invalid request.");
  return `context/${projectId.toLowerCase()}/`;
}
function keyOf(projectId: string, fileId: string): string {
  if (!UUID.test(fileId)) throw new ContextError("invalid", "Invalid request.");
  return `${contextPrefix(projectId)}${fileId.toLowerCase()}`;
}

/** A spec's text as it is stored, or why it can't be. */
export function checkSpec(text: string): string {
  const body = text.replace(/\r\n?/g, "\n");
  if (body.length > CONTEXT_LIMITS.specChars) throw new ContextError("too_large", `A file here can hold ${CONTEXT_LIMITS.specChars.toLocaleString("en-US")} characters. Split it into two.`);
  if (body.includes("\u0000") || body.search(LONE_SURROGATE) >= 0) throw new ContextError("invalid", "That is not plain text.");
  if (redactSecrets(body) !== body) throw new ContextError("secrets", "This has something that looks like a key, token or password in it, so it was not saved. Everyone in the project and the AI can read Context.");
  return body;
}

const PICTURE_MAX = 5 * 1024 * 1024;
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, CONTEXT_LIMITS.summaryChars);

const SEARCH_BATCH = 40;
const SEARCH_FILES = 10;

function matchingLines(body: string, words: string[]): string[] {
  const out: string[] = [];
  for (const line of body.split("\n")) {
    const low = line.toLowerCase();
    const at = Math.min(...words.map((w) => low.indexOf(w)).filter((i) => i >= 0));
    if (!Number.isFinite(at)) continue;
    out.push(line.slice(Math.max(0, at - 120), at + 180).trim());
    if (out.length >= 6) break;
  }
  return out;
}

export type ProjectContext = ReturnType<typeof createProjectContext>;

export function createProjectContext(deps: { db?: ContextDb; store?: () => ObjectStore; extract?: typeof extractText } = {}) {
  const db = deps.db ?? supabaseContextDb();
  const store = deps.store ?? objectStore;
  const extract = deps.extract ?? extractText;

  async function member(userId: string, projectId: string) {
    contextPrefix(projectId);
    if (!(await db.role(userId, projectId))) throw new ContextError("not_found", "That project doesn't exist, or you don't have access to it.");
  }

  async function find(userId: string, projectId: string, fileId: string): Promise<ContextRow> {
    await member(userId, projectId);
    const row = UUID.test(fileId) ? await db.file(projectId, fileId) : null;
    if (!row) throw new ContextError("not_found", CODES.not_found![1]);
    return row;
  }

  /** Adds under `name`, or "name 2", "name 3" … when that name is taken. */
  async function addNamed(userId: string, projectId: string, name: string, file: Omit<ContextAdd, "name">): Promise<string> {
    const dot = name.lastIndexOf(".");
    const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? name : `${base.slice(0, CONTEXT_LIMITS.sourceNameChars - ext.length - 4)} ${n}${ext}`;
      try {
        await db.add(userId, projectId, { ...file, name: candidate });
        return candidate;
      } catch (e) {
        if (!(e instanceof ContextError && e.code === "exists") || n >= 20) throw e;
      }
    }
  }

  async function addSpec(userId: string, projectId: string, name: string, text: string, opts: { ai?: boolean } = {}): Promise<{ id: string; name: string }> {
    await member(userId, projectId);
    const clean = specName(name);
    if (!clean) throw new ContextError("invalid", "Give the file a name with letters or numbers.");
    const body = checkSpec(text);
    const id = randomUUID();
    const file = { id, kind: "spec" as const, summary: specLine(clean, body), body, ai: opts.ai ?? false };
    await db.add(userId, projectId, { ...file, name: clean });
    return { id, name: clean };
  }

  async function saveText(userId: string, row: ContextRow, text: string, base: number, ai: boolean): Promise<number> {
    if (row.kind !== "spec") throw new ContextError("invalid", "Uploaded files and links can't be edited.");
    const body = checkSpec(text);
    return db.save(userId, row.id, base, body, specLine(row.name, body), ai);
  }

  return {
    addSpec,

    async list(userId: string, projectId: string): Promise<ContextBrief[]> {
      await member(userId, projectId);
      return db.files(projectId);
    },

    /** Files that have every word, in their text or in their name and summary, with the lines that have one of them. */
    async search(userId: string, projectId: string, query: string): Promise<ContextHit[]> {
      await member(userId, projectId);
      const words = [...new Set(query.toLowerCase().split(/\s+/).filter((w) => w.length > 1))].slice(0, 5);
      if (words.length === 0) return [];
      const files = await db.files(projectId);
      const withText = files.filter((f) => f.kind !== "link" && f.readable);
      const texts = new Map<string, string>();
      for (let i = 0; i < withText.length && texts.size < SEARCH_FILES; i += SEARCH_BATCH) {
        for (const r of await db.bodiesWith(withText.slice(i, i + SEARCH_BATCH), words)) texts.set(r.id, r.body);
      }
      const named = (f: ContextBrief) => words.every((w) => `${f.name} ${f.summary}`.toLowerCase().includes(w));
      return files
        .filter((f) => texts.has(f.id) || named(f))
        .slice(0, SEARCH_FILES)
        .map((f) => ({ name: f.name, kind: f.kind, lines: matchingLines(texts.get(f.id) ?? "", words) }));
    },

    /**
     * Takes back what the AI saved in one answer (versions `from` to `to`). Changes made since then stay: only the AI's lines
     * go. When people have changed those same lines, nothing happens and the error says so.
     */
    async undoSave(userId: string, projectId: string, fileId: string, from: number, to: number): Promise<void> {
      const changed = new ContextError("stale", "These lines were changed since. Open the file and edit it by hand.");
      for (let tries = 0; ; tries++) {
        const row = await find(userId, projectId, fileId);
        if (from === 0) {
          // The AI made this file: it goes, unless someone has written in it since.
          if (row.version !== to) throw changed;
          await db.remove(userId, row.id);
          return;
        }
        const [before, after, now] = await Promise.all([db.body(row.id, from), db.body(row.id, to), db.body(row.id, row.version)]);
        if (before === null || after === null || now === null) throw new ContextError("not_found", "That version is no longer kept.");
        const merge = merge3(after, now, before);
        if (merge.clashes > 0) throw changed;
        const text = mergedText(merge);
        if (text === now) return;
        try {
          await saveText(userId, row, text, row.version, false);
          return;
        } catch (e) {
          if (!(e instanceof ContextError && e.code === "stale") || tries >= 3) throw e;
        }
      }
    },

    /** The lines a save added to a spec, without list marks and headings: what it said, in full. */
    async savedLines(userId: string, projectId: string, fileId: string, from: number, to: number): Promise<string[]> {
      const row = await find(userId, projectId, fileId);
      const [before, after] = await Promise.all([from === 0 ? "" : db.body(row.id, from), db.body(row.id, to)]);
      if (before === null || after === null) throw new ContextError("not_found", "That version is no longer kept.");
      const had = new Set(before.split("\n").map((l) => l.trim()));
      return after.split("\n").filter((l) => l.trim() && !had.has(l.trim()) && !/^\s*#/.test(l)).map(withoutMark);
    },

    /** Lines a spec had in its last versions and has no more: someone took them out or replaced them. */
    async removedLines(userId: string, projectId: string, fileId: string, versions = 12): Promise<string[]> {
      const row = await find(userId, projectId, fileId);
      const older = (await db.versions(row.id)).map((v) => v.version).filter((v) => v < row.version).sort((a, b) => b - a).slice(0, versions);
      if (older.length === 0) return [];
      const lines = (body: string | null) => (body ?? "").split("\n").filter((l) => l.trim() && !/^\s*#/.test(l)).map(withoutMark);
      const [now, ...before] = await Promise.all([row.version, ...older].map((v) => db.body(row.id, v)));
      const still = new Set(lines(now ?? null));
      return [...new Set(before.flatMap(lines))].filter((l) => !still.has(l));
    },

    /** Puts `next` where `old` stands in a spec, in a person's name. Refused when `old` is not there exactly once any more. */
    async replaceText(userId: string, projectId: string, fileId: string, old: string, next: string): Promise<void> {
      for (let tries = 0; ; tries++) {
        const row = await find(userId, projectId, fileId);
        const body = await db.body(row.id, row.version);
        if (body === null) throw new ContextError("not_found", "That version is no longer kept.");
        const at = body.indexOf(old);
        if (at < 0 || body.indexOf(old, at + 1) >= 0) throw new ContextError("stale", "That line was changed since. Open the file to see what it says now.");
        try {
          await saveText(userId, row, body.slice(0, at) + next + body.slice(at + old.length), row.version, false);
          return;
        } catch (e) {
          if (!(e instanceof ContextError && e.code === "stale") || tries >= 3) throw e;
        }
      }
    },

    async addLink(userId: string, projectId: string, link: string, name?: string): Promise<{ id: string; name: string }> {
      await member(userId, projectId);
      const url = contextUrl(link);
      if (!url) throw new ContextError("invalid", "Paste a full web address that starts with https://.");
      if (redactSecrets(url) !== url) throw new ContextError("secrets", "This link has something that looks like a key or token in it, so it was not saved.");
      const host = new URL(url).hostname.replace(/^www\./, "");
      const label = attachmentName(name?.trim() || host).slice(0, CONTEXT_LIMITS.sourceNameChars);
      const id = randomUUID();
      return { id, name: await addNamed(userId, projectId, label, { id, kind: "link", summary: label === host ? "" : host.slice(0, CONTEXT_LIMITS.summaryChars), body: "", url, ai: false }) };
    },

    /** An uploaded file, always a source: the AI reads it, nobody edits it. The name project.md is left for the spec. */
    async upload(userId: string, projectId: string, rawName: string, bytes: Uint8Array): Promise<{ id: string; name: string; kind: ContextKind }> {
      await member(userId, projectId);
      const plain = attachmentName(rawName);
      const name = specName(plain) === PROJECT_SPEC ? `uploaded ${plain}` : plain;
      if (bytes.byteLength === 0) throw new ContextError("empty", "That file is empty.");
      if (bytes.byteLength > CONTEXT_LIMITS.fileBytes) throw new ContextError("too_large", "That file is over 25 MB.");
      if (isHiddenName(rawName.split(/[\\/]/).pop() ?? "", false) || containsSecret(bytes)) throw new ContextError("secrets", "This file looks like it holds a key, token or password, so it was not added. Everyone in the project and the AI can read Context.");
      const text = await extract(name, bytes);
      const id = randomUUID();
      const key = keyOf(projectId, id);
      const s = store();
      const used = await s.usage(contextPrefix(projectId), 5_000);
      if (!used || used.bytes + bytes.byteLength > CONTEXT_LIMITS.projectBytes) throw new ContextError("full", "This project's Context holds 1 GB of files already. Delete some first.");
      await s.put(key, bytes, { by: userId });
      try {
        const first = text ? (text.split("\n").find((l) => l.trim() && !/^\[Page \d+\]$/.test(l)) ?? "").replace(/^#{1,6}\s+/, "") : "";
        return { id, kind: "file", name: await addNamed(userId, projectId, name, { id, kind: "file", summary: oneLine(first), body: text ?? "", bytes: bytes.byteLength, readable: text !== null, key, ai: false }) };
      } catch (e) {
        void s.remove(key).catch(() => console.error("[context] could not remove an object that was not added"));
        throw e;
      }
    },

    async read(userId: string, projectId: string, fileId: string, version?: number): Promise<ContextContent> {
      const row = await find(userId, projectId, fileId);
      const body = await db.body(row.id, version ?? row.version);
      if (body === null) throw new ContextError("not_found", "That version is no longer kept.");
      const image = row.kind === "file" && !row.readable && /\.(png|jpe?g|gif|webp)$/i.test(row.name) && (row.bytes ?? 0) <= PICTURE_MAX;
      return { id: row.id, name: row.name, kind: row.kind, version: version ?? row.version, body, image };
    },

    async save(userId: string, projectId: string, fileId: string, text: string, base: number, ai = false): Promise<{ version: number }> {
      const row = await find(userId, projectId, fileId);
      return { version: await saveText(userId, row, text, base, ai) };
    },

    async rename(userId: string, projectId: string, fileId: string, name: string): Promise<{ name: string }> {
      const row = await find(userId, projectId, fileId);
      const next = row.kind === "spec" ? specName(name) : attachmentName(name).slice(0, CONTEXT_LIMITS.sourceNameChars);
      if (!next) throw new ContextError("invalid", "Give the file a name with letters or numbers.");
      await db.rename(userId, row.id, next);
      return { name: next };
    },

    async remove(userId: string, projectId: string, fileId: string): Promise<void> {
      const row = await find(userId, projectId, fileId);
      const prefix = contextPrefix(projectId);
      for (const key of await db.remove(userId, row.id)) {
        if (!key.startsWith(prefix)) continue;
        void Promise.resolve()
          .then(() => store().remove(key))
          .catch((e) => console.error("[context] could not remove an old file:", e instanceof Error ? e.name : "unknown error"));
      }
    },

    async versions(userId: string, projectId: string, fileId: string): Promise<ContextVersionList> {
      const row = await find(userId, projectId, fileId);
      return { current: row.version, versions: (await db.versions(row.id)).map((v) => ({ version: v.version, by: v.created_by, byAi: v.by_ai, at: v.created_at })) };
    },

    /** Saves an older version's text as the newest version. */
    async restore(userId: string, projectId: string, fileId: string, version: number, base: number): Promise<{ version: number }> {
      const row = await find(userId, projectId, fileId);
      if (row.kind !== "spec") throw new ContextError("invalid", "Uploaded files and links can't be edited.");
      const body = await db.body(row.id, version);
      if (body === null) throw new ContextError("not_found", "That version is no longer kept.");
      return { version: await db.save(userId, row.id, base, body, specLine(row.name, body), false) };
    },

    /** An address that downloads an uploaded file for one minute. */
    async download(userId: string, projectId: string, fileId: string): Promise<string> {
      const row = await find(userId, projectId, fileId);
      if (row.kind !== "file") throw new ContextError("not_found", CODES.not_found![1]);
      return store().downloadUrl(keyOf(projectId, row.id), row.name, 60);
    },

    /** An uploaded picture's bytes, and the type they really are. */
    async picture(userId: string, projectId: string, fileId: string): Promise<{ bytes: Uint8Array; type: string }> {
      const row = await find(userId, projectId, fileId);
      const bytes = row.kind === "file" && (row.bytes ?? 0) <= PICTURE_MAX ? await store().get(keyOf(projectId, row.id), PICTURE_MAX) : null;
      const type = bytes && sniffImage(bytes);
      if (!bytes || !type) throw new ContextError("not_found", "That file is not a picture that can be shown.");
      return { bytes, type };
    },
  };
}
