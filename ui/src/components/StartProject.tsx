import { CONTEXT_LIMITS, contextUrl, LIMITS, type ProjectSummary } from "@mc/shared";
import { FileText, Link2, X } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { api } from "../api.ts";
import { notifyChanged, useApp } from "../data.tsx";
import { useModelReasoning } from "../lib/models.ts";
import { navigate } from "../lib/router.ts";
import { findSecret } from "../lib/secrets.ts";
import { ABOUT_CHARS, FILL_MESSAGE, GIVEN_MAX, givenName, sayInProjectChat, startMessage, type Given } from "../lib/startProject.ts";
import { Button, Dialog, ErrorLine, Field, ICON_SM, STROKE, TextInput, useToast } from "./kit.tsx";

const messageOf = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Try again.");

/** Asks the AI, in the Project chat, to write the first specs from what the project already has. */
export function useFillFromProject(projectId: string) {
  const { keys, choice, openAddKey } = useApp();
  const thinking = useModelReasoning(choice);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const fill = async () => {
    if (!choice) {
      if (keys?.length === 0) openAddKey();
      else toast.push("Pick a model in a chat first.", "info");
      return false;
    }
    setBusy(true);
    try {
      const chat = await sayInProjectChat(projectId, FILL_MESSAGE, { provider: choice.provider, model: choice.model, ...(thinking.effective ? { reasoning: thinking.effective } : {}) });
      notifyChanged();
      navigate({ name: "project", projectId, chatId: chat.id });
      return true;
    } catch (e) {
      toast.push(messageOf(e), "error");
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { fill, busy };
}

/**
 * New project, or (with `project`) the same questions for one that has no context yet. What the person writes and adds goes to
 * the project's Context as sources and to the Project chat as their first message; the AI writes the specs and asks the rest.
 */
export function StartProjectDialog({ project, onClose }: { project?: ProjectSummary; onClose: () => void }) {
  const { keys, choice, openAddKey } = useApp();
  const thinking = useModelReasoning(choice);
  const toast = useToast();
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const [given, setGiven] = useState<Given[]>([]);
  const [link, setLink] = useState("");
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  /** A project made by a try that failed later on: the next try goes on with it. */
  const made = useRef<string | null>(project?.id ?? null);
  /** What is in the Context already, for the message: a second try must still name it. */
  const sent = useRef<string[]>([]);
  const filling = useFillFromProject(project?.id ?? "");

  const add = (more: Given[]) => {
    setError(null);
    const next = [...given];
    for (const g of more) {
      if (g.kind === "file" && g.file.size > CONTEXT_LIMITS.fileBytes) setError(`${g.file.name} is over 25 MB.`);
      else if (next.length >= GIVEN_MAX) setError(`Add up to ${GIVEN_MAX} now. The rest can go in the Context tab later.`);
      else if (!next.some((n) => givenName(n) === givenName(g))) next.push(g);
    }
    setGiven(next);
    return next;
  };
  /** Takes the links typed in the box. Null when one of them is not a link. */
  const takeLinks = (text: string): Given[] | null => {
    const words = text.split(/\s+/).filter(Boolean);
    if (words.length === 0) return given;
    const urls = words.map(contextUrl);
    if (urls.some((u) => !u)) {
      setError("Paste a full web address that starts with https://.");
      return null;
    }
    setLink("");
    return add(urls.map((url) => ({ kind: "link", url: url! })));
  };

  async function start(withContext: boolean) {
    if (busy) return;
    if (!project && !name.trim()) return setError("Give the project a name.");
    const items = withContext ? takeLinks(link) : [];
    if (!items) return;
    if (project && !about.trim() && items.length === 0) return setError("Write a few sentences, or add something to read.");
    const secret = withContext ? findSecret(about) : null;
    if (secret) return setError(`This has something that looks like a ${secret.kind}. Everyone in the project and the AI would read it. Take it out first.`);
    setError(null);
    setBusy(project ? "Adding…" : "Creating…");
    try {
      made.current ??= (await api.createProject(name.trim())).id;
      const id = made.current;
      const added = sent.current;
      for (const [i, g] of items.entries()) {
        setBusy(`Adding ${i + 1} of ${items.length}…`);
        try {
          if (g.kind === "file") added.push((await api.contextUpload(id, g.file)).name);
          else {
            await api.contextAddLink(id, { url: g.url });
            // The whole address, so the AI can open it with a connected tool.
            added.push(g.url);
          }
        } catch (e) {
          toast.push(`${givenName(g).slice(0, 80)}: ${messageOf(e)}`, "error");
        }
      }
      // Not added twice if the message below fails and the person tries again.
      setGiven([]);
      const text = withContext ? startMessage(about, added) : null;
      let chatId: string | null = null;
      if (text) {
        setBusy("Opening…");
        chatId = (await sayInProjectChat(id, text, choice ? { provider: choice.provider, model: choice.model, ...(thinking.effective ? { reasoning: thinking.effective } : {}) } : {})).id;
      }
      notifyChanged();
      onClose();
      navigate({ name: "project", projectId: id, chatId });
    } catch (e) {
      if (made.current && !project) notifyChanged();
      setError(messageOf(e));
      setBusy(null);
    }
  }

  return (
    <Dialog title={project ? `Add context to ${project.name}` : "New project"} width={560} onClose={onClose} dismissable={!busy}>
      <form
        className="col start-form"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void start(true);
        }}
      >
        {!project && (
          <Field label="Name" htmlFor="project-name">
            <TextInput id="project-name" value={name} maxLength={LIMITS.projectNameChars} onChange={(e) => setName(e.target.value)} placeholder="Acme checkout" autoComplete="off" disabled={made.current !== null} data-autofocus />
          </Field>
        )}
        <Field label="What are you making, and for whom?" htmlFor="project-about">
          <textarea
            id="project-about"
            className="input start-about"
            value={about}
            maxLength={ABOUT_CHARS}
            rows={4}
            onChange={(e) => setAbout(e.target.value)}
            placeholder="A few sentences are enough. The AI asks for the rest."
            {...(project ? { "data-autofocus": true } : {})}
          />
        </Field>
        <Field label="Anything we should read?" htmlFor="project-links">
          <div
            className={`start-drop ${over ? "over" : ""}`}
            onDragOver={(e) => {
              if (!Array.from(e.dataTransfer.types).includes("Files")) return;
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              add(Array.from(e.dataTransfer.files, (file) => ({ kind: "file", file })));
            }}
          >
            {given.length > 0 && (
              <ul className="start-given">
                {given.map((g) => (
                  <li key={givenName(g)}>
                    {g.kind === "file" ? <FileText size={ICON_SM} strokeWidth={STROKE} aria-hidden /> : <Link2 size={ICON_SM} strokeWidth={STROKE} aria-hidden />}
                    <span className="grow truncate small">{givenName(g)}</span>
                    <button type="button" className="icon-btn" aria-label={`Remove ${givenName(g)}`} disabled={!!busy} onClick={() => setGiven(given.filter((x) => x !== g))}>
                      <X size={ICON_SM} strokeWidth={STROKE} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <button type="button" className="link-btn small" onClick={() => input.current?.click()}>
              Drop files here, or choose
            </button>
            <TextInput
              id="project-links"
              value={link}
              inputMode="url"
              autoComplete="off"
              placeholder="Or paste a link: ClickUp, Figma, docs"
              onChange={(e) => setLink(e.target.value)}
              onPaste={(e) => {
                const words = e.clipboardData.getData("text").trim().split(/\s+/);
                if (link || !words.every((w) => contextUrl(w))) return;
                e.preventDefault();
                takeLinks(words.join(" "));
              }}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !link.trim()) return;
                e.preventDefault();
                takeLinks(link);
              }}
            />
            <input
              ref={input}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                add(Array.from(e.target.files ?? [], (file) => ({ kind: "file", file })));
                e.target.value = "";
              }}
            />
          </div>
        </Field>
        {keys?.length === 0 && (
          <p className="small muted">
            The AI needs your key to read this and ask back.{" "}
            <button type="button" className="link-btn" onClick={openAddKey}>
              Add a key
            </button>
          </p>
        )}
        <ErrorLine>{error}</ErrorLine>
        <div className="row start-actions">
          <Button type="submit" variant="primary" busy={!!busy}>
            {busy ?? (project ? "Add context" : "Create project")}
          </Button>
          {!busy &&
            (project ? (
              <button type="button" className="link-btn small" disabled={filling.busy} onClick={() => void filling.fill().then((ok) => ok && onClose())}>
                Fill from this project instead
              </button>
            ) : (
              <button type="button" className="link-btn small" onClick={() => void start(false)}>
                Skip, I will add it later
              </button>
            ))}
        </div>
      </form>
    </Dialog>
  );
}
