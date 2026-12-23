import { CARD_LIMITS as L, keepMark, withoutMark, type AnswerCard, type Question } from "@mc/shared";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { ContextError, type ProjectContext } from "./project-context.ts";

// The cards an answer can end with (shared/src/cards.ts). ask_questions ends the answer: the work waits for people. A conflict
// does not: the AI goes on with what doesn't depend on it, and the pick itself changes Context (routes/chats.ts), not the AI.

export type CardUse = { cards: AnswerCard[]; asked: boolean };

// eslint-disable-next-line no-control-regex
export const cardLine = (s: string, max: number) => s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff\s]+/g, " ").trim().slice(0, max);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Options that only say "something else": the card always has its own field for that. */
const OTHER = /^(other|others|something else|outro|outra|outros|otro|otra)\b.{0,12}$/i;

export function cleanQuestions(raw: readonly { question: string; options?: readonly string[] | undefined; many?: boolean | undefined }[]): Question[] {
  return raw
    .map((r) => {
      const options = [...new Set((r.options ?? []).map((o) => cardLine(o, L.optionChars)).filter((o) => o && !OTHER.test(o)))].slice(0, L.options);
      return { q: cardLine(r.question, L.questionChars), options: options.length > 1 ? options : [], ...(r.many && options.length > 1 ? { many: true as const } : {}) };
    })
    .filter((q) => q.q)
    .slice(0, L.questions);
}

export function askTools(context: ProjectContext, who: { userId: string; projectId: string }, use: CardUse): ToolSet {
  return {
    ask_questions: tool({
      description: "Ask the people here what you need to know before you start, on a card they can answer with a tap. Your answer ends with it.",
      inputSchema: z.object({
        title: z.string().min(3).max(300).describe('One line, such as "3 questions before I design this".'),
        questions: z
          .array(
            z.object({
              question: z.string().min(3).max(500),
              options: z.array(z.string().min(1).max(200)).max(8).optional().describe("Two to four short answers, the one you recommend first. Leave out when only free text makes sense. The card adds its own field for another answer."),
              many: z.boolean().optional().describe("True when several options can be right at once."),
            }),
          )
          .min(1)
          .max(8)
          .describe("Only what changes the work, the most important first. Three is usually enough."),
      }),
      execute: async ({ title, questions }) => {
        if (use.asked) return "Error: this answer already asked. End it now.";
        const clean = cleanQuestions(questions);
        if (!clean.length) return "Error: write at least one question.";
        use.cards.push({ kind: "questions", title: cardLine(title, L.titleChars) || "A few questions first", questions: clean });
        use.asked = true;
        return "The card is under your answer. Stop here and wait for the answers.";
      },
    }),
    context_conflict: tool({
      description: "Something from a tool, a link or a file does not match what a spec in Context says. Shows both on a card; a person picks, and the app updates Context.",
      inputSchema: z.object({
        file: z.string().min(1).max(200).describe("The spec's name."),
        old: z.string().min(3).max(L.textChars).describe("The line in the spec, exactly as it stands there."),
        source: z.string().min(2).max(200).describe('Where the other version is, such as "ClickUp CHK-41".'),
        now: z.string().min(3).max(L.textChars).describe("What that line would say if the source is right. One plain sentence."),
      }),
      execute: async ({ file, old, source, now }) => {
        try {
          if (use.cards.filter((c) => c.kind === "conflict").length >= L.conflicts) return `Error: this answer already has ${L.conflicts} conflict cards. Name the rest in words.`;
          const f = (await context.list(who.userId, who.projectId)).find((x) => x.kind === "spec" && same(x.name, file));
          if (!f) return "Error: there is no spec with that name.";
          const { body } = await context.read(who.userId, who.projectId, f.id);
          const words = old.trim();
          const at = body.indexOf(words);
          if (at < 0) return "Error: that text is not in the file. Read it with context_read and copy the line exactly.";
          if (body.indexOf(words, at + 1) >= 0) return "Error: that text is there more than once. Give the whole line.";
          const next = keepMark(words, cardLine(now, L.textChars));
          if (same(withoutMark(words), withoutMark(next))) return "Error: both say the same.";
          if (use.cards.some((c) => c.kind === "conflict" && c.id === f.id && c.old === words)) return "That one is already on a card.";
          use.cards.push({ kind: "conflict", id: f.id, file: f.name, old: words, source: cardLine(source, L.sourceChars), now: next });
          return "The card is under your answer. Go on with what does not depend on it. Do not start a design that does.";
        } catch (e) {
          if (e instanceof ContextError) return `Error: ${e.message}`;
          console.error("[context] conflict:", e instanceof Error ? e.name : "unknown error");
          return "Error: Context could not be reached. Tell the person both versions in words.";
        }
      },
    }),
  };
}

export const ASK_TOOL_NAMES = ["ask_questions", "context_conflict"];

export const askInstructions = `Questions: when you need to know something before you can do good work, use ask_questions instead of writing the questions out, and do it before the work, not after. Don't ask what Context, the chat or a tool can tell you, and don't ask for permission. When the answers come, save the lasting ones about the project to Context, and keep what is only about this task in the chat. When someone says to use your best guess, do the work and list each guess as an assumption.
Conflicts: when a tool, a link or a file says something else than Context, call context_conflict for it and don't settle it yourself. When a person has picked on such a card, the app has already updated Context: don't change it again, just go on.`;
