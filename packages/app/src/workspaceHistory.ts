export type WorkspaceScope = { machine: string; project?: string };
export type TabTarget = { task: string } | { workspaceTab: string };
type Visit = { scope?: WorkspaceScope; panelKey?: string; filter?: string; tab?: TabTarget };

function samePlace(a: Visit, b: Visit) {
  if (a.scope?.machine !== b.scope?.machine || a.scope?.project !== b.scope?.project || a.panelKey !== b.panelKey) return false;
  if (!a.tab || !b.tab) return a.tab === b.tab;
  return "task" in a.tab ? "task" in b.tab && a.tab.task === b.tab.task
    : "workspaceTab" in b.tab && a.tab.workspaceTab === b.tab.workspaceTab;
}

// A workspace remount (including account changes) starts a fresh history.
export class WorkspaceHistory {
  private visits: Visit[] = [];

  visit(place: Visit) {
    const current = this.visits.at(-1);
    // Opening the first tab replaces the empty project landing page.
    if (current && (samePlace(current, place) || (!current.tab && place.tab &&
      current.scope?.project === place.scope?.project && current.scope?.machine === place.scope?.machine))) {
      this.visits.pop();
    }
    this.visits.push(place);
    if (this.visits.length > 100) this.visits.shift();
  }

  pruneTabs(machine: string, project: string, open: (tab: TabTarget) => boolean) {
    this.visits = this.visits.filter(({ scope, tab }) =>
      scope?.machine !== machine || scope.project !== project || !tab || open(tab));
  }

  back(available: (place: Visit) => boolean) {
    const current = this.visits.pop();
    if (!current) return;
    while (this.visits.length) {
      const previous = this.visits.at(-1)!;
      if (!samePlace(previous, current) && available(previous)) return previous;
      this.visits.pop();
    }
    this.visits.push(current);
  }
}
