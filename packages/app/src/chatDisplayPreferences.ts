import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";
import type { ReplyDetail } from "./mobileChatTurns";

function preference<T>(key: string, initial: T, fallback: T, decode: (value: string) => T, encode: (value: T) => string) {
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
    if (!loading) {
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
      persistence = persistence.then(() => AsyncStorage.setItem(key, encode(next))).catch(() => {});
    },
  };
}

function displayPreference(key: string, initial = true, waitForStorage = false) {
  return preference(key, initial, waitForStorage ? false : initial, value => value !== "hidden", value => value ? "visible" : "hidden");
}

export const { useVisible: useReplyDetail, setVisible: setReplyDetail } = preference<ReplyDetail>(
  "agentboard2:reply-detail", "key", "key", value => value === "summary" || value === "full" ? value : "key", value => value,
);

export const { useVisible: useChatDiffVisible, setVisible: setChatDiffVisible } = displayPreference("agentboard2:chat-turn-diff");
export const { useVisible: useChatWorkspaceVisible, setVisible: setChatWorkspaceVisible } = displayPreference("agentboard2:chat-workspace-details");
export const { useVisible: useChatMarkNewMessages, setVisible: setChatMarkNewMessages } = displayPreference("agentboard2:chat-mark-new-messages");
export const { useVisible: useChatScrollOnSend, setVisible: setChatScrollOnSend } = displayPreference("agentboard2:chat-scroll-on-send");
export const { useVisible: useChatLinksInApp, setVisible: setChatLinksInApp } = displayPreference("agentboard2:chat-links-in-app", false);
export const { useVisible: useChatLinkPreviews, setVisible: setChatLinkPreviews } = displayPreference("agentboard2:chat-link-previews", true, true);
