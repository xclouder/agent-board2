import { useEffect, type ReactNode } from "react";
import { ComposerIcon } from "./ComposerIcons";
import { describeDesktopToolRun } from "./desktopChatToolActivity";
import { ChatFindText } from "./desktopChatFind";
import type { DesktopChatWorkRun, MobileChatMessage } from "./mobileChatTurns";
import { palette } from "./ui";

export function DesktopChatToolRun({ run, open, temporary, setOpen, highlight, blocked, onReadHistory, renderEntry, searchIndex, searchSource }: {
  run: DesktopChatWorkRun; open: boolean; temporary?: boolean; setOpen(id: string, open: boolean): void;
  highlight?: string; blocked: boolean; searchIndex?: number; searchSource?: string;
  onReadHistory(): void;
  renderEntry(entry: MobileChatMessage, insideToolRun?: boolean): ReactNode;
}) {
  const selected = run.work.some((entry) => entry.id === highlight);
  useEffect(() => {
    if (selected) setOpen(run.id, true);
  }, [run.id, selected, setOpen]);
  const live = run.live && !blocked;
  const { title, latest, icon, failed, interrupted, succeeded } = describeDesktopToolRun(run.work, live);
  const searchable = searchIndex !== undefined;
  return <div data-chat-find-temporary={temporary ? "" : undefined}>
    <button type="button" aria-expanded={open} aria-live="polite" data-chat-tool-run-state={live ? "live" : "settled"}
      data-chat-find-message={searchable ? run.id : undefined} data-chat-find-index={searchIndex} data-chat-find-source={searchSource}
      onClick={() => {
        if (!open && !live) onReadHistory();
        setOpen(run.id, !open);
      }} style={{
        display: "flex", alignItems: "baseline", width: "100%", minHeight: 26, border: 0, borderRadius: 5, padding: "2px 0",
        background: "transparent", cursor: "pointer", gap: 6, textAlign: "left", color: live ? palette.ink : palette.muted, font: "inherit",
      }}>
      <span style={{ alignSelf: "flex-start", display: "flex", marginTop: 3 }}><ComposerIcon name={icon} size={14} color={palette.muted} /></span>
      <span style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", minWidth: 0,
        overflow: "hidden", overflowWrap: "anywhere", fontSize: 13, lineHeight: "19px" }}><ChatFindText enabled={searchable}>{title}</ChatFindText></span>
      {failed > 0 && <span style={{ whiteSpace: "nowrap", fontSize: 12, color: palette.danger }}>· <ChatFindText enabled={searchable}>{`${failed} 个失败`}</ChatFindText></span>}
      {interrupted > 0 && <span style={{ whiteSpace: "nowrap", fontSize: 12 }}>· <ChatFindText enabled={searchable}>{`${interrupted} 已中断`}</ChatFindText></span>}
      {!live && succeeded && <span style={{ alignSelf: "flex-start", display: "flex", marginTop: 4 }}>
        <ComposerIcon name="check" size={12} color={palette.muted} />
      </span>}
      {latest && <span title={latest} style={{
        minWidth: 0, whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden", fontSize: 12, color: palette.muted,
      }}><ChatFindText enabled={searchable}>{latest}</ChatFindText></span>}
    </button>
    {open && <div data-chat-tool-run-members="" style={{ marginInlineStart: 7, borderInlineStart: `1px solid ${palette.edge}`, paddingInlineStart: 11 }}>
      {run.work.map((entry) => <div key={entry.id}>{renderEntry(entry, true)}</div>)}
    </div>}
  </div>;
}
