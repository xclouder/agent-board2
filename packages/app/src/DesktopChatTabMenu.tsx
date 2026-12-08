import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { ComposerIcon } from "./ComposerIcons";
import { chatTabColors, type ChatTabColor, type PaneEdge } from "./chatPaneLayout";
import { palette } from "./ui";

const directions: { edge: PaneEdge; label: string; arrow: string }[] = [
  { edge: "right", label: "向右", arrow: "→" }, { edge: "left", label: "向左", arrow: "←" },
  { edge: "down", label: "向下", arrow: "↓" }, { edge: "up", label: "向上", arrow: "↑" },
];

export function DesktopChatTabMenu({ anchor, title, pinned, color, canMove, canCloseOthers, closeGroup,
  dismiss, move, togglePin, copy, close, closeOthers, rename, recolor }: {
  anchor: { x: number; y: number }; title: string; pinned: boolean; color?: ChatTabColor; canMove: boolean;
  canCloseOthers: boolean; closeGroup?: () => void; dismiss(restoreFocus: boolean): void; move(edge: PaneEdge): void;
  togglePin(): void; copy(): void; close(): void; closeOthers(): void; rename(): void; recolor(color?: ChatTabColor): void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const submenu = useRef<HTMLDivElement>(null);
  const moveTrigger = useRef<HTMLButtonElement>(null);
  const focusDirection = useRef(false);
  const [moving, setMoving] = useState(false);
  const [position, setPosition] = useState({ left: anchor.x, top: anchor.y });
  const [subPosition, setSubPosition] = useState({ left: 0, top: 0 });

  function choices(surface: HTMLDivElement | null) {
    return Array.from(surface?.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)') ?? [])
      .filter((item) => item.closest('[role="menu"]') === surface);
  }

  useLayoutEffect(() => {
    const rect = menu.current?.getBoundingClientRect();
    if (rect) setPosition({ left: Math.max(5, Math.min(anchor.x, window.innerWidth - rect.width - 5)),
      top: Math.max(5, Math.min(anchor.y, window.innerHeight - rect.height - 5)) });
    choices(menu.current)[0]?.focus({ preventScroll: true });
    const focus = requestAnimationFrame(() => {
      if (!menu.current?.contains(document.activeElement)) choices(menu.current)[0]?.focus({ preventScroll: true });
    });
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) dismiss(false);
    };
    const resize = () => dismiss(false);
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", resize);
    return () => {
      cancelAnimationFrame(focus);
      document.removeEventListener("pointerdown", outside, true); window.removeEventListener("resize", resize);
    };
  }, [anchor, dismiss]);

  useLayoutEffect(() => {
    if (!moving || !moveTrigger.current || !submenu.current) return;
    const trigger = moveTrigger.current.getBoundingClientRect();
    const rect = submenu.current.getBoundingClientRect();
    setSubPosition({ left: trigger.right + rect.width + 5 <= window.innerWidth ? trigger.right : Math.max(5, trigger.left - rect.width),
      top: Math.max(5, Math.min(trigger.top, window.innerHeight - rect.height - 5)) });
    if (focusDirection.current) {
      focusDirection.current = false;
      choices(submenu.current)[0]?.focus({ preventScroll: true });
    }
  }, [moving, position]);

  function openDirections() {
    if (submenu.current) choices(submenu.current)[0]?.focus({ preventScroll: true });
    else { focusDirection.current = true; setMoving(true); }
  }

  function run(action: () => void, restoreFocus = true) {
    dismiss(restoreFocus);
    action();
  }

  function keyboard(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    const inSubmenu = submenu.current?.contains(document.activeElement);
    if (event.key === "Escape" || event.key === "ArrowLeft" && inSubmenu) {
      event.preventDefault(); event.stopPropagation();
      if (moving) { setMoving(false); moveTrigger.current?.focus({ preventScroll: true }); }
      else dismiss(true);
    } else if (event.key === "ArrowRight" && document.activeElement === moveTrigger.current) {
      event.preventDefault(); event.stopPropagation();
      openDirections();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault(); event.stopPropagation();
      const items = choices(inSubmenu ? submenu.current : menu.current);
      const index = items.findIndex((item) => item === document.activeElement);
      const step = event.key === "ArrowUp" ? -1 : 1;
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + step + items.length) % items.length;
      items[next]?.focus({ preventScroll: true });
    } else if (event.key === "Tab") {
      event.preventDefault(); event.stopPropagation(); dismiss(true);
    }
  }

  const { createPortal } = require("react-dom") as { createPortal(node: ReactNode, root: Element): ReactNode };
  return createPortal(<div ref={menu} role="menu" aria-label={`标签页操作 ${title}`} data-chat-tab-menu
    onKeyDown={keyboard} onContextMenu={(event) => event.preventDefault()} style={{ ...surface, ...position }}>
    <style>{`[data-chat-tab-menu] button[role^="menuitem"]:is(:hover,:focus-visible):not(:disabled){background:${palette.accentSoft};outline:none}[data-chat-tab-menu] button[role^="menuitem"]:disabled{opacity:.5;cursor:default}`}</style>
    {canMove && <>
      <button ref={moveTrigger} type="button" role="menuitem" tabIndex={-1} aria-haspopup="menu" aria-expanded={moving}
        style={item} onPointerEnter={() => setMoving(true)} onClick={openDirections}>
        <ComposerIcon name="splitRight" size={14} />将标签页移至拆分<span aria-hidden style={{ marginLeft: "auto" }}>›</span>
      </button>
      {moving && <div ref={submenu} role="menu" aria-label="将标签页移至拆分" style={{ ...surface, width: 128, ...subPosition }}>
        {directions.map(({ edge, label, arrow }) => <button key={edge} type="button" tabIndex={-1} role="menuitem" style={item}
          onClick={() => run(() => move(edge), false)}><span aria-hidden>{arrow}</span>{label}</button>)}
      </div>}
      <hr style={rule} />
    </>}
    <div onPointerEnter={() => setMoving(false)}>
      <button type="button" role="menuitem" tabIndex={-1} style={item} onClick={() => run(togglePin)}><ComposerIcon name="pin" size={14} />{pinned ? "取消固定标签" : "固定标签"}</button>
      <button type="button" role="menuitem" tabIndex={-1} style={item} onClick={() => run(copy)}><ComposerIcon name="copy" size={14} />复制标签页 ID</button>
      <hr style={rule} />
      <button type="button" role="menuitem" tabIndex={-1} style={item} disabled={pinned} onClick={() => run(close, false)}>
        <ComposerIcon name="close" size={14} />关闭<span style={shortcut}>Ctrl+W</span>
      </button>
      <button type="button" role="menuitem" tabIndex={-1} style={item} disabled={!canCloseOthers} onClick={() => run(closeOthers, false)}>
        <ComposerIcon name="copy" size={14} />关闭其他
      </button>
      {closeGroup && <button type="button" role="menuitem" tabIndex={-1} style={item} onClick={() => run(closeGroup, false)}>
        <ComposerIcon name="close" size={14} />关闭分屏
      </button>}
      <hr style={rule} />
      <button type="button" role="menuitem" tabIndex={-1} style={item} onClick={() => run(rename, false)}><ComposerIcon name="pencil" size={14} />更改标题</button>
      <div style={{ padding: "5px 7px" }}>
        <div style={{ fontSize: 11, color: palette.secondary, marginBottom: 5 }}>标签颜色</div>
        <div style={{ display: "flex", gap: 7 }}>
          {chatTabColors.map(({ name, value }) => <button key={name} type="button" role="menuitemradio" tabIndex={-1}
            aria-label={`标签颜色 ${name}`} aria-checked={color === value} title={name} onClick={() => run(() => recolor(value))}
            style={{ width: 16, height: 16, padding: 0, display: "grid", placeItems: "center", cursor: "pointer", borderRadius: "50%",
              border: `1px solid ${palette.edge}`, background: palette.paper, outline: color === value ? `1px solid ${palette.accent}` : undefined }}>
            <span aria-hidden style={{ width: value ? 10 : 9, height: value ? 10 : 1, borderRadius: value ? "50%" : 0,
              background: value ?? palette.secondary, transform: value ? undefined : "rotate(-45deg)" }} />
          </button>)}
        </div>
      </div>
    </div>
  </div>, document.body);
}

const surface: CSSProperties = { position: "fixed", zIndex: 1200, width: 254, padding: 5, boxSizing: "border-box",
  border: `1px solid ${palette.edge}`, background: palette.paper, borderRadius: 8, boxShadow: "0 8px 22px #17213826",
  color: palette.ink, fontFamily: "system-ui, sans-serif", maxHeight: "calc(100vh - 10px)", overflowY: "auto" };
const item: CSSProperties = { border: 0, borderRadius: 4, background: "transparent", color: palette.ink, font: "inherit", fontSize: 13,
  display: "flex", alignItems: "center", gap: 7, width: "100%", height: 30, padding: "0 7px", whiteSpace: "nowrap", cursor: "pointer" };
const rule: CSSProperties = { height: 0, border: 0, borderTop: `1px solid ${palette.edge}`, margin: "4px 0" };
const shortcut: CSSProperties = { marginLeft: "auto", fontSize: 11, color: palette.secondary };
