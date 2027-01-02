import { createContext, useEffect, useLayoutEffect, useRef, useState,
  type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Linking } from "react-native";
import type { GitHubLinkRepository } from "@agentboard2/protocol";
import { chatSelectionAtPoint, quotableChatSelection, readChatSelection, type ChatSelectionActions } from "./desktopChatSelection";
import { copyChatText, copyDesktopChatCode } from "./chatWorkspaceClipboard";
import { ComposerIcon, ProviderIcon } from "./ComposerIcons";
import { desktopBridge } from "./connectionStorage";
import { chatFileRequestPath, chatWorkspaceFilePath, isHtmlReport, parseChatFileLink, resolveChatFilePath, type ChatFileTarget } from "./desktopChatFileLink";
import type { ChatFileLookup } from "./desktopChatFileLookup";
import { useChatLinkPreviews, useChatLinksInApp } from "./chatDisplayPreferences";
import { DesktopChatLinkPreview, type LoadGitHubPreview, type LoadLinkPreview } from "./DesktopChatLinkPreview";
import { isRemoteLoopbackChatLink } from "./chatBrowserLink";
import { palette } from "./ui";

export const isChatWebLink = (url: string) => /^https?:\/\//iu.test(url);
export const openChatWebLink = (url: string) => desktopBridge?.openExternal(url) ?? Linking.openURL(url);

export function copyChatContextText(text: string) {
  void copyChatText(text).catch(() => {});
}

type Icon = Parameters<typeof ComposerIcon>[0]["name"];
export type ChatContextAction = {
  label: string; icon: Icon; run(): void; title?: string; shortcut?: string; disabled?: boolean; destructive?: boolean;
  submenu?: ChatContextAction[][]; key?: string; section?: string; provider?: { id: string; name: string };
};
type ContextState = {
  x: number; y: number; focus?: HTMLElement; selection?: string; actions: ChatContextAction[];
  link?: { destination: string; copy: string; copyLabel: string };
};
type OpenContext = (event: ReactMouseEvent<HTMLElement>, actions?: ChatContextAction[]) => void;
type LinkActions = NonNullable<ContextState["link"]> & {
  action: ChatContextAction; alternate?: ChatContextAction; secondary?: ChatContextAction; download?: ChatContextAction; copyFile?: ChatContextAction;
};
export type NativeChatFileAction = (action: "open" | "reveal" | "copy" | "prefer-editor", file: ChatFileTarget) => void;
export type RemoteChatFileAction = (action: "download" | "download-open", file: ChatFileTarget) => void;
export type OpenChatBrowser = (url: string, placement: "adjacent" | "source") => void;
export const DesktopChatContext = createContext<{
  open: OpenContext; activateLink(event: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLElement>, href: string): void;
  fileLookup?: ChatFileLookup;
  githubReference?: GitHubLinkRepository;
} | undefined>(undefined);

export function DesktopChatContextMenu({ enabled, active = true, children, openFile, openLinkedFile, nativeFileAction, remoteFileAction, openBrowser,
  remoteBrowserSource = false, openPortPreview, onLinkError, cwd, fileLookup, selectionActions, paneActions = [],
  loadLinkPreview, loadGitHubPreview, githubReference }: {
  enabled: boolean; active?: boolean; children: ReactNode; openFile(path: string): void; openLinkedFile?(target: ChatFileTarget): void; cwd?: string;
  nativeFileAction?: NativeChatFileAction;
  remoteFileAction?: RemoteChatFileAction;
  openBrowser?: OpenChatBrowser;
  remoteBrowserSource?: boolean;
  openPortPreview?(url: string): void;
  onLinkError?(error: string): void;
  fileLookup?: ChatFileLookup;
  selectionActions?: ChatSelectionActions; paneActions?: ChatContextAction[][];
  loadLinkPreview?: LoadLinkPreview;
  loadGitHubPreview?: LoadGitHubPreview;
  githubReference?: GitHubLinkRepository;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const [context, setContext] = useState<ContextState>();
  const [copied, setCopied] = useState<ContextState["link"]>();
  const linksInApp = useChatLinksInApp();
  const linkPreviews = useChatLinkPreviews();
  const [submenu, setSubmenu] = useState<{ label: string; anchor: HTMLButtonElement }>();
  const currentSubmenu = useRef(submenu);
  currentSubmenu.current = submenu;
  const focusSubmenu = useRef(false);
  const groups = [...(context?.actions.length ? [context.actions] : []), ...(context?.link ? [] : paneActions)].filter((group) => group.length);
  const submenuGroups = submenu && groups.flat().find(({ label }) => label === submenu.label)?.submenu;
  useEffect(() => {
    if (!enabled || !active) { setContext(undefined); setSubmenu(undefined); }
  }, [enabled, active]);

  useLayoutEffect(() => {
    if (!enabled || !active || !context || !menuRef.current) return;
    const menu: HTMLDivElement = menuRef.current;
    const below = window.innerHeight - context.y - 8;
    const above = context.y - 8;
    const placeAbove = context.link ? above >= menu.offsetHeight : below < menu.offsetHeight && above > below;
    const top = placeAbove ? context.y - menu.offsetHeight : context.y;
    menu.style.top = `${Math.max(8, Math.min(top, window.innerHeight - menu.offsetHeight - 8))}px`;
    (menu.querySelector<HTMLElement>("[data-chat-link-primary]") ??
      menu.querySelector<HTMLElement>('button[role="menuitem"]:not(:disabled)'))?.focus({ preventScroll: true });
    function keyDown(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229 || !(event.target instanceof Node) || !portalRef.current?.contains(event.target)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        const sub = currentSubmenu.current;
        if (sub) { setSubmenu(undefined); sub.anchor.focus({ preventScroll: true }); }
        else close(true);
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c" && context?.selection) {
        event.preventDefault();
        event.stopPropagation();
        copyChatContextText(context.selection);
        close(true);
      } else if (event.key === "Tab") close(true);
    }
    function clickOutside(event: PointerEvent) {
      if (event.target instanceof Node && !portalRef.current?.contains(event.target)) close(false);
    }
    function blur() { close(false); }
    window.addEventListener("keydown", keyDown, true);
    document.addEventListener("pointerdown", clickOutside, true);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", keyDown, true);
      document.removeEventListener("pointerdown", clickOutside, true);
      window.removeEventListener("blur", blur);
    };
  }, [context, enabled, active]);

  useLayoutEffect(() => {
    if (!submenu || !submenuRef.current) return;
    const anchor = submenu.anchor.getBoundingClientRect();
    const panel = submenuRef.current;
    const width = panel.offsetWidth;
    const right = anchor.right + 5;
    const left = right + width <= window.innerWidth - 8 ? right : Math.max(8, anchor.left - width - 5);
    panel.style.left = `${left}px`;
    panel.style.top = `${Math.max(8, Math.min(anchor.top, window.innerHeight - panel.offsetHeight - 8))}px`;
    if (focusSubmenu.current) {
      focusSubmenu.current = false;
      panel.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    }
  }, [submenu, submenuGroups]);

  function close(restore: boolean) {
    setContext(undefined);
    setSubmenu(undefined);
    if (restore && context?.focus?.isConnected) context.focus.focus({ preventScroll: true });
  }

  function linkActions(href: string): LinkActions | undefined {
    const mac = navigator.userAgent.includes("Mac");
    const modifier = mac ? "⌘" : "Ctrl";
    const shortcut = modifier + "+点击";
    if (isChatWebLink(href)) {
      const remoteLoopback = remoteBrowserSource && isRemoteLoopbackChatLink(href);
      const system: ChatContextAction = { label: "系统浏览器", icon: "external", run: () => {
        if (remoteLoopback && openPortPreview) openPortPreview(href);
        else if (remoteLoopback) onLinkError?.("该地址属于远程主机，需要在主机浏览器中打开");
        else void openChatWebLink(href).catch(() => onLinkError?.("无法启动系统浏览器"));
      } };
      const embedded: ChatContextAction | undefined = openBrowser && {
        label: "内置浏览器", icon: "globe", run: () => openBrowser(href, "adjacent"),
      };
      const [primary, alternate] = (linksInApp || (remoteLoopback && !openPortPreview)) && embedded ? [embedded, system] : [system, embedded];
      return {
        destination: href, copy: href, copyLabel: "复制链接",
        action: { ...primary, shortcut },
        alternate: alternate ? { ...alternate, shortcut: "Shift+" + shortcut } : undefined,
        secondary: openBrowser && !remoteBrowserSource
          ? { label: "在新标签页中打开", icon: "plus", run: () => openBrowser(href, "source") } : undefined,
      };
    }
    const file = parseChatFileLink(href);
    if (!file) return;
    const path = resolveChatFilePath(file.path, cwd);
    const workspaceRoot = !!cwd && chatWorkspaceFilePath(file.path, cwd, true)?.path === "";
    const folder = workspaceRoot || /[/\\]$/u.test(file.path);
    const openNative = nativeFileAction && (() => nativeFileAction("open", file));
    const external = !!cwd && !chatWorkspaceFilePath(file.path, cwd, true);
    const report = isHtmlReport(file.path);
    const openExternal = external && !report && !folder;
    const openEditor = () => nativeFileAction ? nativeFileAction("prefer-editor", file)
      : openLinkedFile ? openLinkedFile(file) : openFile(chatFileRequestPath(file));
    const revealLabel = mac ? "在 Finder 中显示" : /Windows/u.test(navigator.userAgent) ? "在文件资源管理器中显示" : "在文件管理器中显示";
    return {
      destination: chatFileRequestPath({ ...file, path }), copy: path, copyLabel: "复制路径",
      action: folder && openNative ? { label: "打开文件夹", icon: "folder", shortcut, run: openNative }
        : report ? { label: "内置浏览器预览", icon: "file", shortcut, run: () => openFile(file.path) }
        : openExternal && openNative ? { label: "用默认应用打开", icon: "external", shortcut, run: openNative }
        : openExternal && remoteFileAction ? { label: "下载并使用默认应用打开", icon: "external", shortcut, run: () => remoteFileAction("download-open", file) }
        : { label: "打开文件", icon: "file", shortcut, run: openEditor },
      alternate: openExternal ? undefined : !folder && openNative ? { label: "用默认应用打开", icon: "external",
        shortcut: "Shift+" + shortcut, run: openNative }
        : !folder && remoteFileAction ? { label: "下载并使用默认应用打开", icon: "external",
          shortcut: "Shift+" + shortcut, run: () => remoteFileAction("download-open", file) } : undefined,
      copyFile: nativeFileAction && !folder
        ? { label: "复制文件", icon: "copy", run: () => nativeFileAction("copy", file) } : undefined,
      secondary: nativeFileAction && !workspaceRoot ? { label: revealLabel, icon: "folder", run: () => nativeFileAction("reveal", file) }
        : undefined,
      download: !folder && remoteFileAction ? { label: "下载…", icon: "download", run: () => remoteFileAction("download", file) } : undefined,
    };
  }

  function activateLink(event: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLElement>, href: string) {
    const link = linkActions(href);
    if (!link) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.altKey) return;
    const modified = navigator.userAgent.includes("Mac") ? event.metaKey : event.ctrlKey;
    if (modified) {
      close(false);
      (event.shiftKey ? link.alternate ?? link.action : link.action).run();
      return;
    }
    const focus = event.currentTarget;
    const rect = focus.getBoundingClientRect();
    const position = "clientX" in event && event.detail !== 0
      ? { x: event.clientX, y: event.clientY } : { x: rect.left, y: rect.bottom };
    setSubmenu(undefined);
    setCopied(undefined);
    const actions = [link.action, link.alternate, link.secondary, link.download].filter((item): item is ChatContextAction => !!item);
    setContext({ ...position, focus, actions, link });
  }

  function open(event: ReactMouseEvent<HTMLElement>, messageActions: ChatContextAction[] = []) {
    const root = rootRef.current;
    if (event.defaultPrevented || !root || !(event.target instanceof Element) || !root.contains(event.target)) return;
    const selected = readChatSelection(root);
    const keyboard = event.clientX === 0 && event.clientY === 0;
    const selection = selected && (keyboard || chatSelectionAtPoint(selected.range, event.clientX, event.clientY)) ? selected : undefined;
    const quote = selection && selectionActions && quotableChatSelection(selection);
    const link = event.target.closest<HTMLElement>("[data-chat-link]")?.dataset.chatLink;
    const codeBlock = event.target.closest<HTMLElement>("[data-chat-code-block]");
    const codeSource = codeBlock?.querySelector<HTMLElement>("[data-chat-code-source]");
    const code = codeBlock?.dataset.chatCodeCopy ??
      (codeSource ? (codeSource.textContent ?? "") + (codeSource.hasAttribute("data-chat-code-final-newline") ? "\n" : "") : "");
    const targeted: ChatContextAction[] = [];
    if (selection) targeted.push({ label: "复制", shortcut: "Ctrl+C", icon: "copy", run: () => copyChatContextText(selection.text) });
    if (quote && selectionActions) targeted.push(...selectionActions(quote));
    const linkTarget = link && linkActions(link);
    if (linkTarget) {
      for (const item of [linkTarget.action, linkTarget.alternate, linkTarget.secondary, linkTarget.download, linkTarget.copyFile]) {
        if (item) targeted.push({ ...item, shortcut: undefined });
      }
      targeted.push({ label: linkTarget.copyLabel, icon: "copy", run: () => copyChatContextText(linkTarget.copy) });
    }
    if (code) targeted.push({ label: "复制代码", icon: "copy", run: () => void copyDesktopChatCode(code).catch(() => {}) });
    const actions = [...targeted, ...messageActions];
    if (!actions.length && !paneActions.some((group) => group.length)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!selection && selected) root.ownerDocument.getSelection()?.removeAllRanges();
    const rect = event.target.getBoundingClientRect();
    const focused = document.activeElement;
    const fallback = event.target.closest<HTMLElement>('[data-chat-context-message], [data-testid="chat-transcript-region"]');
    const pane = root.closest('dialog[open], [id^="agentboard2-chat-pane-"]') ?? root;
    const focus = focused instanceof HTMLElement && pane.contains(focused) ? focused : fallback ?? undefined;
    setSubmenu(undefined);
    setContext({ x: keyboard ? rect.left : event.clientX, y: keyboard ? rect.bottom : event.clientY,
      focus, selection: selection?.text, actions });
  }

  function openSubmenu(item: ChatContextAction, anchor: HTMLButtonElement, focus: boolean) {
    if (item.disabled) return;
    if (submenu?.label === item.label) {
      if (focus) submenuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
      return;
    }
    focusSubmenu.current = focus;
    setSubmenu({ label: item.label, anchor });
    item.run();
  }

  function renderPanel(groups: ChatContextAction[][], nested = false) {
    const link = nested ? undefined : context?.link;
    const width = link ? 324 : nested ? 240 : 224;
    return <div ref={nested ? submenuRef : menuRef} role="menu" aria-label={nested ? submenu?.label : link ? "链接操作" : "消息操作"}
      data-chat-context-menu={nested || link ? undefined : ""} data-chat-link-actions={link ? "" : undefined} onKeyDown={(event) => {
      if (event.nativeEvent.isComposing) return;
      if (nested && event.key === "ArrowLeft") {
        event.preventDefault();
        submenu?.anchor.focus({ preventScroll: true });
        setSubmenu(undefined);
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
      const index = items.findIndex((item) => item === document.activeElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
        : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      if (!items[next]) return;
      event.preventDefault();
      items[next].focus();
    }}
    style={{ position: "fixed", zIndex: nested ? 1001 : 1000, width, maxWidth: "calc(100vw - 16px)",
      padding: 4, boxSizing: "border-box", overflowY: "auto", maxHeight: "calc(100vh - 16px)",
      left: nested ? 0 : Math.max(8, Math.min(context!.x, window.innerWidth - width - 8)), top: nested ? 0 : context!.y,
      border: `1px solid ${palette.edge}`, borderRadius: 9, background: palette.paper, boxShadow: "0 6px 24px #18203622" }}>
    {link && <div style={{ display: "flex", alignItems: "center", gap: 4, borderBottom: `1px solid ${palette.edge}`,
      padding: "3px 4px 5px", marginBottom: 3 }}>
      <span title={link.destination} style={{ flex: 1, minWidth: 0, color: palette.muted, font: "11px Consolas, monospace",
        overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{link.destination}</span>
      <button type="button" role="menuitem" className="ab-chat-context-action" tabIndex={-1}
        title={copied === link ? "已复制" : link.copyLabel} aria-label={link.copyLabel}
        onClick={() => void copyChatText(link.copy).then((saved) => { if (saved) setCopied(link); }).catch(() => {})}
        style={{ display: "grid", placeItems: "center", border: 0, borderRadius: 4, padding: 3,
          color: palette.muted, background: "none", cursor: "pointer" }}><ComposerIcon name={copied === link ? "check" : "copy"} size={14} /></button>
    </div>}
    {groups.map((group, index) => <div key={group[0].key ?? group[0].label} role="group">
      {index > 0 && <div role="separator" style={{ borderTop: `1px solid ${palette.edge}`, margin: "4px 0" }} />}
      {group[0].section && <div style={{ padding: "4px 8px", color: palette.muted, fontSize: 11, fontWeight: 600 }}>
        {group[0].section}
      </div>}
      {group.map((item, index) => <button type="button" role="menuitem" key={item.key ?? `${item.label}/${index}`} disabled={item.disabled}
        aria-label={item.label} title={item.title} aria-haspopup={item.submenu ? "menu" : undefined}
        aria-expanded={item.submenu ? submenu?.label === item.label : undefined}
        tabIndex={-1} className="ab-chat-context-action" data-chat-link-primary={link && index === 0 ? "" : undefined}
        onPointerEnter={(event) => {
          if (event.pointerType === "touch" || nested) return;
          if (item.submenu) openSubmenu(item, event.currentTarget, false);
          else if (submenu) setSubmenu(undefined);
        }}
        onKeyDown={(event) => {
          if (item.submenu && event.key === "ArrowRight") {
            event.preventDefault();
            openSubmenu(item, event.currentTarget, true);
          }
        }}
        onClick={(event) => {
          if (item.submenu) openSubmenu(item, event.currentTarget, true);
          else { close(true); item.run(); }
        }}
        style={{ display: "flex", width: "100%", minHeight: 30, alignItems: "center", gap: 8, padding: "0 8px", border: 0,
          borderRadius: 5, color: item.destructive ? "#b42318" : palette.ink, background: "transparent", font: "inherit",
          fontSize: 13, textAlign: "left", cursor: item.disabled ? "default" : "pointer", opacity: item.disabled ? 0.5 : 1 }}>
        {item.provider ? <ProviderIcon id={item.provider.id} label={item.provider.name} size={14} /> : <ComposerIcon name={item.icon} size={15} />}
        <span>{item.label}</span>
        {item.shortcut && <span aria-hidden="true" style={{ marginLeft: "auto", fontSize: 11, color: palette.muted }}>{item.shortcut}</span>}
        {item.submenu && <span aria-hidden="true" style={{ marginLeft: "auto", transform: "rotate(-90deg)" }}><ComposerIcon name="chevron" size={13} /></span>}
      </button>)}
    </div>)}
    </div>;
  }

  if (!enabled) return children;
  const menu = active && context && <div ref={portalRef} style={{ display: "contents" }}>
    {renderPanel(groups)}
    {submenuGroups && renderPanel(submenuGroups, true)}
    <style>{`.ab-chat-context-action:is(:hover,:focus-visible,[aria-expanded="true"]):not(:disabled) { background: ${palette.canvas} !important; outline: none; }`}</style>
  </div>;
  return <DesktopChatContext.Provider value={{ open, activateLink, fileLookup, githubReference }}>
    <div ref={rootRef} style={{ display: "contents" }} onContextMenu={(event) => open(event)} onMouseDownCapture={(event) => {
      if (event.button !== 2 || !rootRef.current) return;
      const selection = readChatSelection(rootRef.current);
      if (selection && chatSelectionAtPoint(selection.range, event.clientX, event.clientY)) event.preventDefault();
    }}>{children}</div>
    {(loadGitHubPreview || linkPreviews && loadLinkPreview) && <DesktopChatLinkPreview root={rootRef}
      load={linkPreviews ? loadLinkPreview : undefined} loadGitHub={loadGitHubPreview} />}
    {menu && (require("react-dom") as { createPortal(node: ReactNode, container: Element): ReactNode }).createPortal(
      menu, rootRef.current?.closest("dialog[open]") ?? document.body)}
  </DesktopChatContext.Provider>;
}
