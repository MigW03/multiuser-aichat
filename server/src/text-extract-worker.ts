import { unzipSync } from "fflate";
import { parentPort, workerData } from "node:worker_threads";

// Runs in its own thread (text-extract.ts), which is stopped when it takes too long or too much memory. The file is from a
// stranger: nothing in it is run, and only text comes back.

type Job = { kind: "pdf" | "docx"; bytes: Uint8Array; maxChars: number };

const MAX_PAGES = 500;
const MAX_XML_BYTES = 30 * 1024 * 1024;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescape = (s: string) =>
  s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,4});/gi, (all, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? all;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });

/** The words of a Word file: its main text, one line per paragraph, headings and list items marked as in Markdown. */
function docx(bytes: Uint8Array, maxChars: number): string {
  const files = unzipSync(bytes, {
    filter: (f) => {
      if (f.name !== "word/document.xml") return false;
      if (f.originalSize > MAX_XML_BYTES) throw new Error("too large");
      return true;
    },
  });
  const xml = files["word/document.xml"];
  if (!xml) throw new Error("not a Word file");
  const text = new TextDecoder().decode(xml);
  let out = "";
  let line = "";
  let mark = "";
  // One pass over the tags; the only text taken is what stands in <w:t>.
  const tags = /<(\/?)w:(p|t|tab|br|pStyle|numPr|tc)(?=[\s/>])([^<>]*)>([^<]*)/g;
  for (let m = tags.exec(text); m && out.length < maxChars; m = tags.exec(text)) {
    const [, close, tag, attrs = "", after = ""] = m;
    if (tag === "t" && !close && !attrs.endsWith("/")) line += unescape(after);
    else if (tag === "tab" && !close) line += "\t";
    else if (tag === "br" && !close) line += "\n";
    else if (tag === "tc" && close) line += " | ";
    else if (tag === "numPr" && !close) mark ||= "- ";
    else if (tag === "pStyle" && !close) {
      const level = attrs.match(/w:val="(?:Heading|heading|Ttulo|Titulo)([1-6])"/)?.[1];
      if (level) mark = `${"#".repeat(Number(level))} `;
    } else if (tag === "p" && (close || attrs.endsWith("/"))) {
      out += line.trim() ? `${mark}${line.trim()}\n` : "\n";
      line = "";
      mark = "";
    }
  }
  return out;
}

async function pdf(bytes: Uint8Array, maxChars: number): Promise<string> {
  const { getDocumentProxy } = await import("unpdf");
  // No scripts, no fonts fetched, nothing drawn: only the text of each page.
  const doc = await getDocumentProxy(bytes, { useSystemFonts: false, disableFontFace: true, enableXfa: false, stopAtErrors: false });
  let out = "";
  for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES) && out.length < maxChars; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    let text = "";
    for (const item of content.items) if ("str" in item) text += item.str + (item.hasEOL ? "\n" : "");
    if (text.trim()) out += `[Page ${n}]\n${text.trim()}\n\n`;
    page.cleanup();
  }
  return out;
}

const job = workerData as Job;
const text = job.kind === "pdf" ? await pdf(job.bytes, job.maxChars) : docx(job.bytes, job.maxChars);
parentPort?.postMessage(text.slice(0, job.maxChars));
