import { AI_SIDE_CHAT_LABELS, AI_SIDE_CHAT_MODES, canManagePeople, type AiSideChatMode, type AllowedCommand, type ProjectSummary } from "@mc/shared";
import { ArrowLeft, PanelLeftOpen } from "lucide-react";
import { useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { fetchAiSideChatMode, notifyChanged, useLive } from "../data.tsx";
import { useAllowedCommands, useLocalFolder } from "../lib/folder.ts";
import { closeProjectSettings } from "../lib/router.ts";
import { PANEL_SHORTCUT } from "../lib/shortcuts.ts";
import { notifySupabaseChanged, useSupabaseState } from "../lib/supabaseState.ts";
import { notifyVercelChanged, useVercelState } from "../lib/vercelState.ts";
import { ConfirmDialog } from "./Dialogs.tsx";
import { LinkSupabaseDialog, linkText, supabaseDashboardUrl } from "./SupabaseUi.tsx";
import { LinkVercelDialog, linkText as vercelLinkText, vercelDashboardUrl } from "./VercelUi.tsx";
import { Button, Dialog, ErrorLine, ICON, ICON_SM, IconButton, STROKE } from "./kit.tsx";
import { FolderModeSetting } from "./FolderMode.tsx";
import { RightPanelToggle } from "./FolderUi.tsx";
import { SkillsManager } from "./SkillsUi.tsx";

// The project's settings, in place of the chat (project menu > Project settings). Add a setting by adding a
// <SettingRow> to a <SettingsSection>; a new group of settings is a new <SettingsSection>.

function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="settings-section" aria-label={title}>
      <h2>{title}</h2>
      <div className="settings-rows">{children}</div>
    </section>
  );
}

function SettingRow({ title, text, note, control }: { title: string; text: string; note?: ReactNode; control: ReactNode }) {
  return (
    <div className="setting-row">
      <div className="grow">
        <div className="strong">{title}</div>
        <p className="small muted">{text}</p>
        {note && <p className="small setting-note">{note}</p>}
      </div>
      {control}
    </div>
  );
}

const day = (t: number) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** The commands this person chose to always allow in this project, each with Revoke. They are added in the desktop app, when a command asks. */
function AlwaysAllowed({ project }: { project: ProjectSummary }) {
  const { rules, revoke, revokeAll } = useAllowedCommands(project.id);
  const local = useLocalFolder(project.id);
  if (rules === null) return null;
  const off = local?.caps?.exec !== true;
  return (
    <div className="setting-row always-allowed">
      <div className="grow">
        <div className="strong">Always-allowed commands</div>
        <p className="small muted">
          These run without asking, only with exactly this text and only in the folder shown. {off ? "They are paused while the files are read only. " : ""}You add one with “Always allow” when a command asks; each lasts 30 days.
        </p>
        {rules.length === 0 ? (
          <p className="small muted">Nothing is always allowed.</p>
        ) : (
          <>
            <ul className="allowed-list">
              {rules.map((r: AllowedCommand) => (
                <li key={r.id}>
                  <div className="grow">
                    <code className="truncate">{r.command}</code>
                    <div className="small muted">
                      {r.folder || "shared folder"} · added {day(r.createdAt)} · {r.lastRunAt ? `last run ${day(r.lastRunAt)}` : "never run"} · expires {day(r.expiresAt)}
                    </div>
                  </div>
                  <Button size="sm" onClick={() => void revoke(r.id)}>
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
            {rules.length > 1 && (
              <Button size="sm" onClick={() => void revokeAll()}>
                Revoke all
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** The Supabase project linked to this one. Linking adds the Supabase tab to the Files card for everyone in the project; what each person sees inside comes from their own Supabase account. */
function SupabaseSetting({ project }: { project: ProjectSummary }) {
  const sup = useSupabaseState(project.id);
  const [dialog, setDialog] = useState<"link" | "change" | "setup" | null>(null);
  const [unlink, setUnlink] = useState(false);
  const state = sup.state;
  const title = "Supabase";

  if (!state) {
    return <SettingRow title={title} text={sup.failed ? "Could not load this. Reload the page to try again." : "Loading…"} control={null} />;
  }
  const close = () => setDialog(null);
  const dialogs = (
    <>
      {dialog && <LinkSupabaseDialog project={project} sup={sup} mode={dialog} onClose={close} />}
      {unlink && (
        <ConfirmDialog
          title="Unlink Supabase?"
          confirmLabel="Unlink"
          danger
          onClose={() => setUnlink(false)}
          onConfirm={async () => {
            await api.supabaseUnlink(project.id);
            notifySupabaseChanged();
          }}
        >
          <p>The Supabase tab goes away for everyone in {project.name}. Nothing in Supabase changes.</p>
        </ConfirmDialog>
      )}
    </>
  );

  if (!state.link) {
    return (
      <>
        <SettingRow
          title={title}
          text="Not linked. Link a Supabase project to see its tables, checks and logs in the Files card. Read-only."
          note={state.canLink ? null : "The host or an admin links it."}
          control={
            state.canLink ? (
              <Button size="sm" variant="primary" onClick={() => setDialog("link")}>
                Link project…
              </Button>
            ) : null
          }
        />
        {dialogs}
      </>
    );
  }

  const none = state.mine.state === "none";
  return (
    <>
      <SettingRow
        title={title}
        text={`Linked to ${linkText(state.link)}. Everyone in ${project.name} sees the Supabase tab once they have Supabase set up. What they see inside comes from their own Supabase account.`}
        note={none ? "You have not set up Supabase yet, so you don't see the tab." : null}
        control={
          <span className="setting-actions">
            {none && (
              <Button size="sm" variant="primary" onClick={() => setDialog("setup")}>
                Set up Supabase
              </Button>
            )}
            {state.canLink && (
              <>
                <Button size="sm" onClick={() => setDialog("change")}>
                  Change…
                </Button>
                <Button size="sm" onClick={() => setUnlink(true)}>
                  Unlink…
                </Button>
              </>
            )}
            <Button size="sm" variant="ghost" onClick={() => window.open(supabaseDashboardUrl(state.link!.ref), "_blank", "noopener,noreferrer")}>
              Open in Supabase ↗
            </Button>
          </span>
        }
      />
      {dialogs}
    </>
  );
}

/** The Vercel project linked to this one. Linking adds the Vercel tab to the Files card for everyone in the project; what each person sees inside comes from their own Vercel account. */
function VercelSetting({ project }: { project: ProjectSummary }) {
  const sup = useVercelState(project.id);
  const [dialog, setDialog] = useState<"link" | "change" | "setup" | null>(null);
  const [unlink, setUnlink] = useState(false);
  const state = sup.state;
  const title = "Vercel";

  if (!state) {
    return <SettingRow title={title} text={sup.failed ? "Could not load this. Reload the page to try again." : "Loading…"} control={null} />;
  }
  const close = () => setDialog(null);
  const dialogs = (
    <>
      {dialog && <LinkVercelDialog project={project} vh={sup} mode={dialog} onClose={close} />}
      {unlink && (
        <ConfirmDialog
          title="Unlink Vercel?"
          confirmLabel="Unlink"
          danger
          onClose={() => setUnlink(false)}
          onConfirm={async () => {
            await api.vercelUnlink(project.id);
            notifyVercelChanged();
          }}
        >
          <p>The Vercel tab goes away for everyone in {project.name}. Nothing in Vercel changes.</p>
        </ConfirmDialog>
      )}
    </>
  );

  if (!state.link) {
    return (
      <>
        <SettingRow
          title={title}
          text="Not linked. Link a Vercel project to see its deployments, errors, domains and variable names in the Files card. Read-only."
          note={state.canLink ? null : "The host or an admin links it."}
          control={
            state.canLink ? (
              <Button size="sm" variant="primary" onClick={() => setDialog("link")}>
                Link project…
              </Button>
            ) : null
          }
        />
        {dialogs}
      </>
    );
  }

  const none = state.mine.state === "none";
  return (
    <>
      <SettingRow
        title={title}
        text={`Linked to ${vercelLinkText(state.link)}. Everyone in ${project.name} sees the Vercel tab once they have Vercel set up. What they see inside comes from their own Vercel account.`}
        note={none ? "You have not set up Vercel yet, so you don't see the tab." : null}
        control={
          <span className="setting-actions">
            {none && (
              <Button size="sm" variant="primary" onClick={() => setDialog("setup")}>
                Set up Vercel
              </Button>
            )}
            {state.canLink && (
              <>
                <Button size="sm" onClick={() => setDialog("change")}>
                  Change…
                </Button>
                <Button size="sm" onClick={() => setUnlink(true)}>
                  Unlink…
                </Button>
              </>
            )}
            <Button size="sm" variant="ghost" onClick={() => window.open(vercelDashboardUrl(state.link!), "_blank", "noopener,noreferrer")}>
              Open in Vercel ↗
            </Button>
          </span>
        }
      />
      {dialogs}
    </>
  );
}

/** Whether the AI in the Project chat opens side chats by itself, offers them first, or never does. Host and admins choose. */
function AiSideChatsSetting({ project }: { project: ProjectSummary }) {
  const mode = useLive(() => fetchAiSideChatMode(project.id), [project.id]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const can = canManagePeople(project.my_role);
  const current: AiSideChatMode = mode.data ?? "auto";

  async function pick(next: AiSideChatMode) {
    if (next === current || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.setAiSideChats(project.id, next);
      notifyChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not change this.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="setting-row auto-setting">
      <div className="grow">
        <div className="strong">AI side chats</div>
        <div className="segmented" role="radiogroup" aria-label="AI side chats">
          {AI_SIDE_CHAT_MODES.map((m) => (
            <button key={m} type="button" role="radio" aria-checked={current === m} disabled={!can || busy || mode.data === undefined} className={`seg ${current === m ? "on" : ""}`} onClick={() => void pick(m)}>
              {AI_SIDE_CHAT_LABELS[m].label}
            </button>
          ))}
        </div>
        <p className="small muted">{AI_SIDE_CHAT_LABELS[current].help}</p>
        {!can && <p className="small muted">Only the host and admins can change this.</p>}
        {(error || mode.error) && <ErrorLine>{error ?? mode.error}</ErrorLine>}
      </div>
    </div>
  );
}

export function ProjectSettings({ project, leftCollapsed, onShowLeft }: { project: ProjectSummary; leftCollapsed: boolean; onShowLeft: () => void }) {
  return (
    <section className="chat-card project-settings" aria-label="Project settings">
      <header className="chat-header">
        {leftCollapsed && (
          <IconButton label="Show chats" shortcut={PANEL_SHORTCUT} onClick={onShowLeft}>
            <PanelLeftOpen size={ICON} strokeWidth={STROKE} />
          </IconButton>
        )}
        <Button variant="ghost" size="sm" onClick={() => closeProjectSettings(project.id)}>
          <ArrowLeft size={ICON_SM} strokeWidth={STROKE} aria-hidden /> Back to chat
        </Button>
        <div className="chat-title">
          <h1 className="truncate">Project settings</h1>
          <span className="small muted truncate">{project.name}</span>
        </div>
        <div className="grow" />
        <RightPanelToggle />
      </header>
      <div className="settings-body">
        <div className="settings-col">
          <SettingsSection title="AI and the files you share">
            <FolderModeSetting project={project} />
            <AlwaysAllowed project={project} />
          </SettingsSection>
          <SettingsSection title="AI side chats">
            <AiSideChatsSetting project={project} />
          </SettingsSection>
          <SettingsSection title="Skills">
            <div className="setting-row skills-section">
              <SkillsManager projectId={project.id} projectName={project.name} />
            </div>
          </SettingsSection>
          <SettingsSection title="Connected services">
            <SupabaseSetting project={project} />
            <VercelSetting project={project} />
          </SettingsSection>
        </div>
      </div>
    </section>
  );
}
