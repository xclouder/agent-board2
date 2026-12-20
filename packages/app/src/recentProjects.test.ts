import { expect, it } from "vitest";
import { readProjectPicks, readRecentCount, recentProjects, rememberProject } from "./recentProjects";

const projects = ["a", "b", "c", "d", "unused"].map(id => ({ id, name: "demo", path: "/" + id }));
const activity = (projectId: string, day: number) => ({ projectId, updatedAt: new Date(2026, 0, day).toISOString() });

it("ranks registered projects once by latest selection, task, chat or team activity", () => {
  const board = {
    projects, tasks: [activity("a", 2), activity("b", 1), activity("removed", 10)],
    chats: [activity("a", 2), activity("b", 4)], teamTasks: [activity("c", 3)],
  };
  const picks = [{ id: "d", at: new Date(2026, 0, 5).getTime() }, { id: "missing", at: Date.now() }];
  expect(recentProjects(board, picks, 5).map(project => project.id)).toEqual(["d", "b", "c", "a"]);
  expect(recentProjects(board, picks, 2)).toEqual([projects[3], projects[1]]);
  expect(recentProjects(board, picks, 0)).toEqual([]);
  expect(recentProjects({ projects, tasks: [] }, [], 5)).toEqual([]);
});

it("keeps up to ten distinct picks even when fewer are displayed", () => {
  let picks = readProjectPicks('[null,{"id":"a","at":"bad"}]');
  expect(picks).toEqual([]);
  for (let n = 0; n < 11; n++) picks = rememberProject(picks, String(n));
  picks = rememberProject(picks, "3");
  expect(readProjectPicks(JSON.stringify(picks)).map(pick => pick.id))
    .toEqual(["3", "10", "9", "8", "7", "6", "5", "4", "2", "1"]);
});

it("accepts zero through ten and restores the recommended five on invalid settings", () => {
  expect(["0", "1", "10", "11", "-1", "", "3.5", "bad"].map(readRecentCount)).toEqual([0, 1, 10, 5, 5, 5, 5, 5]);
});
