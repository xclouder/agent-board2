import type { Task } from "@agentboard2/protocol";
import { closeChatTab, findChatGroup, openChatTab, type ChatPaneLayout } from "./chatPaneLayout";

export type PhoneTabs = { ids: string[]; selected?: string };
// A known id stays here after closing its tab. null means archived, "" means no messages read.
export type ChatReceipts = Record<string, string | null>;

export function messageKey(chat: Task) {
  // Older hosts only send activity timestamps.
  return chat.lastChatMessageId ?? (chat.updatedAt === chat.createdAt && !chat.active ? "" : chat.updatedAt);
}

export function reconcileChats(chats: Task[], previous: ChatReceipts | undefined, initial: ReadonlySet<string>, viewing?: string) {
  const receipts: ChatReceipts = Object.create(null);
  const added: string[] = [];
  const archived: string[] = [];
  const unread = new Set<string>();
  let changed = !previous || Object.keys(previous).length !== chats.length;
  for (const chat of chats) {
    const { id } = chat;
    const known = previous && Object.hasOwn(previous, id);
    const old = known ? previous[id] : undefined;
    const fresh = !known && (previous !== undefined || !initial.has(id));
    const latest = messageKey(chat);
    if (chat.archived) {
      if (old !== null) archived.push(id);
      receipts[id] = null;
    } else {
      if (fresh && chat.kind === "chat" && chat.providerId !== "blank-terminal") added.push(id);
      const read = id === viewing || old === null || (!known && !fresh) ? latest : old ?? "";
      receipts[id] = read;
      if (latest && read !== latest) unread.add(id);
    }
    if (receipts[id] !== old) changed = true;
  }
  return { receipts: changed ? receipts : previous!, added, archived, unread };
}

type Changes = Pick<ReturnType<typeof reconcileChats>, "added" | "archived">;

export function syncDesktopTabs(layout: ChatPaneLayout, { added, archived }: Changes) {
  for (const id of archived) layout = closeChatTab(layout, id);
  for (const id of added) {
    if (!findChatGroup(layout.root, (group) => group.ids.includes(id))) {
      layout = openChatTab(layout, id, undefined, undefined, false);
    }
  }
  return layout;
}

export function syncPhoneTabs(tabs: PhoneTabs, { added, archived }: Changes) {
  const ids = tabs.ids.filter((id) => !archived.includes(id));
  for (const id of added) if (!ids.includes(id)) ids.push(id);
  const index = tabs.selected ? tabs.ids.indexOf(tabs.selected) : 0;
  const selected = tabs.selected && ids.includes(tabs.selected) ? tabs.selected : ids[index] ?? ids.at(-1);
  return { ids, selected };
}
