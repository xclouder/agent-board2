import { chatToolLineFields, type TimelineItem } from "@agentboard2/protocol";
import { isDesktopToolWork, type MobileChatMessage } from "./mobileChatTurns";

const labels = {
  read: { live: (count: number) => `正在读取 ${count} 个文件`, done: (count: number) => `已读取 ${count} 个文件`, icon: "eye", verb: "读取了", current: "正在读取", attempted: "尝试读取" },
  search: { live: (count: number) => `正在进行 ${count} 次搜索`, done: (count: number) => `已搜索 ${count} 次`, icon: "search", verb: "搜索了", current: "正在搜索", attempted: "尝试搜索" },
  listFiles: { live: (count: number) => `正在列出 ${count} 个目录`, done: (count: number) => `已列出 ${count} 个目录`, icon: "folder", verb: "列出了", current: "正在列出", attempted: "尝试列出" },
  fileChange: { live: (count: number) => `正在编辑 ${count} 个文件`, done: (count: number) => `已编辑 ${count} 个文件`, icon: "pencil", verb: "编辑了", current: "正在编辑", attempted: "尝试编辑" },
  command: { live: (count: number) => `正在运行 ${count} 条命令`, done: (count: number) => `已运行 ${count} 条命令`, icon: "command", verb: "运行了", current: "正在运行" },
  webSearch: { live: (count: number) => `正在进行 ${count} 次网页搜索`, done: (count: number) => `已搜索网页 ${count} 次`, icon: "globe", verb: "搜索了网页", current: "正在搜索网页", attempted: "尝试搜索网页" },
  plan: { live: (count: number) => count === 1 ? "更新计划" : `正在进行 ${count} 次计划更新`,
    done: (count: number) => count === 1 ? "更新了计划" : `已更新计划 ${count} 次`, icon: "checklist", verb: "更新了", current: "更新计划" },
  integration: { live: (count: number) => `正在使用 ${count} 个集成`, done: (count: number) => `已使用 ${count} 个集成`, icon: "connection", verb: "使用了", current: "正在使用" },
  tool: { live: (count: number) => `正在使用 ${count} 个工具`, done: (count: number) => `已使用 ${count} 个工具`, icon: "tool", verb: "使用了", current: "正在使用" },
} as const;

function toolKind(row: TimelineItem): keyof typeof labels {
  if (row.kind === "plan" && row.plan) return "plan";
  if (row.kind === "file" || row.fileChanges) return "fileChange";
  return row.toolActivity?.kind ?? (row.toolType === "command" ? "command" : "tool");
}

export function toolOutcome(row: TimelineItem): "running" | "failed" | "interrupted" | "success" | "unknown" {
  if (/interrupt|cancel|abort|stopp/iu.test(row.status ?? "")) return "interrupted";
  if (/failed|error|reject|denied|declined/iu.test(row.status ?? "") || row.exitCode !== undefined && row.exitCode !== 0) return "failed";
  if (/^(?:running|inprogress|started|pending|in_progress)$/iu.test(row.status ?? "")) return "running";
  return /^(?:completed|success|succeeded)$/iu.test(row.status ?? "") ? "success" : "unknown";
}

export function desktopToolLine(row: TimelineItem, running: boolean) {
  const kind = toolKind(row);
  const activity = labels[kind];
  const { icon, verb, current } = activity;
  const { target, command } = chatToolLineFields(row, true);
  const outcome = toolOutcome(row);
  let label: string = verb;
  if (running) label = current;
  else if (outcome === "interrupted") label = "已中断";
  else if (outcome === "failed") label = "attempted" in activity ? activity.attempted : row.toolActivity ? verb : "执行失败";
  const commandRow = kind === "command";
  const title = commandRow ? commandPreview(target) : target;
  const shortened = commandRow && title !== target;
  return { icon, label, title, tooltip: target, commandRow,
    command: command ?? (shortened ? target : undefined), commandDetail: shortened && row.plainCommand ? target : undefined };
}

function commandPreview(command: string) {
  const limit = 80;
  const text = command.replace(/\s+/gu, " ").trim();
  return text.length <= limit ? text : `${text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "")}…`;
}

export function describeDesktopToolRun(work: readonly MobileChatMessage[], live: boolean) {
  const tools = work.flatMap(({ timeline }) => timeline && isDesktopToolWork(timeline) ? [timeline] : []);
  const counts = new Map<keyof typeof labels, number>();
  let failed = 0;
  let interrupted = 0;
  let succeeded = tools.length > 0;
  for (const row of tools) {
    const kind = toolKind(row);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    const state = row.kind === "plan" && row.plan && !row.status ? "success" : toolOutcome(row);
    if (state === "failed") failed++;
    if (state === "interrupted") interrupted++;
    if (state !== "success") succeeded = false;
  }
  const clauses = [...counts].map(([kind, count]) => labels[kind][live ? "live" : "done"](count));
  const last = tools.at(-1);
  const title = !live && tools.length === 1 && last?.toolType === "command" ? commandPreview(last.title) : clauses.length === 2
    ? clauses.join(" 和 ") : clauses.join("、");
  const only = counts.keys().next().value;
  const activity = last?.toolActivity;
  const files = last?.fileChanges?.files;
  const preview = last?.kind === "plan" && last.plan ? last.plan.source === "todowrite" ? "TodoWrite" : "update_plan"
    : last?.kind === "file" && files?.length ? toolOutcome(last) === "success"
    ? `Diff ${files.length === 1 ? files[0].path : `${files.length} files`}` : `apply_patch ${files[0].path}`
    : activity?.kind === "search" && activity.query ? `search ${activity.query}`
    : activity?.kind === "read" && activity.path ? `read ${activity.path}`
    : activity?.kind === "listFiles" && activity.path ? `list ${activity.path}` : last && desktopToolLine(last, true).title;
  const latest = live ? preview : undefined;
  return { title, icon: counts.size === 1 && only ? labels[only].icon : "tool" as const,
    latest, failed, interrupted, succeeded };
}
