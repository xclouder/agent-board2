import { expect, test } from "vitest";
import { chatOutlineEntries, requests, type ConversationPage, type Message, type Params, type Task } from "@agentboard2/protocol";
import { historyProgress, previousQuestion } from "../packages/app/src/phoneHistory";
import { chatPageBytes, chatWindow } from "../packages/daemon/src/chat-page.js";
import { appendPage, loadReplyExport, mergeConversationPage, olderCursor, prependPage, prependPages, visibleHistoryChanged, type HistoryStep, type LoadedConversation } from "../packages/app/src/chatPages";
import { isChatTurn, mobileChatRows } from "../packages/app/src/mobileChatTurns";

const at = "2026-01-01T00:00:00Z";
const task = { id: "test" } as Task;
function row(id: number, text = "hello"): Message {
  return { id: String(id), text, role: "assistant", at };
}
function page(rows: Message[], cursor: Omit<Params<"chat.page">, "taskId"> = {}): ConversationPage {
  const input = requests["chat.page"].parse({ taskId: task.id, ...cursor });
  const result = { ...chatWindow(rows, input, 100), task, total: rows.length, epoch: 1 };
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(chatPageBytes);
  return result;
}

test("bounded tail and older pages reconstruct large turns including a split inside a reply part", () => {
  const rows = Array.from({ length: 105 }, (_, i) => row(i, "正文".repeat(1200)));
  const blocks = Array.from({ length: 45 }, (_, i) => i === 16 ? "大段📲".repeat(40000) : "第" + i + "段\n");
  const answer = row(105, blocks.join(""));
  let offset = 0;
  answer.replyParts = blocks.map((text, order) => {
    const part = { at, order, offset };
    offset += text.length;
    return part;
  });
  rows.push(answer);
  let current: LoadedConversation = page(rows);
  expect(current.messages.at(-1)).toMatchObject({ text: blocks.slice(-12).join(""), replyPartStart: 33 });
  for (let i = 0; i < 50; i++) {
    const cursor = olderCursor(current);
    if (!cursor) break;
    const previous = page(rows, cursor);
    expect(previous.messages.every(m => !/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/u.test(m.text))).toBe(true);
    const next = prependPage(current, previous, cursor);
    expect(next).not.toBe(current);
    expect(prependPage(next, previous, cursor)).toBe(next);
    current = next;
  }
  expect(olderCursor(current)).toBeUndefined();
  expect(current.messages).toEqual(rows);
});

test("a phone can jump to the question while older pages only extend one multipart reply", () => {
  const question: Message = { ...row(0), role: "user" };
  const answer = row(1001, "x".repeat(456));
  answer.replyParts = Array.from(answer.text, (_, order) => ({ at, order, offset: order }));
  const rows = [question, ...Array.from({ length: 1000 }, (_, i) => row(i + 1)), answer];
  const initial = page(rows);
  const cursor = olderCursor(initial)!;
  const older = page(rows, cursor);
  const expanded = prependPage(initial, older, cursor);
  expect(expanded.start).toBe(initial.start);
  expect(expanded.messages.length).toBe(initial.messages.length);
  expect(historyProgress(older, !!cursor.beforeText)).toContain("432 个字符");
  const target = previousQuestion({ rows: chatOutlineEntries(rows), total: rows.length, epoch: 1, omitted: 0 },
    expanded.start, expanded.epoch)!;
  expect(page(rows, { around: target.index, aroundMessageId: target.id }).messages[0]).toEqual(question);
});

test("a single oversized message can page back even at index zero, with a moving live draft", () => {
  const draft = row(1, "😀中".repeat(50000));
  let current: LoadedConversation = page([draft]);
  const cursor = olderCursor(current)!;
  expect(cursor.before).toBe(1);
  const rows = [row(2), draft];
  const prefix = page(rows, cursor);
  current = mergeConversationPage(current, page(rows));
  current = prependPage(current, prefix, cursor);
  expect(current.messages[1].text.length).toBeGreaterThan(page([draft]).messages[0].text.length);
  const next = { ...draft, text: draft.text + "more" };
  current = mergeConversationPage(current, page([row(2), row(3), next]));
  expect(current.messages.map(m => m.id)).toEqual(["2", "3", "1"]);
  expect(current.messages[2].text).toBe(next.text.slice(current.messages[2].textStart));
  expect(() => page(rows, { before: 2, beforeText: { id: draft.id, offset: 1 } })).toThrow();
});

test("pushes slide the tail until explicit paging and an overtaken opening never replaces new data", () => {
  const rows = Array.from({ length: 120 }, (_, i) => row(i));
  const opening = page(rows.slice(0, 100));
  const push = { ...page(rows), windowStart: 80, start: 100, messages: rows.slice(100) };
  const live = mergeConversationPage(opening, push);
  expect(live.messages).toEqual(rows.slice(80));
  expect(mergeConversationPage(push, opening, true).messages).toEqual(live.messages);
  const cursor = olderCursor(live)!;
  const expanded = prependPage(live, page(rows, cursor), cursor);
  expect(mergeConversationPage(expanded, push).messages).toEqual(rows.slice(40));
  const reset = { ...opening, epoch: 2 };
  expect(mergeConversationPage(expanded, reset)).toBe(reset);
});

test("a rail jump can page in both directions without gaps or repeated overlap", () => {
  const rows = Array.from({ length: 155 }, (_, i) => row(i));
  rows[56].role = "user";
  const jump = page(rows, { around: 56, aroundMessageId: "56" });
  const cursor = olderCursor(jump)!;
  let current = prependPage(jump, page(rows, cursor), cursor);
  const start = current.start;
  expect(start).toBeLessThan(jump.start);
  while (current.start + current.messages.length < current.total) {
    const end = current.start + current.messages.length;
    const newer = page(rows, { around: end });
    expect(newer.start).toBeLessThan(end);
    const appended = appendPage(current, newer);
    expect(appended).not.toBe(current);
    expect(appendPage(appended, newer)).toBe(appended);
    expect(appended.messages).toEqual(rows.slice(start, newer.start + newer.messages.length));
    current = appended;
  }
  const first = olderCursor(current)!;
  expect(prependPage(current, page(rows, first), first).messages).toEqual(rows);
});

test("forward paging rejects gaps and stale pages and refreshes a moving draft", () => {
  const rows = Array.from({ length: 100 }, (_, i) => row(i));
  const jump = page(rows, { around: 0 });
  const end = jump.messages.length;
  const next = page(rows, { around: end });
  expect(appendPage(jump, { ...next, epoch: 2 })).toBe(jump);
  expect(appendPage(jump, page(rows, { around: end + 10 }))).toBe(jump);
  const draft = row(101, "draft");
  const live = { ...page([...rows, draft]), persistedTotal: rows.length };
  const updated = [...rows, row(100), { ...draft, text: "continued" }];
  const merged = appendPage(live, page(updated, { around: live.total }));
  expect(merged.messages).toEqual(updated.slice(live.start));
  expect(merged.total).toBe(updated.length);
});

test("export restores a paged question and a split reply without mixing turns or changing the window", async () => {
  const opener: Message = { ...row(1, "原问题"), role: "user", nativeTurnId: "new" };
  const rows: Message[] = [
    { ...row(0, "旧问题"), role: "user", nativeTurnId: "old" },
    opener,
    { ...row(2, "关键分析：请求超时"), nativeTurnId: "new" },
    ...Array.from({ length: 250 }, (_, i): Message => ({ ...row(10 + i), nativeTurnId: "new", role: "system",
      timeline: { id: String(i), kind: "tool", title: "不能导出的工具输出" } })),
    { ...opener, id: "follow", text: "补充问题" },
    { ...row(300, "结论".repeat(30000)), nativeTurnId: "new" },
    { ...row(301, "下一轮"), role: "user", nativeTurnId: "next" },
  ];
  const initial = page(rows, { before: rows.length - 1 });
  expect(initial.messages.at(-1)!.textStart).toBeGreaterThan(0);
  const before = structuredClone(initial);
  for (const detail of ["summary", "key", "full"] as const) {
    const shown = mobileChatRows(initial.messages, false, { startsAtBeginning: false, desktopFooters: true, detail });
    expect(shown.find(row => row.id === "300")).toMatchObject({ desktopResponseFooter: "latest", exportNeedsHistory: true });
  }
  await expect(loadReplyExport(initial, "300", async cursor => page(rows, cursor))).resolves.toEqual({
    question: "原问题\n\n补充问题", answer: "**关键分析**\n\n请求超时\n\n" + rows.at(-2)!.text,
  });
  expect(initial).toEqual(before);
  await expect(loadReplyExport(initial, "300", async cursor => ({ ...page(rows, cursor), epoch: 2 }))).rejects.toThrow(/历史记录已变化/);
});

test("a missing question cannot be borrowed from another native turn", async () => {
  const rows: Message[] = [{ ...row(0), role: "user", nativeTurnId: "old" }, { ...row(1), nativeTurnId: "new" }];
  const initial = { ...page(rows), start: 1, messages: rows.slice(1) };
  await expect(loadReplyExport(initial, "1", async cursor => page(rows, cursor))).rejects.toThrow(/完整提问/);
});

test("paging skips collapsed tool-only pages until a visible message appears, unless the turn is expanded", async () => {
  const opener: Message = { id: "u0", role: "user", text: "优化 puerts", at };
  const tools: Message[] = Array.from({ length: 241 }, (_, i) => ({
    id: "t" + (i + 1),
    role: "system",
    text: "",
    at,
    timeline: {
      id: "tl" + (i + 1),
      kind: i % 2 === 0 ? "thought" : "tool",
      title: "step " + (i + 1),
      status: "completed",
      text: "x".repeat(2500),
    },
  }));
  const answer: Message = {
    id: "a1",
    role: "assistant",
    text: "模块一开发及自测完成",
    at,
    turnEnd: { state: "completed", startedAt: at, endedAt: at },
  };
  const rows = [opener, ...tools, answer];
  const initial: LoadedConversation = page(rows);
  const render = (state: LoadedConversation) =>
    mobileChatRows(state.messages, false, { startsAtBeginning: state.start === 0, endsAtLatest: true, desktopFooters: true });
  const beforeRows = render(initial);
  expect(beforeRows.find(row => row.id === answer.id)).toMatchObject({ exportNeedsHistory: true });
  await expect(loadReplyExport(initial, answer.id, async cursor => page(rows, cursor)))
    .resolves.toEqual({ question: opener.text, answer: answer.text });
  const collapsedTurn = beforeRows.find(isChatTurn)!;
  expect(collapsedTurn).toBeDefined();

  // Collapsed turn: keeps advancing past folded tool/thought pages until opener appears.
  let accumulated = initial;
  let stepCursor = olderCursor(accumulated);
  const steps: HistoryStep[] = [];
  let visibleChanged = false;
  while (stepCursor && steps.length < 12) {
    const older = page(rows, stepCursor);
    accumulated = prependPage(accumulated, older, stepCursor);
    steps.push({ cursor: stepCursor, page: older });
    if (visibleHistoryChanged(beforeRows, render(accumulated), new Set())) {
      visibleChanged = true;
      break;
    }
    stepCursor = olderCursor(accumulated);
  }
  expect(visibleChanged).toBe(true);
  expect(steps.length).toBeGreaterThan(1);
  expect(accumulated.start).toBe(0);
  expect(prependPages(initial, steps).messages).toEqual(rows);

  // Expanded turn: stops on the first page because newly loaded details are immediately visible.
  const firstCursor = olderCursor(initial)!;
  const firstPage = page(rows, firstCursor);
  const afterFirst = prependPage(initial, firstPage, firstCursor);
  expect(visibleHistoryChanged(beforeRows, render(afterFirst), new Set())).toBe(false);
  expect(visibleHistoryChanged(beforeRows, render(afterFirst), new Set([collapsedTurn.id]))).toBe(true);

  // Starting at the first question must work even without an older cursor.
  let forward = page(rows, { around: 0 });
  expect(olderCursor(forward)).toBeUndefined();
  const firstRows = render(forward);
  while (forward.messages.length < rows.length) {
    const next = appendPage(forward, page(rows, { around: forward.messages.length }));
    expect(next).not.toBe(forward);
    expect(visibleHistoryChanged(firstRows, render(next), new Set())).toBe(next.messages.length === rows.length);
    forward = next;
  }
  expect(forward.messages).toEqual(rows);
});
