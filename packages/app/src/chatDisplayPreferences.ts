import { Platform } from "react-native";
import { preference } from "./preference";
import type { ReplyDetail } from "./mobileChatTurns";

function displayPreference(key: string, initial = true, waitForStorage = false) {
  return preference(key, initial, waitForStorage ? false : initial, value => value !== "hidden", value => value ? "visible" : "hidden");
}

export const { useVisible: useReplyDetail, setVisible: setReplyDetail } = preference<ReplyDetail>(
  "agentboard2:reply-detail", "key", "key", value => value === "summary" || value === "full" ? value : "key", value => value,
);

const defaultTextSize = Platform.OS === "android" ? 17 : 14;
export const chatTextSizes = [
  { id: defaultTextSize - 2, label: "小" },
  { id: defaultTextSize, label: "中" },
  { id: defaultTextSize + 2, label: "大" },
];

export const { useVisible: useChatTextSize, setVisible: setChatTextSize } = preference<number>(
  "agentboard2:chat-text-size", defaultTextSize, defaultTextSize, value => {
    // Keep sizes saved by the previous single-step controls until a preset is selected.
    const size = Number(value);
    return Number.isInteger(size) && size >= 12 && size <= 20 ? size : defaultTextSize;
  }, String,
);

export const { useVisible: useChatDiffVisible, setVisible: setChatDiffVisible } = displayPreference("agentboard2:chat-turn-diff");
export const { useVisible: useChatWorkspaceVisible, setVisible: setChatWorkspaceVisible } = displayPreference("agentboard2:chat-workspace-details");
export const { useVisible: useChatMarkNewMessages, setVisible: setChatMarkNewMessages } = displayPreference("agentboard2:chat-mark-new-messages");
export const { useVisible: useChatScrollOnSend, setVisible: setChatScrollOnSend } = displayPreference("agentboard2:chat-scroll-on-send");
export const { useVisible: useChatLinksInApp, setVisible: setChatLinksInApp } = displayPreference("agentboard2:chat-links-in-app", false);
export const { useVisible: useChatLinkPreviews, setVisible: setChatLinkPreviews } = displayPreference("agentboard2:chat-link-previews", true, true);
