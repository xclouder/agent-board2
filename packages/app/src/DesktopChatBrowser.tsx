import { createElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BoardClient } from "@agentboard2/client";
import { ComposerIcon, ComposerIconButton } from "./ComposerIcons";
import { desktopBridge } from "./connectionStorage";
import { browserBackEvent } from "./desktopBack";
import { copyChatContextText, openChatWebLink } from "./DesktopChatContextMenu";
import { RemoteChatBrowserViewport, useRemoteChatBrowser } from "./RemoteChatBrowserViewport";
import { isRemoteLoopbackChatLink } from "./chatBrowserLink";
import { palette } from "./ui";

export type ChatBrowserTab = { key: string; title: string; url: string; sourceTaskId?: string };
type BrowserGuest = HTMLElement & {
  canGoBack(): boolean; canGoForward(): boolean; getTitle(): string; getURL(): string; getWebContentsId(): number;
  goBack(): void; goForward(): void; loadURL(url: string): Promise<void>; reload(): void; stop(): void;
};
type LoadFailure = Event & { errorCode?: number; errorDescription?: string; isMainFrame?: boolean };

export function chatBrowserUrl(value: string) {
  if (/[\u0000-\u001f\u007f]/u.test(value)) return;
  try {
    const url = new URL(value);
    if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password && url.href.length <= 8192) return url;
  } catch { /* The address field reports an invalid URL. */ }
}

function addressBarUrl(value: string) {
  const localDevAddress = /^(?:(?:[a-z0-9-]+\.)*localhost\.?|(?:[a-z0-9-]+\.)+local\.?|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[[a-f0-9:]+\])(?::\d+)?(?:[/?#]|$)/iu.test(value);
  const hostWithPort = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)+|\[[a-f0-9:]+\]):\d+(?:[/?#]|$)/iu.test(value);
  const explicitScheme = !localDevAddress && !hostWithPort && /^[a-z][a-z0-9+.-]*:/iu.test(value);
  if (explicitScheme) return chatBrowserUrl(value);
  if (!value || value.startsWith("/") || value.startsWith("\\")) return;
  return chatBrowserUrl((localDevAddress ? "http://" : "https://") + value);
}

export function DesktopChatBrowser({ tab, active, titleChanged, openPopup, close, remoteClient, remoteHostName, openPortPreview }: {
  tab: ChatBrowserTab; active: boolean; remoteClient?: BoardClient; remoteHostName?: string;
  openPortPreview?(url: string): void;
  titleChanged(id: string, title: string): void; openPopup(url: string): void; close(): void;
}) {
  const guest = useRef<BrowserGuest>(null);
  const container = useRef<HTMLElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const actions = useRef({ active, titleChanged, openPopup, close });
  actions.current = { active, titleChanged, openPopup, close };
  const [localUrl, setUrl] = useState(tab.url);
  const [draft, setDraft] = useState<string>();
  const [localReady, setReady] = useState(false);
  const [localLoading, setLoading] = useState(true);
  const [attachment, setAttachment] = useState<string>();
  const [localHistory, setHistory] = useState({ back: false, forward: false });
  const [error, setError] = useState<string>();
  const remote = !!tab.sourceTaskId;
  const surface = useRemoteChatBrowser({ client: remoteClient, taskId: tab.sourceTaskId, active,
    startUrl: tab.url, title: (title) => titleChanged(tab.key, title), popup: openPopup });
  const url = remote ? surface.frame?.url ?? tab.url : localUrl;
  const ready = remote ? surface.ready : localReady;
  const loading = remote ? surface.frame?.loading ?? !surface.error : localLoading;
  const history = remote ? surface.frame ?? { back: false, forward: false } : localHistory;
  const issue = error ?? surface.error;

  useEffect(() => {
    if (remote) return;
    let live = true;
    void desktopBridge?.prepareChatBrowser?.(tab.url).then((marker) => { if (live) setAttachment(marker); }).catch(() => {
      if (live) { setLoading(false); setError("无法创建网页标签"); }
    });
    return () => { live = false; };
  }, [remote, tab.url]);

  function selectAddress() {
    address.current?.focus();
    address.current?.select();
  }

  useLayoutEffect(() => {
    const element = guest.current;
    if (!element) return;
    const view = element;
    function sync() {
      try {
        if (view.getWebContentsId() <= 0) return;
        const actual = chatBrowserUrl(view.getURL());
        if (!actual) return;
        setReady(true);
        setUrl(actual.href);
        setHistory({ back: view.canGoBack(), forward: view.canGoForward() });
        const title = view.getTitle().replace(/[\u0000-\u001f\u007f]/gu, "").trim().slice(0, 140);
        actions.current.titleChanged(tab.key, title || actual.hostname);
      } catch { /* The guest is attaching or closing. */ }
    }
    function started() { setLoading(true); setError(undefined); }
    function stopped() { setLoading(false); sync(); }
    function failed(event: Event) {
      const failure = event as LoadFailure;
      if (failure.isMainFrame === false || failure.errorCode === -3) return;
      setLoading(false);
      setError(failure.errorDescription ? `无法加载网页（${failure.errorDescription}）` : "无法加载网页");
    }
    function gone() { setLoading(false); setReady(false); setError("网页进程已关闭"); }
    const events = {
      "dom-ready": sync, "did-navigate": sync, "did-navigate-in-page": sync, "page-title-updated": sync,
      "did-start-loading": started, "did-stop-loading": stopped, "did-fail-load": failed, "render-process-gone": gone,
    };
    for (const [name, listener] of Object.entries(events)) view.addEventListener(name, listener);
    const unsubscribe = desktopBridge?.onChatBrowserEvent?.((event) => {
      if (!actions.current.active) return;
      try { if (event.pageId !== view.getWebContentsId()) return; }
      catch { return; }
      if (event.type === "address") selectAddress();
      else if (event.type === "close") actions.current.close();
      else if (event.type === "popup") actions.current.openPopup(event.url);
      else if (event.type === "shortcut") {
        const { type, ...keys } = event.shortcut;
        view.dispatchEvent(new KeyboardEvent(type, { ...keys, bubbles: true, cancelable: true }));
      }
    });
    sync();
    return () => {
      unsubscribe?.();
      for (const [name, listener] of Object.entries(events)) view.removeEventListener(name, listener);
    };
  }, [attachment, tab.key]);

  function navigate() {
    const value = (draft ?? url).trim();
    const next = addressBarUrl(value);
    if (!next) { setError("请输入有效的 HTTP 或 HTTPS 地址"); return; }
    setDraft(undefined);
    setError(undefined);
    if (remote) {
      surface.setError(undefined);
      void surface.send({ action: "navigate", url: next.href }).catch((failure: Error) => setError(failure.message));
      return;
    }
    setUrl(next.href);
    try {
      void guest.current?.loadURL(next.href).catch((failure: unknown) => {
        const message = failure instanceof Error ? failure.message : String(failure);
        if (!message.includes("ERR_ABORTED")) setError("无法加载网页");
      });
    } catch { setError("网页尚未就绪"); }
  }

  function command(action: "back" | "forward" | "reload" | "stop") {
    if (remote) {
      setError(undefined);
      if (!surface.ready) surface.retry();
      else void surface.send({ action: "command", command: action }).catch((failure: Error) => setError(failure.message));
      return;
    }
    try {
      const page = guest.current;
      if (action === "back") page?.goBack();
      if (action === "forward") page?.goForward();
      if (action === "reload") page?.reload();
      if (action === "stop") page?.stop();
    } catch { setError("网页尚未就绪"); }
  }

  useLayoutEffect(() => {
    const element = container.current;
    if (!element || !active || !history.back) return;
    const back = (event: Event) => {
      event.preventDefault();
      command("back");
    };
    element.addEventListener(browserBackEvent, back);
    return () => element.removeEventListener(browserBackEvent, back);
  });

  const partition = desktopBridge?.chatBrowserPartition;
  return <section ref={container} data-chat-browser-tab={tab.key} aria-label="内置浏览器"
    style={{ display: active ? "flex" : "none", flex: 1, minHeight: 0, minWidth: 0, flexDirection: "column", background: palette.paper }}
    onKeyDownCapture={(event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") {
        event.preventDefault();
        event.stopPropagation();
        selectAddress();
      } else if (remote && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "r" && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        command("reload");
      }
    }}>
    <div role="toolbar" aria-label="网页导航" style={{ display: "flex", minWidth: 0, alignItems: "center", gap: 2, padding: "4px 6px",
      borderBottom: `1px solid ${palette.edge}`, background: palette.canvas }}>
      <ComposerIconButton compact icon="back" label="返回上一页" disabled={!history.back} onPress={() => command("back")} />
      <ComposerIconButton compact icon="forward" label="前往下一页" disabled={!history.forward} onPress={() => command("forward")} />
      <ComposerIconButton compact icon={loading ? "close" : "refresh"} label={loading ? "停止加载" : "刷新网页"}
        onPress={() => command(loading ? "stop" : "reload")} />
      <form onSubmit={(event) => { event.preventDefault(); navigate(); }} style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center" }}>
        {remote && <span title={remoteHostName} aria-label={remoteHostName ? "网页所在主机 " + remoteHostName : "远程主机"}
          style={{ display: "inline-flex", color: palette.secondary, padding: "0 5px" }}><ComposerIcon name="computer" size={14} /></span>}
        <input ref={address} aria-label="网页地址" autoComplete="off" spellCheck={false} value={draft ?? url}
          onFocus={(event) => { setDraft(url); event.currentTarget.select(); }} onBlur={() => setDraft(undefined)}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Escape") { setDraft(undefined); event.currentTarget.blur(); } }}
          style={{ flex: 1, minWidth: 0, height: 27, padding: "3px 7px", boxSizing: "border-box", font: "inherit", fontSize: 12,
            background: palette.paper, color: palette.ink, border: `1px solid ${palette.edge}`, borderRadius: 6 }} />
      </form>
      <ComposerIconButton compact icon="copy" label="复制网页地址" onPress={() => copyChatContextText(url)} />
      <ComposerIconButton compact icon="external" label="在系统浏览器中打开网页"
        onPress={() => {
          if (remote && isRemoteLoopbackChatLink(url)) {
            if (openPortPreview) { setError(undefined); openPortPreview(url); }
            else setError("该地址属于远程主机，需要在主机浏览器中打开");
          }
          else void openChatWebLink(url).catch(() => setError("无法启动系统浏览器"));
        }} />
    </div>
    {issue && <div role="alert" style={{ fontSize: 12, padding: "7px 9px", background: palette.errorBg, color: palette.danger }}>{issue}
      {remote && surface.error && remoteClient && <button type="button" onClick={() => { setError(undefined); surface.retry(); }}
        style={{ marginLeft: 8, font: "inherit", color: palette.accent, border: 0, background: "transparent", cursor: "pointer" }}>重连</button>}
    </div>}
    {!ready && loading && <div role="status" style={{ fontSize: 12, padding: "6px 9px", color: palette.muted }}>正在打开网页…</div>}
    {remote ? <RemoteChatBrowserViewport surface={surface} /> : partition && attachment && createElement("webview", {
      ref: guest, src: attachment, partition, allowpopups: "",
      style: { display: "flex", flex: 1, minHeight: 0, minWidth: 0, width: "100%" },
    })}
  </section>;
}
