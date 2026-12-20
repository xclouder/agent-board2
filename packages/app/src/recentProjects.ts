import type { Project, Task } from "@agentboard2/protocol";

export const defaultRecentCount = 5;
export const maxRecentCount = 10;
export type ProjectPick = { id: string; at: number };

export function readRecentCount(value: string) {
  const count = Number(value);
  return value.trim() && Number.isInteger(count) && count >= 0 && count <= maxRecentCount ? count : defaultRecentCount;
}

export function readProjectPicks(value: string): ProjectPick[] {
  const picks = JSON.parse(value);
  return Array.isArray(picks) ? picks.filter(pick => typeof pick?.id === "string" && Number.isFinite(pick.at))
    .slice(0, maxRecentCount) : [];
}

export function rememberProject(picks: ProjectPick[], id: string) {
  return [{ id, at: Date.now() }, ...picks.filter(pick => pick.id !== id)].slice(0, maxRecentCount);
}

type Activity = Pick<Task, "projectId" | "updatedAt">;

export function recentProjects(board: {
  projects: Project[]; tasks: Activity[]; chats?: Activity[]; teamTasks?: Activity[];
}, picks: ProjectPick[], count: number) {
  if (!count) return [];
  const latest = new Map(picks.map(({ id, at }) => [id, at]));
  for (const entries of [board.tasks, board.chats, board.teamTasks]) {
    for (const { projectId, updatedAt } of entries ?? []) {
      const at = Date.parse(updatedAt);
      if (at > (latest.get(projectId) ?? 0)) latest.set(projectId, at);
    }
  }
  return board.projects.filter(project => latest.has(project.id))
    .sort((a, b) => latest.get(b.id)! - latest.get(a.id)!).slice(0, count);
}
