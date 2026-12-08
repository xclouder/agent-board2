import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { chatFindPattern, type ChatFindHit, type ChatFindPage, type ChatFindRow } from "@agentboard2/protocol";
import { chatFindSlots } from "./chatFindOrder";
import { desktopChatSavedFind, rememberDesktopChatFindHit, type DesktopChatFindHit } from "./desktopChatViewMemory";

export const chatFindUnfoldEvent = "agentboard2:find-unfold-prompt";
const findFoldSelector = '[data-testid="chat-find-fold"]';

export function ChatFindText({ enabled, children }: { enabled?: boolean; children: ReactNode }) {
  return enabled ? <span data-chat-find-text="" style={{ display: "contents" }}>{children}</span> : children;
}

type SearchHit = { first: Text; start: number; last: Text; end: number };
type SearchScope = { element: HTMLElement; hits: SearchHit[] };
type DrawnRow = { index: number; sourceId?: string; count: number; scopes: SearchScope[] };
type DrawnMatches = Map<string, DrawnRow>;
type FindSelection = { key: string; open: boolean; query: string; hit?: DesktopChatFindHit; anchor?: SearchHit; restored?: boolean };
type PendingFind = { hit: DesktopChatFindHit; current: () => boolean; mayNeedJump: boolean };
type SearchHighlight = { add(range: Range): void };
type HighlightRegistry = Pick<Map<string, SearchHighlight>, "set" | "delete">;
const noMatches: DrawnMatches = new Map();

function hitRange(hit?: SearchHit) {
  if (!hit) return;
  const { first, start, last, end } = hit;
  if (!first.isConnected || !last.isConnected || first.length < start || last.length < end) return;
  const range = document.createRange();
  range.setStart(first, start);
  range.setEnd(last, end);
  return range;
}

function hitAt(row: DrawnRow | undefined, occurrence: number) {
  for (const { hits } of row?.scopes ?? []) {
    if (occurrence < hits.length) return hits[occurrence];
    occurrence -= hits.length;
  }
}

function anchoredOccurrence(row: DrawnRow | undefined, anchor: SearchHit) {
  let occurrence = 0;
  for (const { hits } of row?.scopes ?? []) {
    const index = hits.findIndex(({ first, start }) => first === anchor.first && start === anchor.start);
    if (index >= 0) return occurrence + index;
    occurrence += hits.length;
  }
}

function transcriptClips(scroller: HTMLElement) {
  type Clip = { box: DOMRect; horizontal: boolean; vertical: boolean };
  const cached = new Map<HTMLElement, readonly Clip[]>();
  function clipsOf(element: HTMLElement | null): readonly Clip[] {
    if (!element || element === scroller) return [];
    const previous = cached.get(element);
    if (previous) return previous;
    const outer = clipsOf(element.parentElement);
    let clips = outer;
    // Folded user prose must still produce a range so Find can expand the prompt.
    if (!element.matches(findFoldSelector)) {
      const style = getComputedStyle(element);
      const horizontal = /hidden|clip/u.test(style.overflowX) && element.scrollWidth > element.clientWidth;
      const vertical = /hidden|clip/u.test(style.overflowY) && element.scrollHeight > element.clientHeight;
      if (horizontal || vertical) clips = [{ box: element.getBoundingClientRect(), horizontal, vertical }, ...outer];
    }
    cached.set(element, clips);
    return clips;
  }
  return (hit: SearchHit) => {
    const clips = clipsOf(hit.first.parentElement);
    if (!clips.length) return false;
    const rect = hitRange(hit)?.getBoundingClientRect();
    return !!rect && clips.some(({ box, horizontal, vertical }) =>
      (horizontal && !overlapsHorizontally(rect, box)) || (vertical && (rect.top >= box.bottom || rect.bottom <= box.top)));
  };
}

function collectMatches(scroller: HTMLElement, query: string, renderedDetailsOnly?: boolean): DrawnMatches {
  const pattern = chatFindPattern(query);
  const matches: DrawnMatches = new Map();
  const clipped = renderedDetailsOnly ? transcriptClips(scroller) : undefined;
  for (const scope of Array.from(scroller.querySelectorAll<HTMLElement>("[data-chat-find-text]"))) {
    const row = scope.closest<HTMLElement>("[data-chat-find-message]");
    const id = row?.dataset.chatFindMessage;
    if (!id || !row || row.dataset.chatFindIndex === undefined) continue;
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => node.parentElement?.closest('[hidden], [aria-hidden="true"], [data-chat-find-skip]') ||
        node.parentElement?.closest("[data-chat-find-text]") !== scope ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const pieces: Array<{ node: Text; start: number; end: number }> = [];
    let value = "";
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (!node.length) continue;
      const start = value.length;
      value += node.data;
      pieces.push({ node, start, end: value.length });
    }
    const hits: SearchHit[] = [];
    let piece = 0;
    for (const hit of value.matchAll(pattern)) {
      const end = hit.index + hit[0].length;
      while (pieces[piece].end <= hit.index) piece++;
      const first = pieces[piece];
      while (pieces[piece].end < end) piece++;
      const last = pieces[piece];
      const candidate = { first: first.node, start: hit.index - first.start, last: last.node, end: end - last.start };
      if (!clipped?.(candidate)) hits.push(candidate);
    }
    if (!hits.length) continue;
    const match = { element: scope, hits };
    const previous = matches.get(id);
    if (previous) {
      previous.scopes.push(match);
      previous.count += hits.length;
    } else matches.set(id, { index: Number(row.dataset.chatFindIndex), sourceId: row.dataset.chatFindSource, count: hits.length, scopes: [match] });
  }
  return matches;
}

function scopeInView(scope: SearchScope, viewport: DOMRect) {
  if (!scope.element.isConnected) return false;
  const element = scope.element.firstElementChild ?? scope.element.parentElement;
  const rect = element?.getBoundingClientRect();
  return rect && rect.bottom >= viewport.top && rect.top < viewport.bottom;
}

type MatchBox = Pick<DOMRect, "top" | "right" | "bottom" | "left">;
type MatchScrollBox = { element: HTMLElement; horizontal: boolean; vertical: boolean };

function overlapsHorizontally(rect: MatchBox, box: MatchBox) {
  return rect.left < box.right && rect.right > box.left;
}

function fitsHorizontally(rect: MatchBox, box: MatchBox) {
  return rect.left >= box.left && rect.right <= box.right;
}

function fitsVertically(rect: MatchBox, box: MatchBox) {
  return rect.top >= box.top && rect.bottom <= box.bottom;
}

function inChatViewport(rect: MatchBox, viewport: MatchBox, bar?: MatchBox) {
  return fitsHorizontally(rect, viewport) && fitsVertically(rect, viewport) &&
    (!bar || !overlapsHorizontally(rect, bar) || rect.top >= bar.bottom || rect.bottom <= bar.top);
}

function matchScrollBoxes(range: Range, scroller: HTMLElement) {
  const boxes: MatchScrollBox[] = [];
  for (let element = range.startContainer.parentElement; element && element !== scroller; element = element.parentElement) {
    const style = getComputedStyle(element);
    const horizontal = element.scrollWidth > element.clientWidth && /auto|scroll/u.test(style.overflowX);
    const vertical = element.scrollHeight > element.clientHeight && /auto|scroll/u.test(style.overflowY);
    if (horizontal || vertical) boxes.push({ element, horizontal, vertical });
  }
  return boxes;
}

function inScrollBoxes(rect: MatchBox, boxes: readonly MatchScrollBox[]) {
  return boxes.every(({ element, horizontal, vertical }) => {
    const box = element.getBoundingClientRect();
    return (!horizontal || fitsHorizontally(rect, box)) && (!vertical || fitsVertically(rect, box));
  });
}

function visibleOccurrence(row: DrawnRow | undefined, scroller: HTMLElement, viewport: DOMRect, bar: MatchBox | undefined) {
  let occurrence = 0;
  for (const scope of row?.scopes ?? []) {
    if (scopeInView(scope, viewport)) {
      for (const [index, hit] of scope.hits.entries()) {
        const range = hitRange(hit);
        const rect = range?.getBoundingClientRect();
        if (range && rect && inChatViewport(rect, viewport, bar) && matchedRect(range) && inScrollBoxes(rect, matchScrollBoxes(range, scroller))) {
          return occurrence + index;
        }
      }
    }
    occurrence += scope.hits.length;
  }
  return -1;
}

function matchedRect(range?: Range) {
  if (!range?.startContainer.isConnected) return undefined;
  const fold = range.startContainer.parentElement?.closest(findFoldSelector)?.getBoundingClientRect();
  return Array.from(range.getClientRects()).find(({ width, height, top, bottom, left, right }) =>
    width > 0 && height > 0 && (!fold || top < fold.bottom && bottom > fold.top && left < fold.right && right > fold.left));
}

type FindOptions = {
  open: boolean;
  visible: boolean;
  query: string;
  tab?: string;
  conversation?: string;
  from: number;
  to: number;
  order: readonly string[];
  renderedDetailsOnly?: boolean;
  layoutRevision?: string;
  navigationVersion(): number;
  revision: unknown;
  getScroller(): HTMLElement | undefined;
  getBar(): HTMLElement | undefined;
  search?: (query: string, from: number, to: number, ordinal?: number, signal?: AbortSignal) => Promise<ChatFindPage>;
  reveal(hit: ChatFindHit, current: () => boolean): Promise<boolean>;
  onRangeRevealed(scrolledTranscript: boolean): void;
};

function restoreFindSelection(state: FindSelection, { tab, conversation }: FindOptions): FindSelection {
  const saved = desktopChatSavedFind(tab);
  if (!state.open || !state.query || !saved?.open || saved.query.trim() !== state.query) return state;
  const hit = saved.match && saved.match.conversation === conversation ? saved.match.hit : undefined;
  return { ...state, restored: true, hit };
}

export function useDesktopChatFind(options: FindOptions) {
  const { open, visible, tab, conversation, from, to, order, revision, getScroller, search, renderedDetailsOnly } = options;
  const query = options.query.trim();
  const key = open && query && conversation ? JSON.stringify([tab, conversation, query]) : "";
  const current = useRef(options);
  current.current = options;
  const liveKey = useRef(key);
  liveKey.current = key;
  const movement = useRef(0);
  const startNavigation = useRef(options.navigationVersion());
  const seeking = useRef<{ controller: AbortController; ordinal: number; navigation: number }>(undefined);
  const queuedMove = useRef<{ key: string; navigation: number; direction: number }>(undefined);
  const [rendered, setRendered] = useState<{ key: string; rows: DrawnMatches }>();
  const [viewRevision, setViewRevision] = useState(0);
  const [indexed, setIndexed] = useState<{ key: string; from: number; to: number; page?: ChatFindPage }>();
  const [savedSelection, setSelection] = useState(() => restoreFindSelection({ key, open, query }, options));
  let selection = savedSelection;
  if (selection.key !== key || selection.open !== open || selection.query !== query) {
    const next = { key, open, query };
    const restoring = !visible || selection.open && selection.restored && selection.query === query;
    selection = restoring ? restoreFindSelection(next, options) : next;
    setSelection(selection);
  }
  const pending = useRef<PendingFind>(undefined);
  const active = selection.hit;
  const liveHit = useRef(active);
  liveHit.current = active;
  const [, refreshDetails] = useState(0);
  const suppressDetails = useCallback((id: string) => {
    const hit = liveHit.current;
    if (!hit?.revealDetails) return;
    const collapsed = hit.collapsedDetails ??= new Set<string>();
    if (collapsed.has(id)) return;
    collapsed.add(id);
    refreshDetails((revision) => revision + 1);
  }, []);
  const drawn = rendered?.key === key ? rendered.rows : noMatches;
  const indexReady = indexed?.key === key && indexed.from === from && indexed.to === to;
  const page = indexReady ? indexed.page : undefined;

  useLayoutEffect(() => {
    if (visible) return;
    movement.current++;
    seeking.current?.controller.abort();
    seeking.current = undefined;
    queuedMove.current = undefined;
    pending.current = undefined;
    setSelection((previous) => previous.key && !previous.restored ? { ...previous, restored: true } : previous);
  }, [visible]);

  const prefix = useId().replace(/[^a-zA-Z0-9-]/gu, "");
  const allName = `ab-find-${prefix}`;
  const selectedName = `${allName}-selected`;
  useLayoutEffect(() => {
    startNavigation.current = current.current.navigationVersion();
    pending.current = undefined;
    return () => {
      movement.current++;
      seeking.current?.controller.abort();
      seeking.current = undefined;
      if (queuedMove.current?.key === key) queuedMove.current = undefined;
    };
  }, [key]);

  useEffect(() => {
    if (!visible || !key) return;
    const scroller = getScroller();
    if (!scroller) return;
    let frame = 0;
    const read = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setRendered({ key, rows: collectMatches(scroller, query, renderedDetailsOnly) }));
    };
    read();
    const resize = new ResizeObserver(read);
    resize.observe(scroller);
    const observer = new MutationObserver(read);
    observer.observe(scroller, { childList: true, characterData: true, subtree: true, attributeFilter: ["data-testid"] });
    let scrolling = 0;
    const onScroll = () => {
      if (scrolling) return;
      scrolling = requestAnimationFrame(() => {
        scrolling = 0;
        setViewRevision((previous) => previous + 1);
      });
    };
    scroller.addEventListener("scroll", onScroll);
    return () => {
      observer.disconnect();
      resize.disconnect();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(scrolling);
      scroller.removeEventListener("scroll", onScroll);
    };
  }, [visible, key, query, getScroller, renderedDetailsOnly, options.layoutRevision]);

  const refreshIndex = useRef<() => void>(undefined);
  useEffect(() => {
    if (!visible || !key || !search) return;
    const controller = new AbortController();
    let live = true;
    let running = false;
    let changed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function queue() {
      changed = true;
      if (!live || timer || running) return;
      timer = setTimeout(async () => {
        timer = undefined;
        changed = false;
        running = true;
        try {
          const page = await search!(query, from, to, undefined, controller.signal);
          if (live) setIndexed({ key, from, to, page });
        } catch {
          if (live) setIndexed((previous) => previous?.key === key && previous.from === from && previous.to === to
            ? previous : { key, from, to });
        } finally {
          running = false;
          if (changed && live) queue();
        }
      }, 100);
    }
    refreshIndex.current = queue;
    queue();
    return () => { live = false; controller.abort(); clearTimeout(timer); refreshIndex.current = undefined; };
  }, [visible, key, query, search, from, to]);
  useEffect(() => { refreshIndex.current?.(); }, [revision]);

  const drawnRows = new Map<string, ChatFindRow>();
  for (const [id, { index, sourceId, count }] of drawn) {
    if (index >= from && index < to) drawnRows.set(id, { id, index, sourceId, count });
  }
  const { slots, total, rows: rowsById, locations } = chatFindSlots(page, drawnRows, order);
  const activeRow = active && drawn.get(active.id);
  const anchored = selection.anchor && anchoredOccurrence(activeRow, selection.anchor);
  const occurrence = anchored ?? active?.occurrence ?? 0;
  const activeStart = active && (!search || indexReady) ? locations.get(active.id) : undefined;
  const ordinal = active && (activeStart === undefined ? active.ordinal : activeStart + occurrence);
  const activeCount = active ? rowsById.get(active.id)?.count ?? 0 : 0;
  const activeDrawn = activeRow && activeRow.count >= activeCount ? hitAt(activeRow, occurrence) : undefined;
  const canCheckActive = selection.restored ? active?.indexed && page : !search || indexReady;
  const activeRemoved = Boolean(active && canCheckActive && active.index >= from && active.index < to && occurrence >= activeCount);
  const manuallyCollapsed = Boolean(active?.collapsedDetails?.size);
  const waiting = Boolean(open && query && (!conversation || search && !indexReady && !total));

  useEffect(() => {
    if (!renderedDetailsOnly || !visible || !active || !activeDrawn || ordinal === undefined) return;
    const anchor = selection.anchor?.first.isConnected ? selection.anchor : activeDrawn;
    if (anchor === selection.anchor && occurrence === active.occurrence && ordinal === active.ordinal && !selection.restored) return;
    const hit = { ...active, occurrence, ordinal };
    setSelection((previous) => previous === selection ? { ...previous, hit, anchor, restored: false } : previous);
    if (tab && conversation) rememberDesktopChatFindHit(tab, conversation, query, hit);
  }, [renderedDetailsOnly, visible, active, activeDrawn, occurrence, ordinal, selection, tab, conversation, query]);

  const scrollTo = useCallback((range: Range) => {
    const scroller = current.current.getScroller();
    if (!scroller?.contains(range.startContainer) || !matchedRect(range)) return false;
    const boxes = matchScrollBoxes(range, scroller);
    for (const { element, horizontal, vertical } of boxes) {
      const rect = range.getBoundingClientRect();
      const inner = element.getBoundingClientRect();
      if (horizontal && !fitsHorizontally(rect, inner)) element.scrollLeft += (rect.left + rect.right - inner.left - inner.right) / 2;
      if (vertical && !fitsVertically(rect, inner)) element.scrollTop += (rect.top + rect.bottom - inner.top - inner.bottom) / 2;
    }
    const rect = range.getBoundingClientRect();
    const viewport = scroller.getBoundingClientRect();
    const bar = current.current.getBar()?.getBoundingClientRect();
    const top = bar && overlapsHorizontally(rect, bar) ? Math.max(viewport.top, bar.bottom) : viewport.top;
    const delta = (rect.top + rect.bottom - top - viewport.bottom) / 2;
    const offset = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, scroller.scrollTop + delta));
    const scroll = (!inChatViewport(rect, viewport, bar) || !inScrollBoxes(rect, boxes)) && Math.abs(offset - scroller.scrollTop) >= 1;
    current.current.onRangeRevealed(scroll);
    if (scroll) scroller.scrollTop = offset;
    return true;
  }, []);

  useEffect(() => {
    const registry = globalThis.CSS?.highlights as unknown as HighlightRegistry | undefined;
    const Highlight = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => SearchHighlight }).Highlight;
    if (!visible || !key || !Highlight || !registry) return;
    const highlights = new Highlight();
    const viewport = getScroller()?.getBoundingClientRect();
    if (viewport) {
      let painted = 0;
      paint: for (const { scopes } of drawn.values()) for (const scope of scopes) {
        if (!scopeInView(scope, viewport)) continue;
        for (const hit of scope.hits) {
          const range = hitRange(hit);
          if (!range) continue;
          const rect = matchedRect(range);
          if (!rect || rect.bottom < viewport.top) continue;
          if (rect.top >= viewport.bottom) break;
          highlights.add(range);
          if (++painted === 3000) break paint;
        }
      }
    }
    registry.set(allName, highlights);
    const range = hitRange(activeDrawn);
    if (range && matchedRect(range)) registry.set(selectedName, new Highlight(range));
    return () => { registry.delete(allName); registry.delete(selectedName); };
  }, [visible, key, allName, selectedName, drawn, activeDrawn, getScroller, viewRevision]);

  const jumpToPendingResult = useCallback(async (target: PendingFind) => {
    target.mayNeedJump = false;
    const revealed = await current.current.reveal(target.hit, target.current);
    if (!revealed && pending.current === target) pending.current = undefined;
  }, []);

  useEffect(() => {
    const target = pending.current;
    if (!target?.current()) return;
    const row = drawn.get(target.hit.id);
    const range = row && row.count >= activeCount ? hitRange(hitAt(row, occurrence)) : undefined;
    if (!range && !target.mayNeedJump) return;
    const frame = requestAnimationFrame(() => {
      if (pending.current !== target || !target.current()) return;
      if (range && scrollTo(range)) {
        pending.current = undefined;
        return;
      }
      const fold = range?.startContainer.parentElement?.closest(findFoldSelector);
      if (fold) fold.dispatchEvent(new Event(chatFindUnfoldEvent));
      else if (target.mayNeedJump) void jumpToPendingResult(target);
    });
    return () => cancelAnimationFrame(frame);
  }, [drawn, scrollTo, jumpToPendingResult, active, activeCount, occurrence]);

  async function select(next: number, reveal = true, restored = !reveal) {
    const sequence = ++movement.current;
    const navigation = current.current.navigationVersion();
    const isCurrent = () => current.current.visible && movement.current === sequence &&
      liveKey.current === key && current.current.navigationVersion() === navigation;
    seeking.current?.controller.abort();
    seeking.current = undefined;
    pending.current = undefined;
    let target: ChatFindHit | undefined;
    const slot = slots.find(({ start, count }) => next >= start && next < start + count);
    if (slot && "row" in slot) {
      const { id, index, sourceId } = slot.row;
      target = { id, index, sourceId, occurrence: next - slot.start };
    } else if (slot && search) {
      const request = { controller: new AbortController(), ordinal: next, navigation };
      seeking.current = request;
      try {
        target = (await search(query, from, to, slot.hostStart + next - slot.start, request.controller.signal)).hit;
      } catch { return; }
      finally { if (seeking.current === request) seeking.current = undefined; }
    }
    if (!target || !isCurrent()) return;
    const indexed = Boolean(slot && (!("row" in slot) ||
      page?.covered.some(({ id, count }) => id === target.id && count > target.occurrence)));
    const row = drawn.get(target.id);
    const drawnHit = row && row.count >= (rowsById.get(target.id)?.count ?? 0) ? hitAt(row, target.occurrence) : undefined;
    const range = hitRange(drawnHit);
    const needsDetails = !range || range.startContainer.parentElement?.closest("[data-chat-find-temporary]");
    const hit = { ...target, ordinal: next, indexed, revealDetails: reveal && !renderedDetailsOnly && Boolean(needsDetails) };
    setSelection({ key, open, query, hit, restored, anchor: renderedDetailsOnly ? drawnHit : undefined });
    if (tab && conversation) rememberDesktopChatFindHit(tab, conversation, query, hit);
    if (!reveal) return;
    const destination = { hit, current: isCurrent, mayNeedJump: Boolean(range) };
    pending.current = destination;
    if (!range) await jumpToPendingResult(destination);
  }

  function navigate(direction: number, navigation: number) {
    const request = seeking.current;
    const inFlight = request?.navigation === navigation ? request.ordinal : undefined;
    const position = inFlight ?? (activeRemoved && ordinal !== undefined
      ? Math.min(ordinal, total) - Number(direction > 0)
      : ordinal ?? (direction < 0 ? 0 : -1));
    void select(((position + direction) % total + total) % total);
  }

  useEffect(() => {
    const navigation = current.current.navigationVersion();
    const pendingMove = queuedMove.current;
    if (pendingMove && (pendingMove.key !== key || pendingMove.navigation !== navigation)) queuedMove.current = undefined;
    if (!visible || !key || (search && !indexReady)) return;
    const direction = queuedMove.current?.direction;
    queuedMove.current = undefined;
    if (!total) {
      if (activeRemoved && !manuallyCollapsed) {
        setSelection({ key, open, query, restored: selection.restored });
        if (tab && conversation) rememberDesktopChatFindHit(tab, conversation, query);
      }
      return;
    }
    if (direction) {
      navigate(direction, navigation);
      return;
    }
    if ((active && !activeRemoved) || seeking.current?.navigation === navigation || navigation !== startNavigation.current) return;
    if (activeRemoved) {
      if (!manuallyCollapsed) void select(Math.min(ordinal ?? 0, total - 1), !selection.restored && !renderedDetailsOnly, selection.restored);
      return;
    }
    const scroller = getScroller();
    const local = slots.find((slot) => "row" in slot);
    const hostStart = page?.before ?? 0;
    const first = local?.start ?? (hostStart < total ? hostStart : 0);
    if (scroller) {
      const viewport = scroller.getBoundingClientRect();
      const bar = current.current.getBar()?.getBoundingClientRect();
      for (const slot of slots) {
        if (!("row" in slot)) continue;
        const found = visibleOccurrence(drawn.get(slot.row.id), scroller, viewport, bar);
        if (found >= 0) {
          void select(slot.start + found, !selection.restored);
          return;
        }
      }
    }
    if (!selection.restored) void select(first);
  }, [key, visible, indexReady, total, active, activeRemoved, manuallyCollapsed, drawn, selection.restored, renderedDetailsOnly]);

  return {
    total: !indexReady && search && indexed?.key === key ? Math.max(total, indexed.page?.total ?? 0) : total,
    waiting, activeId: activeRemoved && !manuallyCollapsed ? undefined : active?.id,
    revealId: (!activeRemoved || manuallyCollapsed) && active?.revealDetails ? active.id : undefined,
    collapsedDetails: active?.collapsedDetails, suppressDetails,
    ordinal: (activeRemoved && !manuallyCollapsed) || (renderedDetailsOnly && !activeDrawn) ? undefined : ordinal,
    highlightCSS: `::highlight(${allName}) { background-color: #fce377; color: #171724; }
      ::highlight(${selectedName}) { background-color: #ffa742; color: #171724; }`,
    move(direction: -1 | 1) {
      if (!visible || !key) return;
      const navigation = current.current.navigationVersion();
      const queued = queuedMove.current;
      const step = direction + (queued?.key === key && queued.navigation === navigation ? queued.direction : 0);
      if (search && !indexReady) {
        queuedMove.current = { key, navigation, direction: step };
        return;
      }
      queuedMove.current = undefined;
      if (total && step) navigate(step, navigation);
    },
  };
}
