import { useContext, useEffect, useState, type CSSProperties } from "react";
import { chatFindPattern } from "@agentboard2/protocol";
import { ChatDiffPatchBody } from "./ChatDiffPatchBody";
import { ComposerIcon } from "./ComposerIcons";
import { DesktopChatContext } from "./DesktopChatContextMenu";
import { ChatFindText } from "./desktopChatFind";
import { chatFileDisplayPath, type ChatDiffPatch } from "./chatTurnDiff";
import { chatFileTargetHref } from "./desktopChatFileLink";
import { copyChatText } from "./chatWorkspaceClipboard";
import { palette, stageStyle } from "./ui";

const editLabels = {
  added: { verb: "添加了", icon: "filePlus" },
  modified: { verb: "编辑了", icon: "fileEdit" },
  deleted: { verb: "删除了", icon: "fileMinus" },
  renamed: { verb: "重命名了", icon: "fileEdit" },
} as const;

export function DesktopChatFilePatch({ patch, cwd, openFile, open, setOpen, searchable, searchQuery, revealSearchMatch }: {
  patch: ChatDiffPatch; cwd: string; openFile(path: string): void; open: boolean; setOpen(open: boolean): void;
  searchable?: boolean; searchQuery?: string; revealSearchMatch?: boolean;
}) {
  const context = useContext(DesktopChatContext);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const { edit, diff } = patch;
  const { verb, icon } = editLabels[edit.kind];
  const name = chatFileDisplayPath(edit.path, cwd);
  const baseName = name.split("/").at(-1) ?? name;
  const previousName = edit.previousPath && chatFileDisplayPath(edit.previousPath, cwd).split("/").at(-1);
  const search = searchQuery && chatFindPattern(searchQuery);
  const findPath = search && edit.path.search(search) >= 0;
  const findPreviousPath = search && edit.previousPath && edit.previousPath.search(search) >= 0;
  const findBody = Boolean(search && (diff.lines.length ? diff.lines.some(({ kind, text }) =>
    kind !== "separator" && text.search(search) >= 0) : !diff.binary && edit.patch && edit.patch.search(search) >= 0));
  const canExpand = Boolean(edit.patch || edit.partial);
  const expanded = canExpand && (open || findBody && revealSearchMatch === true);
  const toggle = () => setOpen(!expanded);
  const href = edit.kind === "deleted" ? undefined : chatFileTargetHref({ path: edit.path });
  const title = <ChatFindText enabled={searchable}>{findPath ? edit.path : baseName}</ChatFindText>;
  const copyPatch = () => {
    const text = diff.lines.length ? diff.lines.flatMap(({ kind, text }) =>
      kind === "separator" ? [] : [`${kind === "added" ? "+" : kind === "removed" ? "-" : " "}${text}`]).join("\n") : edit.patch;
    if (text) void copyChatText(text).then(setCopied).catch(() => {});
  };
  const disclosure = <><ComposerIcon name={icon} size={15} /><span>{verb}</span></>;

  return <div data-chat-file-patch="" data-chat-file-path={edit.path} style={{ minWidth: 0 }}>
    <div data-chat-file-patch-row="" style={{ display: "flex", alignItems: "center", gap: 7, minHeight: 30, fontSize: 13 }}>
      {canExpand ? <button type="button" aria-label={`${verb} ${name}`} aria-expanded={expanded} onClick={toggle}
        style={button}>{disclosure}</button> : <span style={{ ...button, cursor: "default" }}>{disclosure}</span>}
      {edit.previousPath && <>
        <span title={edit.previousPath} style={{ ...ellipsis, color: palette.muted, textDecoration: "line-through" }}>
          <ChatFindText enabled={searchable}>{findPreviousPath ? edit.previousPath : previousName}</ChatFindText>
        </span>
        <span aria-hidden="true" style={{ color: palette.muted }}>→</span>
      </>}
      {edit.kind === "deleted" ? <span title={edit.path} style={ellipsis}>{title}</span>
        : <a role="link" tabIndex={0} aria-label={edit.path} data-chat-link={href} title={edit.path}
          style={{ ...ellipsis, cursor: "pointer", color: palette.accent }}
          onClick={(event) => href && context ? context.activateLink(event, href) : openFile(edit.path)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            event.stopPropagation();
            if (href && context) context.activateLink(event, href);
            else openFile(edit.path);
          }}>{title}</a>}
      {(diff.added > 0 || diff.removed > 0) && <span style={{ display: "flex", gap: 4, whiteSpace: "nowrap", fontSize: 12 }}>
        {diff.added > 0 && <span style={{ color: stageStyle.done.color }}>+{diff.added}</span>}
        {diff.removed > 0 && <span style={{ color: palette.danger }}>−{diff.removed}</span>}
      </span>}
      {(edit.partial || diff.truncated || diff.incomplete) && <span style={{ color: palette.muted, fontSize: 12 }}>差异已截断</span>}
      {canExpand && <button type="button" onClick={toggle} tabIndex={-1} aria-label={`查看差异 ${name}`} aria-expanded={expanded}
        style={{ ...button, transform: expanded ? undefined : "rotate(-90deg)" }}><ComposerIcon name="chevron" size={14} /></button>}
      {edit.patch && <button type="button" data-chat-file-patch-copy="" aria-label={copied ? "已复制" : "复制差异"}
        onClick={copyPatch}
        style={{ ...button, marginLeft: "auto", padding: 3 }}><ComposerIcon name={copied ? "check" : "copy"} size={14} /></button>}
    </div>
    <ChatDiffPatchBody desktop patch={patch} name={name} open={expanded} searchable={searchable} searchMatch={findBody} />
  </div>;
}

const button: CSSProperties = { display: "inline-flex", gap: 7, alignItems: "center", padding: 0, border: 0,
  background: "transparent", cursor: "pointer", color: palette.muted, whiteSpace: "nowrap", font: "inherit", fontSize: 13 };
const ellipsis: CSSProperties = { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
