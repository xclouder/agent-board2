import { useEffect, useState, type CSSProperties } from "react";
import { useWindowDimensions } from "react-native";
import { chatFileDisplayPath, type ChatDiffFile, type ChatDiffPatch } from "./chatTurnDiff";
import { copyChatText } from "./chatWorkspaceClipboard";
import { Button, Dialog, palette, stageStyle } from "./ui";

const patchPageSize = 250;
const operation = { added: "新增", modified: "编辑", deleted: "删除", renamed: "重命名" };

export function ChatDiffDialog({ file, cwd, close, openFile }: {
  file: ChatDiffFile; cwd: string; close(): void; openFile(): void;
}) {
  const { height } = useWindowDimensions();
  const [wrap, setWrap] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"copied" | "failed">();
  const path = chatFileDisplayPath(file.path, cwd);
  const name = path.split("/").at(-1) || path;
  const raw = file.patches.map(({ edit }) => edit.patch).filter(Boolean).join("\n");
  const maxLine = file.patches.reduce((maximum, { diff }) => diff.hunks.reduce((last, hunk) =>
    Math.max(last, hunk.oldStart + hunk.oldCount - 1, hunk.start + hunk.count - 1), maximum), 1);
  const gutter = {
    ...styles.gutter,
    gridTemplateColumns: `repeat(2, ${Math.max(38, String(maxLine).length * 8 + 14)}px) 22px`,
  };
  const code: CSSProperties = { ...styles.code, ...(wrap && { whiteSpace: "pre-wrap", overflowWrap: "anywhere" }) };

  useEffect(() => {
    if (!copyStatus) return;
    const timer = setTimeout(() => setCopyStatus(undefined), 1800);
    return () => clearTimeout(timer);
  }, [copyStatus]);

  return <Dialog title={name} subtitle={path === name ? undefined : path} close={close} maxWidth={1180}
    height={Math.max(0, Math.min(height - 40, Math.round(height * 0.86)))}>
    <div style={styles.toolbar}>
      <div style={styles.counts} aria-label={`新增 ${file.added} 行，删除 ${file.removed} 行`}>
        <span style={styles.addedCount}>+{file.added}</span>
        <span style={styles.removedCount}>−{file.removed}</span>
      </div>
      <label style={styles.wrap}><input type="checkbox" checked={wrap} onChange={(event) => setWrap(event.target.checked)} />自动换行</label>
      {raw && <Button onPress={() => {
        void copyChatText(raw).then((copied) => { if (copied) setCopyStatus("copied"); }).catch(() => setCopyStatus("failed"));
      }}>{copyStatus === "copied" ? "已复制" : copyStatus === "failed" ? "复制失败，重试" : "复制差异"}</Button>}
      {!file.deleted && <Button onPress={openFile}>打开源文件</Button>}
    </div>
    <div role="region" aria-label={`${name} 的差异`} tabIndex={0} style={styles.viewport}>
      <div style={wrap ? undefined : styles.unwrapped}>
        <div style={styles.columnHeading} aria-hidden="true">
          <div style={gutter}><span>旧行</span><span>新行</span></div>
        </div>
        {file.patches.map((patch) => <DiffPatch key={patch.key} patch={patch} cwd={cwd}
          showOperation={file.patches.length > 1 || Boolean(patch.edit.previousPath)} gutter={gutter} code={code} />)}
      </div>
    </div>
  </Dialog>;
}

function DiffPatch({ patch, cwd, showOperation, gutter, code }: {
  patch: ChatDiffPatch; cwd: string; showOperation: boolean; gutter: CSSProperties; code: CSSProperties;
}) {
  const [limit, setLimit] = useState(patchPageSize);
  const { diff, edit } = patch;
  const firstHunk = diff.hunks[0];

  return <div>
    {showOperation && <div style={styles.notice}>
      {operation[edit.kind]} {edit.previousPath && `${chatFileDisplayPath(edit.previousPath, cwd)} → `}
      {chatFileDisplayPath(edit.path, cwd)}
    </div>}
    {firstHunk && <div style={styles.hunk}>
      @@ -{firstHunk.oldStart},{firstHunk.oldCount} +{firstHunk.start},{firstHunk.count} @@
    </div>}
    {diff.lines.slice(0, limit).map((line, index) => {
      if (line.kind === "separator") return <div key={index} style={styles.hunk}>{line.text}</div>;
      const added = line.kind === "added";
      const removed = line.kind === "removed";
      const backgroundColor = added ? stageStyle.done.soft : removed ? palette.errorBg : palette.paper;
      const color = added ? stageStyle.done.color : removed ? palette.danger : palette.muted;
      return <div key={index} style={{ ...styles.row, backgroundColor }}>
        <div style={{ ...gutter, backgroundColor, color }}>
          <span>{added ? undefined : line.oldNumber ?? line.number}</span><span>{removed ? undefined : line.number}</span>
          <span>{added ? "+" : removed ? "−" : ""}</span>
        </div>
        <code style={code}>{line.text}</code>
      </div>;
    })}
    {!diff.lines.length && (diff.binary ? <div style={styles.notice}>二进制文件变更</div>
      : edit.patch ? <pre style={code}>{edit.patch}</pre>
        : <div style={styles.notice}>此文件没有可显示的文本差异</div>)}
    {diff.lines.length > limit && <div style={{ ...styles.notice, position: "sticky", left: 0, width: "fit-content" }}>
      <Button onPress={() => setLimit((current) => current + patchPageSize)}>显示更多差异行</Button>
    </div>}
    {(edit.partial || diff.truncated || diff.incomplete) && <div style={styles.notice}>差异内容已截断</div>}
  </div>;
}

const mono = "Consolas, 'SFMono-Regular', Menlo, monospace";
const styles: Record<string, CSSProperties> = {
  toolbar: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 },
  counts: { display: "flex", gap: 8, marginRight: "auto", font: `600 13px ${mono}`, whiteSpace: "nowrap" },
  addedCount: { color: stageStyle.done.color, backgroundColor: stageStyle.done.soft, padding: "4px 8px", borderRadius: 5 },
  removedCount: { color: palette.danger, backgroundColor: palette.errorBg, padding: "4px 8px", borderRadius: 5 },
  wrap: { display: "flex", alignItems: "center", gap: 5, color: palette.secondary, fontSize: 13, cursor: "pointer" },
  viewport: { flex: 1, minHeight: 0, overflow: "auto", overscrollBehavior: "contain", border: `1px solid ${palette.edge}`,
    borderRadius: 8, backgroundColor: palette.paper },
  unwrapped: { width: "max-content", minWidth: "100%" },
  columnHeading: { position: "sticky", top: 0, zIndex: 2, backgroundColor: palette.canvas, borderBottom: `1px solid ${palette.edge}` },
  gutter: { position: "sticky", left: 0, zIndex: 1, display: "inline-grid", flexShrink: 0, backgroundColor: palette.canvas,
    boxShadow: `inset -1px 0 ${palette.edge}`, textAlign: "center", color: palette.muted, font: `12px/22px ${mono}`, userSelect: "none" },
  row: { display: "flex", minHeight: 22 },
  code: { margin: 0, padding: "0 12px", minWidth: 0, color: palette.ink, font: `13px/22px ${mono}`, whiteSpace: "pre", tabSize: 4 },
  hunk: { backgroundColor: palette.accentSoft, color: palette.accent, padding: "3px 12px",
    font: `12px/20px ${mono}`, whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  notice: { padding: "8px 12px", color: palette.secondary, backgroundColor: palette.canvas, fontSize: 13, overflowWrap: "anywhere" },
};
