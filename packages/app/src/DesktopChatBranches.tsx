import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import type { BoardClient } from "@agentboard2/client";
import { validWorkspaceBranchName, type Params, type Results, type WorkspaceLocalBranches } from "@agentboard2/protocol";
import { ComposerIcon } from "./ComposerIcons";
import { palette } from "./ui";

type BranchRow = { key: string; label: string; kind: "local" | "remote" | "new"; current?: boolean; head?: string;
  branch: string; occupied?: string; committedAt?: number };

function branchRows(data: WorkspaceLocalBranches, query: string) {
  const name = query.trim();
  const needle = name.toLowerCase();
  const local = new Set(data.branches.map(({ name }) => name));
  const locals = data.branches.map<BranchRow>(({ name, head, occupiedPath, committedAt }) => ({ key: `local/${name}`,
    branch: name, label: name, kind: "local", head, current: name === data.current.branch, occupied: occupiedPath, committedAt }));
  const rank = (row: BranchRow) => row.current ? 0 : row.label === name ? 1 : row.label.toLowerCase().startsWith(needle) ? 2 : 3;
  const rows = locals.filter((row) => row.current || row.label.toLowerCase().includes(needle))
    .sort((a, b) => rank(a) - rank(b) || (b.committedAt ?? 0) - (a.committedAt ?? 0)).slice(0, 50);
  const remotes = (data.details?.remotes ?? []).filter((ref) => !local.has(ref.localName));
  for (const { name, localName, head } of remotes) {
    if (rows.length >= 99) break;
    if (name.toLowerCase().includes(needle)) rows.push({ key: `remote/${name}`, branch: localName, label: name, kind: "remote", head });
  }
  if (data.details && data.current.head && validWorkspaceBranchName(name) && !local.has(name) &&
      !remotes.some((ref) => ref.name === name || ref.localName === name)) {
    rows.push({ key: `new/${name}`, branch: name, kind: "new", label: `从 ${data.current.branch ?? "当前提交"} 创建分支 ${name}`, head: data.current.head });
  }
  return rows;
}

export function DesktopChatBranches({ client, taskId, details, active, observe, landed, openWorkspace, copy, close }: {
  client: BoardClient; taskId: string; details: boolean; active: boolean;
  observe(current: WorkspaceLocalBranches["current"]): void;
  landed(result: Results["chat.workspace.switchBranch"]): void;
  openWorkspace(path: string): (() => void) | undefined;
  copy(value: string): void; close(): void;
}) {
  const [data, setData] = useState<WorkspaceLocalBranches>();
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const life = useRef(false);
  const feedback = useRef({ observe, landed });
  feedback.current = { observe, landed };
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    life.current = true;
    setData(undefined);
    setError(undefined);
    void client.call("chat.workspace.branches", { taskId, ...(details ? { details: true } : {}) }).then((data) => {
      if (!live) return;
      setData(data);
      feedback.current.observe(data.current);
    }).catch((error: unknown) => { if (live) setError(error instanceof Error ? error.message : String(error)); });
    return () => { live = false; life.current = false; };
  }, [client, taskId, details, attempt]);

  const rows = data ? branchRows(data, query) : [];
  const blocker = active ? "请等待此对话完成当前回合" : data?.blocked;
  const dirty = data?.details?.dirty;
  const available = rows.filter((row) => !row.current && !pending &&
    (row.occupied ? Boolean(openWorkspace(row.occupied)) : !blocker && (!dirty || row.kind === "new")));
  const selectedIndex = Math.max(0, available.findIndex(({ key }) => key === highlighted));
  const selected = available[selectedIndex];
  useEffect(() => {
    if (selected) list.current?.querySelector('[data-highlighted="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected?.key]);

  async function choose(row: BranchRow) {
    if (row.current || inFlight.current || !data || !row.head) return;
    if (row.occupied) { const open = openWorkspace(row.occupied); if (open) { close(); open(); } return; }
    if (blocker || dirty && row.kind !== "new") return;
    inFlight.current = true;
    setPending(true);
    setError(undefined);
    const source: Params<"chat.workspace.switchBranch">["source"] = row.kind === "new" ? { kind: "new" }
      : row.kind === "remote" ? { kind: "remote", name: row.label } : undefined;
    try {
      const result = await client.call("chat.workspace.switchBranch", { taskId, branch: row.branch, targetHead: row.head, current: data.current, source });
      feedback.current.landed(result);
      if (life.current) close();
    } catch (error) {
      if (life.current) setError(error instanceof Error ? error.message : String(error));
    } finally {
      inFlight.current = false;
      if (life.current) setPending(false);
    }
  }

  return <div data-testid="desktop-chat-branch-picker" style={picker}>
    <div style={search}>
      <ComposerIcon name="search" size={15} />
      <input autoFocus role="combobox" aria-label="搜索分支" aria-expanded aria-controls={listId}
        aria-activedescendant={selected ? `${listId}-${rows.indexOf(selected)}` : undefined}
        value={query} placeholder="搜索分支" style={input} onChange={(event) => { setQuery(event.currentTarget.value); setHighlighted(undefined); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !available.length) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault(); event.stopPropagation();
            setHighlighted(available[(selectedIndex + (event.key === "ArrowDown" ? 1 : -1) + available.length) % available.length].key);
          } else if (event.key === "Enter" && selected) {
            event.preventDefault(); event.stopPropagation(); void choose(selected);
          }
        }} />
    </div>
    {(blocker || dirty || pending || error) && <div role="status" style={status}>
      {pending ? "正在切换分支…" : error ?? blocker ?? "请先提交或处理未提交的改动，再切换分支。"}
      {error && !pending && <button type="button" style={retry} onClick={() => setAttempt((value) => value + 1)}>刷新</button>}
    </div>}
    <div ref={list} role="listbox" id={listId} aria-label="工作区分支" style={{ minHeight: 0, overflowY: "auto", padding: 4 }}>
      {!data && !error && <div role="status" style={status}>正在加载分支…</div>}
      {data && !rows.length && <div style={status}>没有匹配的分支</div>}
      {rows.map((row, index) => {
        const open = row.occupied && openWorkspace(row.occupied);
        const canSelect = available.includes(row);
        const highlighted = selected === row;
        const extra = open ? "打开工作区" : row.occupied ? `已在 ${row.occupied} 检出` : row.kind === "remote" ? "远端" : undefined;
        const style: CSSProperties = { ...option, background: highlighted ? palette.accentSoft : "transparent" };
        if (row.current) return <div key={row.key} role="option" id={`${listId}-${index}`} aria-label={`${row.label}，当前分支`}
          aria-selected={false} style={style}>
          <span style={nameStyle}>{row.label}</span>
          <button type="button" aria-label="复制分支名" title="复制分支名" style={iconButton} onClick={() => copy(row.branch)}><ComposerIcon name="copy" size={14} /></button>
          <ComposerIcon name="check" size={14} />
        </div>;
        return <button type="button" role="option" tabIndex={-1} id={`${listId}-${index}`} key={row.key} aria-selected={highlighted}
          data-highlighted={highlighted} disabled={!canSelect} onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => { if (canSelect) setHighlighted(row.key); }} onClick={() => void choose(row)}
          title={row.occupied ?? row.label} style={{ ...style, opacity: canSelect ? 1 : 0.55, cursor: canSelect ? "pointer" : "default" }}>
          <span style={nameStyle}>{row.label}</span>
          {extra && <span style={{ fontSize: 11, color: palette.secondary, maxWidth: "54%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{extra}</span>}
        </button>;
      })}
    </div>
  </div>;
}

const picker: CSSProperties = { background: palette.paper, color: palette.ink, display: "flex", flexDirection: "column", maxHeight: 328, minHeight: 0 };
const search: CSSProperties = { display: "flex", alignItems: "center", padding: "8px 10px", gap: 7, borderBottom: `1px solid ${palette.edge}` };
const input: CSSProperties = { flex: 1, minWidth: 0, border: 0, background: "transparent", color: palette.ink, outlineColor: palette.accent, font: "inherit", fontSize: 13 };
const option: CSSProperties = { width: "100%", minWidth: 0, minHeight: 30, display: "flex", alignItems: "center", gap: 6,
  border: 0, borderRadius: 5, padding: "3px 8px", fontFamily: "inherit", fontSize: 13, color: palette.ink, textAlign: "left", boxSizing: "border-box" };
const nameStyle: CSSProperties = { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const status: CSSProperties = { padding: "7px 10px", fontSize: 12, color: palette.secondary, background: palette.canvas };
const iconButton: CSSProperties = { flexShrink: 0, display: "grid", placeItems: "center", border: 0, background: "none", cursor: "pointer", padding: 3 };
const retry: CSSProperties = { marginLeft: 6, border: 0, background: "none", color: palette.accent, font: "inherit", cursor: "pointer" };
