import { expect, test } from "vitest";
import { advanceCanvas, beginCanvas, validateCanvas, canvasPrompt, type TeamCanvas } from "@agentboard2/protocol";

const members = ["Dev", "Reviewer"].map((title) => ({
  roleId: title,
  title,
  instruction: title,
  providerId: "codex",
  needs: [],
  write: false,
}));
const point = { x: 2, y: 3 };
const flow: TeamCanvas = {
  positions: [point, point],
  end: point,
  conclusion: "写出结论",
  start: 0,
  edges: [
    { from: 0, to: 1, when: "mr" },
    { from: 1, to: 0, when: "issues", limit: 3 },
    { from: 1, to: -1, when: "pass" },
  ],
};
const mr = "https://host.example/repo/-/merge_requests/42";
const issue = { report: "需要补充验证\n[HANDOFF:2]" };
const done = { report: "通过\n[HANDOFF:3]" };
const next = (report: string) => advanceCanvas(flow, beginCanvas(flow, ""), { report, taskId: "dev" });

test("require a complete reachable graph and a budget on every cycle", () => {
  validateCanvas(flow, members);
  const [a, b, d] = flow.edges;
  for (const edges of [
    [a, b],
    [a, { ...b, limit: undefined }, d],
    [d],
    [a, b, d, { ...d }],
    [a, b, { ...d, when: "custom" as const }],
    [a, b, { ...d, when: "done" as const }],
  ])
    expect(() => validateCanvas({ ...flow, edges }, members)).toThrow();
  expect(() => validateCanvas(flow, [{ ...members[0], instruction: "" }, members[1]])).toThrow();
});

test("a blocked handoff keeps the submitted result and resumes without another Dev turn", () => {
  const r = next("完成，见 https://host.example/docs");
  expect(r.waiting).toBe("mr");
  expect(r.active).toBe(0);
  for (const text of ["https://host.example/docs", "invalid", "file:///project"])
    expect(() => advanceCanvas(flow, r, { action: "supplyMR", text })).toThrow();
  expect(() => advanceCanvas(flow, r, { action: "chooseRoute", index: 2 })).toThrow();
  const resumed = advanceCanvas(flow, r, { action: "supplyMR", text: mr });
  expect(resumed.history[0].taskId).toBe("dev");
  expect(resumed.active).toBe(1);
  expect(canvasPrompt(flow, resumed)).toContain(mr);
  expect(advanceCanvas(flow, resumed, done)).toMatchObject({ outcome: "done", report: "通过", counts: {} });
});

test("initial review is free, the fourth return pauses, overrides only affect that attempt", () => {
  let r = next("提交 " + mr);
  for (let i = 1; i <= 3; i++) {
    r = advanceCanvas(flow, r, issue);
    expect(r.counts[1]).toBe(i);
    expect(canvasPrompt(flow, r)).toContain("需要补充验证");
    r = advanceCanvas(flow, r, { report: "已修复" });
    expect(r.mr).toBe(mr);
  }
  const blocked = advanceCanvas(flow, r, issue);
  expect(blocked.waiting).toBe("limit");
  expect(advanceCanvas(flow, blocked, { action: "finishIssues" })).toMatchObject({
    outcome: "issues",
    report: "需要补充验证",
  });
  const extra = advanceCanvas(flow, blocked, { action: "allowReturn" });
  expect(extra.counts[1]).toBe(4);
  expect(advanceCanvas(flow, advanceCanvas(flow, extra, { report: "已修改" }), issue).waiting).toBe("limit");
  expect(flow.edges[1].limit).toBe(3);
});

test("ambiguous or unrelated routes wait for a choice, including custom predicates", () => {
  const custom: TeamCanvas = { ...flow, edges: [{ from: 0, to: -1, when: "custom", rule: "测试全部通过" }] };
  validateCanvas({ ...custom, positions: [point] }, members.slice(0, 1));
  expect(advanceCanvas(custom, beginCanvas(custom, ""), { report: "完成" }).waiting).toBe("choice");
  for (const report of ["未确定", "[HANDOFF:WAIT]", "通过\n[HANDOFF:1]", "未确定\n[HANDOFF:2]\n[HANDOFF:3]"]) {
    const pending = advanceCanvas(flow, next(mr), { report });
    expect(pending.waiting).toBe("choice");
    expect(() => advanceCanvas(flow, pending, { action: "chooseRoute", index: 0 })).toThrow();
    expect(advanceCanvas(flow, pending, { action: "chooseRoute", index: 1 }).active).toBe(0);
  }
});
