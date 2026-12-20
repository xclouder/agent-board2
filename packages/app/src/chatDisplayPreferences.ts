import { preference } from "./preference";
import type { ReplyDetail } from "./mobileChatTurns";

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
