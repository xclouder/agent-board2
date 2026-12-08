import { useLayoutEffect, useRef, type RefObject } from "react";

const rowSelector = "[data-chat-row]";
type TextAnchor = { node: Text; index: number; offset: number };
export type ChatRowAnchor = { rowId: string; rowOffset: number; content?: true };
type Anchor = ChatRowAnchor & { row: HTMLElement; node: Element; offset: number; text?: TextAnchor };
type Viewport = { element: HTMLElement; width: number; anchor?: Anchor };

function visibleChild(node: Element, top: number): Element | undefined {
  for (const child of Array.from(node.children)) {
    const bounds = child.getBoundingClientRect();
    if (bounds.height > 0 && bounds.bottom > top) return child;
    if (bounds.height === 0) {
      const descendant = visibleChild(child, top);
      if (descendant) return descendant;
    }
  }
}

export function firstVisibleChatRow(element: HTMLElement, requireMessage = false): HTMLElement | undefined {
  const { top, bottom } = element.getBoundingClientRect();
  const selector = requireMessage ? `${rowSelector}[data-chat-position-message]` : rowSelector;
  return Array.from(element.querySelectorAll<HTMLElement>(selector)).find((candidate) => {
    const bounds = candidate.getBoundingClientRect();
    return bounds.bottom > top && bounds.top < bottom;
  });
}

export function chatReadingContentTop(row: HTMLElement): number {
  const first = row.firstElementChild;
  return first?.hasAttribute("data-chat-unread-line")
    ? first.getBoundingClientRect().bottom + (Number.parseFloat(getComputedStyle(first).marginBottom) || 0)
    : row.getBoundingClientRect().top;
}

export function captureChatReadingAnchor(element: HTMLElement): Anchor | undefined {
  const row = firstVisibleChatRow(element);
  if (!row?.dataset.chatRow) return;
  const top = element.getBoundingClientRect().top;
  const rowOffset = row.getBoundingClientRect().top - top;
  let node: Element = row;
  while (node.getBoundingClientRect().top < top) {
    const child = visibleChild(node, top);
    if (!child) break;
    node = child;
  }
  const bounds = node.getBoundingClientRect();
  const text = bounds.top < top ? captureTextAtViewportEdge(node, bounds, top) : undefined;
  return { rowId: row.dataset.chatRow, row, node, offset: bounds.top - top, rowOffset, text };
}

export function restoreChatReadingAnchor(element: HTMLElement, anchor: ChatRowAnchor | Anchor): boolean {
  const exact = "row" in anchor ? anchor : undefined;
  const row = exact && element.contains(exact.row) ? exact.row : Array.from(element.querySelectorAll<HTMLElement>(rowSelector))
    .find((candidate) => candidate.dataset.chatRow === anchor.rowId);
  if (!row) return false;
  const node = exact && row.contains(exact.node) ? exact.node : row;
  const text = exact?.text;
  const textPosition = text && node.contains(text.node) ? textTop(text.node, text.index) : undefined;
  const position = textPosition ?? (anchor.content ? chatReadingContentTop(row) : node.getBoundingClientRect().top);
  const offset = textPosition !== undefined && text ? text.offset : exact && node === exact.node ? exact.offset : anchor.rowOffset;
  element.scrollTop += position - element.getBoundingClientRect().top - offset;
  return true;
}

function captureTextAtViewportEdge(element: Element, bounds: DOMRect, top: number): TextAnchor | undefined {
  const caret = element.ownerDocument.caretRangeFromPoint?.(
    bounds.left + Math.min(8, bounds.width / 2),
    top + Math.min(8, (bounds.bottom - top) / 2),
  );
  const start = caret?.startContainer;
  if (!caret || !(start instanceof Text) || !element.contains(start)) return;
  const index = Math.min(caret.startOffset, start.length - 1);
  const location = textTop(start, index);
  if (location !== undefined) return { node: start, index, offset: location - top };
}

function textTop(node: Text, index: number): number | undefined {
  if (index < 0 || index >= node.length) return;
  const character = node.ownerDocument.createRange();
  character.setStart(node, index);
  character.setEnd(node, index + 1);
  const rect = character.getBoundingClientRect();
  if (rect.height > 0) return rect.top;
}

export function useDesktopChatWidthAnchor({ getScroller, following, layout, visible, cancelScrollIntent }: {
  getScroller(): HTMLElement | undefined;
  following: RefObject<boolean>;
  layout: string;
  visible: boolean;
  cancelScrollIntent(): void;
}) {
  const viewport = useRef<Viewport>(undefined);

  function rememberReaderPosition() {
    const element = visible ? getScroller() : undefined;
    if (!element?.clientWidth) return;
    const previous = viewport.current;
    if (previous?.element === element && previous.width !== element.clientWidth) return;
    viewport.current = { element, width: element.clientWidth, anchor: following.current ? undefined : captureChatReadingAnchor(element) };
  }

  useLayoutEffect(() => {
    const element = visible ? getScroller() : undefined;
    if (!element) return;

    function reflow() {
      if (!element?.clientWidth) return;
      const previous = viewport.current;
      const anchor = previous?.element === element && !following.current ? previous.anchor : undefined;
      if (anchor && restoreChatReadingAnchor(element, anchor)) cancelScrollIntent();
      viewport.current = { element, width: element.clientWidth, anchor: following.current ? undefined : captureChatReadingAnchor(element) };
    }

    reflow();
    const observer = new ResizeObserver(() => {
      if (viewport.current?.width !== element.clientWidth) reflow();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [getScroller, following, visible, layout, cancelScrollIntent]);

  return rememberReaderPosition;
}
