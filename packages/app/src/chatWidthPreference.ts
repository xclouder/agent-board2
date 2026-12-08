import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";

export const chatWidths = [
  { id: "comfortable", label: "舒适", max: 736 },
  { id: "wide", label: "宽", max: 960 },
  { id: "full", label: "全宽", max: undefined },
] as const;
type ChatWidth = typeof chatWidths[number]["id"];
const storageKey = "agentboard2:chat-width";
const listeners = new Set<() => void>();
let value: ChatWidth = "comfortable";
let started = false;
let touched = false;
let writes = Promise.resolve();

function publish(next: ChatWidth) {
  if (value === next) return;
  value = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!started) {
    started = true;
    void AsyncStorage.getItem(storageKey).then((stored) => {
      const saved = chatWidths.find(({ id }) => id === stored);
      if (saved && !touched) publish(saved.id);
    }).catch(() => {});
  }
  return () => { listeners.delete(listener); };
}

export function useChatWidth() {
  return useSyncExternalStore(subscribe, () => value);
}

export function setChatWidth(next: ChatWidth) {
  touched = true;
  publish(next);
  writes = writes.then(() => AsyncStorage.setItem(storageKey, next)).catch(() => {});
}
