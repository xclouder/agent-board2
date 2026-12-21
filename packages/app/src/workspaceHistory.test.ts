import { expect, test } from "vitest";
import { WorkspaceHistory } from "./workspaceHistory";

const scope = { machine: "local", project: "p" };
const first = { scope, tab: { task: "first" } };
const second = { scope, tab: { task: "second" } };
const available = () => true;

test("back follows visits across tabs and projects without bouncing between the last two", () => {
  const history = new WorkspaceHistory();
  history.visit({});
  history.visit({ filter: "draft" });
  history.visit({ scope });
  history.visit(first);
  history.visit(second);
  history.visit({ scope: { ...scope, project: "other" } });
  history.visit(first);
  expect(history.back(visit => visit.scope?.project !== "other")).toEqual(second);
  history.visit(second);
  expect(history.back(available)).toEqual(first);
  expect(history.back(available)).toEqual({ filter: "draft" });
  expect(history.back(available)).toBeUndefined();
});

test("closing a tab skips obsolete visits and keeps other projects intact", () => {
  const history = new WorkspaceHistory();
  const remote = { ...first, scope: { ...scope, machine: "remote" } };
  history.visit(remote);
  history.visit(first);
  history.visit({ scope, tab: { workspaceTab: "browser" } });
  history.visit(second);
  history.pruneTabs(scope.machine, scope.project, tab => "task" in tab && tab.task === "second");
  expect(history.back(available)).toEqual(remote);
  expect(history.back(available)).toBeUndefined();
});
