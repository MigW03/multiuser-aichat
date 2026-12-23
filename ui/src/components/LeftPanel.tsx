import { canManagePeople, DEFAULT_CHAT_TITLE, LIMITS, ROLE_LABELS, type ChatSummary, type ProjectMember, type ProjectSummary, type ProjectTask, currentTask, taskLine, withoutCards } from "@mc/shared";
import { ChevronLeft, ChevronRight, Download, Eraser, KeyRound, Link2, LogOut, MessageSquarePlus, MoreHorizontal, PanelLeftClose, Pencil, Pin, PinOff, Plug, Plus, Search, Settings, Trash2, Users, X } from "lucide-react";
import { closestCenter, DndContext, MouseSensor, TouchSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.ts";
import { APP_NAME } from "../config.ts";
import { fetchTasks, notifyChanged, useApp, useLive } from "../data.tsx";
import { setPinned } from "../lib/actions.ts";
import { chatSections } from "../lib/mainChat.ts";
import { navigate, openProjectSettings } from "../lib/router.ts";
import { listTime } from "../lib/time.ts";
import { updateWaiting, useUpdate } from "../lib/update.ts";
import { supabase } from "../supabase.ts";
import { eraseBridge, eraseThisComputer } from "../lib/erase.ts";
import { BrandMark } from "./Auth.tsx";
import {
  DeleteChatDialog,
  DeleteProjectDialog,
  JoinWithLinkDialog,
  MembersDialog,
  RenameDialog,
} from "./Dialogs.tsx";
import { ProjectTile } from "./Join.tsx";
import { StatusDot } from "./SideChatCard.tsx";
import { ProjectSwitcher } from "./ProjectSwitcher.tsx";
import { McpAttentionDot, McpFlyout, useMcpStatus } from "./McpStatusMenu.tsx";
import { NEW_CHAT_SHORTCUT, PANEL_SHORTCUT } from "../lib/shortcuts.ts";
import { StartProjectDialog } from "./StartProject.tsx";
import { Avatar, Button, IconButton, ICON, ICON_SM, Menu, SectionLabel, STROKE, UnreadBadge } from "./kit.tsx";

type Props = {
  /** The project being viewed, or null on the home screen. */
  project: ProjectSummary | null;
  projects: ProjectSummary[] | undefined;
  chats: ChatSummary[] | undefined;
  members: ProjectMember[] | undefined;
  online: Set<string>;
  activeChatId: string | null;
  onCollapse: () => void;
  /** Called after the person picks something, so a drawer on a small screen can close. */
  onNavigate: () => void;
};

type RowDialog = { kind: "rename" | "delete"; chat: ChatSummary } | null;

export function LeftPanel({ project, projects, chats, members, online, activeChatId, onCollapse, onNavigate }: Props) {
  const tasks = useLive(() => (project ? fetchTasks(project.id) : Promise.resolve(undefined)), [project?.id]);
  const taskOf = (chatId: string) => currentTask(tasks.data?.filter((t) => t.chat_id === chatId) ?? []);
  const { me, openInvite } = useApp();
  const [query, setQuery] = useState("");
  const [rowDialog, setRowDialog] = useState<RowDialog>(null);
  const [dialog, setDialog] = useState<"create" | "join" | "members" | "rename-project" | "delete-project" | null>(null);

  const q = query.trim().toLowerCase();
  // In a project the project chat has its own row above the side chats.
  const { main: mainChat, side: sideChats } = useMemo(() => chatSections(chats ?? [], query, !!project), [chats, query, project]);
  const hits = useMessageSearch(query, project?.id ?? null);

  function go(route: Parameters<typeof navigate>[0]) {
    navigate(route);
    onNavigate();
  }

  const newChat = () => go(project ? { name: "project", projectId: project.id, chatId: null, draft: true } : { name: "home", draft: true });
  const openChat = (c: ChatSummary) => go(project ? { name: "project", projectId: project.id, chatId: c.id } : { name: "homeChat", chatId: c.id });
  const titleOf = new Map((chats ?? []).map((c) => [c.id, c.title]));

  return (
    <aside className="left-panel" aria-label={project ? `${project.name} chats` : "Chats and projects"}>
      <div className="panel-top">
        {project ? (
          <button type="button" className="back-btn" onClick={() => go({ name: "home" })}>
            <ChevronLeft size={ICON} strokeWidth={STROKE} aria-hidden /> All projects
          </button>
        ) : (
          <div className="brand">
            <BrandMark small />
            <span className="brand-name">{APP_NAME}</span>
          </div>
        )}
        <IconButton label="Hide panel" shortcut={PANEL_SHORTCUT} onClick={onCollapse}>
          <PanelLeftClose size={ICON} strokeWidth={STROKE} />
        </IconButton>
      </div>

      {project && (
        <div className="project-head">
          <ProjectTile name={project.name} size={32} />
          <div className="grow">
            <ProjectSwitcher project={project} projects={projects} variant="panel" onNavigate={onNavigate} />
            {members ? (
              <button type="button" className="people-link" onClick={() => setDialog("members")} aria-label={`People, ${members.length}`}>
                <span className="people-stack">
                  {members.slice(0, 3).map((m) => (
                    <Avatar key={m.id} id={m.id} name={m.display_name} src={m.avatar_url} size={18} online={online.has(m.id)} ring />
                  ))}
                </span>
                {members.length} {members.length === 1 ? "person" : "people"}
              </button>
            ) : (
              <div className="small muted">{ROLE_LABELS[project.my_role]}</div>
            )}
          </div>
          <Menu
            label="Project options"
            align="end"
            items={[
              { label: "People", icon: <Users size={ICON_SM} strokeWidth={STROKE} />, onSelect: () => setDialog("members") },
              { label: "Project settings", icon: <Settings size={ICON_SM} strokeWidth={STROKE} />, onSelect: () => openProjectSettings(project.id) },
              ...(canManagePeople(project.my_role) ? [{ label: "Rename project", icon: <Pencil size={ICON_SM} strokeWidth={STROKE} />, onSelect: () => setDialog("rename-project") }] : []),
              ...(project.my_role === "host" ? ["divider" as const, { label: "Delete project", danger: true, icon: <Trash2 size={ICON_SM} strokeWidth={STROKE} />, onSelect: () => setDialog("delete-project") }] : []),
            ]}
            trigger={({ toggle, open }) => (
              <IconButton label="Project options" onClick={toggle} active={open} aria-haspopup="menu" aria-expanded={open}>
                <MoreHorizontal size={ICON} strokeWidth={STROKE} />
              </IconButton>
            )}
          />
        </div>
      )}

      <div className="panel-actions">
        <label className="search-field">
          <Search size={ICON_SM} strokeWidth={STROKE} aria-hidden />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={project ? "Search this project" : "Search your chats"} aria-label="Search" />
          {query && (
            <button type="button" className="icon-btn" aria-label="Clear search" onClick={() => setQuery("")}>
              <X size={ICON_SM} strokeWidth={STROKE} />
            </button>
          )}
        </label>
        <Button variant="ghost" className="new-chat" block onClick={newChat} title={`${project ? "New side chat" : "New chat"} (${NEW_CHAT_SHORTCUT.label})`} aria-keyshortcuts={NEW_CHAT_SHORTCUT.keys}>
          <MessageSquarePlus size={ICON} strokeWidth={STROKE} aria-hidden /> {project ? "New side chat" : "New chat"}
        </Button>
      </div>

      <div className="panel-scroll">
        {!project && !q && (
          <section>
            <SectionLabel
              action={
                <button type="button" className="icon-btn" aria-label="New project" title="New project" onClick={() => setDialog("create")}>
                  <Plus size={ICON_SM} strokeWidth={STROKE} />
                </button>
              }
            >
              Projects
            </SectionLabel>
            {projects === undefined ? null : projects.length === 0 ? (
              <div className="panel-empty">
                <p className="small muted">Projects are shared spaces for up to {LIMITS.maxPeople} people.</p>
                <div className="row" style={{ flexWrap: "wrap" }}>
                  <Button size="sm" onClick={() => setDialog("create")}>
                    <Plus size={ICON_SM} strokeWidth={STROKE} aria-hidden /> Create project
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setDialog("join")}>
                    <Link2 size={ICON_SM} strokeWidth={STROKE} aria-hidden /> Join with a link
                  </Button>
                </div>
              </div>
            ) : (
              <ul className="rows">
                <SortableProjects projects={projects} onOpen={(p) => go({ name: "project", projectId: p.id, chatId: null })} />
                <li>
                  <button type="button" className="row-item subtle" onClick={() => setDialog("join")}>
                    <Link2 size={ICON_SM} strokeWidth={STROKE} aria-hidden /> Join with a link
                  </button>
                </li>
              </ul>
            )}
          </section>
        )}

        {project && mainChat && (
          <section>
            <SectionLabel>Project chat</SectionLabel>
            <ul className="rows">
              <ChatRow task={taskOf(mainChat.id)} chat={mainChat} active={mainChat.id === activeChatId} meId={me.id} onOpen={() => openChat(mainChat)} />
            </ul>
          </section>
        )}

        <section>
          <SectionLabel>{project ? "Side chats" : "Your chats"}</SectionLabel>
          {chats === undefined ? null : sideChats.length === 0 ? (
            <p className="panel-empty small muted">{q ? "No chats match." : project ? "No side chats yet. Use one for a tangent." : "No chats yet."}</p>
          ) : (
            <ul className="rows">
              {sideChats.map((c) => (
                <ChatRow key={c.id} task={taskOf(c.id)} chat={c} active={c.id === activeChatId} meId={me.id} onOpen={() => openChat(c)} onRename={() => setRowDialog({ kind: "rename", chat: c })} onDelete={() => setRowDialog({ kind: "delete", chat: c })} canDelete={c.created_by === me.id || canManagePeople(project?.my_role)} />
              ))}
            </ul>
          )}
        </section>

        {hits.length > 0 && (
          <section>
            <SectionLabel>In messages</SectionLabel>
            <ul className="rows">
              {hits.map((h) => (
                <li key={h.message_id}>
                  <button type="button" className="row-item" onClick={() => go(project ? { name: "project", projectId: project.id, chatId: h.chat_id } : { name: "homeChat", chatId: h.chat_id })}>
                    <span className="grow">
                      <span className="row-title truncate block">{titleOf.get(h.chat_id) ?? "Chat"}</span>
                      <span className="small muted clamp2">{h.snippet}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <AccountCard />

      {rowDialog?.kind === "rename" && (
        <RenameDialog
          title="Rename chat"
          label="Chat name"
          initial={rowDialog.chat.title}
          max={LIMITS.titleChars}
          onClose={() => setRowDialog(null)}
          onSave={async (title) => {
            await api.renameChat(rowDialog.chat.id, title);
            notifyChanged();
          }}
        />
      )}
      {rowDialog?.kind === "delete" && (
        <DeleteChatDialog
          chatId={rowDialog.chat.id}
          title={rowDialog.chat.title}
          onClose={() => setRowDialog(null)}
          onDeleted={() => {
            if (rowDialog.chat.id === activeChatId) navigate(project ? { name: "project", projectId: project.id, chatId: null } : { name: "home" }, { replace: true });
          }}
        />
      )}
      {dialog === "create" && <StartProjectDialog onClose={() => setDialog(null)} />}
      {dialog === "join" && <JoinWithLinkDialog onClose={() => setDialog(null)} />}
      {dialog === "members" && project && members && <MembersDialog project={project} members={members} online={online} onInvite={() => openInvite({ kind: "project", projectId: project.id })} onClose={() => setDialog(null)} />}
      {dialog === "rename-project" && project && (
        <RenameDialog
          title="Rename project"
          label="Project name"
          initial={project.name}
          max={LIMITS.projectNameChars}
          onClose={() => setDialog(null)}
          onSave={async (name) => {
            await api.renameProject(project.id, name);
            notifyChanged();
          }}
        />
      )}
      {dialog === "delete-project" && project && <DeleteProjectDialog project={project} onClose={() => setDialog(null)} />}
    </aside>
  );
}

/** How long a press must be held before a project row lifts. A quick tap still opens the project; a quick swipe still scrolls. */
const HOLD_MS = 400;

/**
 * The projects list. Press and hold a row, then drag it to where it should go. Works with a mouse and with touch.
 * The new order shows at once and is saved for the signed-in person only; if saving fails the list goes back.
 */
function SortableProjects({ projects, onOpen }: { projects: ProjectSummary[]; onOpen: (p: ProjectSummary) => void }) {
  // The order while a save is in flight (or just finished); null = whatever the server list says.
  const [order, setOrder] = useState<string[] | null>(null);
  const saving = useRef(0);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { delay: HOLD_MS, tolerance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: HOLD_MS, tolerance: 8 } }),
  );

  // A fresh list from the server replaces the local order, unless a save is still running.
  useEffect(() => {
    if (saving.current === 0) setOrder(null);
  }, [projects]);

  const shown = useMemo(() => {
    if (!order) return projects;
    const byId = new Map(projects.map((p) => [p.id, p]));
    const known = order.flatMap((id) => byId.get(id) ?? []);
    // Anything that arrived meanwhile (a project just joined) goes first, like on the server.
    return [...projects.filter((p) => !order.includes(p.id)), ...known];
  }, [projects, order]);

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const ids = shown.map((p) => p.id);
    const next = arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
    setOrder(next);
    saving.current++;
    api
      .reorderProjects(next)
      .catch(() => setOrder(null))
      .finally(() => {
        saving.current--;
        notifyChanged();
      });
  };

  if (shown.length < 2) {
    return <>{shown.map((p) => <ProjectRow key={p.id} project={p} onOpen={onOpen} />)}</>;
  }
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={shown.map((p) => p.id)} strategy={verticalListSortingStrategy}>
        {shown.map((p) => (
          <SortableProject key={p.id} project={p} onOpen={onOpen} />
        ))}
      </SortableContext>
    </DndContext>
  );
}

function SortableProject({ project, onOpen }: { project: ProjectSummary; onOpen: (p: ProjectSummary) => void }) {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id: project.id });
  // Rows only move up and down.
  const style = { transform: transform ? `translate3d(0, ${Math.round(transform.y)}px, 0)` : undefined, transition };
  return (
    <li ref={setNodeRef} style={style} className={`sortable-row${isDragging ? " dragging" : ""}`} {...listeners}>
      <ProjectRowButton project={project} onOpen={onOpen} />
    </li>
  );
}

function ProjectRow({ project, onOpen }: { project: ProjectSummary; onOpen: (p: ProjectSummary) => void }) {
  return (
    <li>
      <ProjectRowButton project={project} onOpen={onOpen} />
    </li>
  );
}

function ProjectRowButton({ project: p, onOpen }: { project: ProjectSummary; onOpen: (p: ProjectSummary) => void }) {
  return (
    <button type="button" className="row-item" onClick={() => onOpen(p)}>
      <ProjectTile name={p.name} size={28} />
      <span className="grow">
        <span className="row-title truncate block">{p.name}</span>
        <span className="small muted">
          {p.member_count} {p.member_count === 1 ? "person" : "people"}
        </span>
      </span>
      <UnreadBadge people={p.unread_people} ai={p.unread_ai} />
      <ChevronRight size={ICON_SM} strokeWidth={STROKE} className="muted" aria-hidden />
    </button>
  );
}

function useMessageSearch(query: string, projectId: string | null) {
  const [hits, setHits] = useState<{ chat_id: string; message_id: string; snippet: string }[]>([]);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      void supabase.rpc("search_messages", { p_query: q, p_project: projectId }).then(({ data, error }) => {
        if (live) setHits(error ? [] : ((data ?? []) as { chat_id: string; message_id: string; snippet: string }[]));
      });
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, projectId]);
  return hits;
}

/** The project chat has no menu: it can't be pinned, renamed or deleted, so it needs no rename or delete handlers. */
function ChatRow({ chat, task, active, meId, canDelete = false, onOpen, onRename, onDelete }: { chat: ChatSummary; task: ProjectTask | null; active: boolean; meId: string; canDelete?: boolean; onOpen: () => void; onRename?: () => void; onDelete?: () => void }) {
  const unread = chat.unread_people + chat.unread_ai;
  const prefix = chat.preview_role === "assistant" ? "AI: " : chat.preview_author === meId && chat.member_count !== 1 ? "You: " : "";
  const shared = chat.member_count > 1;
  return (
    <li className={`chat-row ${active ? "active" : ""}`}>
      <button type="button" className="row-item" onClick={onOpen} aria-current={active ? "page" : undefined}>
        <span className="grow">
          <span className={`row-title truncate block ${unread > 0 && !active ? "strong" : ""} ${chat.title === DEFAULT_CHAT_TITLE ? "unnamed" : ""}`}>
            {chat.pinned && <Pin size={11} strokeWidth={2} className="pin-mark" aria-label="Pinned" />}
            {chat.side_status && <StatusDot status={chat.side_status} />}
            {chat.created_by_ai && <span className="ai-tag" title="Opened by the AI">AI</span>}
            {shared && <Users size={12} strokeWidth={STROKE} className="group-mark" aria-label="Shared chat" />}
            {chat.title}
          </span>
          <span className="small muted truncate block">{task && task.state !== "done" ? taskLine(task) : chat.preview ? `${prefix}${previewText(chat.preview)}` : "No messages yet"}</span>
        </span>
        <span className="row-meta">
          <span className="small muted">{listTime(chat.last_message_at)}</span>
          {!active && <UnreadBadge people={chat.unread_people} ai={chat.unread_ai} />}
        </span>
      </button>
      {!chat.is_main && (
        <Menu
          label={`Options for ${chat.title}`}
          align="end"
          className="row-menu"
          items={[
            { label: chat.pinned ? "Unpin" : "Pin to top", icon: chat.pinned ? <PinOff size={ICON_SM} strokeWidth={STROKE} /> : <Pin size={ICON_SM} strokeWidth={STROKE} />, onSelect: () => void setPinned(chat.id, meId, !chat.pinned) },
            { label: "Rename", icon: <Pencil size={ICON_SM} strokeWidth={STROKE} />, onSelect: () => onRename?.() },
            ...(canDelete ? ["divider" as const, { label: "Delete", danger: true, icon: <Trash2 size={ICON_SM} strokeWidth={STROKE} />, onSelect: () => onDelete?.() }] : []),
          ]}
          trigger={({ toggle, open }) => (
            <button type="button" className={`icon-btn row-more ${open ? "open" : ""}`} aria-label={`Options for ${chat.title}`} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
              <MoreHorizontal size={ICON_SM} strokeWidth={STROKE} />
            </button>
          )}
        />
      )}
    </li>
  );
}

function AccountCard() {
  const { me, openSettings } = useApp();
  const mcp = useMcpStatus();
  const update = useUpdate();
  const waiting = updateWaiting(update.state);
  const eraseApi = eraseBridge();
  return (
    <div className="account-card">
      <Menu
        label="Account"
        placement="above"
        align="start"
        width={220}
        className="account-menu"
        items={[
          ...(waiting ? [{ label: update.state!.status === "ready" ? "Update ready" : "Update available", icon: <Download size={ICON_SM} strokeWidth={STROKE} />, badge: <span className="mdot signin" role="img" aria-label="Update waiting" />, onSelect: () => openSettings("about") }] : []),
          { label: "Settings", icon: <Settings size={ICON_SM} strokeWidth={STROKE} />, onSelect: () => openSettings("account") },
          { label: "AI key", icon: <KeyRound size={ICON_SM} strokeWidth={STROKE} />, onSelect: () => openSettings("key") },
          { label: "MCP servers", icon: <Plug size={ICON_SM} strokeWidth={STROKE} />, badge: mcp.attention ? <McpAttentionDot /> : undefined, submenu: (close) => <McpFlyout s={mcp} close={close} /> },
          "divider",
          { label: "Log out", icon: <LogOut size={ICON_SM} strokeWidth={STROKE} />, onSelect: () => void supabase.auth.signOut() },
          // Desktop app only: it keeps data on this computer (session, shared folders, tool servers, panels). Nothing on the server changes.
          ...(eraseApi ? [{ label: "Erase Nido data on this computer…", icon: <Eraser size={ICON_SM} strokeWidth={STROKE} />, danger: true, onSelect: () => void eraseThisComputer(eraseApi, () => supabase.auth.signOut()) }] : []),
        ]}
        trigger={({ toggle, open }) => (
          <button type="button" className="account-btn" onClick={toggle} aria-haspopup="menu" aria-expanded={open}>
            <Avatar id={me.id} name={me.display_name} src={me.avatar_url} size={30} />
            <span className="grow">
              <span className="row-title truncate block">{me.display_name}</span>
              <span className="small muted truncate block">{me.email}</span>
            </span>
            {waiting && <span className="mdot signin" role="img" aria-label="Update waiting" />}
            <Settings size={ICON_SM} strokeWidth={STROKE} className="muted" aria-hidden />
          </button>
        )}
      />
    </div>
  );
}

/** A chat's last message for the list: a design marker (written by the app, maybe cut off) shows as "Design:". */
function previewText(text: string): string {
  const t = text.startsWith("⟦design") ? `Design: ${text.includes("⟧") ? text.slice(text.indexOf("⟧") + 1) : ""}` : withoutCards(text);
  return t.replace(/\s+/g, " ").trim();
}
