import { expect, test } from "vitest";
import type { Snapshot, Task } from "@agentboard2/protocol";
import { visibleBoardTasks } from "./teamNavigation";

const base = {
  projectId: "proj-1",
  cwd: "/repo",
  description: "",
  createdAt: "2026-12-19T00:00:00Z",
  updatedAt: "2026-12-19T00:00:00Z",
  stage: "running" as const,
  active: true,
};

test("visibleBoardTasks collapses team subtasks into main team cards on both local PC and owner remote/mobile hosts", () => {
  const main: Task = {
    ...base,
    id: "objective-team-1",
    teamId: "team-1",
    title: "优化 Puerts",
    teamMain: { label: "game-developer-team", done: 1, total: 5 },
  };
  const subtask: Task = {
    ...base,
    id: "child-1",
    teamId: "team-1",
    title: "团队 · 模块拆分开发（按需）",
    teamNode: { number: 2, goal: "优化 Puerts", summary: false, historical: false },
  };
  const standalone: Task = {
    ...base,
    id: "task-1",
    title: "普通任务",
  };
  const snapshot = {
    tasks: [subtask, standalone],
    teamTasks: [main],
  } as unknown as Snapshot;

  for (const key of ["local", "owner:host-123"]) {
    const visible = visibleBoardTasks({ key, snapshot });
    expect(visible.map((t) => t.id)).toEqual(["objective-team-1", "task-1"]);
  }
});
