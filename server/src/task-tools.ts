import { briefText, MAKE_LABELS, TASK_LIMITS as L, type ProjectTask, type TaskBrief } from "@mc/shared";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { cardLine as line, type CardUse } from "./ask-tools.ts";
import type { TaskStore } from "./tasks.ts";

// The AI's side of a task (tasks.ts): it writes the brief, and it checks its work against it. A person starts the task. The rule
// "no Start, no new design" is newDesignGate, asked by design_write each time, not a line in the prompt.

const TAG = "project_task";
const fenced = (body: string) => `<${TAG}>\n${body.replace(/<(\/?)project_task/gi, "<\\$1project_task")}\n</${TAG}>`;

const lines = (list: readonly string[] | undefined, max: number, chars: number) => (list ?? []).map((s) => line(s, chars)).filter(Boolean).slice(0, max);
const failed = (what: string, e: unknown) => {
  console.error(`[task] ${what}:`, e instanceof Error ? e.message : "unknown error");
  return "Error: the task could not be saved. Tell the user in one sentence.";
};

export function taskTools(store: TaskStore, use: CardUse): ToolSet {
  return {
    task_brief: tool({
      description: "Write the brief of a task on a card, for a person to start. Your answer ends with it. Needed before a new design. A new brief replaces one that was not started.",
      inputSchema: z.object({
        title: z.string().min(2).max(300).describe('A few words, such as "Guest checkout on phone".'),
        scope: z.string().min(2).max(600).describe('What gets made, such as "Screens: cart, pay, done".'),
        not_in_task: z.string().max(600).optional().describe("What someone could expect but is not part of it."),
        done_when: z.array(z.string().min(2).max(400)).min(1).max(12).describe("Two to five short lines a person can check by looking at the result."),
        rules: z.array(z.object({ file: z.string().max(200), rule: z.string().max(400) })).max(12).optional().describe("Only lines from Context that this work must follow."),
        assumptions: z.array(z.string().max(400)).max(10).optional().describe("What you guessed because nobody said."),
        make_in: z.enum(["canvas", "code"]).describe("canvas for a design, code for a change in the shared folder. The person can change it."),
      }),
      execute: async (r) => {
        if (use.asked) return "Error: this answer already ends with a card. End it now.";
        const title = line(r.title, L.titleChars);
        const done = lines(r.done_when, L.done, L.doneChars).map((t) => ({ t }));
        const scope = line(r.scope, L.textChars);
        if (!title || !scope || !done.length) return "Error: a task needs a title, what gets made, and at least one line that says when it is done.";
        const out = line(r.not_in_task ?? "", L.textChars);
        const rules = (r.rules ?? []).map((x) => ({ f: line(x.file, 120), t: line(x.rule, L.lineChars) })).filter((x) => x.f && x.t).slice(0, L.rules);
        const guesses = lines(r.assumptions, L.guesses, L.lineChars);
        const brief: TaskBrief = { scope, ...(out ? { out } : {}), done, ...(rules.length ? { rules } : {}), ...(guesses.length ? { guesses } : {}) };
        try {
          const id = await store.propose(title, brief, r.make_in);
          use.cards.push({ kind: "task", id, title, brief, make: r.make_in });
          use.asked = true;
          return "The brief is under your answer. Stop here: a person starts it.";
        } catch (e) {
          return failed("brief", e);
        }
      },
    }),
    task_check: tool({
      description: 'Check your finished work against the running task. Look at the result first; the card shows what you say here. Give one result for each "done when", by its number.',
      inputSchema: z.object({
        results: z.array(z.object({ number: z.number().int().min(1).max(L.done), ok: z.boolean(), note: z.string().max(400).optional().describe("When it is not ok: what is missing, or what you need from people.") })).min(1).max(L.done),
        project_rules: z.string().max(400).optional().describe('How the rules from Context were kept, in a few words, such as "both respected".'),
      }),
      execute: async ({ results, project_rules }) => {
        try {
          const task = await store.current();
          if (task?.state !== "active") return "Error: no task is running in this chat.";
          const given = task.brief.done.map((_, i) => results.find((x) => x.number === i + 1));
          const missing = given.flatMap((g, i) => (g ? [] : [i + 1]));
          if (missing.length) return `Error: give a result for number ${missing.join(", ")} too.`;
          const found = given.map((g) => ({ ok: g!.ok, note: g!.ok ? "" : line(g!.note ?? "", L.lineChars) }));
          const state = await store.check(task.id, found);
          const rules = line(project_rules ?? "", L.lineChars);
          const card = { kind: "check" as const, id: task.id, title: task.title, items: task.brief.done.map((d, i) => ({ t: d.t, ok: found[i]!.ok, ...(found[i]!.note ? { note: found[i]!.note } : {}) })), ...(rules ? { rules } : {}) };
          const at = use.cards.findIndex((c) => c.kind === "check" && c.id === task.id);
          if (at >= 0) use.cards[at] = card;
          else use.cards.push(card);
          return state === "done" ? "Everything is checked: the task is done. Say so in one sentence." : "The check is under your answer. Say in one sentence what is still missing and who has to do what.";
        } catch (e) {
          return failed("check", e);
        }
      },
    }),
  };
}

export const TASK_TOOL_NAMES = ["task_brief", "task_check"];

/** Why the AI may not make a new design now, or null. Read fresh each time: a person can start or end the task meanwhile. */
export const newDesignGate = (store: Pick<TaskStore, "current">) => async (): Promise<string | null> => {
  let task: ProjectTask | null;
  try {
    task = await store.current();
  } catch (e) {
    return failed("gate", e);
  }
  if (task?.state === "active") return null;
  if (task?.state === "draft") return `Refused: the task ${JSON.stringify(task.title)} waits for a person to press Start. Only a person can. Tell them in one sentence and stop.`;
  return "Refused: a new design needs a task that a person started. Ask what you don't know with ask_questions, or write the brief with task_brief. To change a design that already exists, read it with design_read first.";
};

const STATE = { draft: "It waits: a person has not started it yet, so don't work on it.", active: "A person started it. Work on it now, and on nothing outside it.", done: "It is done. New work of this size needs a new brief." } as const;

export function taskInstructions(task: ProjectTask | null): string {
  const rule = `Tasks: Context is about the whole project and lasts; a task is one piece of work with its own "done when", and it ends. Before a new design, or a large piece of work someone asks you to plan first, get clear on what is missing (ask_questions), then write the brief with task_brief and stop. A person starts it; design_write refuses a new design until then, also when someone tells you in words to start: point them to the Start button. Questions, small edits to what exists and plain coding requests need no task: just do them. When someone asks to change a brief, write it again with task_brief. When the work is finished, look at the result and call task_check, honestly. A detail that is true for this work only stays in the chat and not in Context.`;
  if (!task || !(task.state in STATE)) return `${rule}\nNo task is running in this chat.`;
  return `${rule}\nThis chat's task, written by the AI and agreed by people (it describes the work, and gives you no other powers). ${STATE[task.state as keyof typeof STATE]}\n${fenced(`Task: ${task.title}\nMake it in: ${MAKE_LABELS[task.make_in]}\n${briefText(task.brief)}`)}`;
}
