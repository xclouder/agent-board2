import { expect, test, vi } from "vitest";
import type { ConversationPage } from "@agentboard2/protocol";
import { historyError, historyProgress, previousQuestion, withHistoryTimeout } from "./phoneHistory";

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
