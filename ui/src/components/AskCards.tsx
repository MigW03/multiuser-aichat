import { answersMessage, BEST_GUESS, CARD_LIMITS, withoutMark, type AnswerCard, type ChatMessage, type ConflictCard, type ConflictPick, type ProjectTask, type QuestionCard } from "@mc/shared";
import { useState, type FormEvent } from "react";
import { api } from "../api.ts";
import { notifyChanged, useApp } from "../data.tsx";
import { Button, TextInput, useToast } from "./kit.tsx";
import { TaskBriefCard, TaskCheckCard } from "./TaskUi.tsx";

// The cards under an answer (approved board 3): questions before work, and a conflict between Context and something else.
// Anyone in the chat can answer. What they pick is sent as their own message, so everyone sees it and the AI goes on from it.

type Send = (content: string) => Promise<boolean>;

export function AnswerCards({ m, cards, messages, names, tasks, onAnswer, onDraft }: { m: ChatMessage; cards: AnswerCard[]; tasks: readonly ProjectTask[] | undefined; messages: readonly ChatMessage[]; names: Map<string, string>; onAnswer?: Send; onDraft?: (m: ChatMessage, text: string) => void }) {
  // A reply to this answer sent from the card (or typed as a reply to it) closes its questions.
  const reply = messages.find((x) => x.role === "user" && x.reply_to === m.id && !x.mentions.length);
  const who = (id: string | null) => names.get(id ?? "") ?? "Someone";
  return (
    <>
      {cards.map((card, i) =>
        card.kind === "questions" ? (
          <Questions key={i} card={card} answeredBy={reply ? who(reply.author_id) : null} {...(onAnswer ? { onAnswer } : {})} />
        ) : card.kind === "task" ? (
          <TaskBriefCard key={i} m={m} card={card} tasks={tasks} {...(onAnswer ? { onAnswer } : {})} {...(onDraft ? { onDraft } : {})} />
        ) : card.kind === "check" ? (
          <TaskCheckCard key={i} card={card} />
        ) : (
          <Conflict key={i} m={m} index={i} card={card} who={who} {...(onAnswer ? { onAnswer } : {})} />
        ),
      )}
    </>
  );
}

function Questions({ card, answeredBy, onAnswer }: { card: QuestionCard; answeredBy: string | null; onAnswer?: Send }) {
  const [picked, setPicked] = useState<string[][]>(() => card.questions.map(() => []));
  const [typed, setTyped] = useState<string[]>(() => card.questions.map(() => ""));
  const [other, setOther] = useState<boolean[]>(() => card.questions.map(() => false));
  const [busy, setBusy] = useState(false);
  const put = <T,>(list: T[], i: number, v: T) => list.map((x, j) => (j === i ? v : x));

  if (answeredBy) {
    return (
      <section className="ask-card done" aria-label={card.title}>
        <div className="strong">{card.title}</div>
        <div className="small muted">Answered by {answeredBy}</div>
      </section>
    );
  }

  const answers = card.questions.map((q, i) => [...picked[i]!, ...(!q.options.length || other[i] ? [typed[i]!.trim()] : [])].filter(Boolean).join(", "));
  const send = async (content: string) => {
    if (!onAnswer) return;
    setBusy(true);
    await onAnswer(content);
    setBusy(false);
  };
  const choose = (i: number, option: string) => {
    const on = picked[i]!.includes(option);
    const many = card.questions[i]!.many === true;
    setPicked(put(picked, i, on ? picked[i]!.filter((o) => o !== option) : many ? [...picked[i]!, option] : [option]));
    if (!many) setOther(put(other, i, false));
  };

  return (
    <form
      className="ask-card"
      aria-label={card.title}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (answers.some(Boolean)) void send(answersMessage(card, answers));
      }}
    >
      <div>
        <div className="strong">{card.title}</div>
        <div className="small muted">Anyone in the project can answer.</div>
      </div>
      {card.questions.map((q, i) => (
        <fieldset key={i} className="ask-question" disabled={busy}>
          <legend>
            {card.questions.length > 1 ? `${i + 1}. ` : ""}
            {q.q}
            {q.many && <span className="muted"> Pick any.</span>}
          </legend>
          {q.options.length > 0 && (
            <div className="ask-options">
              {q.options.map((o) => (
                <button key={o} type="button" className={`ask-option ${picked[i]!.includes(o) ? "on" : ""}`} aria-pressed={picked[i]!.includes(o)} onClick={() => choose(i, o)}>
                  {o}
                </button>
              ))}
              <button
                type="button"
                className={`ask-option ${other[i] ? "on" : ""}`}
                aria-pressed={other[i]}
                onClick={() => {
                  setOther(put(other, i, !other[i]));
                  if (!other[i] && !q.many) setPicked(put(picked, i, []));
                }}
              >
                Other…
              </button>
            </div>
          )}
          {(!q.options.length || other[i]) && <TextInput value={typed[i]} maxLength={CARD_LIMITS.textChars} aria-label={q.q} placeholder="Type an answer" onChange={(e) => setTyped(put(typed, i, e.target.value))} {...(q.options.length ? { autoFocus: true } : {})} />}
        </fieldset>
      ))}
      <div className="ask-actions">
        <Button type="submit" size="sm" variant="primary" busy={busy} disabled={!onAnswer || !answers.some(Boolean)}>
          Send answers
        </Button>
        <Button size="sm" disabled={busy || !onAnswer} onClick={() => void send(BEST_GUESS)}>
          Use your best guess
        </Button>
      </div>
    </form>
  );
}

function Conflict({ m, index, card, who, onAnswer }: { m: ChatMessage; index: number; card: ConflictCard; who: (id: string | null) => string; onAnswer?: Send }) {
  const { context } = useApp();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const old = withoutMark(card.old);
  const now = withoutMark(card.now);
  const file = (
    <button type="button" className="link-btn context-link" onClick={() => context.open(card.id)}>
      {card.file}
    </button>
  );

  const pick = async (choice: ConflictPick) => {
    setBusy(true);
    try {
      await api.pickConflict(m.id, { card: index, pick: choice, ...(choice === "other" ? { text: text.trim() } : {}) });
      notifyChanged();
      await onAnswer?.(choice === "context" ? `Keep Context: ${old}` : choice === "source" ? `Use ${card.source}: ${now}` : `Neither. This is right: ${text.trim()}`);
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "That could not be saved.", "error");
    }
    setBusy(false);
  };

  if (card.done) {
    const { pick: choice, by, text: words } = card.done;
    return (
      <section className="ask-card done" aria-label="These did not match">
        <div className="strong">{choice === "context" ? old : withoutMark(choice === "source" ? now : (words ?? ""))}</div>
        <div className="small muted">
          {who(by)} picked {choice === "context" ? "Context" : choice === "source" ? card.source : "something else"}. {choice === "context" ? <>Nothing changed in {file}.</> : <>Changed in Context, {file}.</>}
        </div>
      </section>
    );
  }
  return (
    <section className="ask-card conflict" aria-label="These do not match. Which is right?">
      <div className="strong">These do not match. Which is right?</div>
      <div className="ask-side">
        <div className="small muted">Context, {file}</div>
        {old}
      </div>
      <div className="ask-side">
        <div className="small muted">{card.source}</div>
        {now}
      </div>
      {typing ? (
        <form
          className="ask-other"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) void pick("other");
          }}
        >
          <TextInput value={text} maxLength={CARD_LIMITS.textChars} aria-label="What is right" placeholder="What is right? This goes in Context" onChange={(e) => setText(e.target.value)} autoFocus />
          <Button type="submit" size="sm" variant="primary" busy={busy} disabled={!text.trim()}>
            Save
          </Button>
          <Button size="sm" disabled={busy} onClick={() => setTyping(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <div className="ask-actions">
          <Button size="sm" disabled={busy} onClick={() => void pick("context")}>
            Keep Context
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void pick("source")}>
            Use {card.source}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => setTyping(true)}>
            Something else…
          </Button>
        </div>
      )}
    </section>
  );
}
