import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { BoardClient } from "@agentboard2/client";
import type { ChatBrowserFrame, ChatBrowserInput, ChatBrowserRequest } from "@agentboard2/protocol";
import { palette } from "./ui";

type BrowserRequest = Exclude<ChatBrowserRequest, { action: "open" | "close" | "frame" }>;
type WithoutPage<T> = T extends { pageId: string } ? Omit<T, "pageId"> : never;
type BrowserCommands = WithoutPage<BrowserRequest>;
type Frame = Omit<ChatBrowserFrame, "image">;
type RemotePage = { client: BoardClient; id: string };
type RemoteProps = {
  client?: BoardClient; taskId?: string; active: boolean; startUrl: string;
  title(title: string): void; popup(url: string): void;
};

export function useRemoteChatBrowser({ client, taskId, active, startUrl, title, popup }: RemoteProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const address = useRef(startUrl);
  const callbacks = useRef({ title, popup });
  callbacks.current = { title, popup };
  const [page, setPage] = useState<RemotePage>();
  const [frame, setFrame] = useState<Frame>();
  const [image, setImage] = useState<string>();
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const lastFrame = useRef(0);
  const lastPopup = useRef(0);

  function dimensions() {
    const box = viewport.current?.getBoundingClientRect();
    return {
      width: Math.min(1600, Math.max(240, Math.round(box?.width || 960))),
      height: Math.min(1000, Math.max(160, Math.round(box?.height || 700))),
    };
  }

  useEffect(() => {
    if (!client || !taskId) return;
    let live = true;
    let owned: string | undefined;
    setPage(undefined);
    setFrame(undefined);
    setImage(undefined);
    setError(undefined);
    lastFrame.current = 0;
    lastPopup.current = 0;
    void client.call("chat.browser", { action: "open", taskId, url: address.current, ...dimensions() }).then(({ pageId }) => {
      if (!pageId) throw new Error("无法创建主机网页标签");
      if (live) {
        owned = pageId;
        setPage({ client, id: pageId });
      } else void client.call("chat.browser", { action: "close", pageId }).catch(() => {});
    }).catch((failure: Error) => { if (live) setError(failure.message); });
    return () => {
      live = false;
      if (owned) void client.call("chat.browser", { action: "close", pageId: owned }).catch(() => {});
    };
  }, [client, revision, taskId]);

  const currentPage = page?.client === client ? page : undefined;
  useEffect(() => {
    if (!active || !currentPage) return;
    const { client, id } = currentPage;
    let live = true;
    let next: ReturnType<typeof setTimeout>;
    let resize: ReturnType<typeof setTimeout>;
    let previousSize = "";
    const observer = new ResizeObserver(() => {
      clearTimeout(resize);
      resize = setTimeout(() => {
        const size = dimensions();
        const key = size.width + "x" + size.height;
        if (key === previousSize || !live) return;
        previousSize = key;
        void client.call("chat.browser", { action: "resize", pageId: id, ...size })
          .catch((failure: Error) => { if (live) setError(failure.message); });
      }, 100);
    });
    if (viewport.current) observer.observe(viewport.current);
    async function poll() {
      try {
        const reply = await client.call("chat.browser", { action: "frame", pageId: id, after: lastFrame.current });
        if (!live || !reply.frame) return;
        const { image, imageType, ...state } = reply.frame;
        if (image) {
          lastFrame.current = state.sequence;
          setImage("data:image/" + (imageType === "png" ? "png" : "jpeg") + ";base64," + image);
        }
        address.current = state.url;
        if (state.title) callbacks.current.title(state.title);
        if (state.popup && state.popup.id > lastPopup.current) {
          lastPopup.current = state.popup.id;
          callbacks.current.popup(state.popup.url);
        }
        setFrame((previous) => previous && previous.sequence === state.sequence && previous.title === state.title &&
          previous.url === state.url && previous.loading === state.loading && previous.back === state.back &&
          previous.forward === state.forward && previous.width === state.width && previous.height === state.height &&
          previous.error === state.error ? previous : state);
        next = setTimeout(poll, 90);
      } catch (failure) { if (live) setError(failure instanceof Error ? failure.message : String(failure)); }
    }
    void poll();
    return () => { live = false; clearTimeout(next); clearTimeout(resize); observer.disconnect(); };
  }, [active, currentPage]);

  async function send(command: BrowserCommands) {
    if (!currentPage) throw new Error("主机浏览器还未就绪");
    await currentPage.client.call("chat.browser", { ...command, pageId: currentPage.id });
  }

  return { viewport, frame, image, send, inputPage: active ? currentPage : undefined, ready: !!currentPage,
    retry: () => setRevision((value) => value + 1),
    error: taskId ? (!client ? "与网页所在主机的连接已断开" : error ?? frame?.error) : undefined, setError };
}

type BrowserSurface = ReturnType<typeof useRemoteChatBrowser>;
const modifiersFor = (event: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) =>
  Number(event.altKey) | (Number(event.ctrlKey) << 1) | (Number(event.metaKey) << 2) | (Number(event.shiftKey) << 3);
const boundedDelta = (value: number) => Math.min(2000, Math.max(-2000, value));

export function RemoteChatBrowserViewport({ surface }: { surface: BrowserSurface }) {
  const { viewport, frame, image, ready } = surface;
  const proxy = useRef<HTMLTextAreaElement>(null);
  const inputState = useRef<{ page?: RemotePage; pending: ChatBrowserInput[]; sending: boolean }>({ pending: [], sending: false });
  if (inputState.current.page !== surface.inputPage) {
    inputState.current = { page: surface.inputPage, pending: [], sending: false };
  }
  const lastMove = useRef(0);

  function queue(input: ChatBrowserInput) {
    const batch = inputState.current;
    if (!batch.page) return;
    const page = batch.page;
    const tail = batch.pending.at(-1);
    if (input.kind === "pointer" && input.type === "mouseMoved" && tail?.kind === "pointer" && tail.type === "mouseMoved") {
      batch.pending[batch.pending.length - 1] = input;
    } else if (batch.pending.length < 128) batch.pending.push(input);
    if (batch.sending) return;
    batch.sending = true;
    void (async () => {
      try {
        while (batch.pending.length && inputState.current === batch) {
          await page.client.call("chat.browser", { action: "input", pageId: page.id, input: batch.pending.splice(0, 32) });
        }
      } catch {
        batch.pending = [];
      } finally { batch.sending = false; }
    })();
  }

  function mousePosition(event: { clientX: number; clientY: number; buttons: number; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
    const bounds = viewport.current?.getBoundingClientRect();
    if (!frame || !bounds?.width || !bounds.height) return;
    return {
      x: Math.min(frame.width, Math.max(0, (event.clientX - bounds.left) / bounds.width * frame.width)),
      y: Math.min(frame.height, Math.max(0, (event.clientY - bounds.top) / bounds.height * frame.height)),
      buttons: event.buttons & 7, modifiers: modifiersFor(event),
    };
  }

  function pointer(event: PointerEvent<HTMLDivElement>, type: "mouseMoved" | "mousePressed" | "mouseReleased") {
    const position = mousePosition(event);
    if (!position) return;
    if (type === "mouseMoved" && Date.now() - lastMove.current < 45) return;
    if (type === "mousePressed") {
      proxy.current?.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      event.preventDefault();
    }
    lastMove.current = Date.now();
    const button = event.button === 0 ? "left" : event.button === 2 ? "right" : event.button === 1 ? "middle" : "none";
    queue({ kind: "pointer", type, ...position, button, clickCount: type === "mouseMoved" ? 0 : Math.min(3, Math.max(1, event.detail)) });
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>, type: "keyDown" | "keyUp") {
    if (!ready || event.defaultPrevented || event.nativeEvent.isComposing || event.key.length > 40) return;
    const { key, code, repeat } = event;
    if ((event.ctrlKey || event.metaKey) && (key.toLowerCase() === "l" || key.toLowerCase() === "w" || key === "Tab")) return;
    if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === "v" && !event.altKey && !event.shiftKey) return;
    event.preventDefault();
    const text = !event.ctrlKey && !event.metaKey && !event.altKey && Array.from(key).length === 1 ? key : undefined;
    queue({ kind: "key", type, key, code, repeat, keyCode: event.keyCode, modifiers: modifiersFor(event), text });
  }

  const pointerState = useRef({ mousePosition, queue });
  pointerState.current = { mousePosition, queue };
  useEffect(() => {
    const target = viewport.current;
    if (!target) return;
    const wheel = (event: WheelEvent) => {
      const coords = pointerState.current.mousePosition(event);
      if (!coords) return;
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? 240 : 1;
      pointerState.current.queue({ kind: "wheel", ...coords, deltaX: boundedDelta(event.deltaX * scale), deltaY: boundedDelta(event.deltaY * scale) });
    };
    target.addEventListener("wheel", wheel, { passive: false });
    return () => target.removeEventListener("wheel", wheel);
  }, [viewport]);

  return <div ref={viewport} role="application" aria-label="主机网页内容" data-chat-browser-remote=""
    style={{ position: "relative", flex: 1, minWidth: 0, minHeight: 0, touchAction: "none", overflow: "hidden", background: palette.paper }}
    onContextMenu={(event) => event.preventDefault()} onPointerDown={(event) => pointer(event, "mousePressed")}
    onPointerUp={(event) => pointer(event, "mouseReleased")} onPointerMove={(event) => pointer(event, "mouseMoved")}
    onKeyDown={(event) => keyboard(event, "keyDown")} onKeyUp={(event) => keyboard(event, "keyUp")}
    onPaste={(event) => {
      const value = event.clipboardData.getData("text").slice(0, 16_384);
      if (value) { event.preventDefault(); queue({ kind: "text", text: value }); }
    }}>
    <textarea ref={proxy} aria-label="输入到主机网页" autoComplete="off" spellCheck={false} tabIndex={0}
      style={{ position: "absolute", top: 0, left: 0, width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
      onCompositionEnd={(event) => {
        const text = event.data.slice(0, 16_384);
        if (text) queue({ kind: "text", text });
        event.currentTarget.value = "";
      }}
      onInput={(event) => { if (!(event.nativeEvent as InputEvent).isComposing) event.currentTarget.value = ""; }} />
    {image && <img alt="" draggable={false} src={image}
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", userSelect: "none" }} />}
  </div>;
}
