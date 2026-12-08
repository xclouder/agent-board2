import { useCallback, useLayoutEffect, useState, type SetStateAction } from "react";
import type { ChatFindHit } from "@agentboard2/protocol";
import { chatRowMessages, isChatTurn, type MobileChatRow } from "./mobileChatTurns";
import { chatReadingContentTop, firstVisibleChatRow, type ChatRowAnchor } from "./useDesktopChatWidthAnchor";

export type DesktopChatBookmark = ChatRowAnchor & {
  messageId: string;
  epoch: number;
};

export function chatBookmarkMessage(row: MobileChatRow) {
  if (isChatTurn(row)) return row.id.slice("turn:".length);
  if ("fork" in row) return row.fork.throughMessageId;
  const message = chatRowMessages(row)[0];
  return message?.sourceMessageId ?? message?.id;
}

export function desktopChatBookmarkIndex(rows: readonly MobileChatRow[], rowId: string, messageId: string) {
  const exact = rows.findIndex((row) => row.id === rowId);
  return exact >= 0 ? exact : rows.findIndex((row) => chatBookmarkMessage(row) === messageId ||
    chatRowMessages(row).some(({ id, sourceMessageId }) => (sourceMessageId ?? id) === messageId));
}

type ChatDisclosures = {
  key?: string;
  epoch?: number;
  openTurns: ReadonlySet<string>;
  diffExpansion: Set<string>;
  inlineDiffExpansion: Set<string>;
  codeWrap: Set<string>;
};
export type DesktopChatFindHit = ChatFindHit & {
  ordinal: number;
  indexed: boolean;
  revealDetails: boolean;
  collapsedDetails?: Set<string>;
};
type ChatFindBar = { open: boolean; query: string };
type ChatFindView = ChatFindBar & { match?: { conversation: string; hit: DesktopChatFindHit } };
type ChatView = { bookmark?: DesktopChatBookmark; disclosures?: ChatDisclosures; find?: ChatFindView };

const views = new Map<string, ChatView>();
const maxViews = 96;

function hasRememberedChoices({ disclosures, bookmark, find }: ChatView) {
  return !!bookmark || !!find || !!disclosures &&
    !!(disclosures.openTurns.size || disclosures.diffExpansion.size || disclosures.inlineDiffExpansion.size || disclosures.codeWrap.size);
}

function rememberView(key: string, view: ChatView) {
  views.delete(key);
  views.set(key, view);
  if (views.size <= maxViews) return;
  for (const [candidate, saved] of views) {
    if (candidate !== key && !hasRememberedChoices(saved)) {
      views.delete(candidate);
      return;
    }
  }
  const oldest = views.keys().next().value;
  if (oldest !== undefined) views.delete(oldest);
}

export function desktopChatBookmark(key: string) {
  return views.get(key)?.bookmark;
}

export function forgetDesktopChatView(key: string) {
  views.delete(key);
}

export function forgetDesktopChatBookmark(key: string) {
  const view = views.get(key);
  if (view?.disclosures || view?.find) views.set(key, { ...view, bookmark: undefined });
  else views.delete(key);
}

export function rememberDesktopChatBookmark(key: string, epoch: number, scroller: HTMLElement) {
  const row = firstVisibleChatRow(scroller, true);
  const rowId = row?.dataset.chatRow;
  const messageId = row?.dataset.chatPositionMessage;
  if (!row || !rowId || !messageId) return;
  const rowOffset = chatReadingContentTop(row) - scroller.getBoundingClientRect().top;
  rememberView(key, { ...views.get(key), bookmark: { rowId, messageId, rowOffset, epoch, content: true } });
}

function readDisclosures(key: string | undefined, epoch: number | undefined): ChatDisclosures {
  const saved = key ? views.get(key)?.disclosures : undefined;
  if (saved && saved.epoch === epoch) return saved;
  return { key, epoch, openTurns: new Set(), diffExpansion: new Set(), inlineDiffExpansion: new Set(), codeWrap: new Set() };
}

export function useChatDisclosures(key?: string, epoch?: number) {
  const [stored, setStored] = useState(() => readDisclosures(key, epoch));
  let current = stored;
  if (stored.key !== key || stored.epoch !== epoch) {
    current = readDisclosures(key, epoch);
    setStored(current);
  }
  useLayoutEffect(() => {
    if (!current.key || current.epoch === undefined) return;
    const previous = views.get(current.key);
    rememberView(current.key, { ...previous, disclosures: current,
      bookmark: previous?.bookmark?.epoch === current.epoch ? previous.bookmark : undefined });
  }, [current]);

  const setOpenTurns = useCallback((update: SetStateAction<ReadonlySet<string>>) => {
    setStored((state) => {
      const openTurns = typeof update === "function" ? update(state.openTurns) : update;
      return openTurns === state.openTurns ? state : { ...state, openTurns };
    });
  }, []);
  return { ...current, setOpenTurns };
}

export function desktopChatSavedFind(key?: string) {
  return key === undefined ? undefined : views.get(key)?.find;
}

export function rememberDesktopChatFindHit(tab: string, conversation: string, query: string, hit?: DesktopChatFindHit) {
  const view = views.get(tab);
  const find = view?.find;
  if (!find?.open || find.query.trim() !== query) return;
  rememberView(tab, { ...view, find: { ...find, match: hit ? { conversation, hit } : undefined } });
}

function readFindBar(key?: string) {
  const saved = desktopChatSavedFind(key);
  return { key, open: saved?.open ?? false, query: saved?.query ?? "" };
}

export function useChatFindBar(key?: string) {
  const [stored, setStored] = useState(() => readFindBar(key));
  const current = stored.key === key ? stored : readFindBar(key);
  if (current !== stored) setStored(current);
  useLayoutEffect(() => {
    if (!current.key) return;
    const view = views.get(current.key);
    const previous = view?.find;
    const { open, query } = current;
    if (previous ? previous.open === open && previous.query === query : !open && !query) return;
    const match = open && previous?.open && previous.query.trim() === query.trim() ? previous.match : undefined;
    rememberView(current.key, { ...view, find: open || query ? { open, query, match } : undefined });
  }, [current]);

  const setFind = useCallback((open: boolean) => {
    setStored((previous) => previous.open === open ? previous : { ...previous, open });
  }, []);
  const setQuery = useCallback((query: string) => {
    setStored((previous) => previous.query === query ? previous : { ...previous, query });
  }, []);
  return { find: current.open, query: current.query, setFind, setQuery };
}
