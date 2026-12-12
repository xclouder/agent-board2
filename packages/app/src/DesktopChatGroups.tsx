import { useCallback, useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import type { BoardClient } from "@agentboard2/client";
import type { ProviderInfo, Task } from "@agentboard2/protocol";
import { ComposerIcon, ComposerIconButton, ProviderIcon } from "./ComposerIcons";
import { DesktopChatTabMenu } from "./DesktopChatTabMenu";
import { DesktopChatTabNavigation, type DesktopNavigationTab } from "./DesktopChatTabNavigation";
import type { ChatContextAction } from "./DesktopChatContextMenu";
import { DesktopChatQuickToolbar } from "./DesktopChatQuickToolbar";
import { useDesktopChatQuickCommands } from "./useDesktopChatQuickCommands";
import { findChatGroup, measureChatLayout, maximumSplitRatio, minimumSplitRatio, splitDropKeepsPosition, type ChatGroup, type ChatPaneLayout,
  type ChatTabAppearance, type PaneBounds, type PaneEdge, chatTabAppearance } from "./chatPaneLayout";
import { palette } from "./ui";

type WorkspaceTab = { kind: "log" | "browser"; key: string; title: string; name: string };
type QuickCommandProject = {
  host?: BoardClient; toolbar: boolean; id: string; label: string; defaultProvider?: string;
  open(group: string, sourceId: string | undefined, workspaceTab: string | undefined, taskId: string): void;
  canOpenEditor(group: string, sourceId: string | undefined, workspaceTab: string | undefined): boolean;
  reportError(error: string): void;
};
type TabEvents = {
  unread: ReadonlySet<string>;
  focus(group: string): void;
  openChat(group: string, id: string, before?: string | null, navigate?: boolean): void;
  splitWithChat(group: string, id: string, edge: PaneEdge): void;
  closeChat(id: string): void;
  closeOthers(group: string, id: string): void;
  renameChat(id: string, title: string): void;
  copyChat(id: string): void;
  appearance(id: string, patch: ChatTabAppearance): void;
  openWorkspaceTab(group: string, id: string): void;
  closeWorkspaceTab(group: string, id: string): void;
  closeGroup(group: string): void;
  create(group: ChatGroup): void;
};

const tabType = "application/x-agentboard2-chat-tab";
type DropZone = PaneEdge | "center";
const pct = (value: number) => `${value}%`;
const position = ({ left, top, width, height }: PaneBounds): CSSProperties => ({
  position: "absolute", left: pct(left), top: pct(top), width: pct(width), height: pct(height),
});
const dropPreview: Record<DropZone, string> = {
  left: "2px 50% 2px 2px", right: "2px 2px 2px 50%", up: "2px 2px 50% 2px", down: "50% 2px 2px 2px", center: "2px",
};

function dropZone(event: DragEvent<HTMLElement>): DropZone {
  const body = event.currentTarget.getBoundingClientRect();
  const x = (event.clientX - body.left) / body.width;
  const y = (event.clientY - body.top) / body.height;
  if (x < 0.2) return "left";
  if (x > 0.8) return "right";
  if (y < 0.2) return "up";
  if (y > 0.8) return "down";
  return "center";
}

function ChatTab({ chat, unread, current, focused, provider, appearance, canMove, canCloseOthers, activate, split, close, closeOthers,
  closeGroup, rename, copy, update, onDrop }: {
  chat: Task; unread: boolean; current: boolean; focused: boolean; provider?: ProviderInfo; appearance?: ChatTabAppearance;
  canMove: boolean; canCloseOthers: boolean; activate(): void; split(edge: PaneEdge): void; close(): void; closeOthers(): void;
  closeGroup?: () => void; rename(title: string): void; copy(): void; update(patch: ChatTabAppearance): void;
  onDrop(event: DragEvent<HTMLDivElement>): void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const editPending = useRef(false);
  const [anchor, setAnchor] = useState<{ x: number; y: number }>();
  const [title, setTitle] = useState<string>();
  const pinned = appearance?.pinned ?? false;
  const dismiss = useCallback((restoreFocus: boolean) => {
    setAnchor(undefined);
    if (restoreFocus) requestAnimationFrame(() => {
      if (!document.activeElement?.closest("[data-chat-tab-menu],[data-chat-tab-rename]")) button.current?.focus({ preventScroll: true });
    });
  }, []);
  const editing = title !== undefined;
  useEffect(() => { if (editing) { field.current?.focus(); field.current?.select(); } }, [editing]);

  function startRename() {
    editPending.current = true;
    setTitle(chat.title);
  }

  function finishRename(commit: boolean, restoreFocus: boolean) {
    if (!editPending.current) return;
    editPending.current = false;
    const name = title?.trim();
    setTitle(undefined);
    if (commit && name && name !== chat.title) rename(name);
    if (restoreFocus) requestAnimationFrame(() => button.current?.focus({ preventScroll: true }));
  }

  return <div draggable={!editing} data-chat-tab={chat.id} data-pinned={pinned} style={tabStyle(current, focused)}
    onContextMenu={(event) => {
      if (editing || (event.target as Element).closest('[role="menu"]')) return;
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      setAnchor({ x: event.clientX || rect.left, y: event.clientY || rect.bottom });
    }}
    onDoubleClick={(event) => { if (!editing && !(event.target as Element).closest('[role="menu"]')) startRename(); }}
    onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
    onAuxClick={(event) => { if (event.button === 1 && !editing && !pinned) { event.preventDefault(); close(); } }}
    onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData(tabType, chat.id); }} onDrop={onDrop}>
    {editing ? <div style={{ ...tabButton, paddingRight: 4, width: 200 }}>
      {provider && <ProviderIcon id={provider.id} label={provider.name} size={13} />}
      <input ref={field} value={title} maxLength={180} spellCheck={false} aria-label={`重命名标签页 ${chat.title}`} data-chat-tab-rename
        onChange={(event) => setTitle(event.currentTarget.value)} onBlur={() => finishRename(true, false)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if (event.key !== "Escape" && event.key !== "Enter") return;
          event.preventDefault(); event.stopPropagation(); finishRename(event.key === "Enter", true);
        }} style={renameInput} />
    </div> : <button ref={button} type="button" style={tabButton} aria-label={chat.title} title={chat.title}
      aria-current={current ? "page" : undefined} aria-haspopup="menu" aria-expanded={Boolean(anchor)} onClick={activate}
      onKeyDown={(event) => {
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        setAnchor({ x: rect.left, y: rect.bottom });
      }}>
      {provider && <ProviderIcon id={provider.id} label={provider.name} size={13} />}
      {unread && <span aria-label="未读消息" title="未读消息" data-chat-unread-dot=""
        style={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, background: palette.accent }} />}
      {chat.forkedFrom && <ComposerIcon name="branch" size={13} />}
      <span style={titleStyle}>{chat.active && "● "}{chat.title}</span>
      {appearance?.color && <span data-chat-tab-color={appearance.color} aria-hidden
        style={{ width: 7, height: 7, borderRadius: "50%", flexShrink: 0, background: appearance.color }} />}
    </button>}
    {pinned ? <span title="已固定" style={{ display: "flex", padding: "0 6px" }}><ComposerIcon name="pin" size={12} /></span>
      : <button type="button" style={tabClose} aria-label={`关闭页签 ${chat.title}`} onClick={close}>×</button>}
    {anchor && <DesktopChatTabMenu anchor={anchor} title={chat.title} pinned={pinned} color={appearance?.color}
      canMove={canMove} canCloseOthers={canCloseOthers} closeGroup={closeGroup} dismiss={dismiss}
      move={split} togglePin={() => update({ pinned: !pinned })} copy={copy} close={close} closeOthers={closeOthers}
      rename={startRename} recolor={(color) => update({ color })} />}
  </div>;
}

function GroupTabs({ group, chats, workspaceTabs, workspaceTab, providers, layout, focused, closable, leading, actions, quickToolbar, events }: {
  group: ChatGroup; chats: Task[]; workspaceTabs: WorkspaceTab[]; workspaceTab?: string; providers: ProviderInfo[]; focused: boolean; closable: boolean;
  leading?: ReactNode; actions?: ReactNode; quickToolbar?: ReactNode; events: TabEvents; layout: ChatPaneLayout;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = scroll.current;
    const active = list?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!list || !active) return;
    const view = list.getBoundingClientRect();
    const tab = active.getBoundingClientRect();
    if (tab.left < view.left) list.scrollLeft -= view.left - tab.left + 8;
    else if (tab.right > view.right) list.scrollLeft += tab.right - view.right + 8;
  }, [group.selected, workspaceTab, chats.length, workspaceTabs.length]);

  function allowDrop(event: React.DragEvent) {
    if (!event.dataTransfer.types.includes(tabType)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }

  function drop(event: React.DragEvent, before: string | null) {
    const id = event.dataTransfer.getData(tabType);
    if (!id) return;
    event.preventDefault();
    event.stopPropagation();
    events.openChat(group.id, id, before);
  }

  return <div data-testid="desktop-chat-tabs" style={strip} onDragOver={allowDrop} onDrop={(event) => drop(event, null)}>
    {leading}
    <div ref={scroll} style={{ minWidth: 0, display: "flex", overflowX: "auto", scrollbarWidth: "none", gap: 2 }}>
      {chats.map((chat, index) => {
        const provider = providers.find(({ id }) => id === chat.providerId);
        const current = !workspaceTab && group.selected === chat.id;
        return <ChatTab key={chat.id} chat={chat} unread={events.unread.has(chat.id)} current={current} focused={focused} provider={provider} appearance={chatTabAppearance(layout, chat.id)}
          canMove={chats.length + workspaceTabs.length > 1}
          canCloseOthers={chats.some(({ id }) => id !== chat.id && !chatTabAppearance(layout, id)?.pinned) || workspaceTabs.length > 0}
          activate={() => events.openChat(group.id, chat.id)} split={(edge) => events.splitWithChat(group.id, chat.id, edge)}
          close={() => events.closeChat(chat.id)} closeOthers={() => events.closeOthers(group.id, chat.id)}
          closeGroup={layout.root.kind === "split" ? () => events.closeGroup(group.id) : undefined}
          rename={(title) => events.renameChat(chat.id, title)} copy={() => events.copyChat(chat.id)}
          update={(patch) => events.appearance(chat.id, patch)}
          onDrop={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            drop(event, event.clientX < rect.left + rect.width / 2 ? chat.id : chats[index + 1]?.id ?? null);
          }} />;
      })}
      {workspaceTabs.map((tab) => {
        const label = tab.kind === "log" ? `日志 ${tab.title}` : `网页 ${tab.name}`;
        return <div key={tab.key} style={tabStyle(tab.key === workspaceTab, focused)}>
          <button type="button" style={tabButton} aria-label={label} aria-current={tab.key === workspaceTab ? "page" : undefined}
            onClick={() => events.openWorkspaceTab(group.id, tab.key)}>
            <ComposerIcon name={tab.kind === "log" ? "file" : "globe"} size={13} /><span style={titleStyle}>{tab.name}</span>
          </button>
          <button type="button" style={tabClose} aria-label={`关闭${label}`} onClick={() => events.closeWorkspaceTab(group.id, tab.key)}>×</button>
        </div>;
      })}
    </div>
    <ComposerIconButton compact icon="plus" label="新建对话" onPress={() => events.create(group)} />
    {(quickToolbar || closable || actions) && <div style={{ display: "flex", alignItems: "center", gap: 3, marginLeft: "auto" }}>
      {quickToolbar}
      {closable && <ComposerIconButton compact icon="close" label="关闭分屏" onPress={() => events.closeGroup(group.id)} />}
      {actions && <div data-global-chat-actions style={{ display: "flex", alignItems: "center", gap: 1 }}>{actions}</div>}
    </div>}
  </div>;
}

function GroupQuickCommands({ project, group, chat, workspaceTab, providers, change, onChange, visible, children }: {
  project: QuickCommandProject; group: ChatGroup; chat?: Task; workspaceTab?: string; providers: ProviderInfo[]; change: number; onChange(): void;
  visible: boolean;
  children(toolbar?: ReactNode, action?: ChatContextAction): ReactNode;
}) {
  const commands = useDesktopChatQuickCommands({
    host: project.host, toolbar: project.toolbar, projectId: project.id, projectLabel: project.label, taskId: chat?.id,
    cwd: chat?.cwd ?? group.cwd, providerId: chat?.providerId ?? project.defaultProvider, providers, change, onChange,
    canOpenEditor: () => project.canOpenEditor(group.id, chat?.id, workspaceTab),
    open: (taskId) => project.open(group.id, chat?.id, workspaceTab, taskId), reportError: project.reportError,
  });
  const toolbar = project.toolbar && project.host ? <DesktopChatQuickToolbar host={project.host} projectId={project.id}
    projectLabel={project.label} providers={providers} commands={commands} /> : undefined;
  return <>{children(toolbar, commands.action)}{visible && commands.dialogs}</>;
}

export function DesktopChatGroups({ layout, chats, providers, workspaceTabsFor, activeWorkspaceTab, events, resize, leading, actions, quickCommands, visible, render }: {
  layout: ChatPaneLayout; chats: Task[]; providers: ProviderInfo[];
  workspaceTabsFor(group: string): WorkspaceTab[]; activeWorkspaceTab(group: string): string | undefined;
  events: TabEvents; resize(id: string, ratio: number): void; leading?: ReactNode; actions: ReactNode;
  quickCommands: QuickCommandProject;
  visible: boolean;
  render(group: ChatGroup, focused: boolean, quickCommandAction?: ChatContextAction): ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const dragged = useRef<string | undefined>(undefined);
  const [preview, setPreview] = useState<{ groupId: string; zone: DropZone }>();
  const [quickCommandsChange, setQuickCommandsChange] = useState(0);
  const quickCommandsChanged = useCallback(() => setQuickCommandsChange((change) => change + 1), []);
  const { groups, splits } = measureChatLayout(layout.root);
  const active = visible ? groups.find(({ group }) => group.id === layout.active)?.group : undefined;
  const navigationTabs: DesktopNavigationTab[] = [];
  if (active) {
    for (const id of active.ids) {
      const task = chats.find((item) => item.id === id);
      if (task) navigationTabs.push({ kind: "chat", id, title: task.title, provider: task.providerId });
    }
    for (const workspaceTab of workspaceTabsFor(active.id)) navigationTabs.push({ kind: workspaceTab.kind, id: workspaceTab.key, title: workspaceTab.name });
  }
  return <div ref={panel} data-testid="desktop-chat-groups"
    onDragStartCapture={(event) => { dragged.current = (event.target as Element).closest<HTMLElement>("[data-chat-tab]")?.dataset.chatTab; }}
    onDragEndCapture={() => { dragged.current = undefined; setPreview(undefined); }}
    style={{ flex: 1, position: "relative", minWidth: 0, minHeight: 0 }}>
    <style>{`
      .ab2-chat-quick-button:not(:disabled):hover { background: ${palette.canvas} !important; color: ${palette.ink} !important; }
      .ab2-chat-quick-button:disabled { opacity: .5; cursor: default !important; }
      .ab2-chat-quick-actions:not(.selected):not(:focus-within) { opacity: 0; }
      [data-chat-quick-row]:hover .ab2-chat-quick-actions { opacity: 1; }
      @container ab2-chat-tabs (max-width: 480px) { [data-quick-run-label] { display: none; } }
      @container ab2-chat-tabs (max-width: 165px) { [data-chat-quick-toolbar] { display: none !important; } }
    `}</style>
    <DesktopChatTabNavigation panel={panel} group={active} items={navigationTabs} activeWorkspaceTab={active && activeWorkspaceTab(active.id)}
      select={(group, tab) => tab.kind === "chat" ? events.openChat(group, tab.id, undefined, true) : events.openWorkspaceTab(group, tab.id)}
      close={(group, tab) => tab.kind === "chat" ? events.closeChat(tab.id) : events.closeWorkspaceTab(group, tab.id)}
      closeEmptyGroup={splits.length ? events.closeGroup : undefined} />
    {groups.map(({ group, bounds }, index) => {
      const focused = visible && group.id === layout.active;
      const workspaceTabs = workspaceTabsFor(group.id);
      function contents(toolbar?: ReactNode, quickCommandAction?: ChatContextAction) {
        return <>
        {visible && <GroupTabs group={group} layout={layout} chats={group.ids.flatMap((id) => chats.find((task) => task.id === id) ?? [])}
          workspaceTabs={workspaceTabs} workspaceTab={activeWorkspaceTab(group.id)} providers={providers} focused={focused}
          leading={index === 0 ? leading : undefined} actions={index === 0 ? actions : undefined} quickToolbar={toolbar}
          closable={index > 0 && (group.ids.length > 0 || workspaceTabs.length > 0)} events={events} />}
        <div data-testid="desktop-chat-group-body" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", position: "relative" }}
          onDragOverCapture={(event) => {
            if (!event.dataTransfer.types.includes(tabType)) return;
            event.preventDefault();
            event.stopPropagation();
            const zone = dropZone(event);
            const source = zone !== "center" && findChatGroup(layout.root, (group) => group.ids[0] === dragged.current && group.ids.length === 1);
            const noChange = source && !workspaceTabsFor(source.id).length && splitDropKeepsPosition(layout.root, source.id, group.id, zone);
            event.dataTransfer.dropEffect = noChange ? "none" : "move";
            if (noChange) { setPreview(undefined); return; }
            setPreview((current) => current?.groupId === group.id && current.zone === zone ? current : { groupId: group.id, zone });
          }}
          onDragLeave={(event) => {
            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
            setPreview((current) => current?.groupId === group.id ? undefined : current);
          }}
          onDropCapture={(event) => {
            const id = event.dataTransfer.getData(tabType);
            if (!id) return;
            event.preventDefault();
            event.stopPropagation();
            setPreview(undefined);
            const zone = dropZone(event);
            if (zone === "center") events.openChat(group.id, id, null);
            else events.splitWithChat(group.id, id, zone);
          }}>
          {render(group, focused, quickCommandAction)}
          {preview?.groupId === group.id && <div aria-hidden="true" style={{ position: "absolute", pointerEvents: "none", zIndex: 10,
            inset: dropPreview[preview.zone], background: palette.accentSoft, opacity: 0.64, border: `1px solid ${palette.accent}`, borderRadius: 6 }} />}
        </div>
        </>;
      }
      return <section key={group.id} data-testid="desktop-chat-group" data-group-id={group.id} data-active={focused}
        aria-label={index === 0 ? "主会话窗格" : `会话窗格 ${index + 1}`}
        style={{ ...position(bounds), display: "flex", flexDirection: "column", overflow: "hidden" }}
        onPointerDownCapture={(event) => { if (!(event.target as Element).closest("[data-global-chat-actions]")) events.focus(group.id); }}
        onFocusCapture={(event) => { if (!(event.target as Element).closest("[data-global-chat-actions]")) events.focus(group.id); }}>
        <GroupQuickCommands project={quickCommands} group={group} chat={chats.find(({ id }) => id === group.selected)} workspaceTab={activeWorkspaceTab(group.id)}
          providers={providers} change={quickCommandsChange} onChange={quickCommandsChanged} visible={visible}>{contents}</GroupQuickCommands>
      </section>;
    })}
    {splits.map(({ split, bounds }) => {
      const vertical = split.direction === "right";
      const offset = vertical ? bounds.left + bounds.width * split.ratio : bounds.top + bounds.height * split.ratio;
      const axis = vertical ? "left" : "top";
      return <div key={split.id} role="separator" tabIndex={0} aria-orientation={vertical ? "vertical" : "horizontal"}
        aria-label={vertical ? "调整左右窗格" : "调整上下窗格"}
        aria-valuenow={Math.round(split.ratio * 100)} aria-valuemin={minimumSplitRatio * 100} aria-valuemax={maximumSplitRatio * 100}
        onPointerDown={(event) => { if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId); }}
        onPointerMove={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId) || !panel.current) return;
          const frame = panel.current.getBoundingClientRect();
          const relative = vertical ? (event.clientX - frame.left) / frame.width : (event.clientY - frame.top) / frame.height;
          resize(split.id, (relative * 100 - bounds[axis]) / (vertical ? bounds.width : bounds.height));
        }}
        onDoubleClick={() => resize(split.id, 0.5)}
        onKeyDown={(event) => {
          const previous = vertical ? "ArrowLeft" : "ArrowUp";
          const next = vertical ? "ArrowRight" : "ArrowDown";
          if (event.key !== previous && event.key !== next) return;
          event.preventDefault();
          resize(split.id, split.ratio + (event.key === previous ? -0.05 : 0.05));
        }}
        style={{ ...position(bounds), [axis]: `calc(${pct(offset)} - 3px)`, [vertical ? "width" : "height"]: 7,
          background: `linear-gradient(${vertical ? "90deg" : "0deg"}, transparent 3px, ${palette.edge} 3px 4px, transparent 4px)`,
          zIndex: 2, touchAction: "none", cursor: vertical ? "col-resize" : "row-resize" }} />;
    })}
  </div>;
}

const strip: CSSProperties = { height: 36, flexShrink: 0, display: "flex", alignItems: "center", padding: "0 3px",
  containerType: "inline-size", containerName: "ab2-chat-tabs",
  background: palette.canvas, borderBottom: `1px solid ${palette.edge}`, boxSizing: "border-box" };
const tabStyle = (current: boolean, focused: boolean): CSSProperties => ({ height: 34, display: "flex", alignItems: "center", flexShrink: 0,
  borderBottom: `2px solid ${current && focused ? palette.accent : "transparent"}`, background: current ? palette.paper : undefined });
const tabButton: CSSProperties = { border: 0, background: "none", cursor: "pointer", display: "flex", alignItems: "center",
  padding: "5px 0 5px 9px", maxWidth: 210, gap: 5, color: palette.ink, fontSize: 13, fontWeight: 600 };
const titleStyle: CSSProperties = { minWidth: 0, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" };
const tabClose: CSSProperties = { border: 0, background: "none", cursor: "pointer", color: palette.secondary, fontSize: 12, padding: "4px 7px" };
const renameInput: CSSProperties = { flex: 1, minWidth: 0, font: "inherit", padding: "3px 5px", color: palette.ink,
  borderRadius: 4, border: `1px solid ${palette.edge}`, background: palette.paper, outlineColor: palette.accent };
