import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";

export function preference<T>(key: string | undefined, initial: T, fallback: T, decode: (value: string) => T, encode: (value: T) => string) {
  const listeners = new Set<() => void>();
  let visible = fallback;
  let loading = false;
  let edited = false;
  let persistence = Promise.resolve();

  function publish(next: T) {
    if (visible === next) return;
    visible = next;
    for (const listener of listeners) listener();
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (key && !loading) {
      loading = true;
      void AsyncStorage.getItem(key).then((stored) => {
        if (!edited) publish(stored === null ? initial : decode(stored));
      }).catch(() => { if (!edited) publish(initial); });
    }
    return () => { listeners.delete(listener); };
  }

  return {
    useVisible() { return useSyncExternalStore(subscribe, () => visible); },
    setVisible(next: T) {
      edited = true;
      publish(next);
      if (key) persistence = persistence.then(() => AsyncStorage.setItem(key, encode(next))).catch(() => {});
    },
  };
}
