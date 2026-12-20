import { expect, test, vi } from "vitest";
import type { ConversationPage } from "@agentboard2/protocol";
import { historyError, historyProgress, olderHistorySummary, phoneHistoryPlaceholder, previousQuestion, withHistoryTimeout } from "./phoneHistory";

test("opening a phone chat only shows the welcome prompt after confirming an empty history", () => {
  const opening = { online: true, read: false };
  const empty = { messages: [], start: 0 };
  expect(phoneHistoryPlaceholder(undefined, opening)).toBe("loading");
  expect(phoneHistoryPlaceholder(empty, opening)).toBe("loading");
  expect(phoneHistoryPlaceholder(empty, { ...opening, read: true })).toBe("empty");
  expect(phoneHistoryPlaceholder(undefined, { ...opening, failure: "timeout" })).toBe("error");
  expect(phoneHistoryPlaceholder(undefined, { ...opening, online: false })).toBeUndefined();
});

test("cached messages and older pages stay visible while opening a phone chat", () => {
  const opening = { online: true, read: false };
  const cached = { messages: [{ text: "记录" }] } as ConversationPage;
  expect(phoneHistoryPlaceholder(cached, opening)).toBeUndefined();
  expect(phoneHistoryPlaceholder(cached, { ...opening, failure: "timeout" })).toBeUndefined();
  expect(phoneHistoryPlaceholder({ messages: [], start: 12 }, opening)).toBeUndefined();
});

test("large folded replies report progress even when the visible list is unchanged", () => {
  const message = { text: "片段", textStart: 40876, replyParts: Array(12).fill({}) };
  const page = { start: 10845, messages: [message] } as ConversationPage;
  expect(historyProgress(page, true)).toContain("12 段回复");
  expect(historyProgress(page, true)).toContain("40876");
  expect(historyProgress(page, false)).toContain("10845");
});

test("a question jump crosses thousands of folded records but respects the current history epoch", () => {
  const rows = [158, 159, 10845].map(index => ({ index, id: String(index), at: "", preview: "", imageCount: 0 }));
  const outline = { rows, epoch: 2, total: 10885, omitted: 0 };
  expect(previousQuestion(outline, 10845, 2)?.index).toBe(159);
  expect(previousQuestion(outline, 158, 2)).toBeUndefined();
  expect(() => previousQuestion(outline, 10845, 1)).toThrow("已变化");
});

test("olderHistorySummary reports folded progress clearly across multi-page batches", () => {
  const step1 = {
    cursor: { before: 200 },
    page: { start: 160, messages: Array(40).fill({ text: "" }) } as ConversationPage,
  };
  const step2 = {
    cursor: { before: 160 },
    page: { start: 120, messages: Array(40).fill({ text: "" }) } as ConversationPage,
  };
  expect(olderHistorySummary([step1, step2], false)).toBe("已加载 80 条折叠过程记录（展开回合详情可查看），前面还有 120 条");
  expect(olderHistorySummary([step1, step2], true)).toBe("已加载 80 条记录，前面还有 120 条");
});

test("the phone history header keeps errors short beside the retry action", () => {
  expect(historyError(new Error("Daemon request timed out"), true)).toBe("加载超时");
  expect(historyError("disconnected", true)).toBe("连接已断开");
  expect(historyError("历史记录已变化，请重新打开会话", true)).toBe("请重新打开会话");
  expect(historyError("RPC failed: internal details", true)).toBe("加载失败");
});

test("history requests time out, report errors and allow retry", async () => {
  vi.useFakeTimers();
  try {
    const result = withHistoryTimeout(() => new Promise(() => {})).catch(historyError);
    await vi.advanceTimersByTimeAsync(15000);
    expect(await result).toContain("加载超时");
    expect(await withHistoryTimeout(async () => { throw new Error("Daemon request timed out"); }).catch(historyError)).toContain("加载超时");
    expect(await withHistoryTimeout(async () => { throw new Error("断网"); }).catch(historyError)).toContain("断网");
    expect(await withHistoryTimeout(async () => 42)).toBe(42);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});
