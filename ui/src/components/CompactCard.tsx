import { modelName, type ChatMessage } from "@mc/shared";
import { Copy, FoldVertical, MoreHorizontal, Undo2 } from "lucide-react";
import { useState } from "react";
import { compactRange } from "../lib/compactCard.ts";
import { SavedLines } from "./ContextUi.tsx";
import { EggLoader } from "./EggLoader.tsx";
import { Markdown } from "./Markdown.tsx";
import { Button, ICON_SM, IconButton, Menu, STROKE } from "./kit.tsx";

/**
 * The AI's summary of the older part of a chat (a "compact" message), in the timeline at the place it was written.
 * The newest card is the one the AI reads; older cards stay as history. The original messages are never removed.
 */
export function CompactCard({ m, history, canUndo, onUndo, onCopy }: { m: ChatMessage; history: boolean; canUndo: boolean; onUndo: () => void; onCopy: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const count = m.meta.count ?? 0;
  if (m.status === "streaming") {
    return (
      <div className="compact-card working" role="status">
        <EggLoader size={20} />
        <span className="small muted">Compacting {count} earlier {count === 1 ? "message" : "messages"}…</span>
      </div>
    );
  }
  const range = compactRange(m.meta.since, m.meta.until);
  const what = [`${count} earlier ${count === 1 ? "message" : "messages"}`, range, m.model ? modelName(m.model) : ""].filter(Boolean).join(" · ");
  return (
    <div className={`compact-card ${history ? "history" : ""}`}>
      <div className="compact-head">
        <FoldVertical size={ICON_SM} strokeWidth={STROKE} aria-hidden />
        <span className="grow small">
          <b>{history ? "Older summary" : "Compacted"}:</b> {what}
          {history ? " · history only" : ""}
        </span>
        <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? "Hide summary" : "Show summary"}
        </Button>
        <Menu
          label="Summary options"
          align="end"
          items={[
            { label: "Copy summary", icon: <Copy size={ICON_SM} strokeWidth={STROKE} />, onSelect: () => onCopy(m.content) },
            ...(canUndo && !history ? [{ label: "Undo compaction", icon: <Undo2 size={ICON_SM} strokeWidth={STROKE} />, onSelect: onUndo }] : []),
          ]}
          trigger={({ toggle, open: menuOpen }) => (
            <IconButton label="Summary options" onClick={toggle} active={menuOpen} aria-haspopup="menu" aria-expanded={menuOpen}>
              <MoreHorizontal size={ICON_SM} strokeWidth={STROKE} />
            </IconButton>
          )}
        />
      </div>
      {open && (
        <div className="compact-body">
          <Markdown text={m.content} />
          <p className="small muted">Written by AI. May miss details. Original messages are still above.</p>
        </div>
      )}
      {!!m.meta.context?.length && <SavedLines messageId={m.id} saves={m.meta.context} />}
    </div>
  );
}
