import { describe, expect, test, vi } from "vitest";
import { codexConversationPreview, importCodexHistory } from "./codex-history.js";

const user = (text: string) => ({ type: "userMessage", content: [{ type: "text", text }] });
const reply = (text: string) => ({ type: "agentMessage", text });

describe("Codex session history", () => {
  test("finds the first prompt and latest text across pages of image-only turns", async () => {
    const empty = Array.from({ length: 12 }, (_, index) => ({ id: `image-${index}`,
      items: [{ type: "userMessage", content: [{ type: "image", url: "data:image/png;base64,AA==" }] }] }));
    const opening = "First prompt\n" + "Opening detail. ".repeat(55) + "Closing line.";
    const turns = [...empty, { id: "first", items: [user(opening), reply("First reply")] },
      { id: "second", items: [user("Later question"), reply("Latest reply")] },
      ...empty.map((turn) => ({ ...turn, id: turn.id + "-new" }))];
    const request = vi.fn(async (_method: string, params: Record<string, unknown>) => {
      const rows = params.sortDirection === "asc" ? turns : turns.slice().reverse();
      const offset = Number(params.cursor ?? 0);
      return { data: rows.slice(offset, offset + 12), nextCursor: offset + 12 < rows.length ? String(offset + 12) : undefined };
    });
    const result = await codexConversationPreview({ request }, { id: "root", historyMode: "paginated" }, "Preview", true);
    expect(result).toEqual({ firstPrompt: opening, recent: [
      { role: "assistant", excerpt: "First reply" }, { role: "user", excerpt: "Later question" },
      { role: "assistant", excerpt: "Latest reply" },
    ] });
    expect(request).toHaveBeenCalledTimes(4);
  });

  test("restores full pages and child transcripts in their originating turns", async () => {
    const old = { id: "old", startedAt: 1733500100, completedAt: 1733500103,
      items: [user("first prompt"), reply("first answer")] };
    const current = { id: "current", startedAt: 1733500200, completedAt: 1733500205, items: [
      user("second prompt"),
      { id: "cmd", type: "commandExecution", command: "git status", aggregatedOutput: "clean", exitCode: 0 },
      { id: "read", type: "commandExecution", command: "cat new.txt", aggregatedOutput: "hello", exitCode: 0,
        commandActions: [{ type: "read", path: "new.txt" }] },
      { id: "change", type: "fileChange", changes: [{ path: "new.txt", kind: "add", diff: "hello\n" }] },
      { id: "plan", type: "plan", plan: [{ step: "Check status", status: "completed" }] },
      { id: "proposal", type: "plan", text: "# Migration\n\nKeep the grammar stable." },
      { id: "spawn", type: "collabAgentToolCall", tool: "spawnAgent", receiverThreadIds: ["child", "foreign", "top-level"] },
      reply("second answer"),
    ] };
    const request = vi.fn(async (method, params) => {
      if (method === "thread/turns/list") return params.cursor
        ? { data: [old] } : { data: [current], nextCursor: "older" };
      return { thread: { id: params.threadId, source: params.threadId === "top-level" ? "cli" : { subAgent: { thread_spawn: {
        parent_thread_id: params.threadId === "child" ? "root" : "unrelated",
      } } }, turns: [{ id: "child-turn", status: "completed", items: [
        user("delegated prompt"), reply(params.threadId === "child" ? "delegated answer" : "private answer"),
      ] }] } };
    });
    const rows = await importCodexHistory({ request }, { id: "root", historyMode: "paginated", turns: [] });
    expect(request).toHaveBeenNthCalledWith(2, "thread/turns/list", expect.objectContaining({
      cursor: "older", sortDirection: "desc", itemsView: "full",
    }), expect.any(Number));
    expect(rows.filter(({ role }) => role !== "system").map(({ text }) => text)).toEqual([
      "first prompt", "first answer", "second prompt", "second answer",
    ]);
    expect(rows[1].at).toBe(new Date(old.completedAt * 1000).toISOString());
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ nativeTurnId: "current", timeline: expect.objectContaining({
        id: "cmd", title: "git status", text: "clean", exitCode: 0,
      }) }),
      expect.objectContaining({ nativeTurnId: "current", timeline: expect.objectContaining({
        id: "read", toolActivity: { kind: "read", path: "new.txt" },
      }) }),
      expect.objectContaining({ timeline: expect.objectContaining({
        id: "change", fileChanges: { files: [{ path: "new.txt", kind: "added", patch: "@@ -0,0 +1,1 @@\n+hello\n" }] },
      }) }),
      expect.objectContaining({ timeline: expect.objectContaining({ id: "plan", text: expect.stringContaining("Check status") }) }),
      expect.objectContaining({ nativeTurnId: "current", timeline: expect.objectContaining({
        id: "proposal", kind: "plan", status: "completed", text: "# Migration\n\nKeep the grammar stable.",
      }) }),
      expect.objectContaining({ nativeTurnId: "current", timeline: expect.objectContaining({
        workerId: "child", workerRole: "assistant", text: "delegated answer",
      }) }),
      expect.objectContaining({ timeline: expect.objectContaining({ worker: expect.objectContaining({ id: "foreign", partial: true }) }) }),
    ]));
    expect(JSON.stringify(rows)).not.toContain("private answer");
  });

  test.each([{ id: "one" }, { id: "one", itemsView: "summary", items: [] }])("falls back to legacy inline turns when a page has no full items: %j", async (incomplete) => {
    const request = vi.fn(async (method) => method === "thread/turns/list"
      ? { data: [incomplete] }
      : { thread: { id: "legacy", turns: [{ items: [user("legacy prompt"), reply("legacy answer")] }] } });
    const rows = await importCodexHistory({ request }, { id: "legacy", historyMode: "paginated", turns: [] });
    expect(rows.map(({ text }) => text)).toEqual(["legacy prompt", "legacy answer"]);
    expect(request).toHaveBeenCalledWith("thread/read", { threadId: "legacy", includeTurns: true }, expect.any(Number));
  });

  test("imports an interrupted reply and a failed turn without an assistant response", async () => {
    const rows = await importCodexHistory({ request: vi.fn() }, { id: "outcomes", turns: [
      { id: "stop", status: "interrupted", startedAt: 1733500100, completedAt: 1733500106, items: [user("one"), reply("partial")] },
      { id: "failed", status: "failed", error: { message: "Native test failure" }, items: [user("two")] },
    ] });
    expect(rows[1]).toMatchObject({ text: "partial", turnEnd: {
      state: "interrupted", startedAt: new Date(1733500100 * 1000).toISOString(), endedAt: new Date(1733500106 * 1000).toISOString(),
    } });
    expect(rows.at(-1)).toMatchObject({ role: "system", text: "Native test failure", turnEnd: { state: "failed" } });
  });

  test("preserves one completed compaction per imported turn in transcript order", async () => {
    const boundary = (id: string) => ({ type: "contextCompaction", id });
    const rows = await importCodexHistory({ request: vi.fn() }, { id: "compacted", turns: [
      { id: "first", status: "completed", items: [user("a question"), reply("before"), boundary("legacy"),
        boundary("current"), reply("after")] },
      { id: "manual", status: "completed", items: [boundary("manual")] },
    ] });
    expect(rows.map(({ text, timeline }) => timeline?.kind ?? text)).toEqual([
      "a question", "before", "compaction", "after", "compaction",
    ]);
    expect(rows.filter(({ timeline }) => timeline?.kind === "compaction").map(({ nativeTurnId, timeline }) =>
      [nativeTurnId, timeline?.title, timeline?.status])).toEqual([
      ["first", "上下文已压缩", "completed"],
      ["manual", "上下文已压缩", "completed"],
    ]);
  });

  test("bounds an oversized newest turn while preserving the first prompt and final answer", async () => {
    const image = { type: "image", url: "data:image/png;base64," + "A".repeat(2_750_000) };
    const inputs = (text: string) => ({ type: "userMessage", content: [...user(text).content, image, image, image] });
    const rows = await importCodexHistory({ request: vi.fn() }, { id: "large", turns: [{
      id: "one", items: [inputs("first prompt"), inputs("follow-up"), reply("final answer")],
    }] });
    expect(rows.map(({ text }) => text)).toEqual(["已导入可读取的最近会话记录。", "first prompt", "follow-up", "final answer"]);
    expect(Buffer.byteLength(JSON.stringify(rows))).toBeLessThan(12 * 1024 * 1024);
  });
});
