/**
 * Cards the AI puts under an answer for people to act on: questions before work, and a conflict between the project's Context
 * and something from outside. A card is a fenced block at the end of the answer's text, one line of JSON. Only the server writes
 * it (from a tool call); a block the model typed itself is taken out, so what a card says is what the server checked.
 */

export type Question = { q: string; options: string[]; many?: true };
export type QuestionCard = { kind: "questions"; title: string; questions: Question[] };
export type ConflictPick = "context" | "source" | "other";
/** `old`: the text as it stands in the spec, once. `now`: what it becomes if the source is right. */
export type ConflictCard = { kind: "conflict"; id: string; file: string; old: string; source: string; now: string; done?: { pick: ConflictPick; by: string; text?: string } };
export type AnswerCard = QuestionCard | ConflictCard;

export const CARD_LIMITS = { questions: 5, options: 5, questionChars: 200, optionChars: 80, titleChars: 100, sourceChars: 60, textChars: 600, conflicts: 3 } as const;

const FENCE = "```nido-card";
const BLOCK = /^```nido-card[^\S\n]*\n([\s\S]*?)(?:\n```[^\S\n]*(?=\n|$)|$(?![\s\S]))/gm;

const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;

function parse(line: string): AnswerCard | null {
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  if (v.kind === "questions") {
    const ok = isStr(v.title) && Array.isArray(v.questions) && v.questions.every((q: unknown) => isStr((q as Question)?.q) && Array.isArray((q as Question).options) && (q as Question).options.every(isStr));
    return ok ? (v as unknown as QuestionCard) : null;
  }
  if (v.kind === "conflict") return [v.id, v.file, v.old, v.source, v.now].every(isStr) ? (v as unknown as ConflictCard) : null;
  return null;
}

/** An answer's words, and the cards under them. */
export function splitCards(content: string): { text: string; cards: AnswerCard[] } {
  if (!content.includes(FENCE)) return { text: content, cards: [] };
  const cards: AnswerCard[] = [];
  const text = content.replace(BLOCK, (_all, line: string) => {
    const card = parse(line);
    if (card) cards.push(card);
    return "";
  });
  return { text: text.trimEnd(), cards };
}

/** The answer as it is saved: any block the model typed is dropped, and the real cards follow the words. */
export function withCards(text: string, cards: readonly AnswerCard[]): string {
  const words = splitCards(text).text;
  if (cards.length === 0) return words;
  const lead = words.trim() ? words : cards.some((c) => c.kind === "conflict") ? "Something does not match." : "A few questions first.";
  // JSON.stringify puts no line break in, so nothing inside a card can end its block.
  return [lead, ...cards.map((c) => `${FENCE}\n${JSON.stringify(c)}\n\`\`\``)].join("\n\n");
}

/** A card in plain words: for the AI's view of the chat, copying, and notes. */
export function cardText(card: AnswerCard): string {
  if (card.kind === "questions") return `${card.title}\n${card.questions.map((q, i) => `${i + 1}. ${q.q}${q.options.length ? ` (${q.options.join(" / ")})` : ""}`).join("\n")}`;
  const end = !card.done
    ? "Nobody has picked yet."
    : card.done.pick === "context"
      ? "Picked: Context is right. Nothing was changed."
      : `Picked: ${card.done.pick === "source" ? card.source : "something else"}. Context now says: ${card.done.pick === "source" ? card.now : (card.done.text ?? "")}`;
  return `These do not match. Which is right?\nContext, ${card.file}: ${card.old}\n${card.source}: ${card.now}\n${end}`;
}

/** An answer with its cards written out as plain words. */
export function plainCards(content: string): string {
  const { text, cards } = splitCards(content);
  return cards.length ? [text, ...cards.map(cardText)].join("\n\n") : text;
}

/** The start of an answer for a chat list: cut text can hold half a card, so everything from the first one on goes. */
export const withoutCards = (cut: string) => cut.split(FENCE)[0]!.trimEnd();

/** What goes in the chat when someone sends their answers. A question left open says so. */
export function answersMessage(card: QuestionCard, answers: readonly string[]): string {
  return card.questions.map((q, i) => `${q.q}\n${answers[i]?.trim() || "(no answer: use your best guess)"}`).join("\n\n");
}
export const BEST_GUESS = "Use your best guess, and write down each guess as an assumption.";

const MARK = /^\s*(?:[-*+]|\d+[.)])\s+/;
/** `next` in place of `old`, keeping a list mark the old text started with. */
export const keepMark = (old: string, next: string) => (MARK.test(old) && !MARK.test(next) ? `${MARK.exec(old)![0]}${next}` : next);
export const withoutMark = (s: string) => s.replace(MARK, "").trim();
