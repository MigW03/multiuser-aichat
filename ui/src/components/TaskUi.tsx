import { currentTask, MAKE_LABELS, taskLine, type ChatMessage, type CheckCard, type ProjectTask, type TaskBrief, type TaskCard, type TaskMake, type TaskState } from "@mc/shared";
import { useState } from "react";
import { api } from "../api.ts";
import { notifyChanged } from "../data.tsx";
import { Button, Dialog, useToast } from "./kit.tsx";

// Tasks in a chat (approved board 4): the brief card with Start, the check card, and the line in the header that keeps the
// chat's task at hand. The task itself (project_tasks) says whether it waits, runs or is done; a card only shows its words.

const messageOf = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Try again.");

function Items({ items }: { items: TaskBrief["done"] }) {
  return (
    <ul className="task-items">
      {items.map((d, i) => (
        <li key={i}>
          <input type="checkbox" checked={!!d.ok} readOnly tabIndex={-1} aria-label={d.ok ? "Checked" : "Not checked"} />
          <span>
            {d.t}
            {d.note && <span className="muted">: {d.note}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Brief({ brief }: { brief: TaskBrief }) {
  return (
    <>
      <div className="task-lines">
        <div>
          <span className="strong">Makes</span> {brief.scope}
        </div>
        {brief.out && (
          <div>
            <span className="strong">Not in this task</span> {brief.out}
          </div>
        )}
      </div>
      <div>
        <div className="strong">This task is done when</div>
        <Items items={brief.done} />
      </div>
      {!!brief.rules?.length && (
        <div>
          <div className="strong">From Context</div>
          {brief.rules.map((r, i) => (
            <div key={i} className="muted">
              {r.t} <span className="small">({r.f})</span>
            </div>
          ))}
        </div>
      )}
      {!!brief.guesses?.length && (
        <div className="task-guess">
          <span className="strong">I am assuming</span>
          {brief.guesses.map((g, i) => (
            <div key={i}>{g}</div>
          ))}
        </div>
      )}
      {!!brief.notes?.length && (
        <div>
          <div className="strong">Only for this task</div>
          {brief.notes.map((n, i) => (
            <div key={i}>{n}</div>
          ))}
        </div>
      )}
    </>
  );
}

/** Start, with where to make it. `onStarted` tells the AI, as the person's message. */
function StartRow({ id, make, onStarted, onChange }: { id: string; make: TaskMake; onStarted?: (content: string) => Promise<unknown>; onChange?: () => void }) {
  const toast = useToast();
  const [where, setWhere] = useState(make);
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      await api.startTask(id, where);
      notifyChanged();
      await onStarted?.(where === "canvas" ? "Start the task. Make it in the canvas." : "Start the task. Make it in code.");
    } catch (e) {
      notifyChanged();
      toast.push(messageOf(e), "error");
    }
    setBusy(false);
  };
  return (
    <>
      <div className="ask-options task-make" role="group" aria-label="Make it in">
        <span className="strong">Make it in</span>
        {(["canvas", "code"] as const).map((m) => (
          <button key={m} type="button" className={`ask-option ${where === m ? "on" : ""}`} aria-pressed={where === m} disabled={busy} onClick={() => setWhere(m)}>
            {MAKE_LABELS[m]}
          </button>
        ))}
      </div>
      <div className="ask-actions">
        <Button size="sm" variant="primary" busy={busy} disabled={!onStarted} onClick={() => void start()}>
          Start task
        </Button>
        {onChange && (
          <Button size="sm" disabled={busy} onClick={onChange}>
            Change something
          </Button>
        )}
      </div>
    </>
  );
}

const ENDED: Partial<Record<TaskState, string>> = { active: "Started.", done: "Done." };

export function TaskBriefCard({ m, card, tasks, onAnswer, onDraft }: { m: ChatMessage; card: TaskCard; tasks: readonly ProjectTask[] | undefined; onAnswer?: (content: string) => Promise<unknown>; onDraft?: (m: ChatMessage, text: string) => void }) {
  const task = tasks?.find((t) => t.id === card.id);
  return (
    <section className="ask-card" aria-label={`Task: ${card.title}`}>
      <div className="task-title">
        <span className="ai-tag">Task</span> <span className="strong">{card.title}</span>
      </div>
      <Brief brief={card.brief} />
      {task?.state === "draft" ? (
        <StartRow id={card.id} make={card.make} {...(onAnswer ? { onStarted: onAnswer } : {})} {...(onDraft ? { onChange: () => onDraft(m, "Change this in the task: ") } : {})} />
      ) : (
        tasks && <div className="small muted">{(task && ENDED[task.state]) ?? "This task was replaced or ended."}</div>
      )}
    </section>
  );
}

export function TaskCheckCard({ card }: { card: CheckCard }) {
  return (
    <section className="ask-card checked" aria-label={`Checked against the task: ${card.title}`}>
      <div className="strong">Checked against this task</div>
      <Items items={card.items} />
      {card.rules && <div className="small muted">Project rules: {card.rules}</div>}
    </section>
  );
}

/** The chat's task, in the header: a line that opens the whole brief. */
export function TaskChip({ tasks, onSend }: { tasks: readonly ProjectTask[]; onSend: (content: string) => Promise<unknown> }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const task = currentTask(tasks);
  if (!task) return null;
  const end = async () => {
    setBusy(true);
    try {
      await api.closeTask(task.id);
      setOpen(false);
    } catch (e) {
      toast.push(messageOf(e), "error");
    }
    notifyChanged();
    setBusy(false);
  };
  return (
    <>
      <button type="button" className="link-btn small muted task-chip truncate" onClick={() => setOpen(true)} title={task.title}>
        {taskLine(task)}
      </button>
      {open && (
        <Dialog title={task.title} onClose={() => setOpen(false)}>
          <div className="task-dialog">
            <Brief brief={task.brief} />
            {task.state === "draft" && (
              <StartRow
                key={task.id}
                id={task.id}
                make={task.make_in}
                onStarted={async (content) => {
                  setOpen(false);
                  await onSend(content);
                }}
              />
            )}
            {(task.state === "draft" || task.state === "active") && (
              <div>
                <Button size="sm" variant="ghost" busy={busy} onClick={() => void end()}>
                  End this task
                </Button>
              </div>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}
