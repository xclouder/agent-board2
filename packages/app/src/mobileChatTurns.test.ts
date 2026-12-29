import { describe, expect, it } from "vitest";
import { chatPlanChanges, precedingChatPlans, type ChatPlan, type Message } from "@agentboard2/protocol";
import { describeDesktopToolRun } from "./desktopChatToolActivity";
import { chatRowMessages, desktopChatWorkRuns, findMobileChatRow, isChatTurn, isDesktopChatWorkRun,
  markMobileFork, mobileChatRows, restoreRewoundDraft, rewindMessageIds, runningChatCommands } from "./mobileChatTurns";

const message = (id: string, role: Message["role"], seconds: number, options: Partial<Message> = {}): Message => ({
  id, role, text: id, at: new Date(seconds * 1000).toISOString(), ...options,
});

it("keeps parallel commands visible after a reply and removes each on exit", () => {
  const command = (id: string, status: string, exitCode?: number) => message(id, "system", 2, {
    timeline: { id, kind: "tool", toolType: "command", title: "git log " + id, status, exitCode },
  });
  const rows = [command("-S", "inProgress"), command("-G", "running"),
    command("old", "completed"), command("done", "running", 0), command("stop", "interrupted"),
    message("read", "system", 3, { timeline: { id: "read", kind: "tool", title: "read", status: "running" } }),
    message("reply", "assistant", 4)];
  expect(runningChatCommands(rows)).toEqual([
    { id: "-S", title: "git log -S", startedAt: 2000 },
    { id: "-G", title: "git log -G", startedAt: 2000 },
  ]);
  rows[0] = command("-S", "completed");
  expect(runningChatCommands(rows).map(row => row.id)).toEqual(["-G"]);
  rows[1] = command("-G", "failed");
  expect(runningChatCommands(rows)).toEqual([]);
});

it("returns a rewound message to the composer without overwriting its draft or attachments", () => {
  const held = { kind: "reference" as const, name: "draft.md", path: "draft.md" };
  const returned = { kind: "reference" as const, name: "earlier.md", path: "earlier.md" };
  const original = { text: "Edit this message", attachments: [returned] };
  const restored = restoreRewoundDraft({ text: "Keep this draft ", attachments: [held] }, original);
  expect(restored).toEqual({ text: "Keep this draft\n\nEdit this message", attachments: [held, returned] });
  expect(restoreRewoundDraft({ text: restored.text, attachments: [] }, original).text).toBe(restored.text);
  expect(restoreRewoundDraft({ text: "/compact", attachments: [] }, original).text).toBe(original.text);
});

it("offers rewind at visible turn starts and leaves steering messages in their turn", () => {
  const first = message("first", "user", 1, { nativeTurnId: "turn1" });
  const steer = message("steer", "user", 2, { nativeTurnId: "turn1" });
  const next = message("next", "user", 3, { nativeTurnId: "turn2" });
  expect([...rewindMessageIds([first, steer, next], true)]).toEqual(["first", "next"]);
  expect([...rewindMessageIds([steer, next], false)]).toEqual(["next"]);
});

it("attaches desktop controls only to the last visible answer of each settled turn", () => {
  const first = message("first", "user", 1, { nativeTurnId: "one" });
  const before = message("before", "assistant", 2, { nativeTurnId: "one" });
  const final = message("final", "assistant", 3, { nativeTurnId: "one" });
  const followUp = message("follow-up", "user", 4, { nativeTurnId: "two" });
  const image = message("image", "assistant", 5, { text: "", nativeTurnId: "two",
    attachments: [{ kind: "image", name: "answer.png", mimeType: "image/png", data: "fixture" }] });
  const transcript = [first, before, final, followUp, image];
  const footers = (rows: ReturnType<typeof mobileChatRows>) => rows.flatMap((row) =>
    "desktopResponseFooter" in row ? [[row.id, row.desktopResponseFooter]] : []);
  expect(footers(mobileChatRows(transcript, false))).toEqual([]);
  expect(footers(mobileChatRows(transcript, false, { desktopFooters: true }))).toEqual([["final", "previous"], ["image", "latest"]]);
  expect(footers(mobileChatRows(transcript, true, { desktopFooters: true }))).toEqual([["final", "previous"]]);
  expect(footers(mobileChatRows(transcript, false, { desktopFooters: true, endsAtLatest: false }))).toEqual([["final", "previous"]]);
  const end = message("completed", "system", 6, { nativeTurnId: "two",
    turnEnd: { state: "completed", startedAt: followUp.at, endedAt: image.at } });
  expect(footers(mobileChatRows([...transcript, end], false, { desktopFooters: true, endsAtLatest: false })))
    .toEqual([["final", "previous"], ["image", "previous"]]);
});

it.each(["summary", "key", "full"] as const)("exports only the current question and settled prose in %s mode", detail => {
  const rows = [
    message("previous", "user", 1), message("old", "assistant", 2),
    message("question", "user", 3, { nativeTurnId: "t" }),
    message("progress", "assistant", 4, { nativeTurnId: "t", text: "检查中\n**关键分析**：请求超时\n正在运行测试" }),
    message("tool", "system", 5, { nativeTurnId: "t", timeline: { id: "tool", kind: "tool", title: "关键分析：不可分享" } }),
    message("follow-up", "user", 6, { nativeTurnId: "t" }),
    message("reply", "assistant", 8, { nativeTurnId: "t", text: "working\n\nanswer",
      replyParts: [{ offset: 0, at: new Date(7000).toISOString() }, { offset: 9, at: new Date(8000).toISOString() }] }),
  ];
  for (const desktopFooters of [false, true]) {
    const exported = (messages: Message[], active = false, endsAtLatest = true) =>
      mobileChatRows(messages, active, { detail, desktopFooters, endsAtLatest })
        .flatMap(row => "exportContent" in row && row.exportContent ? [[row.exportContent.question, row.exportContent.answer]] : []);
    expect(exported(rows)).toEqual([["previous", "old"], ["question\n\nfollow-up", "**关键分析**\n\n请求超时\n\nanswer"]]);
    expect(exported(rows, true)).toEqual([["previous", "old"]]);
    expect(exported(rows, false, false)).toEqual([["previous", "old"]]);
    expect(exported(rows.slice(3))).toEqual([]);
    expect(exported([...rows, message("本轮已停止", "system", 9)])).toEqual([["previous", "old"]]);
  }
});

it("restores saved Codex compaction markers outside the turn disclosure", () => {
  const legacy = (id: string, seconds: number, status: string) => message(id, "system", seconds, {
    text: "", timeline: { id, kind: "tool", title: "contextCompaction", status, text: "" },
  });
  const rows = mobileChatRows([message("prompt", "user", 1), message("draft", "assistant", 2),
    legacy("running", 3, "running"), legacy("first", 4, "completed"), legacy("duplicate", 5, "completed"),
    message("answer", "assistant", 6)], false, { desktopFooters: true });
  expect(rows.map(({ id }) => id)).toEqual(["prompt", "first", "answer", "turn:prompt"]);
  expect(rows[3]).toMatchObject({ beforeCompaction: false, details: [expect.objectContaining({ id: "draft" })] });
  expect(rows[1]).toMatchObject({ timeline: { kind: "compaction", title: "上下文已压缩", status: "completed" } });
});

it("groups only adjacent Windows tool work and keeps the member identities available to Find", () => {
  const prompt = message("prompt", "user", 1);
  const read = message("read", "system", 2, { timeline: { id: "read", kind: "tool", title: "Get-Content file",
    status: "completed", toolType: "command", toolActivity: { kind: "read", path: "file" } } });
  const search = message("search", "system", 3, { timeline: { id: "search", kind: "tool", title: "rg sample",
    status: "running", toolType: "command", toolActivity: { kind: "search", query: "sample" } } });
  const live = mobileChatRows([prompt, read, search], true, { desktopFooters: true });
  const run = live.find(isDesktopChatWorkRun)!;
  expect(run).toMatchObject({ id: "work:read", live: true });
  expect(chatRowMessages(run)).toEqual([read, search]);
  expect(describeDesktopToolRun(run.work, run.live)).toMatchObject({
    title: "正在读取 1 个文件 和 正在进行 1 次搜索", latest: "search sample", succeeded: false,
  });
  expect(findMobileChatRow(live, "search")).toEqual({ index: 2, id: "search" });
  const prose = message("prose", "assistant", 4);
  const failed = message("failed", "system", 5, { timeline: { id: "failed", kind: "tool", title: "git status",
    toolType: "command", status: "failed", exitCode: 1 } });
  const finished = desktopChatWorkRuns([read, search, prose, failed]);
  expect(finished.map(({ id }) => id)).toEqual(["work:read", "prose", "work:failed"]);
  expect(describeDesktopToolRun(chatRowMessages(finished[2]), false)).toMatchObject({ title: "git status", failed: 1 });
  expect(mobileChatRows([prompt, read, search], true).some(isDesktopChatWorkRun)).toBe(false);
});

it("retains the approval boundary between settled Windows tool runs and reads command exit codes", () => {
  const prompt = message("prompt", "user", 1);
  const before = message("before", "system", 2, { timeline: { id: "before", kind: "tool", title: "git diff",
    status: "completed", toolType: "command", exitCode: 1 } });
  const approval = message("approval", "system", 3, { timeline: { id: "approval", kind: "input", title: "Approved" } });
  const after = message("after", "system", 4, { timeline: { id: "after", kind: "tool", title: "git status",
    toolType: "command" } });
  const rows = mobileChatRows([prompt, before, approval, after], false, { desktopFooters: true });
  expect(rows.map(({ id }) => id)).toEqual(["prompt", "turn:prompt", "approval"]);
  const runs = rows.find(isChatTurn)?.desktopDetails ?? [];
  expect(runs.map(({ id }) => id)).toEqual(["work:before", "work:after"]);
  expect(describeDesktopToolRun(chatRowMessages(runs[0]), false)).toMatchObject({ failed: 1, succeeded: false });
  expect(describeDesktopToolRun(chatRowMessages(runs[1]), false)).toMatchObject({ failed: 0, succeeded: false });
});

describe("Android chat turn projection", () => {
  it.each([true, false])("keeps each duration below its reply and above the fork marker (desktop %s)", (desktopFooters) => {
    const rows = mobileChatRows([
      message("first", "user", 1), message("one", "assistant", 74),
      message("second", "user", 80), message("two", "assistant", 84),
    ], false, { desktopFooters });
    markMobileFork(rows, { taskId: "source", title: "Source", throughMessageId: "one" });
    expect(rows.map(({ id }) => id)).toEqual(["first", "one", "turn:first", "fork:source", "second", "two", "turn:second"]);
    expect(rows.filter(isChatTurn).map(({ elapsedSeconds }) => elapsedSeconds)).toEqual([73, 4]);
  });

  it("keeps the final reply visible while collapsing tool work and interim commentary", () => {
    const prompt = message("prompt", "user", 3, { nativeTurnId: "one" });
    const commentary = message("commentary", "assistant", 5, { nativeTurnId: "one" });
    const tool = message("tool", "system", 6, { nativeTurnId: "one", timeline: { id: "tool", title: "Get-Location", kind: "tool" } });
    const answer = message("answer", "assistant", 8, { nativeTurnId: "one" });
    const rows = mobileChatRows([prompt, commentary, tool, answer], false);
    expect(rows.map(({ id }) => id)).toEqual(["prompt", "answer", "turn:prompt"]);
    expect(rows[2]).toMatchObject({ details: [commentary, tool], elapsedSeconds: 5, working: false });
  });

  it("keeps live work visible, then folds the same turn when it settles", () => {
    const first = message("prompt", "user", 7, { nativeTurnId: "one" });
    const hint = message("hint", "system", 8, { timeline: { id: "hint", title: "思考", kind: "thought" } });
    const nextMessage = message("steer", "user", 9, { nativeTurnId: "one" });
    const draft = message("draft", "assistant", 10, { pending: true });
    expect(mobileChatRows([first, hint, nextMessage, draft], true).map(({ id }) => id))
      .toEqual(["prompt", "turn:prompt", "hint", "steer", "draft"]);
    expect(mobileChatRows([first, hint, nextMessage, { ...draft, pending: undefined }], false).map(({ id }) => id))
      .toEqual(["prompt", "steer", "draft", "turn:prompt"]);
  });

  it("shows an interrupted or failed turn at its actual end and retains partial replies", () => {
    const prompt = message("first", "user", 1);
    const partial = message("partial", "assistant", 2);
    const stopped = message("stopped", "system", 7, { text: "本轮已停止",
      turnEnd: { state: "interrupted", startedAt: prompt.at, endedAt: message("stamp", "system", 7).at } });
    const next = message("next", "user", 9);
    const failed = message("failure", "system", 11, { text: "Test provider failed", turnEnd: { state: "failed", startedAt: next.at, endedAt: message("end", "system", 11).at } });
    const rows = mobileChatRows([prompt, partial, stopped, next, failed], false);
    expect(rows.map(({ id }) => id)).toEqual(["first", "partial", "turn:first", "next", "turn:next", "failure"]);
    expect(rows[2]).toMatchObject({ outcome: "interrupted", elapsedSeconds: 6 });
    expect(rows[4]).toMatchObject({ outcome: "failed", elapsedSeconds: 2 });
    expect(rows[5]).toMatchObject({ text: "Test provider failed" });
    const clipped = mobileChatRows([partial, stopped], false, { startsAtBeginning: false });
    expect(clipped[1]).toMatchObject({ outcome: "interrupted", elapsedSeconds: 6 });
  });

  it("keeps imported and paginated replies readable without claiming an unknown elapsed time", () => {
    const intro = message("intro", "system", 5);
    const answer = message("imported", "assistant", 5, { nativeTurnId: "imported-turn" });
    const rows = mobileChatRows([intro, answer], false);
    expect(rows.filter(isChatTurn).every(({ elapsedSeconds }) => elapsedSeconds === undefined)).toBe(true);
    expect(rows.filter((row) => !isChatTurn(row))).toEqual([intro, answer]);
  });

  it("keeps replayed commentary and tools in source order when a timestamp is missing", () => {
    const historyTurnGroup = "acp-history:1";
    const prompt = message("prompt", "user", 1, { historyTurnGroup, turnOrder: 0 });
    const commentary = message("commentary", "assistant", 100, { historyTurnGroup, turnOrder: 1 });
    const tool = message("tool", "system", 3, { historyTurnGroup, turnOrder: 2, timeline: { id: "tool", kind: "tool", title: "git status" } });
    const answer = message("answer", "assistant", 4, { historyTurnGroup, turnOrder: 3 });
    const rows = mobileChatRows([prompt, commentary, tool, answer], false);
    expect(rows[2]).toMatchObject({ details: [commentary, tool], elapsedSeconds: 3 });
    expect(rows[1]).toMatchObject({ id: "answer" });
  });

  it("interleaves Codex commentary with tools and leaves only the last answer visible", () => {
    const prompt = message("prompt", "user", 1);
    const tool = message("tool", "system", 4, { timeline: { id: "tool", title: "List files", kind: "tool" } });
    const reply = message("reply", "assistant", 8, { text: "Checking.\n\nReady", replyParts: [
      { offset: 0, at: message("first", "assistant", 3).at }, { offset: 11, at: message("last", "assistant", 6).at },
    ] });
    const rows = mobileChatRows([prompt, tool, reply], false);
    expect(rows[2]).toMatchObject({ details: [{ text: "Checking.", markdownKey: "reply:part:0" }, tool] });
    expect(rows[1]).toMatchObject({ id: "reply", text: "Ready", markdownKey: "reply:part:1" });
    const firstPartOnly = { ...reply, text: "Checking.", replyParts: reply.replyParts?.slice(0, 1) };
    expect(mobileChatRows([prompt, firstPartOnly], true).at(-1)).toMatchObject({ id: "reply", markdownKey: "reply:part:0" });
    expect(findMobileChatRow(rows, "reply", "checking")).toEqual({ index: 2, id: "reply:part:0" });
  });

  it("keeps live commentary before a tool started in the same millisecond", () => {
    const prompt = message("prompt", "user", 2);
    const tool = message("tool", "system", 4, { turnOrder: 2, timeline: { id: "tool", title: "List files", kind: "tool" } });
    const draft = message("draft", "assistant", 5, { pending: true, turnOrder: 1,
      replyParts: [{ at: tool.at, offset: 0, order: 1 }] });
    expect(mobileChatRows([prompt, tool, draft], true).map(({ id }) => id)).toEqual(["prompt", "turn:prompt", "draft", "tool"]);
  });
});

it("groups plan snapshots beside commands and matches repeated tasks by occurrence across a page boundary", () => {
  const first: ChatPlan = { source: "update_plan", steps: [
    { text: "Read", state: "completed" }, { text: "Read", state: "pending" }, { text: "Publish", state: "pending" },
  ] };
  const next: ChatPlan = { source: "update_plan", steps: [
    { text: "Read", state: "completed" }, { text: "Read", state: "running" }, { text: "Compare", state: "pending" },
  ] };
  const firstRow = message("first", "system", 2, { timeline: { id: "first", kind: "plan", title: "Plan", plan: first } });
  const command = message("command", "system", 3, { timeline: { id: "command", kind: "tool", title: "cat src.ts", toolType: "command" } });
  const secondRow = message("second", "system", 4, { timeline: { id: "second", kind: "plan", title: "Plan", plan: next } });
  const rows = mobileChatRows([message("prompt", "user", 1), firstRow, command, secondRow], true, { desktopFooters: true });
  expect(rows.filter(isDesktopChatWorkRun).map(({ work }) => work.map(({ id }) => id))).toEqual([["first", "command", "second"]]);
  expect(precedingChatPlans([firstRow, command, secondRow], 2)?.update_plan).toBe(first);
  expect(chatPlanChanges(first, next).map(({ kind, step }) => [kind, step.text])).toEqual([
    ["started", "Read"], ["added", "Compare"], ["removed", "Publish"],
  ]);
});

it("keeps a saved plan document in the transcript while folding tools and task updates", () => {
  const prompt = message("prompt", "user", 1, { nativeTurnId: "one" });
  const tool = message("read", "system", 2, { nativeTurnId: "one",
    timeline: { id: "read", kind: "tool", title: "cat lexer.ts", status: "completed" } });
  const empty = message("pending-doc", "system", 3, { nativeTurnId: "one",
    timeline: { id: "pending-doc", kind: "plan", title: "Plan", text: "", status: "running" } });
  const document = message("plan-doc", "system", 4, { nativeTurnId: "one",
    timeline: { id: "plan-doc", kind: "plan", title: "Plan", text: "# Lexer migration", status: "completed" } });
  const legacyChecklist = message("legacy-checklist", "system", 5, { nativeTurnId: "one",
    timeline: { id: "plan", kind: "plan", title: "Plan", text: "✓ Legacy step" } });
  const progress = message("checklist", "system", 5, { nativeTurnId: "one",
    timeline: { id: "checklist", kind: "plan", title: "Plan", plan: { steps: [] } } });
  const answer = message("answer", "assistant", 6, { nativeTurnId: "one" });
  for (const desktopFooters of [true, false]) {
    const rows = mobileChatRows([prompt, tool, empty, document, legacyChecklist, progress, answer], false, { desktopFooters });
    expect(rows.map(({ id }) => id)).toEqual(["prompt", "plan-doc", "answer", "turn:prompt"]);
    expect(rows.find(isChatTurn)?.details.map(({ id }) => id)).toEqual(["read", "legacy-checklist", "checklist"]);
  }
});

it("switches the same turn between conclusion, key information and the full execution sequence", () => {
  const question = message("q", "user", 1);
  const progress = message("progress", "assistant", 2);
  const event = (id: string, seconds: number, timeline: Partial<NonNullable<Message["timeline"]>> = {}) =>
    message(id, "system", seconds, { timeline: { id, title: id, kind: "tool", ...timeline } });
  const input = [question, progress, event("read", 3), event("failure", 4, { exitCode: 1 }),
    event("approval", 5, { kind: "input" }), event("edit", 6, { kind: "file", paths: ["a.ts"] }),
    event("plan", 7, { kind: "plan" }), message("result", "assistant", 8)];
  for (const desktopFooters of [false, true]) {
    const ids = (detail: "summary" | "key" | "full") => mobileChatRows(input, false, { detail, desktopFooters })
      .filter(row => !isChatTurn(row)).flatMap(chatRowMessages).map(row => row.id);
    expect(ids("summary")).toEqual(["q", "approval", "result"]);
    expect(ids("key")).toEqual(["q", "failure", "approval", "edit", "plan", "result"]);
    expect(ids("full")).toEqual(input.map(row => row.id));
    const status = mobileChatRows(input, false, { detail: "key", desktopFooters }).find(isChatTurn);
    expect(status?.details.map(row => row.id)).toEqual(["progress", "read"]);
  }
});

it("shows only the conclusion of a multipart answer and keeps interrupted turns visible", () => {
  const q = message("q", "user", 0);
  const answer = message("answer", "assistant", 2, { text: "过程结论", replyParts: [
    { offset: 0, at: q.at, order: 0 }, { offset: 2, at: q.at, order: 1 },
  ] });
  expect(mobileChatRows([q, answer], false, { detail: "summary" }).map(row => row.id)).toEqual(["q", "answer"]);
  expect(mobileChatRows([q, answer], false, { detail: "summary" })[1]).toMatchObject({ text: "结论" });
  expect(mobileChatRows([q, answer], true, { detail: "summary" })).toEqual([q]);
  expect(mobileChatRows([q, message("stop", "system", 3, { text: "本轮已停止" })], false,
    { detail: "summary" }).find(isChatTurn)?.outcome).toBe("interrupted");
});
