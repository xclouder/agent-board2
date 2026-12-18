import { describe, expect, it } from "vitest";
import { chatTabAppearance, closeChatGroup, closeChatTab, emptyChatLayout, getChatGroup, measureChatLayout, openChatTab, placeSideChatTab,
  replaceChatTab, resizeChatSplit, restoreChatLayout, splitChatGroup, splitDropKeepsPosition, updateChatTabAppearance } from "./chatPaneLayout";

describe("desktop chat groups", () => {
  it("preserves tab appearance through moves and persistence and discards invalid data", () => {
    let layout = openChatTab(emptyChatLayout(), "saved");
    layout = updateChatTabAppearance(layout, "saved", { pinned: true, color: "#3b82f6" });
    layout = splitChatGroup(layout, "root", "right", "right");
    layout = openChatTab(layout, "saved", "right");
    layout = closeChatGroup(layout, "root");
    const saved = JSON.parse(JSON.stringify(layout));
    saved.appearance.unknown = { pinned: "yes", color: "red !important" };
    layout = restoreChatLayout(saved);
    expect(chatTabAppearance(layout, "saved")).toEqual({ pinned: true, color: "#3b82f6" });
    expect(chatTabAppearance(layout, "unknown")).toBeUndefined();
    layout = updateChatTabAppearance(layout, "saved", { pinned: false, color: undefined });
    expect(chatTabAppearance(layout, "saved")).toBeUndefined();
  });

  it("keeps pinned tabs in the first slots during reorder and restore", () => {
    let layout = restoreChatLayout(null, { ids: ["a", "b", "c"], selected: "c" });
    layout = updateChatTabAppearance(layout, "c", { pinned: true });
    expect(getChatGroup(layout)?.ids).toEqual(["c", "a", "b"]);
    layout = openChatTab(layout, "b", "root", "c");
    expect(getChatGroup(layout)?.ids).toEqual(["c", "b", "a"]);
    layout = restoreChatLayout({ root: { ...layout.root, ids: ["b", "c", "a"] }, active: "root", appearance: layout.appearance });
    expect(getChatGroup(layout)?.ids).toEqual(["c", "b", "a"]);
  });

  it("preserves group identities and independent tabs in a nested layout", () => {
    let layout = openChatTab(emptyChatLayout(), "chat-1");
    const original = getChatGroup(layout);
    layout = splitChatGroup(layout, "root", "right", "right", "worktree");
    expect(getChatGroup(layout, "root")).toBe(original);
    layout = openChatTab(layout, "chat-2");
    layout = splitChatGroup(layout, "right", "lower", "down", "worktree");
    layout = openChatTab(layout, "chat-3");
    layout = resizeChatSplit(layout, "split-right", 0.6);
    expect(measureChatLayout(layout.root).groups.map(({ group, bounds }) => [group.id, group.selected, bounds])).toEqual([
      ["root", "chat-1", { left: 0, top: 0, width: 60, height: 100 }],
      ["right", "chat-2", { left: 60, top: 0, width: 40, height: 50 }],
      ["lower", "chat-3", { left: 60, top: 50, width: 40, height: 50 }],
    ]);
    expect(restoreChatLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
    layout = closeChatGroup(layout, "lower");
    expect(layout.active).toBe("right");
    expect(measureChatLayout(layout.root).groups.map(({ group }) => group.selected)).toEqual(["chat-1", "chat-2"]);
  });

  it("moves a tab once, uses recent selection on close and replaces at the original index", () => {
    let layout = restoreChatLayout(null, { ids: ["a", "b", "c"], selected: "a" });
    layout = openChatTab(openChatTab(layout, "c"), "a");
    layout = splitChatGroup(layout, "root", "right", "right");
    layout = openChatTab(openChatTab(layout, "d"), "b", "right", "d");
    expect(getChatGroup(layout)?.ids).toEqual(["b", "d"]);
    expect(getChatGroup(layout, "root")?.ids).toEqual(["a", "c"]);
    layout = replaceChatTab(layout, "b", "b", "right");
    expect(getChatGroup(layout)?.ids).toEqual(["b", "d"]);
    layout = replaceChatTab(layout, "b", "e", "right");
    expect(getChatGroup(layout)?.ids).toEqual(["e", "d"]);
    layout = openChatTab(layout, "e", "right", null);
    expect(getChatGroup(layout)?.ids).toEqual(["d", "e"]);
    layout = closeChatTab(layout, "a");
    expect(getChatGroup(layout, "root")?.selected).toBe("c");
  });

  it("falls back to the previous format when the layout is malformed", () => {
    const saved = { root: { kind: "split", id: "x", direction: "left", first: {}, second: {} }, active: "x" };
    const restored = restoreChatLayout(saved, { ids: ["old", "other", "old"], selected: "old" });
    expect(getChatGroup(restored)).toMatchObject({ id: "root", ids: ["old", "other"], selected: "old" });
  });

  it("moves an already synced side chat out of the source tabs without duplicating it", () => {
    const source = openChatTab(emptyChatLayout(), "source");
    const synced = openChatTab(source, "branch", undefined, undefined, false);
    const side = placeSideChatTab(synced, "root", "source", "branch", "right");
    expect(getChatGroup(side, "root")).toMatchObject({ ids: ["source"], selected: "source" });
    expect(getChatGroup(side)).toMatchObject({ id: "right", ids: ["branch"], selected: "branch" });
    expect(placeSideChatTab(side, "root", "source", "branch", "unused")).toBe(side);
    const changed = openChatTab(synced, "other");
    expect(placeSideChatTab(changed, "root", "source", "branch", "unused")).toBe(changed);
  });

  it("reuses the adjacent group for side chat and leaves a late result in the background", () => {
    let layout = openChatTab(emptyChatLayout(), "source");
    layout = placeSideChatTab(layout, "root", "source", "branch-1", "right");
    layout = openChatTab(layout, "source");
    layout = placeSideChatTab(layout, "root", "source", "branch-2", "unused");
    expect(measureChatLayout(layout.root).groups).toHaveLength(2);
    expect(getChatGroup(layout)).toMatchObject({ id: "right", ids: ["branch-1", "branch-2"], selected: "branch-2" });
    layout = placeSideChatTab(layout, "root", "source", "branch-3", "unused");
    expect(layout.active).toBe("right");
    expect(getChatGroup(layout, "root")).toMatchObject({ ids: ["source", "branch-3"], selected: "source" });
    layout = openChatTab(layout, "source", "right");
    layout = placeSideChatTab(layout, "root", "source", "branch-4", "unused");
    expect(getChatGroup(layout, "right")).toMatchObject({ ids: ["branch-1", "branch-2", "source", "branch-4"], selected: "source" });
  });

  it("places left and upper drops before the target while retaining its identity", () => {
    let layout = openChatTab(emptyChatLayout(), "chat");
    const original = getChatGroup(layout);
    layout = splitChatGroup(layout, "root", "left", "left");
    layout = splitChatGroup(layout, "root", "upper", "up");
    expect(measureChatLayout(layout.root).groups.map(({ group }) => group.id)).toEqual(["left", "upper", "root"]);
    expect(getChatGroup(layout, "root")).toBe(original);
    expect(splitDropKeepsPosition(layout.root, "upper", "root", "up")).toBe(true);
    expect(splitDropKeepsPosition(layout.root, "upper", "root", "left")).toBe(false);
    expect(splitDropKeepsPosition(layout.root, "left", "root", "left")).toBe(false);
  });
});
