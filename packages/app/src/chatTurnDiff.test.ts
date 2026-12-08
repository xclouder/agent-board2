import { describe, expect, it } from "vitest";
import { chatFileEditSearchFields, type ChatFileEdit, type Message } from "@agentboard2/protocol";
import { buildChatTurnDiff } from "./chatTurnDiff";
import { isChatTurn, isDesktopChatWorkRun, mobileChatRows } from "./mobileChatTurns";

const cwd = "C:\\repo";
const patch = "@@ -1 +1 @@\n-old\n+new\n";
const user: Message = { id: "prompt", role: "user", text: "Update the greeting", at: "2026-12-07T00:00:00Z" };
const answer: Message = { id: "answer", role: "assistant", text: "Updated.", at: "2026-12-07T00:00:04Z" };

function changed(id: string, edit: ChatFileEdit, status = "completed"): Message {
  return { id, role: "system", text: "", at: "2026-12-07T00:00:02Z",
    timeline: { id, kind: "file", title: "File change", status, fileChanges: { files: [edit] } } };
}

describe("chat file changes", () => {
  it("joins relative, absolute and renamed paths and preserves edit order", () => {
    const diff = buildChatTurnDiff([
      changed("first", { path: "src/old.ts", kind: "modified", patch }),
      changed("move", { path: "C:/Repo/src/new.ts", previousPath: "c:\\repo\\src\\old.ts", kind: "renamed" }),
      changed("delete", { path: "src/new.ts", kind: "deleted", patch: "@@ -1 +0,0 @@\n-new\n" }),
      changed("failed", { path: "other.ts", kind: "modified", patch }, "failed"),
    ], cwd, false);
    expect(diff).toMatchObject({ added: 1, removed: 2, partial: false, files: [
      { path: "src/new.ts", deleted: true, patches: [{ key: "first/0" }, { key: "move/0" }, { key: "delete/0" }] },
    ] });
  });

  it("attaches edits to the reply and marks a historical slice at either end as partial", () => {
    const edit = changed("first", { path: "src/greeting.ts", kind: "modified", patch });
    const complete = mobileChatRows([user, edit, answer], false, { cwd });
    expect(complete.at(-1)).toMatchObject({ id: "answer", turnDiff: { partial: false, added: 1, removed: 1 } });
    expect(mobileChatRows([user, edit, answer], false, { cwd, startsAtBeginning: false }).at(-1))
      .toMatchObject({ id: "answer", turnDiff: { partial: true } });
    expect(mobileChatRows([user, edit], false, { cwd, endsAtLatest: false }).at(-1))
      .toMatchObject({ turnDiff: { partial: true } });
    expect(mobileChatRows([user, edit, answer], false, { cwd, showDiffs: false }).at(-1))
      .not.toHaveProperty("turnDiff");
  });

  it("keeps an edit in its open Windows work run as it completes and attaches the rollup only once", () => {
    const check: Message = { id: "check", role: "system", text: "", at: "2026-12-07T00:00:01Z",
      timeline: { id: "check", kind: "tool", title: "Read", status: "completed" } };
    const file: ChatFileEdit = { path: "src/greeting.ts", kind: "modified", patch };
    const updating = changed("edit", file, "inProgress");
    const completed = changed("edit", file);
    const live = mobileChatRows([user, check, updating], true, { cwd, desktopFooters: true }).find(isDesktopChatWorkRun);
    expect(live).toMatchObject({ id: "work:check", work: [check, updating] });
    expect(live?.turnDiff).toBeUndefined();
    const landed = mobileChatRows([user, check, completed], true, { cwd, desktopFooters: true }).find(isDesktopChatWorkRun);
    expect(landed?.id).toBe(live?.id);
    expect(landed?.work.map(({ turnDiff }) => turnDiff)).toEqual([undefined, undefined]);
    expect(landed?.turnDiff?.files[0].patches[0].key).toBe("edit/0");
    const final = mobileChatRows([user, check, completed, answer], false, { cwd, desktopFooters: true });
    expect(final.find(isChatTurn)?.desktopDetails?.map(({ id }) => id)).toEqual(["work:check"]);
    expect(final.at(-1)).toMatchObject({ id: "answer", turnDiff: { files: [{ path: file.path }] } });
    expect(mobileChatRows([user, check, completed], true, { cwd }).some(isDesktopChatWorkRun)).toBe(false);
    const old = { ...completed, timeline: { ...completed.timeline!, fileChanges: undefined, paths: [file.path] } };
    const oldRows = mobileChatRows([user, old], true, { cwd, desktopFooters: true });
    expect(oldRows.at(-1)).toMatchObject({ id: "edit", timeline: { paths: [file.path] } });
  });

  it("indexes the old and new paths and the visible patch lines in card order", () => {
    const edit: ChatFileEdit = { path: "src/after.ts", previousPath: "src/before.ts", kind: "renamed",
      patch: "@@ -3 +3 @@\n-old\n+new\n@@ -9 +9 @@\n-last before\n+last after\n" };
    expect(chatFileEditSearchFields(edit)).toEqual(["src/before.ts", "src/after.ts", "old", "new", "last before", "last after"]);
  });
});
