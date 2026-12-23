import { FOLDER_MODES, type FolderMode, type ProjectSummary } from "@mc/shared";
import { useState } from "react";
import { folderBridge, useLocalFolder } from "../lib/folder.ts";
import { Button, Dialog, ErrorLine } from "./kit.tsx";

// What the AI may do in what this person shares: one choice per project. It lives on their computer, so only their desktop
// app can change it, and giving more than reading is confirmed in a window the app shows itself.

const TEXT: Record<FolderMode, { title: string; text: string }> = {
  read: { title: "Read only", text: "Looks at the files. Changes nothing and runs nothing." },
  free: { title: "Work freely", text: "Edits, commits and runs commands. Asks before dangerous commands and deleting files." },
  ask: { title: "Ask every time", text: "The same reach, but every change and command waits for your click." },
};

export function FolderModePicker({ projectId, onPicked }: { projectId: string; onPicked?: (mode: FolderMode) => void }) {
  const bridge = folderBridge();
  const local = useLocalFolder(projectId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const note =
    typeof bridge?.setMode !== "function"
      ? "This is set in the desktop app, on the computer that shares the files."
      : !local?.linked
        ? "Share files from this computer first (Files card, right column)."
        : null;
  const current = note ? null : (local?.mode ?? "read");

  async function pick(mode: FolderMode) {
    if (busy || (mode === current && local?.asked)) return;
    setBusy(true);
    setError(null);
    try {
      const now = (await bridge!.setMode!(projectId, mode)) as { mode?: FolderMode } | null;
      if (now?.mode === mode) onPicked?.(mode); // otherwise they pressed Cancel in the app's window
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not change this.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mode-picker">
      {note && <p className="small setting-note">{note}</p>}
      <div role="radiogroup" aria-label="What the AI may do in your folder">
        {FOLDER_MODES.map((m) => (
          <label key={m} className={`mode-option ${current === m ? "on" : ""} ${note ? "off" : ""}`}>
            <input type="radio" name={`mode-${projectId}`} checked={current === m} disabled={note !== null || busy} onChange={() => void pick(m)} />
            <span>
              <span className="strong">
                {TEXT[m].title} {m === "free" && <span className="chip">recommended</span>}
              </span>
              <span className="small muted">{TEXT[m].text}</span>
            </span>
          </label>
        ))}
      </div>
      {error && <ErrorLine>{error}</ErrorLine>}
    </div>
  );
}

/** The row in Project settings. */
export function FolderModeSetting({ project }: { project: ProjectSummary }) {
  const local = useLocalFolder(project.id);
  return (
    <div className="setting-row">
      <div className="grow">
        <div className="strong">What the AI may do in your folder</div>
        <FolderModePicker projectId={project.id} />
        {local?.linked && local.mode !== "read" && (
          <p className="small muted">
            It never reads .env files or keys, and never pushes. There is no sandbox: what runs has your own rights. Anyone in the project can ask the AI; what needs a yes comes to you.
          </p>
        )}
      </div>
    </div>
  );
}

/** Asked once, right after the first share from this computer in a project. Closing it keeps the files read only. */
export function FolderModeDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const keepReading = () => {
    void folderBridge()?.setMode?.(projectId, "read").catch(() => undefined);
    onClose();
  };
  return (
    <Dialog title="What may the AI do in your folder?" width={480} onClose={keepReading}>
      <FolderModePicker projectId={projectId} onPicked={onClose} />
      <p className="small muted">You can change this any time in Project settings.</p>
      <div className="dialog-actions">
        <Button onClick={keepReading}>Keep it read only</Button>
      </div>
    </Dialog>
  );
}
