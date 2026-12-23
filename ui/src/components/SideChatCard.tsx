import { modelName, type ChatMessage, type ChatSummary } from "@mc/shared";
import { ArrowUpRight, ClipboardCheck, GitBranch } from "lucide-react";
import { useState } from "react";
import { api } from "../api.ts";
import { notifyChanged } from "../data.tsx";
import { briefPreview, isSideChatNote, isSideChatOffer, keyOwner, SIDE_STATUS_LABEL, sideCardStatus } from "../lib/sideChat.ts";
import { navigate } from "../lib/router.ts";
import { SavedLines } from "./ContextUi.tsx";
import { Markdown } from "./Markdown.tsx";
import { Button, ICON_SM, STROKE, useToast } from "./kit.tsx";

/** A small coloured dot for where a side chat stands. */
export function StatusDot({ status }: { status: keyof typeof SIDE_STATUS_LABEL }) {
  return <span className={`status-dot ${status}`} role="img" aria-label={SIDE_STATUS_LABEL[status]} />;
}

/**
 * A side chat the AI opened, as it shows up in a chat:
 *  - in the Project chat, a card with the side chat's title, how it is going, whose key it uses, and Open;
 *    or, in "Ask first" mode, an offer that only the person it was for can answer;
 *  - in the side chat itself, the note it started from (what the AI wrote as the brief), with a way back.
 * Everything on it was written by the AI, never by a person, and the card says so.
 */
export function SideChatCard({ m, meId, names, projectId, sideChats }: { m: ChatMessage; meId: string; names: Map<string, string>; projectId: string | undefined; sideChats: ChatSummary[] | undefined }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const owner = keyOwner(m, names);
  const title = m.meta.title ?? "Side chat";
  const open = (chatId: string) => projectId && navigate({ name: "project", projectId, chatId });

  if (isSideChatNote(m)) {
    return (
      <div className="side-card note">
        <div className="side-head">
          <GitBranch size={ICON_SM} strokeWidth={STROKE} aria-hidden />
          <span className="grow small">
            <b>Opened from the Project chat</b> by the AI for {owner}
          </span>
          {projectId && (
            <Button size="sm" variant="ghost" onClick={() => navigate({ name: "project", projectId, chatId: null })}>
              View Project chat
            </Button>
          )}
        </div>
        <p className="small side-brief">{m.content}</p>
        <p className="small muted">Written by the AI. It uses {owner}'s key.</p>
      </div>
    );
  }

  if (isSideChatOffer(m)) {
    const mine = m.meta.paid_by === meId;
    async function accept() {
      setBusy(true);
      try {
        const { chatId } = await api.openSideChat(m.id);
        notifyChanged();
        open(chatId);
      } catch (e) {
        toast.push(e instanceof Error ? e.message : "Could not open the side chat.", "error");
        setBusy(false);
      }
    }
    async function decline() {
      setBusy(true);
      try {
        await api.dismissSideChat(m.id);
      } catch (e) {
        toast.push(e instanceof Error ? e.message : "Could not do that.", "error");
        setBusy(false);
      }
    }
    return (
      <div className="side-card offer">
        <div className="side-head">
          <GitBranch size={ICON_SM} strokeWidth={STROKE} aria-hidden />
          <span className="grow small">
            <b>The AI suggests a side chat:</b> {title}
          </span>
        </div>
        <p className="small side-brief">{briefPreview(m.content)}</p>
        {mine ? (
          <div className="side-actions">
            <Button size="sm" variant="primary" busy={busy} onClick={() => void accept()}>
              Open it
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void decline()}>
              Not now
            </Button>
            <span className="small muted">Uses your key.</span>
          </div>
        ) : (
          <p className="small muted">Waiting for {owner} to decide.</p>
        )}
      </div>
    );
  }

  const chat = m.meta.chat_id ? sideChats?.find((c) => c.id === m.meta.chat_id) : undefined;
  const status = sideCardStatus(m, chat);
  return (
    <div className="side-card">
      <div className="side-head">
        <GitBranch size={ICON_SM} strokeWidth={STROKE} aria-hidden />
        <span className="grow small truncate">
          <b>Side chat:</b> {chat?.title ?? title}
        </span>
        <span className="side-status small">
          <StatusDot status={status} /> {SIDE_STATUS_LABEL[status]}
        </span>
        {chat && (
          <Button size="sm" onClick={() => open(chat.id)}>
            Open <ArrowUpRight size={ICON_SM} strokeWidth={STROKE} aria-hidden />
          </Button>
        )}
      </div>
      <p className="small muted">Opened by the AI for {owner} · uses {owner}'s key</p>
    </div>
  );
}

/**
 * What a side chat reported, as a card. In the Project chat it is the report itself: what was decided and made, which side chat it
 * came from, and whose key the AI used. Inside the side chat it is the confirmation that the report was sent.
 * The AI wrote it from the side chat and may have missed things; the card says so.
 */
export function ReportCard({ m, meId: _meId, names, projectId, sideChats, inProjectChat }: { m: ChatMessage; meId: string; names: Map<string, string>; projectId: string | undefined; sideChats: ChatSummary[] | undefined; inProjectChat: boolean }) {
  const [open, setOpen] = useState(false);
  const owner = keyOwner(m, names);
  const title = m.meta.title ?? "Side chat";

  if (!inProjectChat) {
    return (
      <div className="side-card note">
        <div className="side-head">
          <ClipboardCheck size={ICON_SM} strokeWidth={STROKE} aria-hidden />
          <span className="grow small">
            <b>Reported to the Project chat</b>
          </span>
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? "Hide report" : "Show report"}
          </Button>
          {projectId && (
            <Button size="sm" variant="ghost" onClick={() => navigate({ name: "project", projectId, chatId: null })}>
              View Project chat
            </Button>
          )}
        </div>
        {open && <Markdown text={m.content} />}
      </div>
    );
  }

  const chat = m.meta.chat_id ? sideChats?.find((c) => c.id === m.meta.chat_id) : undefined;
  return (
    <div className="side-card report">
      <div className="side-head">
        <ClipboardCheck size={ICON_SM} strokeWidth={STROKE} aria-hidden />
        <span className="grow small truncate">
          <b>Report from side chat:</b> {chat?.title ?? title}
        </span>
        {chat && projectId ? (
          <Button size="sm" onClick={() => navigate({ name: "project", projectId, chatId: chat.id })}>
            Open side chat <ArrowUpRight size={ICON_SM} strokeWidth={STROKE} aria-hidden />
          </Button>
        ) : (
          <span className="small muted">Side chat deleted</span>
        )}
      </div>
      <div className="side-report">
        <Markdown text={m.content} />
      </div>
      <p className="small muted">
        Written by the AI{m.model ? ` (${modelName(m.model)})` : ""} for {owner}, using {owner}'s key. It may miss details.
      </p>
      {!!m.meta.context?.length && <SavedLines messageId={m.id} saves={m.meta.context} />}
    </div>
  );
}
