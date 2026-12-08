import { useMemo, useState } from "react";
import { ChatFindText } from "./desktopChatFind";
import { palette } from "./ui";

const previewLength = 4000;
const runningOutputLimit = 16 * 1024;
const byteUnits = ["B", "KB", "MB", "GB", "TB", "PB"];

function formatOutputBytes(bytes: number) {
  let unit = 0;
  while (bytes >= 1024 && unit < byteUnits.length - 1) {
    bytes /= 1024;
    unit++;
  }
  const precision = unit === 0 || bytes >= 100 ? 0 : bytes >= 10 ? 1 : 2;
  return `${bytes.toFixed(precision)} ${byteUnits[unit]}`;
}

function runningToolOutput(text: string, totalBytes?: number) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= runningOutputLimit) return text;
  let end = runningOutputLimit;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return `${new TextDecoder().decode(bytes.subarray(0, end))}\n… (${totalBytes ?? bytes.length} bytes)`;
}

export function DesktopChatToolOutput({ text, failed, searchMatch, command, totalBytes, running }: {
  text: string; failed: boolean; searchMatch?: boolean; command?: boolean; totalBytes?: number; running?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const output = useMemo(() => running && !searchMatch ? runningToolOutput(text, totalBytes) : text, [running, searchMatch, text, totalBytes]);
  const clipped = !command && !expanded && !searchMatch && output.length > previewLength;
  const visibleText = clipped ? output.slice(0, previewLength - 1).replace(/[\uD800-\uDBFF]$/u, "") + "…" : output;
  const shownBytes = !running && !clipped && totalBytes !== undefined ? new TextEncoder().encode(text).length : undefined;
  return <div data-chat-code-block={command ? undefined : ""} data-chat-code-copy={clipped ? output : undefined}
    style={{ margin: command ? "4px 0 3px 22px" : "4px 0 6px 22px" }}>
    <pre tabIndex={0} aria-label={command ? "完整命令" : "工具输出"} data-chat-code-source="" style={{
      margin: 0, maxHeight: 256, overflow: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text",
      background: palette.canvas, border: `1px solid ${palette.edge}`, borderRadius: 9, padding: "8px",
      font: "12px/16px Consolas, monospace", color: failed ? palette.danger : palette.ink,
    }}><ChatFindText enabled>{visibleText}</ChatFindText></pre>
    {shownBytes !== undefined && totalBytes !== undefined && <p style={{ margin: "4px 0 0", fontSize: 12, color: palette.muted }}>
      正在显示 {formatOutputBytes(totalBytes)} 中的 {formatOutputBytes(shownBytes)}
    </p>}
    {clipped && <button type="button" onClick={() => setExpanded(true)} style={{
      background: "transparent", border: 0, color: palette.accent, fontSize: 12, padding: "5px 3px", cursor: "pointer",
    }}>显示完整输出</button>}
  </div>;
}
