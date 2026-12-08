import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { ChatOutlineEntry } from "@agentboard2/protocol";
import { ComposerIcon } from "./ComposerIcons";
import { palette } from "./ui";

const maxTicks = 20;
const rowHeight = 30;
const compactTime = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" });
const olderTime = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit" });
const label = (row: ChatOutlineEntry) => row.preview || (row.imageCount === 1 ? "图片附件" : `${row.imageCount} 张图片`);

function sampledTicks(rows: readonly ChatOutlineEntry[], preserved: (string | undefined)[]) {
  if (rows.length <= maxTicks) return rows;
  const last = rows.length - 1;
  const keep = new Set([0, last, ...preserved.map((id) => rows.findIndex((row) => row.id === id)).filter((index) => index >= 0)]);
  const samples = new Set(Array.from({ length: maxTicks }, (_, index) => Math.round(last * index / (maxTicks - 1))));
  for (const index of keep) {
    if (samples.has(index)) continue;
    let nearest = -1;
    for (const candidate of samples) {
      if (!keep.has(candidate) && (nearest < 0 || Math.abs(candidate - index) < Math.abs(nearest - index))) nearest = candidate;
    }
    samples.delete(nearest);
    samples.add(index);
  }
  return [...samples].sort((a, b) => a - b).map((index) => rows[index]);
}

export function DesktopChatMessageRail({ rows, truncated, viewport, getScroller, pick, wheel }: {
  rows: readonly ChatOutlineEntry[];
  truncated: boolean;
  viewport: number;
  getScroller(): HTMLElement | undefined;
  pick(entry: ChatOutlineEntry): Promise<boolean>;
  wheel(delta: number): void;
}) {
  const [active, setActive] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const [pending, setPending] = useState<string>();
  const [preview, setPreview] = useState<{ id: string; top: number }>();
  const [list, showList] = useState<"hover" | "keyboard">();
  const [hovered, setHovered] = useState(false);
  const rail = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const focusRequest = useRef<string | undefined>(undefined);
  const returnFocus = useRef<string | undefined>(undefined);
  const chosen = useRef<{ id: string; until: number; top?: number } | undefined>(undefined);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const selection = useRef(0);
  const listId = useId();
  const positions = useMemo(() => new Map(rows.map((row, index) => [row.id, index])), [rows]);
  const long = rows.length > maxTicks;
  const ticks = useMemo(() => sampledTicks(rows, [active, focused, preview?.id, pending]), [rows, active, focused, preview?.id, pending]);
  const previewRow = !long && preview ? rows[positions.get(preview.id) ?? -1] : undefined;
  const tabStop = [focused, active].find((id) => id && positions.has(id)) ?? ticks.at(-1)?.id;
  const readState = useRef({ positions, latest: rows.at(-1)?.id, pending });
  readState.current = { positions, latest: rows.at(-1)?.id, pending };

  function focusTick(id: string | undefined) {
    if (!id) return;
    for (const button of Array.from(rail.current?.querySelectorAll("button") ?? [])) {
      if (button.dataset.chatRailTick === id) { button.focus({ preventScroll: true }); return; }
    }
  }

  useLayoutEffect(() => {
    if (focusRequest.current === focused) {
      focusRequest.current = undefined;
      focusTick(focused);
    }
  }, [focused, ticks]);

  useEffect(() => () => clearTimeout(closeTimer.current), []);

  useEffect(() => {
    const element = getScroller();
    if (!element) return;
    let timeout: ReturnType<typeof setTimeout>;
    function readActive() {
      if (!element) return;
      const { positions, latest, pending } = readState.current;
      const bounds = element.getBoundingClientRect();
      if (bounds.height <= 0) return;
      const prompts = element.querySelectorAll<HTMLElement>("[data-chat-rail-owner]");
      const pinned = chosen.current;
      if (pinned) {
        const target = Array.from(prompts).find((node) => node.dataset.chatRow === pinned.id);
        const rect = target?.getBoundingClientRect();
        if (rect && rect.bottom > bounds.top && rect.top < bounds.bottom) {
          pinned.top ??= element.scrollTop;
          if (Math.abs(pinned.top - element.scrollTop) < 3) return;
        }
        if (pinned.top === undefined && (pending || Date.now() < pinned.until)) return;
        chosen.current = undefined;
      }
      if (element.scrollHeight - element.clientHeight - element.scrollTop <= 16) {
        const last = prompts[prompts.length - 1]?.dataset.chatRailOwner ?? latest;
        if (last && positions.has(last)) setActive(last);
        return;
      }
      let nearest: string | undefined;
      for (const node of Array.from(prompts)) {
        if (node.getBoundingClientRect().top > bounds.top + 5 && nearest) break;
        nearest = node.dataset.chatRailOwner;
      }
      if (nearest && positions.has(nearest)) setActive(nearest);
    }
    function idleRead() {
      clearTimeout(timeout);
      timeout = setTimeout(readActive, 120);
    }
    function release(event: WheelEvent) { if (!event.ctrlKey) chosen.current = undefined; }
    idleRead();
    element.addEventListener("scroll", idleRead, { passive: true });
    element.addEventListener("wheel", release, { passive: true });
    return () => { element.removeEventListener("scroll", idleRead); element.removeEventListener("wheel", release); clearTimeout(timeout); };
  }, [getScroller, pending, rows.length, rows.at(-1)?.id, viewport]);

  function closeSoon() {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => {
      setPreview(undefined);
      setHovered(false);
      showList((current) => current === "hover" ? undefined : current);
    }, 140);
  }

  function showPreview(row: ChatOutlineEntry, element: HTMLButtonElement) {
    if (long) return;
    const midpoint = element.getBoundingClientRect().top - (overlay.current?.getBoundingClientRect().top ?? 0) + 5;
    setPreview({ id: row.id, top: Math.max(6, Math.min(viewport - 113, midpoint - 23)) });
  }

  async function select(row: ChatOutlineEntry) {
    const request = ++selection.current;
    if (list === "keyboard") focusTick(returnFocus.current);
    showList(undefined);
    setPreview(undefined);
    chosen.current = { id: row.id, until: Date.now() + 800 };
    setPending(row.id);
    setActive(row.id);
    try {
      if (!await pick(row) && selection.current === request) chosen.current = undefined;
    } finally {
      if (selection.current === request) setPending(undefined);
    }
  }

  return <div ref={overlay} style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 2 }}>
    <div ref={rail} role="toolbar" aria-label="你的消息" aria-orientation="vertical" data-testid="chat-message-rail"
      onPointerEnter={(event) => {
        if (event.pointerType === "touch") return;
        clearTimeout(closeTimer.current);
        setHovered(true);
        if (long) showList((current) => current ?? "hover");
      }}
      onPointerLeave={closeSoon}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) { setFocused(undefined); setPreview(undefined); }
      }}
      onWheel={(event) => {
        if (!event.ctrlKey) {
          chosen.current = undefined;
          wheel(event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport : 1));
        }
      }}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        const index = positions.get(tabStop ?? "") ?? 0;
        if (event.altKey && event.key === "ArrowDown" && long) {
          event.preventDefault();
          returnFocus.current = tabStop;
          showList("keyboard");
          return;
        }
        if (event.key === "Escape" && (preview || list)) {
          event.preventDefault();
          event.stopPropagation();
          setPreview(undefined);
          showList(undefined);
          return;
        }
        const next = event.key === "ArrowUp" ? index - 1 : event.key === "ArrowDown" ? index + 1
          : event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : undefined;
        if (next === undefined) return;
        event.preventDefault();
        const row = rows[next];
        if (row && row.id !== focused) {
          focusRequest.current = row.id;
          setFocused(row.id);
        }
      }}
      style={railStyle}>
      {ticks.map((row) => {
        const lit = row.id === (previewRow?.id ?? active);
        const expanded = hovered || focused !== undefined || list !== undefined;
        return <button type="button" key={row.id} data-chat-rail-tick={row.id} aria-current={row.id === active || undefined}
          aria-busy={row.id === pending || undefined} tabIndex={row.id === tabStop ? 0 : -1}
          aria-label={`第 ${(positions.get(row.id) ?? 0) + 1} 条消息，共 ${rows.length} 条：${label(row)}`}
          aria-expanded={long && row.id === tabStop ? Boolean(list) : undefined}
          aria-keyshortcuts={long && row.id === tabStop ? "Alt+ArrowDown" : undefined}
          aria-controls={long && list && row.id === tabStop ? listId : undefined}
          onPointerEnter={(event) => { if (event.pointerType !== "touch") showPreview(row, event.currentTarget); }}
          onFocus={(event) => {
            setFocused(row.id);
            if (event.currentTarget.matches(":focus-visible")) showPreview(row, event.currentTarget);
          }}
          onClick={() => void select(row)}
          style={tickButton}>
          <span aria-hidden style={{ height: 2, borderRadius: 3, width: lit ? expanded ? 19 : 10 : expanded ? 12 : 8,
            backgroundColor: lit ? expanded ? palette.accent : "#7e80aa" : expanded ? "#9199ae" : "#cbd0dc",
            opacity: row.id === pending ? 0.55 : 1 }} />
        </button>;
      })}
    </div>
    {previewRow && <div data-testid="chat-rail-preview" onPointerEnter={() => clearTimeout(closeTimer.current)} onPointerLeave={closeSoon}
      style={{ ...panelStyle, top: preview?.top, width: 280, padding: 12 }}>
      <div style={previewText(2, palette.ink)}>{label(previewRow)}</div>
      {previewRow.reply && <div style={{ ...previewText(3, palette.muted), marginTop: 5 }}>{previewRow.reply}</div>}
    </div>}
    {long && list && <RailList id={listId} rows={rows} positions={positions} truncated={truncated}
      active={active} keyboard={list === "keyboard"} viewport={viewport}
      enter={() => clearTimeout(closeTimer.current)} leave={closeSoon} promote={() => {
        returnFocus.current = tabStop;
        showList("keyboard");
      }} close={(focus) => { showList(undefined); if (focus) focusTick(returnFocus.current); }} pick={select} />}
  </div>;
}

function RailList({ id, rows, positions, truncated, active, keyboard, viewport, enter, leave, promote, close, pick }: {
  id: string; rows: readonly ChatOutlineEntry[]; positions: ReadonlyMap<string, number>; truncated: boolean;
  active?: string; keyboard: boolean; viewport: number;
  enter(): void; leave(): void; promote(): void; close(focus: boolean): void; pick(row: ChatOutlineEntry): void;
}) {
  const [query, setQuery] = useState("");
  const [pointed, setPointed] = useState<string>();
  const [offset, setOffset] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pattern = useMemo(() => query.trim() ? new RegExp(query.trim().replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "iu") : undefined, [query]);
  const filtered = useMemo(() => pattern ? rows.filter((row) => pattern.test(row.preview)) : rows, [pattern, rows]);
  const height = Math.min(320, Math.max(70, Math.round(viewport * 0.6) - 46), rows.length * rowHeight);
  const first = Math.max(0, Math.floor(offset / rowHeight) - 5);
  const visible = filtered.slice(first, first + Math.ceil(height / rowHeight) + 10);
  const found = filtered.findIndex((row) => row.id === (pointed ?? (!pattern ? active : undefined)));
  const current = found < 0 ? pattern ? 0 : filtered.length - 1 : found;
  const highlighted = filtered[current];
  const optionId = (item: ChatOutlineEntry) => `${id}-${encodeURIComponent(item.id)}`;

  useLayoutEffect(() => {
    if (keyboard) input.current?.focus({ preventScroll: true });
  }, [keyboard]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || current < 0) return;
    const top = current * rowHeight;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + rowHeight > element.scrollTop + element.clientHeight) {
      element.scrollTop = top + rowHeight - element.clientHeight;
    }
    setOffset(element.scrollTop);
  }, [current, highlighted?.id, query]);

  return <div id={id} data-testid="chat-rail-list" role={keyboard ? "dialog" : undefined}
    aria-label={keyboard ? "你的消息" : undefined}
    style={{ ...panelStyle, top: "50%", transform: "translateY(-50%)", width: 300 }}
    onPointerEnter={enter} onPointerLeave={leave} onFocus={() => { if (!keyboard) promote(); }}
    onBlur={(event) => { if (keyboard && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close(false); }}
    onKeyDown={(event) => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        if (query) { setQuery(""); setPointed(undefined); }
        else close(true);
      }
    }}>
    <div style={{ display: "flex", alignItems: "center", gap: 7, padding: 8, borderBottom: `1px solid ${palette.edge}` }}>
      <ComposerIcon name="search" size={14} />
      <input ref={input} role="combobox" aria-expanded aria-controls={id + "-rows"} aria-label="筛选你的消息"
        aria-activedescendant={highlighted && visible.includes(highlighted) ? optionId(highlighted) : undefined}
        value={query} maxLength={200} placeholder="筛选你的消息" onChange={({ currentTarget }) => { setQuery(currentTarget.value); setPointed(undefined); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          const direction = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
          if (direction) {
            event.preventDefault();
            setPointed(filtered[Math.min(filtered.length - 1, Math.max(0, current + direction))]?.id);
          } else if (event.key === "Enter" && highlighted) {
            event.preventDefault();
            const element = scroller.current;
            const top = current * rowHeight;
            if (!element) return;
            if (top + rowHeight <= element.scrollTop || top >= element.scrollTop + element.clientHeight) {
              element.scrollTop = top;
            } else pick(highlighted);
          }
        }}
        style={{ flex: 1, minWidth: 0, fontSize: 12, border: `1px solid ${palette.edge}`, borderRadius: 5,
          height: 27, padding: "0 6px", outlineColor: palette.accent, color: palette.ink }} />
      {pattern && <span aria-live="polite" style={{ color: palette.muted, fontSize: 11 }}>{filtered.length} / {rows.length}</span>}
    </div>
    <div ref={scroller} role="listbox" id={id + "-rows"} aria-label="你的消息"
      onScroll={({ currentTarget }) => setOffset(currentTarget.scrollTop)} style={{ height, overflowY: "auto" }}>
      {!filtered.length && <div style={{ padding: 10, color: palette.muted }}>没有匹配的消息</div>}
      <div style={{ position: "relative", height: filtered.length * rowHeight }}>
        {visible.map((row, index) => {
          const text = label(row);
          const match = pattern?.exec(text);
          const date = new Date(row.at);
          const at = Number.isFinite(date.getTime()) ? (date.toDateString() === new Date().toDateString() ? compactTime : olderTime).format(date) : "";
          return <button type="button" role="option" key={row.id} tabIndex={-1} id={optionId(row)}
            aria-selected={row.id === highlighted?.id} aria-label={text}
            onMouseDown={(event) => event.preventDefault()} onMouseMove={() => setPointed(row.id)} onClick={() => pick(row)}
            style={{ position: "absolute", top: (first + index) * rowHeight, left: 0, width: "100%", height: rowHeight,
              display: "flex", gap: 8, alignItems: "center", cursor: "pointer", border: 0, padding: "0 9px", textAlign: "left",
              backgroundColor: row.id === highlighted?.id ? palette.accentSoft : palette.paper, color: palette.ink, fontSize: 12,
              fontWeight: row.id === active ? 600 : 400 }}>
            <span aria-hidden style={{ width: 22, textAlign: "right", color: palette.muted, fontVariantNumeric: "tabular-nums" }}>
              {(positions.get(row.id) ?? 0) + 1}
            </span>
            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{match
              ? <>{match.index > 0 && "…"}<mark style={{ color: palette.accent, background: "none", fontWeight: 600 }}>{match[0]}</mark>
                {text.slice(match.index + match[0].length)}</> : text}</span>
            <span style={{ color: palette.muted, fontVariantNumeric: "tabular-nums", fontSize: 11 }}>{at}</span>
          </button>;
        })}
      </div>
    </div>
    {truncated && <div style={{ padding: "6px 9px", color: palette.muted, borderTop: `1px solid ${palette.edge}` }}>会话很长，仅列出最近索引的消息</div>}
  </div>;
}

const railStyle: CSSProperties = { position: "absolute", right: 13, top: "50%", transform: "translateY(-50%)",
  display: "flex", flexDirection: "column", width: 24, pointerEvents: "auto" };
const tickButton: CSSProperties = { width: 24, height: 11, padding: 0, display: "grid", placeItems: "center",
  background: "none", border: 0, borderRadius: 3, cursor: "pointer", outlineColor: palette.accent };
const panelStyle: CSSProperties = { position: "absolute", right: 45, pointerEvents: "auto", backgroundColor: palette.paper,
  border: `1px solid ${palette.edge}`, borderRadius: 9, boxShadow: "0 8px 28px #17213830", overflow: "hidden", fontSize: 12 };
const previewText = (lines: number, color: string): CSSProperties => ({
  display: "-webkit-box", WebkitLineClamp: lines, WebkitBoxOrient: "vertical", overflow: "hidden", lineHeight: 1.45, color,
});
