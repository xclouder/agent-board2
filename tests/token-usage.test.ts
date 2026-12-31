import { expect, test, vi } from "vitest";
import type { Task } from "@agentboard2/protocol";
import type { Machine } from "../packages/app/src/useFleet.js";
import { usageSummary } from "../packages/app/src/tokenUsage.js";
import { recordUsage } from "../packages/daemon/src/token-usage.js";
import type { StoredTask } from "../packages/daemon/src/store.js";
import { agyPlan, claudePlan, codexPlan, cursorPlan, glmPlan, miniMaxPlan, readPlanUsage } from "../packages/providers/src/plan-usage.js";

const today = new Date(2026, 11, 31);
const earlier = new Date(2026, 11, 29);
const item = (total: number) => ({ input: total - 10, output: 10, total, cached: 5 });
function task(id = "test"): Task {
  return { id, projectId: "p", title: "Example", cwd: ".", description: "", providerId: "codex",
    stage: "running", active: false, createdAt: earlier.toISOString(), updatedAt: today.toISOString() };
}
function machine(tasks: Task[], key = "local"): Machine {
  return { key, name: key, status: "online", snapshot: { host: { id: key, name: key }, projects: [], providers: [],
    tasks, chats: tasks, teamTasks: [{ ...task("team"), teamMain: { label: "test", total: 1, done: 1 }, tokens: item(500) }] } };
}

test("attributes session deltas to the actual day and provider, preserves totals through session resets", () => {
  const row: StoredTask = { task: task(), messages: [] };
  recordUsage(row, "one", "codex", item(200), "session", undefined, earlier);
  recordUsage(row, "one", "codex", item(250), "session", undefined, today);
  recordUsage(row, "one", "codex", item(250), "session", undefined, today);
  recordUsage(row, "two", "codex", item(120), "session", undefined, today);
  recordUsage(row, "acp", "claude", { total: 45, input: 30, output: 15 }, "turn", undefined, today);
  recordUsage(row, "acp", "claude", item(-1), "turn", undefined, today);
  expect(row.task.tokens).toEqual({ total: 415, input: 380, output: 35, cached: undefined });
  const machines = [machine([row.task, task("unknown")])];
  const all = usageSummary(machines, 0, "", "", today);
  expect(all.rows).toHaveLength(2);
  expect(all.reported).toBe(1);
  expect(all.counts).toEqual(row.task.tokens);
  expect(all.trend.at(-1)?.counts?.total).toBe(215);
  expect(usageSummary(machines, 1, "codex", "", today).counts?.total).toBe(170);
  expect(usageSummary(machines, 7, "claude", "exam", today).counts?.total).toBe(45);
  expect(usageSummary(machines, 30, "", "missing", today).counts).toBeUndefined();
  expect(usageSummary([...machines, machine([row.task], "other")], 0, "", "", today).counts?.total).toBe(830);
});

test("rolls old buckets into lifetime totals and leaves undated historical counts out of daily data", () => {
  const row: StoredTask = { task: { ...task(), tokens: item(100) }, messages: [] };
  recordUsage(row, "one", "codex", item(200), "session", undefined, new Date(2026, 10, 1));
  recordUsage(row, "one", "codex", item(250), "session", undefined, today);
  expect(row.task.tokenBuckets).toMatchObject([{ total: 200 }, { day: "2026-12-31", total: 50 }]);
  expect(usageSummary([machine([row.task])], 30, "", "", today).counts?.total).toBe(50);
  expect(usageSummary([machine([row.task])], 0, "", "", today).counts?.total).toBe(250);
});

test("separates pre-upgrade history from new daily usage on resume", () => {
  const row: StoredTask = { task: task(), messages: [{ role: "assistant", text: "done", id: "m", at: earlier.toISOString() }], sessionId: "one" };
  recordUsage(row, "one", "codex", item(500), "session", item(80), today);
  expect(row.task.tokens).toEqual(item(500));
  expect(row.task.tokenBuckets).toMatchObject([{ total: 420 }, { total: 80, day: "2026-12-31" }]);
});

test("forks start at the new request, excluding inherited session totals", () => {
  const row: StoredTask = { task: task(), sessionFromHistory: true, messages: [] };
  recordUsage(row, "fork", "codex", item(1200), "session", item(120), today);
  recordUsage(row, "fork", "codex", item(1300), "session", item(100), today);
  expect(row.task.tokens?.total).toBe(220);
});

test("compatible plans restrict requests to the configured service and never return the key", async () => {
  const key = "fixture-only";
  const stub = vi.fn(async () => Response.json({ success: true, data: { limits: [
    { type: "TOKENS_LIMIT", percentage: 28, nextResetTime: 2000000000000, unit: 6, number: 1 },
  ] }, extra: key }));
  vi.stubGlobal("fetch", stub);
  try {
    const request = (origin: string) => readPlanUsage("claude", {
      cwd: ".", command: "unused", args: [], env: { ANTHROPIC_BASE_URL: origin, ANTHROPIC_AUTH_TOKEN: key },
    }, AbortSignal.timeout(1000));
    expect((await request("https://api.z.ai.example.com/api/anthropic")).windows).toEqual([]);
    expect(stub).not.toHaveBeenCalled();
    expect(await request("https://open.bigmodel.cn/api/anthropic")).toEqual({
      plan: "GLM Coding Plan", windows: [{ label: "Token · 每周", usedPercent: 28, resetsAt: 2000000000 }],
    });
    expect(stub).toHaveBeenCalledWith("https://open.bigmodel.cn/api/monitor/usage/quota/limit",
      expect.objectContaining({ redirect: "error", headers: { Authorization: key } }));
  } finally { vi.unstubAllGlobals(); }
});

test("normalizes plan windows, filters malformed values and keeps additional Codex limits", () => {
  const codex = { primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: 2000000000 } };
  expect(codexPlan({ rateLimits: codex, rateLimitsByLimitId: { codex,
    review: { limitName: "Review", secondary: { usedPercent: 82, windowDurationMins: 10080 } } } }).windows)
    .toEqual([{ label: "5 小时", usedPercent: 0, resetsAt: 2000000000 }, { label: "Review · 每周", usedPercent: 82 }]);
  expect(claudePlan({ five_hour: { utilization: 26, resets_at: "2026-01-01T00:00:00Z" }, seven_day: { utilization: NaN } }))
    .toEqual([{ label: "5 小时", usedPercent: 26, resetsAt: 1767225600 }]);
  expect(agyPlan({ command: { name: "usage", data: { groups: [{ name: "Gemini", buckets: [
    { remaining_fraction: 0.66, window: "weekly" }, { disabled: true, remaining_fraction: 0 },
  ] }] } } })).toEqual([{ label: "Gemini · 每周", usedPercent: 34 }]);
  expect(glmPlan({ success: true, data: { limits: [
    { type: "TOKENS_LIMIT", usage: 1000, remaining: 620, unit: 3, number: 5 },
  ] } })).toEqual([{ label: "Token · 5 小时", usedPercent: 38 }]);
  expect(miniMaxPlan({ model_remains: [{ model_name: "M", current_interval_remaining_percent: 20,
    current_weekly_remaining_percent: 78 }] })).toEqual([
    { label: "M · 当前周期", usedPercent: 80 }, { label: "M · 每周", usedPercent: 22 },
  ]);
  expect(cursorPlan({ billingCycleEnd: 2000000000000, individualUsage: { plan: { used: 3, limit: 10 } } }).windows)
    .toEqual([{ label: "本期", usedPercent: 30, resetsAt: 2000000000 }]);
});
