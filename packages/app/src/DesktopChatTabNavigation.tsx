import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ComposerIcon, ProviderIcon } from "./ComposerIcons";
import type { ChatGroup } from "./chatPaneLayout";
import { palette } from "./ui";

export type DesktopNavigationTab = { kind: "chat" | "log" | "browser"; id: string; title: string; provider?: string };
type Switcher = { group: string; items: DesktopNavigationTab[]; index: number };

const keyOf = (tab: DesktopNavigationTab) => `${tab.kind}/${tab.id}`;

export function DesktopChatTabNavigation({ panel, group, items, activeWorkspaceTab, select, close, closeEmptyGroup }: {
  panel: RefObject<HTMLDivElement | null>; group?: ChatGroup; items: DesktopNavigationTab[]; activeWorkspaceTab?: string;
  select(group: string, tab: DesktopNavigationTab): void;
  close(group: string, tab: DesktopNavigationTab): void;
  closeEmptyGroup?(group: string): void;
}) {
  const [switcher, setSwitcher] = useState<Switcher>();
  const switching = useRef<Switcher | undefined>(undefined);
  const history = useRef(new Map<string, string[]>());
  const box = useRef<HTMLDivElement>(null);
  const activeTab = items.find((item) => item.kind !== "chat" && item.id === activeWorkspaceTab);
  const activeKey = activeTab ? keyOf(activeTab) : group?.selected ? `chat/${group.selected}` : undefined;
  const update = useCallback((value?: Switcher) => { switching.current = value; setSwitcher(value); }, []);

  useEffect(() => { if (switching.current) update(); }, [activeKey, group?.id, update]);

  useEffect(() => {
    if (!group || !activeKey) return;
    const recent = history.current.get(group.id) ?? group.recent?.map((id) => `chat/${id}`) ?? [];
    const visible = new Set(items.map(keyOf));
    history.current.set(group.id, [activeKey, ...recent.filter((key) => key !== activeKey && visible.has(key))]);
  }, [group, activeKey, items]);

  useEffect(() => {
    const advance = (direction: number) => {
      if (!group || items.length < 2) return;
      const pending = switching.current;
      const previous = pending?.group === group.id ? pending.items[pending.index] : undefined;
      const order = history.current.get(group.id) ?? [];
      const ordered = [...items].sort((a, b) => {
        const indexA = order.indexOf(keyOf(a));
        const indexB = order.indexOf(keyOf(b));
        return (indexA < 0 ? order.length : indexA) - (indexB < 0 ? order.length : indexB);
      });
      const index = ordered.findIndex((tab) => keyOf(tab) === (previous ? keyOf(previous) : activeKey));
      update({ group: group.id, items: ordered, index: index < 0 ? 0 : (index + direction + ordered.length) % ordered.length });
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || !group) return;
      const target = event.target;
      if (target instanceof Element && target !== document.body && (!panel.current?.contains(target) ||
          target.closest('[role="dialog"],[role="separator"],[data-global-chat-actions],[data-chat-tab-rename]'))) return;
      const consume = () => { event.preventDefault(); event.stopImmediatePropagation(); };
      if (event.key === "Escape" && switching.current) { consume(); update(); return; }
      if (event.code === "Tab" && event.ctrlKey && !event.altKey && !event.metaKey) { consume(); advance(event.shiftKey ? -1 : 1); return; }
      const command = event.ctrlKey || event.metaKey;
      const index = items.findIndex((tab) => keyOf(tab) === activeKey);
      if (command && !event.altKey && !event.shiftKey && event.code === "KeyW") {
        consume();
        if (switching.current) update();
        if (!event.repeat && index >= 0) close(group.id, items[index]);
        else if (!event.repeat && index < 0) closeEmptyGroup?.(group.id);
        return;
      }
      const digit = !command && event.altKey && !event.shiftKey ? /^Digit([1-9])$/u.exec(event.code)?.[1] : undefined;
      const direction = event.code === "BracketLeft" ? -1 : event.code === "BracketRight" ? 1 : undefined;
      const ordered = command && event.shiftKey && !event.altKey;
      const editable = target instanceof Element && target.closest('input,textarea,[contenteditable="true"]');
      const sameKind = command && event.altKey && !event.shiftKey && !event.getModifierState("AltGraph") &&
        (!editable || event.key === "[" || event.key === "]");
      if (digit) {
        consume();
        if (switching.current) update();
        if (!event.repeat && items[Number(digit) - 1]) select(group.id, items[Number(digit) - 1]);
      } else if (direction && (ordered || sameKind)) {
        consume();
        if (switching.current) update();
        if (event.repeat) return;
        const candidates = sameKind && index >= 0 ? items.filter(({ kind }) => kind === items[index].kind) : items;
        const from = candidates.findIndex((tab) => keyOf(tab) === activeKey);
        const next = candidates[from < 0 ? 0 : (from + direction + candidates.length) % candidates.length];
        if (next) select(group.id, next);
      }
    };
    const keyup = (event: KeyboardEvent) => {
      const pending = switching.current;
      if (!pending || (event.key !== "Control" && (event.code !== "Tab" || event.ctrlKey))) return;
      event.preventDefault(); event.stopImmediatePropagation(); update();
      const selected = pending.items[pending.index];
      if (selected && pending.group === group?.id && items.some((tab) => keyOf(tab) === keyOf(selected))) select(group.id, selected);
    };
    const blur = () => update();
    const pointerDown = () => { if (switching.current) update(); };
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", keyup, true);
    window.addEventListener("blur", blur);
    window.addEventListener("pointerdown", pointerDown, true);
    return () => {
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("keyup", keyup, true);
      window.removeEventListener("blur", blur);
      window.removeEventListener("pointerdown", pointerDown, true);
    };
  }, [activeKey, close, closeEmptyGroup, group, items, panel, select, update]);

  useEffect(() => {
    box.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [switcher]);

  if (!switcher) return null;
  const { createPortal } = require("react-dom") as { createPortal(node: ReactNode, root: Element): ReactNode };
  return createPortal(<div role="listbox" aria-label="切换标签页" style={{ position: "fixed", zIndex: 1100, top: "12vh", left: "50%",
    width: "min(360px, calc(100vw - 48px))", transform: "translateX(-50%)", background: palette.paper, color: palette.ink,
    border: `1px solid ${palette.edge}`, borderRadius: 8, boxShadow: "0 10px 26px #17213830", pointerEvents: "none", overflow: "hidden" }}>
    <div style={{ padding: "6px 9px", fontSize: 11, fontWeight: 600, color: palette.secondary, borderBottom: `1px solid ${palette.edge}` }}>切换标签页</div>
    <div ref={box} style={{ maxHeight: "min(290px, 60vh)", overflowY: "auto", padding: 3 }}>
      {switcher.items.map((tab, index) => <div key={keyOf(tab)} role="option" aria-selected={switcher.index === index}
        style={{ display: "flex", alignItems: "center", gap: 7, padding: "5px 7px", fontSize: 12, borderRadius: 4,
          background: switcher.index === index ? palette.accentSoft : undefined }}>
        {tab.provider ? <ProviderIcon id={tab.provider} label={tab.provider} size={14} /> :
          <ComposerIcon name={tab.kind === "browser" ? "globe" : "file"} size={14} />}
        <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{tab.title}</span>
      </div>)}
    </div>
  </div>, document.body);
}
