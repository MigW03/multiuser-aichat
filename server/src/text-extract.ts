import { CONTEXT_LIMITS, redactSecrets } from "@mc/shared";
import { Worker } from "node:worker_threads";
import { looksLikeText } from "./file-scan.ts";

// Reads the text out of an uploaded file, so the AI can use it. Plain text is taken as it is; PDF and Word files are opened
// in a thread of their own with a time and memory limit, because a file made to be slow or huge must not stop the server.
// Anything else (pictures, sheets, archives) has no text here: the file is kept and people can download it.

const TIMEOUT_MS = 30_000;
const MEMORY_MB = 192;
/** Files opened at the same time, and files that may wait for their turn. */
const AT_ONCE = 2;
const MAX_WAITING = 10;

const KEEP = CONTEXT_LIMITS.textChars;

/** Half of a character: the database refuses text with one in it. */
export const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Text the database takes and an AI may read: no NUL, no broken characters, secrets masked, cut to the limit. */
export function cleanText(text: string): string {
  const safe = redactSecrets(text.slice(0, KEEP * 2).replaceAll("\u0000", "").replace(/\r\n?/g, "\n"));
  return safe.slice(0, KEEP).replace(LONE_SURROGATE, "\uFFFD").trim();
}

const starts = (b: Uint8Array, text: string) => Buffer.from(b.buffer, b.byteOffset, Math.min(b.byteLength, text.length)).toString("latin1") === text;

export function textKind(name: string, bytes: Uint8Array): "text" | "pdf" | "docx" | null {
  if (starts(bytes, "%PDF-")) return "pdf";
  if (starts(bytes, "PK") && /\.docx$/i.test(name)) return "docx";
  return looksLikeText(bytes) ? "text" : null;
}

let running = 0;
const waiting: (() => void)[] = [];

async function turn(): Promise<() => void> {
  if (running >= AT_ONCE) {
    if (waiting.length >= MAX_WAITING) throw new Error("busy");
    await new Promise<void>((go) => waiting.push(go));
  } else running++;
  return () => {
    const next = waiting.shift();
    if (next) next();
    else running--;
  };
}

function inThread(kind: "pdf" | "docx", bytes: Uint8Array, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./text-extract-worker.ts", import.meta.url), {
      workerData: { kind, bytes, maxChars: KEEP },
      // The file's code never runs, but the thread gets none of the server's keys either way.
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
      stdout: true,
      stderr: true,
    });
    const timer = setTimeout(() => done(new Error("timeout")), timeoutMs);
    let over = false;
    function done(result: string | Error) {
      if (over) return;
      over = true;
      clearTimeout(timer);
      void worker.terminate();
      if (typeof result === "string") resolve(result);
      else reject(result);
    }
    worker.once("message", (m) => done(typeof m === "string" ? m : new Error("no text")));
    worker.once("error", (e) => done(e instanceof Error ? e : new Error("failed")));
    worker.once("exit", () => done(new Error("stopped")));
  });
}

/** The file's text, or null when it has none that can be read. Never throws: an unreadable file is still a file. */
export async function extractText(name: string, bytes: Uint8Array, timeoutMs = TIMEOUT_MS): Promise<string | null> {
  const kind = textKind(name, bytes);
  if (!kind) return null;
  if (kind === "text") return cleanText(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8"));
  let free: (() => void) | null = null;
  try {
    free = await turn();
    // A scanned PDF has pages but no text: that counts as unreadable.
    return cleanText(await inThread(kind, bytes, timeoutMs)) || null;
  } catch (e) {
    console.error(`[context] could not read a ${kind}:`, e instanceof Error ? e.name : "unknown error");
    return null;
  } finally {
    free?.();
  }
}
