import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { chatReadCheckpoint, firstUnreadChatRow, reconcileUnreadMarker,
  type ChatReadCheckpoint, type ChatUnreadPage, type UnreadMarker } from "./chatUnreadRows";

type AwaitingReturn = { checkpoint: ChatReadCheckpoint; readingEarlier: boolean };
type ReadMemory = { away?: AwaitingReturn; marker?: UnreadMarker };

const knownChats = new Map<string, ReadMemory>();
const maxKnownChats = 96;

function keep(key: string, memory: ReadMemory) {
  knownChats.delete(key);
  if (!memory.away && !memory.marker) return;
  knownChats.set(key, memory);
  if (knownChats.size > maxKnownChats) {
    const oldest = knownChats.keys().next().value;
    if (oldest !== undefined) knownChats.delete(oldest);
  }
}

function foreground() { return document.visibilityState === "visible" && document.hasFocus(); }

function subscribeForeground(listener: () => void) {
  window.addEventListener("focus", listener);
  window.addEventListener("blur", listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    window.removeEventListener("focus", listener);
    window.removeEventListener("blur", listener);
    document.removeEventListener("visibilitychange", listener);
  };
}

const unsubscribeNothing = () => () => {};
const inactive = () => false;

export function useDesktopChatUnread({ key, enabled, visible, page, activeTurn, following }: {
  key: string; enabled: boolean; visible: boolean; page?: ChatUnreadPage; activeTurn?: string;
  following: RefObject<boolean>;
}) {
  const focused = useSyncExternalStore(enabled && visible ? subscribeForeground : unsubscribeNothing,
    enabled && visible ? foreground : inactive, inactive);
  const watching = focused && page !== undefined;
  const memory = useMemo(() => ({ ...(knownChats.get(key) ?? {}) }), [key]);
  const lastViewed = useRef<ChatReadCheckpoint>(undefined);
  const [painted, setPainted] = useState<{ key: string; marker?: UnreadMarker; reveal: boolean }>();

  useLayoutEffect(() => {
    return () => {
      if (lastViewed.current) {
        memory.away = { checkpoint: lastViewed.current, readingEarlier: !following.current };
        lastViewed.current = undefined;
        keep(key, memory);
      }
    };
  }, [key, memory, following]);

  useLayoutEffect(() => {
    if (!enabled) {
      lastViewed.current = undefined;
      delete memory.away;
      delete memory.marker;
      keep(key, memory);
      if (painted?.key === key) setPainted(undefined);
      return;
    }
    if (!watching || !page) {
      if (lastViewed.current) {
        memory.away = { checkpoint: lastViewed.current, readingEarlier: !following.current };
        lastViewed.current = undefined;
        keep(key, memory);
      }
      return;
    }
    if (!lastViewed.current) {
      const away = memory.away;
      delete memory.away;
      memory.marker = reconcileUnreadMarker(memory.marker, page);
      const incoming = !memory.marker && away && firstUnreadChatRow(away.checkpoint, page);
      if (incoming) memory.marker = incoming;
      setPainted({ key, marker: memory.marker, reveal: Boolean(incoming && !away?.readingEarlier && following.current) });
      keep(key, memory);
    } else if (memory.marker) {
      const marker = reconcileUnreadMarker(memory.marker, page);
      if (marker !== memory.marker) {
        memory.marker = marker;
        setPainted({ key, marker, reveal: false });
        keep(key, memory);
      }
    }
    lastViewed.current = chatReadCheckpoint(page, activeTurn);
  }, [enabled, watching, page, activeTurn, key, memory, following, painted?.key]);

  return {
    marker: enabled && painted?.key === key && painted.marker?.epoch === page?.epoch ? painted?.marker?.id : undefined,
    reveal: enabled && painted?.key === key && painted.reveal,
    markRevealed() { setPainted((current) => current?.key === key ? { ...current, reveal: false } : current); },
    dismiss() {
      if (!memory.marker && !memory.away) return;
      delete memory.marker;
      delete memory.away;
      keep(key, memory);
      setPainted({ key, reveal: false });
    },
  };
}
