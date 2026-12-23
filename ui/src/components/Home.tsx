import { DEFAULT_CHAT_TITLE, PROJECT_SPEC, type ChatSummary, type ProjectSummary } from "@mc/shared";
import { PanelLeftOpen, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { useApp, useLive } from "../data.tsx";
import { projectLine, waitingByProject, type CardRow } from "../lib/home.ts";
import { navigate } from "../lib/router.ts";
import { NEW_CHAT_SHORTCUT, PANEL_SHORTCUT } from "../lib/shortcuts.ts";
import { listTime } from "../lib/time.ts";
import { supabase } from "../supabase.ts";
import { Checklist } from "./EmptyStates.tsx";
import { StartProjectDialog } from "./StartProject.tsx";
import { Button, ICON, ICON_SM, IconButton, SectionLabel, Spinner, STROKE } from "./kit.tsx";

/** Cards older than this are not "to check" any more. It also keeps the search for them short. */
const WAITING_DAYS = 14;

/** Each project's goal, by project: the line kept beside its project.md. */
async function fetchGoals(): Promise<Map<string, string>> {
  const { data, error } = await supabase.from("project_context_files").select("project_id, summary").eq("kind", "spec").eq("name", PROJECT_SPEC).is("deleted_at", null);
  if (error) throw new Error("Could not load the goals.");
  return new Map((data ?? []).map((r) => [r.project_id as string, r.summary as string]));
}

async function fetchWaiting(): Promise<Map<string, number>> {
  const since = new Date(Date.now() - WAITING_DAYS * 86_400_000).toISOString();
  const { data, error } = await supabase
    .from("messages")
    .select("chat_id, seq, content, chats!chat_id!inner(project_id)")
    .gt("created_at", since)
    .eq("role", "assistant")
    .eq("status", "done")
    .like("content", "%```nido-card%")
    .order("seq", { ascending: false })
    .limit(100);
  if (error) throw new Error("Could not load what is waiting.");
  type Row = { chat_id: string; seq: number; content: string; chats: { project_id: string | null } };
  const rows: CardRow[] = ((data ?? []) as unknown as Row[]).flatMap((r) => (r.chats.project_id ? [{ chat_id: r.chat_id, seq: r.seq, content: r.content, project_id: r.chats.project_id }] : []));
  if (rows.length === 0) return new Map();
  const { data: said } = await supabase
    .from("messages")
    .select("chat_id, seq")
    .in("chat_id", [...new Set(rows.map((r) => r.chat_id))])
    .eq("role", "user")
    .gt("seq", Math.min(...rows.map((r) => r.seq)))
    .order("seq", { ascending: false })
    .limit(500);
  const replied = new Map<string, number>();
  for (const m of (said ?? []) as { chat_id: string; seq: number }[]) if (!replied.has(m.chat_id)) replied.set(m.chat_id, m.seq);
  return waitingByProject(rows, replied);
}

/** The first screen: the projects, what each is for and what waits in it. Private chats are one level down. */
export function Home({ projects, chats, leftCollapsed, onShowLeft }: { projects: ProjectSummary[] | undefined; chats: ChatSummary[] | undefined; leftCollapsed: boolean; onShowLeft: () => void }) {
  const { keys } = useApp();
  const goals = useLive(fetchGoals, []);
  const waiting = useLive(fetchWaiting, []);
  const [dialog, setDialog] = useState<"new" | ProjectSummary | null>(null);
  // While the route changes the list can still be a project's.
  const mine = useMemo(() => (chats ?? []).filter((c) => c.project_id === null), [chats]);

  return (
    <section className="chat-card home" aria-label="Your projects">
      <header className="chat-header">
        {leftCollapsed && (
          <IconButton label="Show panel" shortcut={PANEL_SHORTCUT} onClick={onShowLeft}>
            <PanelLeftOpen size={ICON} strokeWidth={STROKE} />
          </IconButton>
        )}
        <div className="chat-title grow">
          <h1 className="truncate">Projects</h1>
        </div>
        <Button variant="primary" size="sm" onClick={() => setDialog("new")}>
          New project
        </Button>
      </header>
      <div className="home-body">
        <div className="home-col">
          {projects === undefined ? (
            <Spinner />
          ) : (
            <>
              <ul className="home-grid">
                {projects.map((p) => (
                  <ProjectCard key={p.id} project={p} goal={goals.data?.get(p.id)} known={goals.data !== undefined} waiting={waiting.data?.get(p.id) ?? 0} onAdd={() => setDialog(p)} />
                ))}
                <li>
                  <button type="button" className="home-card home-new" onClick={() => setDialog("new")}>
                    <Plus size={ICON} strokeWidth={STROKE} aria-hidden /> New project
                  </button>
                </li>
              </ul>
              {keys && chats && <Checklist hasKey={keys.length > 0} hasChat={mine.length > 0 || projects.length > 0} hasProject={projects.length > 0} />}
              <section className="home-chats">
                <SectionLabel
                  action={
                    <button type="button" className="icon-btn" aria-label="New chat" title={`New chat (${NEW_CHAT_SHORTCUT.label})`} onClick={() => navigate({ name: "home", draft: true })}>
                      <Plus size={ICON_SM} strokeWidth={STROKE} />
                    </button>
                  }
                >
                  Your chats
                </SectionLabel>
                {mine.length === 0 ? (
                  <p className="small muted">No private chats yet. Projects are where the work goes.</p>
                ) : (
                  <ul>
                    {mine.slice(0, 8).map((c) => (
                      <li key={c.id}>
                        <button type="button" className="home-chat" onClick={() => navigate({ name: "homeChat", chatId: c.id })}>
                          <span className={`grow truncate ${c.unread_people + c.unread_ai > 0 ? "strong" : ""} ${c.title === DEFAULT_CHAT_TITLE ? "unnamed" : ""}`}>{c.title}</span>
                          <span className="small muted">{c.member_count > 1 ? `${c.member_count} people` : "only you"}</span>
                          <span className="small muted home-time">{listTime(c.last_message_at)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>
      </div>
      {dialog && <StartProjectDialog {...(dialog === "new" ? {} : { project: dialog })} onClose={() => setDialog(null)} />}
    </section>
  );
}

function ProjectCard({ project, goal, known, waiting, onAdd }: { project: ProjectSummary; goal: string | undefined; known: boolean; waiting: number; onAdd: () => void }) {
  return (
    <li className="home-card">
      <button type="button" className="home-open" onClick={() => navigate({ name: "project", projectId: project.id, chatId: null })}>
        <span className="home-name truncate">{project.name}</span>
        {known && <span className={`clamp2 ${goal ? "" : "muted"}`}>{goal || "No context yet."}</span>}
        <span className="small muted">{projectLine(project, waiting)}</span>
      </button>
      {known && goal === undefined && (
        <Button size="sm" onClick={onAdd} aria-label={`Add context to ${project.name}`}>
          Add context
        </Button>
      )}
    </li>
  );
}
