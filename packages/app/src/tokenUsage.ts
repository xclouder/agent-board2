import type { Task, TokenCounts } from "@agentboard2/protocol";
import type { Machine } from "./useFleet";

export function shortTokens(n: number) {
  const unit = n >= 1e9 ? 1e9 : n >= 1e6 ? 1e6 : n >= 1e3 ? 1e3 : 1;
  return Number((n / unit).toFixed(1)) + (unit === 1e9 ? "B" : unit === 1e6 ? "M" : unit === 1e3 ? "K" : "");
}

export function tokenDetail(t: TokenCounts) {
  return "输入 " + t.input.toLocaleString() + "  ·  输出 " + t.output.toLocaleString()
    + "  ·  缓存读取 " + (t.cached?.toLocaleString() ?? "未上报");
}

export function calendarDays(today: Date, length: number) {
  return Array.from({ length }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - length + i + 1);
    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
  });
}

function add(a: TokenCounts | undefined, b: TokenCounts): TokenCounts {
  if (!a) return b;
  return { input: a.input + b.input, output: a.output + b.output, total: a.total + b.total,
    cached: a.cached !== undefined && b.cached !== undefined ? a.cached + b.cached : undefined };
}

export interface UsageRow {
  machine: Machine;
  project: string;
  task: Task;
  name: string;
  counts?: TokenCounts;
}

export function usageSummary(machines: Machine[], period: number, providerId: string, query: string, today: Date) {
  const days = calendarDays(today, period === 30 ? 30 : 7);
  const start = period ? days[days.length - period] : undefined;
  const end = days[days.length - 1];
  const byDay = new Map<string, TokenCounts>();
  const providers = new Map<string, { name: string; total: number }>();
  const rows: UsageRow[] = [];
  let counts: TokenCounts | undefined;
  let reported = 0;
  const search = query.trim().toLowerCase();
  for (const machine of machines) {
    const snapshot = machine.snapshot;
    if (!snapshot) continue;
    const names = new Map(snapshot.providers.map(p => [p.id, p.name]));
    const projects = new Map(snapshot.projects.map(p => [p.id, p.name]));
    // Started board tasks are also in chats. Synthetic team cards already include the member tasks.
    const tasks = new Map([...snapshot.tasks, ...(snapshot.chats ?? [])].map(t => [t.id, t]));
    for (const task of tasks.values()) {
      if (task.teamMain || task.stage === "todo" || task.providerId === "blank-terminal") continue;
      const project = projects.get(task.projectId) ?? "未关联项目";
      if (search && ![task.title, project, machine.name].some(text => text.toLowerCase().includes(search))) continue;
      const buckets = task.tokenBuckets ?? (task.tokens ? [{ ...task.tokens, providerId: task.providerId ?? "", day: undefined }] : []);
      const agents = new Set<string>();
      let row: TokenCounts | undefined;
      for (const b of buckets) {
        const matches = !providerId || providerId === b.providerId;
        if (matches && b.day && b.day >= days[0]) byDay.set(b.day, add(byDay.get(b.day), b));
        if (start && (!b.day || b.day < start || b.day > end)) continue;
        const name = names.get(b.providerId) ?? b.providerId;
        const total = (providers.get(b.providerId)?.total ?? 0) + b.total;
        providers.set(b.providerId, { name, total });
        if (!matches) continue;
        agents.add(name);
        row = add(row, b);
      }
      if (!row && (period || buckets.length || providerId && task.providerId !== providerId)) continue;
      if (row) {
        counts = add(counts, row);
        reported++;
      }
      rows.push({ machine, project, task, name: [...agents].join(" / ") || names.get(task.providerId ?? "") || task.providerId || "Agent", counts: row });
    }
  }
  rows.sort((a, b) => (b.counts?.total ?? -1) - (a.counts?.total ?? -1) || b.task.updatedAt.localeCompare(a.task.updatedAt));
  return { rows, counts, reported, providers: [...providers].sort((a, b) => b[1].total - a[1].total),
    trend: days.map(day => ({ day, counts: byDay.get(day) })) };
}
