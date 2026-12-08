import type { GitHubLinkItem, GitHubLinkTarget } from "@agentboard2/protocol";
import { ComposerIcon } from "./ComposerIcons";
import { palette } from "./ui";

const badge = {
  open: { text: "开放", color: "#247453", background: "#e0f3e9", border: "#a8d6bf" },
  closed: { text: "已关闭", color: "#a63646", background: "#fff1f2", border: "#e9b9c0" },
  merged: { text: "已合并", color: "#7040a5", background: "#f2eaff", border: "#dcccfa" },
  draft: { text: "草稿", color: palette.muted, background: palette.canvas, border: palette.edge },
};
let relativeTime: Intl.RelativeTimeFormat | undefined;
const pill = { fontSize: 11, lineHeight: "17px", padding: "0 6px", borderRadius: 12 } as const;
const row = { display: "flex", alignItems: "center", flexWrap: "wrap", columnGap: 6, rowGap: 3, fontSize: 12, color: palette.muted } as const;

function lastUpdated(raw?: string): string | undefined {
  if (!raw) return;
  const minutes = Math.round((Date.parse(raw) - Date.now()) / 60_000);
  if (!Number.isFinite(minutes)) return;
  const time = relativeTime ??= new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" });
  if (Math.abs(minutes) < 60) return "更新于 " + time.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  return "更新于 " + (Math.abs(hours) < 24 ? time.format(hours, "hour") : time.format(Math.round(hours / 24), "day"));
}

export function GitHubLinkCard({ target, item, failed, retrying, retry }: {
  target: GitHubLinkTarget; item?: GitHubLinkItem; failed: boolean; retrying?: boolean; retry(): void;
}) {
  const repository = target.repository.owner + "/" + target.repository.name;
  const status = item?.target.type === "issue" && item.state === "closed"
    ? { text: badge.closed.text, color: palette.ink, background: palette.canvas, border: palette.edge }
    : item && badge[item.state];
  const updated = lastUpdated(item?.updatedAt);
  const avatar = item?.avatarDataUrl && /^data:image\/(?:png|jpeg|gif|webp|avif);base64,/iu.test(item.avatarDataUrl) ? item.avatarDataUrl : undefined;
  const diff = item?.target.type === "pr" && Boolean(item.additions || item.deletions);
  return <>
    <div data-chat-github-preview="" style={row}>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="currentColor" style={{ flexShrink: 0 }}>
        <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
      </svg>
      <span title={repository} style={{ minWidth: 0, maxWidth: "80%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{repository}</span>
      <span style={{ fontFamily: "monospace" }}>#{target.number}</span>
      {status && <span style={{ ...pill, marginLeft: "auto", color: status.color, background: status.background,
        border: `1px solid ${status.border}` }}>{status.text}</span>}
    </div>
    {item ? <>
      <div style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden",
        fontSize: 14, fontWeight: 600, lineHeight: "19px" }}>{item.title}</div>
      {item.labels.length > 0 && <div style={row}>
        {item.labels.map((label, index) => <span key={index} title={label} style={{ ...pill, border: `1px solid ${palette.edge}`,
          maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>)}
      </div>}
      <div style={{ ...row, rowGap: 2 }}>
        {item.author && <>
          {avatar ? <img src={avatar} alt="" style={{ width: 16, height: 16, borderRadius: "50%" }} /> : <ComposerIcon name="user" size={16} />}
          <span>{item.author}</span>
        </>}
        {updated && <>{item.author && <span aria-hidden="true">·</span>}<span>{updated}</span></>}
        {item.comments !== undefined && <>
          {(updated || item.author) && <span aria-hidden="true">·</span>}
          <span>{item.comments} 条评论</span>
        </>}
        {diff && <>
          {(updated || item.author) && <span aria-hidden="true">·</span>}
          <span style={{ color: "#247453", fontVariantNumeric: "tabular-nums" }}>+{item.additions ?? 0}</span>
          <span style={{ color: palette.danger, fontVariantNumeric: "tabular-nums" }}>-{item.deletions ?? 0}</span>
        </>}
      </div>
    </> : failed ? <div style={row}>
      <span>预览不可用</span>
      <button type="button" aria-disabled={retrying || undefined} aria-busy={retrying || undefined} onClick={retrying ? undefined : retry}
        style={{ background: "transparent", border: 0, padding: 0, font: "inherit", color: retrying ? palette.muted : palette.accent,
          textDecoration: "underline", cursor: retrying ? "default" : "pointer" }}>重试</button>
      <kbd title="聚焦链接后按 R 重试" style={{ ...pill, border: `1px solid ${palette.edge}`, borderRadius: 4 }}>R</kbd>
    </div> : <div aria-label="正在加载 GitHub 预览" style={{ display: "grid", gap: 6 }}>
      {[90, 50, 33].map((width) => <div key={width} style={{ width: `${width}%`, height: 11, borderRadius: 3, background: palette.canvas }} />)}
    </div>}
  </>;
}
