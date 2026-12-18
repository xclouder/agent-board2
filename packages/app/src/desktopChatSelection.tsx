import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { markdownMathSelectionText } from "./chatMathSelection";
import { ComposerIcon } from "./ComposerIcons";
import { palette } from "./ui";

export const chatQuoteSource = "[data-chat-quote-source]";
export type ChatQuote = { text: string; turnId?: string };
export type ChatSelectionActions = (quote: ChatQuote) => {
  label: string; title?: string; icon: Parameters<typeof ComposerIcon>[0]["name"]; run(): void;
}[];

export function appendChatQuote(draft: string, text: string) {
  const existing = draft.trimEnd();
  const quote = text.trim().split(/\r?\n/u).map((line) => line.trim() ? `> ${line}` : ">").join("\n");
  return existing ? `${existing}\n\n${quote}\n\n` : `${quote}\n\n`;
}

export function readChatSelection(root: HTMLElement) {
  const selection = root.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return;
  const text = markdownMathSelectionText(selection, root) ?? selection.toString();
  if (!text.trim()) return;
  return { text, range };
}

export function quotableChatSelection({ text, range }: NonNullable<ReturnType<typeof readChatSelection>>) {
  const container = range.commonAncestorContainer;
  const from = container instanceof Element ? container : container.parentElement;
  if (!from) return;
  const quote = (source: Element): ChatQuote => ({ text: text.trim(), turnId: source.getAttribute("data-chat-turn") ?? undefined });
  const entireSource = from.closest(chatQuoteSource);
  if (entireSource) return quote(entireSource);

  // A triple click can select a trailing break just outside the reply. Use the text edges.
  const walker = from.ownerDocument.createTreeWalker(from, NodeFilter.SHOW_TEXT);
  let first: Node | undefined;
  let last: Node | undefined;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node) || !node.parentElement ||
        node.parentElement.closest('button, [role="button"]') ||
        getComputedStyle(node.parentElement).userSelect === "none") continue;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.textContent!.length;
    if (start >= end || !node.textContent!.slice(start, end).trim()) continue;
    first ??= node;
    last = node;
  }
  const source = first?.parentElement?.closest(chatQuoteSource);
  return source?.contains(last ?? null) ? quote(source) : undefined;
}

export function chatSelectionAtPoint(range: Range, x: number, y: number) {
  const hit = range.startContainer.ownerDocument?.caretRangeFromPoint(x, y);
  return !!hit && range.isPointInRange(hit.startContainer, hit.startOffset);
}

type Point = { x: number; y: number };
type Offer = { quote: ChatQuote; point: Point };
export function DesktopChatSelectionQuote({ enabled, getScroller, selectionActions }: {
  enabled: boolean;
  getScroller(): HTMLElement | undefined;
  selectionActions: ChatSelectionActions;
}) {
  const [offer, setOffer] = useState<Offer>();
  const toolbar = useRef<HTMLDivElement>(null);
  const dismiss = useRef<() => void>(undefined);

  useEffect(() => {
    const scroller = enabled ? getScroller() : undefined;
    if (!scroller) return;
    const root: HTMLElement = scroller;
    const owner = root.ownerDocument;
    let changed = false;
    let timer: number | undefined;
    let frame = 0;
    let anchor: { quote: ChatQuote; range: Range; dx: number; dy: number } | undefined;
    function close() {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      anchor = undefined;
      setOffer(undefined);
    }
    dismiss.current = close;
    function pointerDown(event: PointerEvent) {
      if (event.target instanceof Node && toolbar.current?.contains(event.target)) return;
      close();
      changed = false;
    }
    function position() {
      if (!anchor) return;
      const rect = anchor.range.getBoundingClientRect();
      const bounds = root.getBoundingClientRect();
      const x = rect.left + anchor.dx;
      const y = rect.top + anchor.dy;
      if (!root.contains(anchor.range.commonAncestorContainer) || !rect.height ||
          y < bounds.top || y > bounds.bottom || x < bounds.left || x > bounds.right) {
        setOffer(undefined);
        return;
      }
      setOffer({ quote: anchor.quote, point: { x, y } });
    }
    function settle(point?: Point, delay = 0) {
      // Chromium can dispatch selectionchange after mouseup on a fast double click.
      if (!changed && !point) return;
      changed = false;
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        const selection = readChatSelection(root);
        const quote = selection && quotableChatSelection(selection);
        if (!selection || !quote) { close(); return; }
        const range = selection.range.cloneRange();
        const rect = range.getBoundingClientRect();
        const end = Array.from(range.getClientRects()).at(-1) ?? rect;
        anchor = { quote, range, dx: (point?.x ?? end.right) - rect.left, dy: (point?.y ?? end.top) - rect.top };
        position();
      }, delay);
    }
    function release(event: MouseEvent) {
      if (event.button === 0 && event.target instanceof Node && root.contains(event.target)) {
        settle({ x: event.clientX, y: event.clientY }, event.detail === 2 ? 500 : 0);
      }
    }
    function keyReleased(event: KeyboardEvent) {
      if (event.key !== "Escape" && !event.isComposing && event.target instanceof Node &&
          (event.target === owner.body || root.contains(event.target))) settle();
    }
    function contextOpened(event: MouseEvent) {
      if (!(event.target instanceof Node) || !root.contains(event.target)) return;
      close();
      changed = false;
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing || !toolbar.current) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    function selectionChanged() {
      changed = true;
      if (!anchor) return;
      const selection = readChatSelection(root);
      const quote = selection && quotableChatSelection(selection);
      if (!quote || quote.text !== anchor.quote.text || quote.turnId !== anchor.quote.turnId) close();
    }
    function scroll() {
      if (!anchor) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(position);
    }

    owner.addEventListener("pointerdown", pointerDown, true);
    owner.addEventListener("contextmenu", contextOpened, true);
    owner.addEventListener("selectionchange", selectionChanged);
    window.addEventListener("mouseup", release);
    window.addEventListener("keyup", keyReleased);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      close();
      dismiss.current = undefined;
      owner.removeEventListener("pointerdown", pointerDown, true);
      owner.removeEventListener("contextmenu", contextOpened, true);
      owner.removeEventListener("selectionchange", selectionChanged);
      window.removeEventListener("mouseup", release);
      window.removeEventListener("keyup", keyReleased);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [enabled, getScroller]);

  const actions = enabled && offer ? selectionActions(offer.quote) : [];
  useLayoutEffect(() => {
    const bar = toolbar.current;
    if (!bar || !offer) return;
    bar.style.left = Math.max(8, Math.min(offer.point.x, window.innerWidth - bar.offsetWidth - 8)) + "px";
  }, [offer, actions.length]);
  if (!offer || !actions.length) return null;
  const { point } = offer;
  const above = point.y >= 56;
  const popup = <div ref={toolbar} role="group" aria-label="选中文本操作" data-chat-selection-quote=""
    onMouseDown={(event) => event.preventDefault()}
    style={{ position: "fixed", zIndex: 990, top: point.y + (above ? -16 : 16), transform: above ? "translateY(-100%)" : undefined,
      display: "flex", width: "max-content", padding: 3, gap: 2, whiteSpace: "nowrap", background: palette.paper,
      border: `1px solid ${palette.edge}`, borderRadius: 9, boxShadow: "0 4px 16px #1820361a" }}>
    <style>{`[data-chat-selection-quote] button:is(:hover,:focus-visible) { background: ${palette.canvas} !important; }`}</style>
    {actions.map(({ label, title, icon, run }) => <button key={label} type="button" title={title} onClick={() => { dismiss.current?.(); run(); }}
      style={{ display: "flex", alignItems: "center", gap: 6, minHeight: 28, padding: "0 8px", border: 0, borderRadius: 6,
        background: "transparent", color: palette.ink, font: "inherit", fontSize: 12, cursor: "pointer" }}>
      <ComposerIcon name={icon} size={14} />{label}
    </button>)}
  </div>;
  return (require("react-dom") as { createPortal(node: ReactNode, container: Element): ReactNode }).createPortal(popup, document.body);
}
