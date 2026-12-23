import { CONTEXT_LIMITS, contextUrl, merge3, mergedText, movedCursor, PROJECT_SPEC, PROJECT_SPEC_TEMPLATE, specName, type ContextContent, type ContextFile, type ContextSave, type ContextVersion, type Merge, type Pick, type ProjectSummary } from "@mc/shared";
import { ChevronLeft, Download, ExternalLink, FileText, FileUp, Image as ImageIcon, Link2, MoreHorizontal, Pencil, Plus, Trash2, Upload, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api, ApiRequestError } from "../api.ts";
import { fetchProjectMembers, notifyChanged, useApp, useLive } from "../data.tsx";
import { groupContext, sourceLine, specDraft, type SpecDraft } from "../lib/contextFiles.ts";
import { findSecret } from "../lib/secrets.ts";
import { sendInOpenChat } from "../lib/designBus.ts";
import { listTime } from "../lib/time.ts";
import { supabase } from "../supabase.ts";
import { ConfirmDialog, RenameDialog } from "./Dialogs.tsx";
import { Button, Dialog, ErrorLine, Field, ICON, ICON_SM, IconButton, Menu, Spinner, STROKE, TextInput, useToast } from "./kit.tsx";
import { Markdown } from "./Markdown.tsx";

// A project's context, as the approved boards draw it (knowledge-base-design 1 and 2): a tab in the right column with the spec
// files (Markdown that people and the AI write) and the sources (uploads and links). A click opens a file in the main
// section, in place of the chat. Everyone in the project can add, edit, rename and delete. The list is live.

const messageOf = (e: unknown, fallback = "Something went wrong. Try again.") => (e instanceof Error && e.message ? e.message : fallback);
const COLUMNS = "id, project_id, kind, name, summary, version, url, bytes, readable, created_by, updated_by, by_ai, created_at, updated_at";

export function useContextFiles(projectId: string) {
  return useLive<ContextFile[]>(async () => {
    const { data, error } = await supabase.from("project_context_files").select(COLUMNS).eq("project_id", projectId).is("deleted_at", null).order("updated_at", { ascending: false }).limit(CONTEXT_LIMITS.perProject);
    if (error) throw new Error("Could not load the context.");
    return (data ?? []) as unknown as ContextFile[];
  }, [projectId]);
}

function useNames(projectId: string) {
  const people = useLive(() => fetchProjectMembers(projectId), [projectId]);
  return useCallback((id: string | null) => people.data?.find((p) => p.id === id)?.display_name ?? "Someone", [people.data]);
}

const iconOf = (f: ContextFile) => (f.kind === "link" ? Link2 : /\.(png|jpe?g|gif|webp)$/i.test(f.name) ? ImageIcon : FileText);

// ------------------------------------------------------------------ adding

type Adding = "spec" | "link" | null;

/** Everything that adds to a project's context: the file picker, dropped files, and the two small dialogs. */
export function useContextAdd(project: ProjectSummary) {
  const { context } = useApp();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState<Adding>(null);
  const [uploading, setUploading] = useState(0);

  const upload = async (files: File[]) => {
    if (files.length === 0) return;
    setUploading((n) => n + files.length);
    // One after the other: a big batch should not hold every connection.
    for (const f of files) {
      try {
        if (f.size > CONTEXT_LIMITS.fileBytes) throw new Error("over 25 MB");
        await api.contextUpload(project.id, f);
        notifyChanged();
      } catch (e) {
        toast.push(`${f.name}: ${messageOf(e)}`, "error");
      }
      setUploading((n) => n - 1);
    }
  };

  const startProject = async () => {
    try {
      const r = await api.contextAddSpec(project.id, { name: PROJECT_SPEC, body: PROJECT_SPEC_TEMPLATE });
      specDraft.set(r.id, { text: PROJECT_SPEC_TEMPLATE, base: 1, baseText: PROJECT_SPEC_TEMPLATE });
      notifyChanged();
      context.open(r.id);
    } catch (e) {
      toast.push(messageOf(e), "error");
    }
  };

  return {
    uploading,
    upload,
    startProject,
    pick: () => input.current?.click(),
    newSpec: () => setAdding("spec"),
    newLink: () => setAdding("link"),
    ui: (
      <>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void upload(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        {adding === "spec" && <NewSpecDialog projectId={project.id} onClose={() => setAdding(null)} />}
        {adding === "link" && <NewLinkDialog projectId={project.id} onClose={() => setAdding(null)} />}
      </>
    ),
  };
}

export function ContextAddMenu({ add }: { add: ReturnType<typeof useContextAdd> }) {
  return (
    <Menu
      label="Add to Context"
      align="end"
      items={[
        { label: "New .md file", icon: <FileText size={ICON_SM} strokeWidth={STROKE} />, onSelect: add.newSpec },
        { label: "Upload files", icon: <FileUp size={ICON_SM} strokeWidth={STROKE} />, onSelect: add.pick },
        { label: "Paste a link", icon: <Link2 size={ICON_SM} strokeWidth={STROKE} />, onSelect: add.newLink },
      ]}
      trigger={({ toggle, open }) => (
        <IconButton label="Add to Context" className="sm" onClick={toggle} aria-haspopup="menu" aria-expanded={open}>
          <Plus size={ICON_SM} strokeWidth={STROKE} />
        </IconButton>
      )}
    />
  );
}

function NewSpecDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const { context } = useApp();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = specName(name);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file) return setError("Enter a name.");
    setBusy(true);
    setError(null);
    try {
      const r = await api.contextAddSpec(projectId, { name, body: "" });
      // It opens ready to type in.
      specDraft.set(r.id, { text: "", base: 1, baseText: "" });
      notifyChanged();
      onClose();
      context.open(r.id);
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <Dialog title="New .md file" onClose={onClose}>
      <form className="col" style={{ gap: 16 }} onSubmit={submit}>
        <Field label="Name" htmlFor="context-name" hint={file ? `Saved as ${file}. Everyone in the project can edit it.` : "Everyone in the project can edit it."}>
          <TextInput id="context-name" value={name} maxLength={CONTEXT_LIMITS.nameChars} placeholder="Payment rules" onChange={(e) => setName(e.target.value)} data-autofocus />
        </Field>
        <ErrorLine>{error}</ErrorLine>
        <div className="dialog-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={busy}>
            Create
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function NewLinkDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!contextUrl(url)) return setError("Paste a full web address that starts with https://.");
    setBusy(true);
    setError(null);
    try {
      await api.contextAddLink(projectId, { url, ...(name.trim() ? { name: name.trim() } : {}) });
      notifyChanged();
      onClose();
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <Dialog title="Paste a link" onClose={onClose}>
      <form className="col" style={{ gap: 16 }} onSubmit={submit}>
        <Field label="Address" htmlFor="context-url">
          <TextInput id="context-url" value={url} maxLength={CONTEXT_LIMITS.urlChars} placeholder="https://" inputMode="url" onChange={(e) => setUrl(e.target.value)} data-autofocus />
        </Field>
        <Field label="Name (optional)" htmlFor="context-link-name">
          <TextInput id="context-link-name" value={name} maxLength={CONTEXT_LIMITS.sourceNameChars} placeholder="Checkout card in ClickUp" onChange={(e) => setName(e.target.value)} />
        </Field>
        <ErrorLine>{error}</ErrorLine>
        <div className="dialog-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={busy}>
            Add
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ the tab

export function ContextBody({ project, add }: { project: ProjectSummary; add: ReturnType<typeof useContextAdd> }) {
  const files = useContextFiles(project.id);
  const { specs, sources } = useMemo(() => groupContext(files.data ?? []), [files.data]);

  if (files.data === undefined) return <div className="folder-loading">{files.error ? <span className="small muted">{files.error}</span> : <Spinner />}</div>;
  if (files.data.length === 0 && add.uploading === 0) {
    return (
      <div className="side-card-body folder-empty-body">
        <FileText size={22} strokeWidth={1.75} aria-hidden />
        <div className="strong">Nothing in Context yet</div>
        <p className="small muted">Write down what this project is about, or drop files here. Everyone in {project.name} can read and edit it.</p>
        <Button size="sm" variant="primary" onClick={() => void add.startProject()}>
          Write {PROJECT_SPEC}
        </Button>
        <Button size="sm" onClick={add.pick}>
          Add files
        </Button>
      </div>
    );
  }
  return (
    <div className="side-card-body context-body">
      <h3 className="context-group small muted">Specs</h3>
      {specs.map((f) => (
        <ContextRow key={f.id} project={project} file={f} line={f.summary || "Empty"} />
      ))}
      {!specs.some((f) => f.name === PROJECT_SPEC) && (
        <button type="button" className="link-btn context-start small" onClick={() => void add.startProject()}>
          Write {PROJECT_SPEC}
        </button>
      )}
      <h3 className="context-group small muted">Sources</h3>
      {sources.map((f) => (
        <ContextRow key={f.id} project={project} file={f} line={sourceLine(f)} />
      ))}
      {add.uploading > 0 && (
        <div className="row small muted context-uploading" role="status">
          <Spinner /> Adding {add.uploading === 1 ? "1 file" : `${add.uploading} files`}…
        </div>
      )}
      <button type="button" className="context-drop small muted" onClick={add.pick}>
        Drop files here, or choose
      </button>
    </div>
  );
}

function ContextRow({ project, file, line }: { project: ProjectSummary; file: ContextFile; line: string }) {
  const { context } = useApp();
  const Icon = iconOf(file);
  return (
    <div className={`context-row ${context.id === file.id ? "on" : ""}`}>
      <button type="button" className="context-open" aria-current={context.id === file.id ? "true" : undefined} onClick={() => context.open(file.id)}>
        <Icon size={ICON_SM} strokeWidth={STROKE} aria-hidden />
        <span className="note-text">
          <span className="note-title truncate">{file.name}</span>
          <span className="small muted truncate">{line}</span>
        </span>
      </button>
      <span className="note-menu">
        <ContextFileMenu project={project} file={file} small />
      </span>
    </div>
  );
}

function ContextFileMenu({ project, file, small }: { project: ProjectSummary; file: ContextFile; small?: boolean }) {
  const { context } = useApp();
  const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
  return (
    <>
      <Menu
        label="File options"
        align="end"
        portal
        items={[
          { label: "Rename", icon: <Pencil size={ICON_SM} strokeWidth={STROKE} />, onSelect: () => setDialog("rename") },
          { label: "Delete", danger: true, icon: <Trash2 size={ICON_SM} strokeWidth={STROKE} />, onSelect: () => setDialog("delete") },
        ]}
        trigger={({ toggle, open }) => (
          <IconButton label="File options" className={small ? `sm note-more ${open ? "open" : ""}` : ""} onClick={toggle} aria-haspopup="menu" aria-expanded={open}>
            <MoreHorizontal size={small ? ICON_SM : ICON} strokeWidth={STROKE} />
          </IconButton>
        )}
      />
      {dialog === "rename" && (
        <RenameDialog
          title="Rename file"
          label="Name"
          initial={file.name}
          max={file.kind === "spec" ? CONTEXT_LIMITS.nameChars : CONTEXT_LIMITS.sourceNameChars}
          onClose={() => setDialog(null)}
          onSave={async (name) => {
            await api.contextRename(project.id, file.id, name);
            notifyChanged();
          }}
        />
      )}
      {dialog === "delete" && (
        <ConfirmDialog
          title="Delete this file?"
          confirmLabel="Delete file"
          danger
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await api.contextDelete(project.id, file.id);
            specDraft.drop(file.id);
            if (context.id === file.id) context.close();
            notifyChanged();
          }}
        >
          <b className="strong">{file.name}</b> leaves the Context of {project.name} for everyone. This can't be undone.
        </ConfirmDialog>
      )}
    </>
  );
}

// ------------------------------------------------------------------ a file, in the main section

export function ContextPanel({ project, fileId, onClose }: { project: ProjectSummary; fileId: string; onClose: () => void }) {
  const files = useContextFiles(project.id);
  const nameOf = useNames(project.id);
  const file = files.data?.find((f) => f.id === fileId) ?? null;
  const [content, setContent] = useState<ContextContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraftState] = useState(() => specDraft.get(fileId));
  const [history, setHistory] = useState(false);
  const [retry, setRetry] = useState(0);
  const toast = useToast();

  const setDraft = (d: typeof draft) => {
    if (d) specDraft.set(fileId, d);
    else specDraft.drop(fileId);
    setDraftState(d);
  };

  // The text is read again when the list says there is a newer version.
  const version = file?.version;
  useEffect(() => {
    if (version === undefined) return;
    let live = true;
    api.contextRead(project.id, fileId).then(
      (r) => {
        if (!live) return;
        setContent(r);
        setError(null);
      },
      (e: unknown) => live && setError(messageOf(e, "The file could not be opened.")),
    );
    return () => {
      live = false;
    };
  }, [project.id, fileId, version, retry]);

  // Esc goes back to the chat, unless something on top of the panel (a menu, a dialog) or a field has it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName))) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"], [role="menu"]')) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const download = () =>
    void api.contextDownload(project.id, fileId).then(
      (r) => window.open(r.url, "_blank", "noopener,noreferrer"),
      (e: unknown) => toast.push(messageOf(e), "error"),
    );

  const gone = files.data !== undefined && !file;
  const spec = file?.kind === "spec";
  return (
    <section className="chat-card file-card" aria-label={`File ${file?.name ?? ""}`}>
      <header className="preview-bar file-bar">
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Back to the chat" title="Back to the chat (Esc)">
          <ChevronLeft size={ICON_SM} strokeWidth={STROKE} aria-hidden /> Chat
        </Button>
        <div className="file-title truncate" title={file?.name}>
          <b>{file?.name}</b>
          {file && (
            <span className="small muted">
              {" "}
              {file.by_ai ? "AI for " : ""}
              {nameOf(file.updated_by)}, {listTime(file.updated_at)}
            </span>
          )}
        </div>
        {spec && !draft && (
          <Button variant="ghost" size="sm" aria-pressed={history} onClick={() => setHistory((v) => !v)}>
            History
          </Button>
        )}
        {spec && !draft && content && !history && (
          <Button size="sm" onClick={() => setDraft({ text: content.body, base: content.version, baseText: content.body })}>
            <Pencil size={ICON_SM} strokeWidth={STROKE} aria-hidden /> Edit
          </Button>
        )}
        {file?.kind === "file" && (
          <Button size="sm" onClick={download}>
            <Download size={ICON_SM} strokeWidth={STROKE} aria-hidden /> Download
          </Button>
        )}
        {file && !draft && <ContextFileMenu project={project} file={file} />}
        <IconButton label="Close the file" onClick={onClose}>
          <X size={ICON} strokeWidth={STROKE} />
        </IconButton>
      </header>
      {gone ? (
        <div className="file-body">
          <div className="file-state">
            <p className="muted">This file was deleted.</p>
            <Button size="sm" onClick={onClose}>
              Back to the chat
            </Button>
          </div>
        </div>
      ) : error && !content ? (
        <div className="file-body">
          <div className="file-state">
            <p className="muted">{error}</p>
            <Button size="sm" onClick={() => setRetry((n) => n + 1)}>
              Try again
            </Button>
          </div>
        </div>
      ) : !file || !content ? (
        <div className="file-body">
          <div className="file-state muted small">
            <Spinner />
          </div>
        </div>
      ) : spec && draft ? (
        <SpecEditor projectId={project.id} file={file} content={content} draft={draft} onDraft={setDraft} who={nameOf(file.updated_by)} />
      ) : spec && history ? (
        <SpecHistory projectId={project.id} file={file} nameOf={nameOf} onDone={() => setHistory(false)} />
      ) : (
        <div className="file-body">
          <FileContent projectId={project.id} file={file} content={content} onEdit={() => setDraft({ text: content.body, base: content.version, baseText: content.body })} />
        </div>
      )}
      {file && content && !draft && !history && <AskBox file={file} onSent={onClose} />}
    </section>
  );
}

/** Asks the AI about this file, in the chat behind it. Sending goes back to that chat, where the answer comes. */
function AskBox({ file, onSent }: { file: ContextFile; onSent: () => void }) {
  const { keys } = useApp();
  const toast = useToast();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  if (!keys?.length) return null;
  return (
    <form
      className="context-ask"
      onSubmit={async (e) => {
        e.preventDefault();
        const words = text.trim();
        if (!words || busy) return;
        const secret = findSecret(words);
        if (secret) return toast.push(`This looks like it has a ${secret.kind} in it, so it was not sent.`, "error");
        setBusy(true);
        const ok = await sendInOpenChat(`About \`${file.name}\` in Context: ${words}`);
        setBusy(false);
        if (ok) onSent();
      }}
    >
      <TextInput value={text} maxLength={2000} aria-label={`Ask the AI about ${file.name}`} placeholder={file.kind === "spec" ? "Ask the AI, or tell it what to change here" : "Ask the AI about this"} onChange={(e) => setText(e.target.value)} />
      <Button type="submit" busy={busy} disabled={!text.trim()}>
        Send
      </Button>
    </form>
  );
}

function FileContent({ projectId, file, content, onEdit }: { projectId: string; file: ContextFile; content: ContextContent; onEdit: () => void }) {
  if (file.kind === "spec") {
    return content.body.trim() ? (
      <div className="file-markdown">
        <Markdown text={content.body} />
      </div>
    ) : (
      <div className="file-state">
        <p className="muted">This file is empty.</p>
        <Button size="sm" onClick={onEdit}>
          Write in it
        </Button>
      </div>
    );
  }
  if (file.kind === "link") {
    return (
      <div className="file-state">
        <p className="muted context-url">{file.url}</p>
        <a className="btn sm" href={contextUrl(file.url ?? "") ?? undefined} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={ICON_SM} strokeWidth={STROKE} aria-hidden /> Open link
        </a>
      </div>
    );
  }
  if (content.image) return <ContextPicture projectId={projectId} file={file} />;
  if (!file.readable) {
    return (
      <div className="file-state">
        <p className="muted">This file can't be shown here. You can download it.</p>
      </div>
    );
  }
  return (
    <>
      <div className="preview-note small muted">The text found in this file. Download it to see the original.</div>
      <pre className="context-text">{content.body}</pre>
    </>
  );
}

function ContextPicture({ projectId, file }: { projectId: string; file: ContextFile }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let live = true;
    api.contextPicture(projectId, file.id).then(
      (blob) => {
        if (!live) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      },
      (e: unknown) => live && setError(messageOf(e)),
    );
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [projectId, file.id]);
  return <div className="file-state">{error ? <p className="muted">{error}</p> : url ? <img className="context-picture" src={url} alt={file.name} /> : <Spinner />}</div>;
}

/**
 * The text of a spec, typed in place. Unsaved text is kept while the app is open. When someone else (or the AI) saves the
 * file meanwhile, their lines come into this text by themselves; only lines both changed are left for the person to pick.
 */
function SpecEditor({ projectId, file, content, draft, onDraft, who }: { projectId: string; file: ContextFile; content: ContextContent; draft: SpecDraft; onDraft: (d: SpecDraft | null) => void; who: string }) {
  const { me } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const cursor = useRef<[number, number] | null>(null);
  useEffect(() => area.current?.focus(), [comparing]);

  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 8000);
    return () => clearTimeout(t);
  }, [note]);

  const behind = content.version > draft.base;
  const merge = useMemo(() => (behind ? merge3(draft.baseText, draft.text, content.body) : null), [behind, draft, content]);
  const clash = merge !== null && merge.clashes > 0;

  // Nothing clashes: take their lines in, with the cursor and the scroll position where they were. Not in the middle of a
  // save: that one ends by leaving the editor, or by coming back here.
  useLayoutEffect(() => {
    if (!merge || merge.clashes > 0 || busy) return;
    const el = area.current;
    if (el && document.activeElement === el) cursor.current = [movedCursor(merge, draft.text, el.selectionStart), movedCursor(merge, draft.text, el.selectionEnd)];
    onDraft({ text: mergedText(merge), base: content.version, baseText: content.body });
    setComparing(false);
    // My own save from another window, or from a moment ago, needs no word.
    if (file.updated_by !== me.id || file.by_ai) setNote(`Changes by ${file.by_ai ? "the AI" : who} were added to your text.`);
  });
  useLayoutEffect(() => {
    if (!cursor.current || !area.current) return;
    const top = area.current.scrollTop;
    area.current.setSelectionRange(...cursor.current);
    area.current.scrollTop = top;
    cursor.current = null;
  }, [draft.text]);

  async function save() {
    if (busy || clash) return;
    setBusy(true);
    setError(null);
    let mine = draft;
    try {
      for (let tries = 0; ; tries++) {
        try {
          await api.contextSave(projectId, file.id, mine.text, mine.base);
          break;
        } catch (e) {
          if (!(e instanceof ApiRequestError && e.code === "stale") || tries >= 3) throw e;
          // Someone saved a moment ago. Merge with theirs and save again, unless the same lines changed.
          const theirs = await api.contextRead(projectId, file.id);
          const m = merge3(mine.baseText, mine.text, theirs.body);
          if (m.clashes > 0) {
            notifyChanged(); // the newest text comes in, and the bar below asks
            setBusy(false);
            return;
          }
          mine = { text: mergedText(m), base: theirs.version, baseText: theirs.body };
        }
      }
      notifyChanged();
      onDraft(null);
    } catch (e) {
      if (mine !== draft) onDraft(mine);
      setError(messageOf(e));
      setBusy(false);
    }
  }

  if (comparing && merge && clash) {
    return (
      <SpecMerge
        merge={merge}
        who={who}
        onBack={() => setComparing(false)}
        onDone={(text) => {
          onDraft({ text, base: content.version, baseText: content.body });
          setNote(null);
          setComparing(false);
        }}
      />
    );
  }
  return (
    <form
      className="context-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <textarea
        ref={area}
        value={draft.text}
        readOnly={busy}
        maxLength={CONTEXT_LIMITS.specChars}
        aria-label={`Text of ${file.name}`}
        placeholder="Write in Markdown. ## makes a section."
        onChange={(e) => onDraft({ ...draft, text: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void save();
          }
        }}
      />
      <div className="context-editor-foot">
        <span className="small grow" role="status">
          {error ? <ErrorLine>{error}</ErrorLine> : clash ? `${who} changed the same lines as you.` : note && <span className="muted">{note}</span>}
        </span>
        <Button size="sm" onClick={() => onDraft(null)}>
          {clash ? "Discard mine" : "Cancel"}
        </Button>
        {clash ? (
          <Button size="sm" variant="primary" onClick={() => setComparing(true)}>
            Compare
          </Button>
        ) : (
          <Button size="sm" variant="primary" type="submit" busy={busy}>
            Save
          </Button>
        )}
      </div>
    </form>
  );
}

const PICKS: { id: Pick; label: (who: string) => string }[] = [
  { id: "theirs", label: (who) => `Keep ${who}'s` },
  { id: "mine", label: () => "Keep mine" },
  { id: "both", label: () => "Keep both" },
];

/** The whole text, with a choice at every place both people changed. */
function SpecMerge({ merge, who, onBack, onDone }: { merge: Merge; who: string; onBack: () => void; onDone: (text: string) => void }) {
  const [picks, setPicks] = useState<(Pick | undefined)[]>([]);
  // Someone saved again while this was open: the places may be others now.
  useEffect(() => setPicks([]), [merge]);
  const left = merge.clashes - picks.filter(Boolean).length;
  let n = 0;
  return (
    <div className="context-editor">
      <div className="context-merge">
        {merge.parts.map((p, i) => {
          if (p.kind === "same") return <pre key={i}>{p.lines.join("\n") || " "}</pre>;
          const at = n++;
          const pick = picks[at];
          return (
            <section key={i} className="context-clash" aria-label={`Place ${at + 1} of ${merge.clashes}`}>
              {(["theirs", "mine"] as const).map((side) => (
                <div key={side} className={pick && pick !== side && pick !== "both" ? "off" : ""}>
                  <span className="small muted">{side === "mine" ? "You" : who}</span>
                  <pre>{p[side].join("\n") || <i className="muted">{p[side].length ? "Empty line" : "Deleted"}</i>}</pre>
                </div>
              ))}
              <div className="row context-picks">
                {PICKS.map((o) => (
                  <Button key={o.id} size="sm" variant={pick === o.id ? "primary" : "secondary"} aria-pressed={pick === o.id} onClick={() => setPicks((cur) => Object.assign(Array(merge.clashes).fill(undefined), cur, { [at]: o.id }))}>
                    {o.label(who)}
                  </Button>
                ))}
              </div>
            </section>
          );
        })}
      </div>
      <div className="context-editor-foot">
        <span className="small muted grow" role="status">
          {left > 0 ? `${left} ${left === 1 ? "place" : "places"} left to pick` : "You can still edit the text before saving."}
        </span>
        <Button size="sm" onClick={onBack}>
          Back
        </Button>
        <Button size="sm" variant="primary" disabled={left > 0} onClick={() => onDone(mergedText(merge, picks as Pick[]))}>
          Use this text
        </Button>
      </div>
    </div>
  );
}

function SpecHistory({ projectId, file, nameOf, onDone }: { projectId: string; file: ContextFile; nameOf: (id: string | null) => string; onDone: () => void }) {
  const [versions, setVersions] = useState<ContextVersion[] | null>(null);
  const [at, setAt] = useState<number>(file.version);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api.contextVersions(projectId, file.id).then(
      (r) => live && setVersions(r.versions),
      (e: unknown) => live && setError(messageOf(e)),
    );
    return () => {
      live = false;
    };
  }, [projectId, file.id, file.version]);

  useEffect(() => {
    let live = true;
    setText(null);
    api.contextRead(projectId, file.id, at).then(
      (r) => live && setText(r.body),
      (e: unknown) => live && setError(messageOf(e)),
    );
    return () => {
      live = false;
    };
  }, [projectId, file.id, at]);

  async function restore() {
    setBusy(true);
    setError(null);
    try {
      await api.contextRestore(projectId, file.id, at, file.version);
      notifyChanged();
      onDone();
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  }

  return (
    <div className="context-history">
      <ol className="context-versions" aria-label="Versions">
        {versions?.map((v) => (
          <li key={v.version}>
            <button type="button" aria-current={v.version === at ? "true" : undefined} onClick={() => setAt(v.version)}>
              <span className="truncate">
                {v.byAi ? "AI for " : ""}
                {nameOf(v.by)}
              </span>
              <span className="small muted">
                {listTime(v.at)}
                {v.version === file.version ? " · now" : ""}
              </span>
            </button>
          </li>
        )) ?? (
          <li className="folder-loading">
            <Spinner />
          </li>
        )}
      </ol>
      <div className="file-body">
        {(at !== file.version || error) && (
          <div className="preview-note row small">
            <span className="grow">{error ?? "An older version. Restoring it saves it as the newest one."}</span>
            {at !== file.version && (
              <Button size="sm" busy={busy} onClick={() => void restore()}>
                Restore
              </Button>
            )}
          </div>
        )}
        {text === null ? (
          <div className="file-state">
            <Spinner />
          </div>
        ) : (
          <div className="file-markdown">{text.trim() ? <Markdown text={text} /> : <p className="muted">Empty.</p>}</div>
        )}
      </div>
    </div>
  );
}

/** Shown over the tab while files are dragged onto it. */
export function ContextDropOverlay() {
  return (
    <div className="folder-drop" aria-hidden>
      <Upload size={24} strokeWidth={STROKE} />
      <b>Drop to add to Context</b>
      <span>Uploaded, so everyone in the project can open them</span>
    </div>
  );
}

// ------------------------------------------------------------------ in the chat

/** Under an answer: what the AI saved to Context, for everyone in the chat, with Undo. */
export function SavedLines({ messageId, saves }: { messageId: string; saves: readonly ContextSave[] }) {
  return (
    <div className="context-saves small muted">
      {saves.map((s, i) => (
        <SavedLine key={`${s.id}:${i}`} messageId={messageId} save={s} />
      ))}
    </div>
  );
}

function SavedLine({ messageId, save }: { messageId: string; save: ContextSave }) {
  const { context } = useApp();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [undone, setUndone] = useState(false);
  const more = (save.c ?? 1) - 1;
  if (save.u || undone) {
    return (
      <div>
        Taken back from Context, {save.n}
        {save.t && (
          <>
            : <s>{save.t}</s>
          </>
        )}
      </div>
    );
  }
  return (
    <div>
      {save.was ? "Changed in" : "Saved to"} Context, {save.n}:{" "}
      {save.was && (
        <>
          <s>{save.was}</s>{" "}
        </>
      )}
      <button type="button" className="context-link" onClick={() => context.open(save.id)}>
        {save.t || (save.was ? "removed" : "open")}
      </button>
      {more > 0 && ` and ${more} more`} ·{" "}
      <button
        type="button"
        className="context-link"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await api.undoContext(messageId, save.id);
            setUndone(true);
            notifyChanged();
          } catch (e) {
            toast.push(messageOf(e), "error");
          }
          setBusy(false);
        }}
      >
        Undo
      </button>
    </div>
  );
}

/** A message's words into a spec: at the end of one there is, or in a new one. */
export function SaveToContextDialog({ project, text: initial, onClose }: { project: ProjectSummary; text: string; onClose: () => void }) {
  const toast = useToast();
  const files = useContextFiles(project.id);
  const specs = useMemo(() => groupContext(files.data ?? []).specs, [files.data]);
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [text, setText] = useState(initial.slice(0, CONTEXT_LIMITS.specChars));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const target = picked ?? specs[0]?.id ?? "";

  async function submit(e: FormEvent) {
    e.preventDefault();
    const words = text.trim();
    if (!words) return setError("There is no text to save.");
    if (!target && !specName(name)) return setError("Enter a name for the new file.");
    setBusy(true);
    setError(null);
    try {
      let saved = specs.find((f) => f.id === target)?.name ?? "";
      if (!target) saved = (await api.contextAddSpec(project.id, { name, body: `${words}\n` })).name;
      else {
        for (let tries = 0; ; tries++) {
          const now = await api.contextRead(project.id, target);
          const body = now.body.trimEnd();
          try {
            await api.contextSave(project.id, target, `${body}${body ? "\n\n" : ""}${words}\n`, now.version);
            break;
          } catch (err) {
            if (!(err instanceof ApiRequestError && err.code === "stale") || tries >= 3) throw err;
          }
        }
      }
      notifyChanged();
      toast.push(`Saved to Context, ${saved}`);
      onClose();
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <Dialog title="Save to Context" onClose={onClose}>
      <form className="col" style={{ gap: 16 }} onSubmit={submit}>
        <Field label="Text" htmlFor="context-save-text">
          <textarea id="context-save-text" className="input context-save-text" rows={6} value={text} maxLength={CONTEXT_LIMITS.specChars} onChange={(e) => setText(e.target.value)} data-autofocus />
        </Field>
        <Field label="File" htmlFor="context-save-file">
          <select id="context-save-file" className="input" value={target} onChange={(e) => setPicked(e.target.value)}>
            {specs.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
            <option value="">New file…</option>
          </select>
        </Field>
        {!target && (
          <Field label="Name" htmlFor="context-save-name">
            <TextInput id="context-save-name" value={name} maxLength={CONTEXT_LIMITS.nameChars} placeholder="Payment rules" onChange={(e) => setName(e.target.value)} />
          </Field>
        )}
        <ErrorLine>{error}</ErrorLine>
        <div className="dialog-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={busy} disabled={files.data === undefined}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
