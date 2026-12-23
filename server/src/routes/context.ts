import { CONTEXT_LIMITS } from "@mc/shared";
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { rateLimit, type AuthVars } from "../auth.ts";
import { ContextError, createProjectContext, type ContextErrorCode, type ProjectContext } from "../project-context.ts";
import { StorageOffError } from "../r2.ts";

// A project's context (project-context.ts). Every member reads, adds, edits, renames and deletes. The list itself is read
// straight from the database through RLS, which also tells open apps about changes.

/** Uploads held in memory at once. A file is read whole before it is stored. */
const UPLOADS_AT_ONCE = 3;

const uuid = z.uuid();
const version = z.number().int().min(1).max(1_000_000_000);
const specBody = z.object({ name: z.string().min(1).max(200), body: z.string().max(CONTEXT_LIMITS.specChars * 2), unique: z.boolean().optional() });
const linkBody = z.object({ url: z.string().min(1).max(CONTEXT_LIMITS.urlChars), name: z.string().max(CONTEXT_LIMITS.sourceNameChars).optional() });
const saveBody = z.object({ body: z.string().max(CONTEXT_LIMITS.specChars * 2), baseVersion: version });
const restoreBody = z.object({ version, baseVersion: version });
const nameBody = z.object({ name: z.string().min(1).max(200) });

const STATUS: Record<ContextErrorCode, ContentfulStatusCode> = { not_found: 404, stale: 409, exists: 409, full: 409, invalid: 400, too_large: 413, secrets: 422, empty: 400 };

function failed(c: Context, e: unknown) {
  if (e instanceof ContextError) return c.json({ error: e.message, code: e.code }, STATUS[e.code]);
  if (e instanceof StorageOffError) return c.json({ error: "File storage isn't set up on this server yet.", code: "storage_off" }, 503);
  // Object store errors can name the endpoint or bucket, so only their kind is logged; database errors are ours.
  console.error("[context]", e instanceof Error ? (e.message.startsWith("database:") ? e.message : e.name) : "unknown error");
  return c.json({ error: "Context could not be reached. Try again in a moment." }, 502);
}

export function createContextRoutes(deps: { context?: ProjectContext; noRateLimits?: boolean } = {}) {
  const context = deps.context ?? createProjectContext();
  const limit = (name: string, max: number, windowMs: number) => (deps.noRateLimits ? createMiddleware(async (_c, next) => next()) : rateLimit(name, max, windowMs));
  const read = limit("context-read", 300, 60_000);
  const write = limit("context-write", 120, 60_000);
  const routes = new Hono<AuthVars>();
  let uploading = 0;

  const validId = createMiddleware<AuthVars>(async (c, next) => (uuid.safeParse(c.req.param("id")).success ? next() : c.json({ error: "Invalid request" }, 400)));
  routes.use("/:id/context/*", validId);

  const ids = (c: Context<AuthVars>) => [c.get("userId"), c.req.param("id") ?? "", c.req.param("file") ?? ""] as const;

  /** Runs one action and turns what it throws into an answer. */
  const run = async (c: Context<AuthVars>, action: () => Promise<Response>) => {
    try {
      return await action();
    } catch (e) {
      return failed(c, e);
    }
  };
  const bodyOf = async <T>(c: Context, schema: z.ZodType<T>): Promise<T> => {
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new ContextError("invalid", "Invalid request.");
    return parsed.data;
  };

  routes.post("/:id/context/specs", write, (c) =>
    run(c, async () => {
      const [user, project] = ids(c);
      const { name, body, unique } = await bodyOf(c, specBody);
      return c.json(await context.addSpec(user, project, name, body, { unique: unique ?? false }));
    }),
  );

  routes.post("/:id/context/links", write, (c) =>
    run(c, async () => {
      const [user, project] = ids(c);
      const { url, name } = await bodyOf(c, linkBody);
      return c.json(await context.addLink(user, project, url, name));
    }),
  );

  // The file itself is the body; its name is in the address.
  routes.post("/:id/context/upload", limit("context-upload", 120, 60 * 60_000), (c) =>
    run(c, async () => {
      const [user, project] = ids(c);
      const name = c.req.query("name") ?? "";
      if (!name || name.length > 500) throw new ContextError("invalid", "Invalid request.");
      if (uploading >= UPLOADS_AT_ONCE) return c.json({ error: "Other files are being added right now. Try again in a moment.", code: "busy" }, 429);
      uploading += 1;
      try {
        return c.json(await context.upload(user, project, name, new Uint8Array(await c.req.arrayBuffer())));
      } finally {
        uploading -= 1;
      }
    }),
  );

  routes.get("/:id/context/:file", read, (c) =>
    run(c, async () => {
      const raw = c.req.query("version");
      const v = raw === undefined ? undefined : version.safeParse(Number(raw)).data;
      if (raw !== undefined && v === undefined) throw new ContextError("invalid", "Invalid request.");
      return c.json(await context.read(...ids(c), v));
    }),
  );

  routes.put("/:id/context/:file", write, (c) =>
    run(c, async () => {
      const { body, baseVersion } = await bodyOf(c, saveBody);
      return c.json(await context.save(...ids(c), body, baseVersion));
    }),
  );

  routes.patch("/:id/context/:file", write, (c) => run(c, async () => c.json(await context.rename(...ids(c), (await bodyOf(c, nameBody)).name))));

  routes.delete("/:id/context/:file", write, (c) =>
    run(c, async () => {
      await context.remove(...ids(c));
      return c.json({ ok: true });
    }),
  );

  routes.get("/:id/context/:file/versions", read, (c) => run(c, async () => c.json(await context.versions(...ids(c)))));

  routes.post("/:id/context/:file/restore", write, (c) =>
    run(c, async () => {
      const { version: v, baseVersion } = await bodyOf(c, restoreBody);
      return c.json(await context.restore(...ids(c), v, baseVersion));
    }),
  );

  routes.get("/:id/context/:file/download", read, (c) => run(c, async () => c.json({ url: await context.download(...ids(c)) })));

  routes.get("/:id/context/:file/picture", read, (c) =>
    run(c, async () => {
      const { bytes, type } = await context.picture(...ids(c));
      return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { "content-type": type, "cache-control": "private, max-age=300", "content-disposition": "inline", "content-security-policy": "default-src 'none'; sandbox" });
    }),
  );

  return routes;
}
