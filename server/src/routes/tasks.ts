import { Hono } from "hono";
import { z } from "zod";
import { rateLimit, type AuthVars } from "../auth.ts";
import { dbError } from "../errors.ts";
import { admin } from "../supabase.ts";

// A person's side of a task: start it, or end it. The database checks that they can open its chat, and that it still waits.
export const tasks = new Hono<AuthVars>();

const startBody = z.object({ make: z.enum(["canvas", "code"]) });

tasks.post("/:id/start", rateLimit("task", 30, 60_000), async (c) => {
  const body = startBody.safeParse(await c.req.json().catch(() => null));
  if (!z.uuid().safeParse(c.req.param("id")).success || !body.success) return c.json({ error: "Invalid request" }, 400);
  const { error } = await admin.rpc("app_task_start", { p_user: c.get("userId"), p_task: c.req.param("id"), p_make: body.data.make });
  return error ? dbError(c, error) : c.json({ ok: true });
});

tasks.post("/:id/close", rateLimit("task", 30, 60_000), async (c) => {
  if (!z.uuid().safeParse(c.req.param("id")).success) return c.json({ error: "Invalid request" }, 400);
  const { error } = await admin.rpc("app_task_close", { p_user: c.get("userId"), p_task: c.req.param("id") });
  return error ? dbError(c, error) : c.json({ ok: true });
});
