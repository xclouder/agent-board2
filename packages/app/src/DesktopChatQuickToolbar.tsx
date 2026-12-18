import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { BoardClient } from "@agentboard2/client";
import type { ChatQuickCommandSummary, ProviderInfo } from "@agentboard2/protocol";
import { ComposerIcon, ProviderIcon } from "./ComposerIcons";
import { ComposerPopover } from "./ComposerPopover";
import { palette } from "./ui";
import type { useDesktopChatQuickCommands } from "./useDesktopChatQuickCommands";

type Commands = ReturnType<typeof useDesktopChatQuickCommands>;

export function DesktopChatQuickToolbar({ commands, host, projectId, projectLabel, providers }: {
  commands: Commands; host: BoardClient; projectId: string; projectLabel: string; providers: readonly ProviderInfo[];
}) {
  const recent = commands.recent;
  const runLabel = recent && `运行快捷命令：${recent.label}`;
  const menuLabel = recent ? "更多快捷命令" : "快捷命令";
  return <div data-chat-quick-toolbar style={{ display: "flex", flexShrink: 0, alignItems: "center",
    border: `1px solid ${palette.edge}`, borderRadius: 6 }}>
    {recent && <button type="button" className="ab2-chat-quick-button" style={{ ...button, padding: "0 6px" }}
      disabled={!commands.canRun(recent)} aria-label={runLabel} title={recent.preview ?? runLabel} onClick={() => commands.run(recent)}>
      <ComposerIcon name="play" size={13} /><span data-quick-run-label style={{ ...ellipsis, maxWidth: 160 }}>{recent.label}</span>
    </button>}
    <ComposerPopover label={menuLabel} hoverTip={menuLabel} hasPopup="dialog" width={480} height={300} preferBelow restoreFocus
      onOpen={commands.reload} triggerStyle={{ minHeight: 26, width: 26, justifyContent: "center", borderRadius: 0,
        borderLeftWidth: recent ? 1 : 0, borderLeftColor: palette.edge }}
      trigger={<ComposerIcon name={recent ? "chevron" : "command"} size={recent ? 13 : 16} />}>
      {(close) => <QuickCommandList commands={commands} host={host} projectId={projectId} projectLabel={projectLabel}
        providers={providers} close={close} />}
    </ComposerPopover>
  </div>;
}

function QuickCommandList({ commands, host, projectId, projectLabel, providers, close }: {
  commands: Commands; host: BoardClient; projectId: string; projectLabel: string; providers: readonly ProviderInfo[];
  close(returnFocus?: boolean): void;
}) {
  const [query, setQuery] = useState("");
  const [filtered, setFiltered] = useState<{ query: string; rows: ChatQuickCommandSummary[]; error?: string }>();
  const [selectedId, setSelectedId] = useState<string>();
  const [copyFeedback, setCopyFeedback] = useState<string>();
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const showSearch = commands.listed.length > 1;
  const term = showSearch ? query.trim() : "";
  const search = filtered?.query === term ? filtered : undefined;
  const candidates = term ? search?.rows ?? [] : commands.listed;
  const projectRows = candidates.filter(({ scope }) => scope === "project");
  const globalRows = candidates.filter(({ scope }) => scope === "global");
  const selectable = [...projectRows, ...globalRows].filter(commands.canRun);
  const selected = selectable.find(({ id }) => id === selectedId) ??
    (!term ? selectable.find(({ id }) => id === commands.recent?.id) : undefined) ?? selectable[0];

  useEffect(() => { (showSearch ? inputRef.current : panelRef.current)?.focus(); }, [showSearch]);
  useEffect(() => {
    if (!term) return;
    let active = true;
    const timer = setTimeout(() => {
      host.call("chat.quick.list", { projectId, preview: true, query: term }).then(
        (rows) => { if (active) setFiltered({ query: term, rows }); },
        (error: unknown) => { if (active) setFiltered({ query: term, rows: [], error: error instanceof Error ? error.message : String(error) }); },
      );
    }, 120);
    return () => { active = false; clearTimeout(timer); };
  }, [host, projectId, term, commands.listed.map(({ revision }) => revision).join("/")]);

  const rowId = (row: ChatQuickCommandSummary) => `${id}-${row.id}`;
  function launch(row: ChatQuickCommandSummary) {
    if (!commands.canRun(row)) return;
    commands.run(row);
    close();
  }
  function navigate(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !selectable.length ||
      event.target instanceof HTMLButtonElement) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = selectable[(selectable.findIndex(({ id }) => id === selected?.id) +
        (event.key === "ArrowDown" ? 1 : -1) + selectable.length) % selectable.length];
      setSelectedId(next.id);
      document.getElementById(rowId(next))?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && selected) { event.preventDefault(); launch(selected); }
  }
  function scopeRows(rows: ChatQuickCommandSummary[], heading: string, showHeading: boolean) {
    return rows.length > 0 && <div role="group" aria-label={heading}>
      {showHeading && <div style={{ padding: "5px 8px 2px", color: palette.muted, fontSize: 11 }}>{heading}</div>}
      {rows.map((row) => {
        const active = row.id === selected?.id;
        const provider = providers.find(({ id }) => id === row.providerId)?.name ?? row.providerId;
        return <div key={row.id} id={rowId(row)} data-chat-quick-row aria-label={row.label}
          onPointerMove={() => { if (commands.canRun(row)) setSelectedId(row.id); }}
          style={{ display: "flex", alignItems: "center", borderRadius: 6, background: active ? palette.accentSoft : undefined }}>
          <button className="ab2-chat-quick-button" type="button" aria-label={`运行 ${row.label}`} disabled={!commands.canRun(row)}
            onClick={() => launch(row)} style={{ ...button, flex: 1, minWidth: 0, textAlign: "left", height: 48, padding: "4px 8px", gap: 9 }}>
            <ProviderIcon id={row.providerId} label={provider} size={14} />
            <span style={{ flex: 1, minWidth: 0, display: "grid", gap: 3 }}>
              <span style={{ ...ellipsis, fontWeight: 600 }}>{row.label}</span>
              <span style={{ ...ellipsis, color: palette.muted, font: "11px monospace" }}>{provider}{row.preview && ` · ${row.preview}`}</span>
            </span>
          </button>
          <div className={`ab2-chat-quick-actions${active ? " selected" : ""}`} style={{ display: "flex", paddingRight: 5 }}>
            <button className="ab2-chat-quick-button" type="button" style={iconButton}
              disabled={commands.pending} aria-label={`复制提示 ${row.label}`} title={`复制提示 ${row.label}`} onClick={() => {
                void commands.copy(row, () => setCopyFeedback(row.id));
              }}><ComposerIcon name={copyFeedback === row.id ? "check" : "copy"} size={13} /></button>
            <button className="ab2-chat-quick-button" type="button" style={iconButton} disabled={commands.pending}
              aria-label={`编辑 ${row.label}`} title={`编辑 ${row.label}`} onClick={() => { commands.edit(row); close(); }}>
              <ComposerIcon name="pencil" size={13} />
            </button>
            <button className="ab2-chat-quick-button" type="button" style={iconButton} disabled={commands.pending}
              aria-label={`删除 ${row.label}`} title={`删除 ${row.label}`} onClick={() => { commands.requestRemove(row); close(false); }}>
              <ComposerIcon name="trash" size={13} />
            </button>
          </div>
        </div>;
      })}
    </div>;
  }
  const status = search?.error ?? commands.failure ?? (term && !search || commands.loading && !candidates.length
    ? "正在加载…" : term ? "没有匹配的命令" : "暂无快捷命令");
  return <div ref={panelRef} role="dialog" aria-label="快捷命令列表" tabIndex={-1} onKeyDown={navigate}
    style={{ display: "flex", flexDirection: "column", outline: "none", maxHeight: "inherit", color: palette.ink }}>
    {showSearch && <label style={{ display: "flex", gap: 8, alignItems: "center", borderBottom: `1px solid ${palette.edge}`, padding: "0 12px" }}>
      <ComposerIcon name="search" size={15} />
      <input ref={inputRef} aria-label="搜索快捷命令" placeholder="搜索快捷命令…" spellCheck={false} maxLength={1024}
        value={query} onChange={(event) => { setFiltered(undefined); setSelectedId(undefined); setQuery(event.currentTarget.value); }}
        style={{ flex: 1, minWidth: 0, height: 40, font: "inherit", fontSize: 13, color: palette.ink, border: 0, outline: 0, background: "none" }} />
    </label>}
    <div style={{ padding: 5, minHeight: 0, maxHeight: 310, overflowY: "auto" }}>
      {scopeRows(projectRows, projectLabel, globalRows.length > 0)}
      {scopeRows(globalRows, "全局", projectRows.length > 0)}
      {!candidates.length && <div role="status" style={{ padding: 8, color: palette.muted, fontSize: 12 }}>{status}</div>}
      {candidates.length > 0 && commands.failure && <div role="alert" style={{ padding: 8, color: palette.muted, fontSize: 12 }}>{commands.failure}</div>}
    </div>
    <div style={{ borderTop: `1px solid ${palette.edge}`, padding: 4 }}>
      <button className="ab2-chat-quick-button" type="button" style={{ ...button, padding: "0 10px" }}
        disabled={!commands.canAdd || commands.pending} onClick={() => { commands.begin(); close(false); }}>
        <ComposerIcon name="plus" size={14} />添加命令…
      </button>
    </div>
  </div>;
}

const ellipsis: CSSProperties = { overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" };
const button: CSSProperties = { height: 26, display: "flex", alignItems: "center", gap: 5, border: 0,
  borderRadius: 4, background: "transparent", font: "inherit", fontSize: 12, color: palette.muted, cursor: "pointer" };
const iconButton: CSSProperties = { ...button, width: 23, justifyContent: "center", padding: 0 };
