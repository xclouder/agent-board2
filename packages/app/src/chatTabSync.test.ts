import type { Task } from "@agentboard2/protocol";
import { expect, test } from "vitest";
import { closeChatTab, emptyChatLayout, getChatGroup, openChatTab, splitChatGroup } from "./chatPaneLayout";
import { reconcileChats, syncDesktopTabs, syncPhoneTabs } from "./chatTabSync";

function chat(id: string, lastChatMessageId = ""): Task {
  return { id, title: id, projectId: "p", description: "", cwd: "/tmp", kind: "chat", stage: "running",
    active: false, createdAt: "first", updatedAt: "second", lastChatMessageId };
}

test("first connection ignores history but catches chats created while viewing another project", () => {
  const snapshot = [chat("old", "1"), chat("new", "2"), { ...chat("terminal"), providerId: "blank-terminal" },
    { ...chat("task"), kind: undefined }, { ...chat("archived"), archived: true }];
  const result = reconcileChats(snapshot, undefined, new Set(["old"]));
  expect(result.added).toEqual(["new"]);
  expect(result.archived).toEqual(["archived"]);
  expect([...result.unread]).toEqual(["new"]);
  expect(syncPhoneTabs({ ids: ["old"], selected: "old" }, result)).toEqual({ ids: ["old", "new"], selected: "old" });
  expect(syncPhoneTabs({ ids: [] }, result).selected).toBe("new");
});

test("a background chat doesn't change split selection, duplicate tabs, or reopen after a local close", () => {
  let layout = openChatTab(emptyChatLayout(), "left");
  layout = splitChatGroup(layout, "root", "side", "right");
  layout = openChatTab(layout, "right", "side");
  const changes = { added: ["left", "new"], archived: [] };
  layout = syncDesktopTabs(layout, changes);
  expect(getChatGroup(layout, "root")?.ids).toEqual(["left"]);
  expect(getChatGroup(layout)).toMatchObject({ id: "side", selected: "right", ids: ["right", "new"] });
  expect(syncDesktopTabs(layout, changes)).toBe(layout);
  const closed = closeChatTab(layout, "new");
  const previous = reconcileChats([chat("new")], {}, new Set());
  const later = reconcileChats([chat("new", "reply"), chat("offline")], JSON.parse(JSON.stringify(previous.receipts)), new Set());
  expect(later.added).toEqual(["offline"]);
  expect(getChatGroup(syncDesktopTabs(closed, later))?.ids).toEqual(["right", "offline"]);
});

test("reading, renaming, archiving and restoring preserve device-local state", () => {
  const baseline = new Set(["a", "b"]);
  const initial = reconcileChats([chat("a"), chat("b")], undefined, baseline);
  const updated = [chat("a"), chat("b", "msg")];
  const background = reconcileChats(updated, initial.receipts, baseline, "a");
  expect([...background.unread]).toEqual(["b"]);
  const read = reconcileChats(updated, background.receipts, baseline, "b");
  expect(read.unread.size).toBe(0);
  const renamed = reconcileChats([chat("a"), { ...chat("b", "msg"), title: "rename", updatedAt: "later" }], read.receipts, baseline);
  expect(renamed.unread.size).toBe(0);
  const archived = reconcileChats([chat("a"), { ...chat("b", "msg"), archived: true }], renamed.receipts, baseline);
  expect(syncPhoneTabs({ ids: ["a", "b"], selected: "b" }, archived)).toEqual({ ids: ["a"], selected: "a" });
  const layout = openChatTab(openChatTab(emptyChatLayout(), "a"), "b");
  expect(getChatGroup(syncDesktopTabs(layout, archived))).toMatchObject({ ids: ["a"], selected: "a" });
  expect(reconcileChats(updated, archived.receipts, baseline).added).toEqual([]);
});
