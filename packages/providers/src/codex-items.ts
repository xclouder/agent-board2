import type { TimelineItem } from "@agentboard2/protocol";
import { providerPlan, planSearchText } from "./chat-plan.js";
import { codexFileChanges } from "./file-edits.js";
import { record } from "./rpc.js";
import { boundedToolOutput } from "./tool-output.js";

const maxTimelineText = 50_000;
const timelineTruncated = "… 输出开头已省略\n";
export function recentTimelineText(text: string) {
  return text.length <= maxTimelineText ? text : timelineTruncated + text.slice(timelineTruncated.length - maxTimelineText);
}

function commandActivity(actions: unknown): TimelineItem["toolActivity"] {
  if (!Array.isArray(actions)) return;
  let activity: TimelineItem["toolActivity"];
  for (const raw of actions) {
    const action = record(raw);
    const { type } = action;
    if (type !== "read" && type !== "search" && type !== "listFiles") continue;
    if (activity && activity.kind !== type) return;
    const path = typeof action.path === "string" ? action.path.slice(0, 4096) : undefined;
    const query = typeof action.query === "string" ? action.query.slice(0, 4096) : undefined;
    activity = activity ? { kind: type, path: activity.path === path ? path : undefined,
      query: activity.query === query ? query : undefined } : { kind: type, path, query };
  }
  return activity;
}

export function codexCompactionItem(complete: boolean): TimelineItem {
  return { id: "codex:compaction", kind: "compaction", title: "上下文已压缩", status: complete ? "completed" : "running" };
}

export function codexTimelineItem(item: Record<string, unknown>, complete: boolean, previous?: TimelineItem): TimelineItem | undefined {
  if (item.type === "contextCompaction") return complete ? codexCompactionItem(true) : undefined;
  if (item.type === "agentMessage" || item.type === "userMessage" || typeof item.id !== "string") return;
  const kind = item.type === "reasoning" ? "thought" : item.type === "plan" ? "plan"
    : item.type === "collabAgentToolCall" || item.type === "subAgentActivity" ? "worker" : item.type === "fileChange" ? "file" : "tool";
  const summary = Array.isArray(item.summary) ? item.summary.filter((part) => typeof part === "string").join("\n") : undefined;
  const failure = record(item.error).message;
  const result = record(item.result).content;
  const toolContent = Array.isArray(result) ? result.map(record).flatMap(({ text }) => typeof text === "string" ? [text] : []).join("\n") : undefined;
  const command = item.type === "commandExecution";
  const aggregate = item.aggregatedOutput ?? item.aggregated_output;
  const otherOutput = item.text ?? summary ?? item.prompt ?? toolContent;
  const output = command ? aggregate || otherOutput || (!previous?.text ? failure : undefined) : failure ?? aggregate ?? otherOutput;
  const fileChanges = item.type === "fileChange" ? codexFileChanges(item.changes) : undefined;
  const planEntries = item.plan ?? item.entries;
  const plan = kind === "plan" && Array.isArray(planEntries) ? providerPlan(planEntries, item.explanation, "update_plan") : undefined;
  const outputText = String(output || "");
  const previousBytes = previous?.toolOutputBytes ?? Buffer.byteLength(previous?.text ?? "");
  const preferPrevious = previous?.text && (!complete || (command && previousBytes > Buffer.byteLength(outputText)));
  const toolResult = kind === "tool" && (outputText && !preferPrevious
    ? boundedToolOutput(outputText)
    : { text: previous?.text ?? "", toolOutputBytes: previous?.toolOutputBytes });
  const toolActivity = item.type === "commandExecution" ? commandActivity(item.commandActions)
    : item.type === "webSearch" ? { kind: "webSearch" as const, query: typeof item.query === "string" ? item.query.slice(0, 4096) : undefined }
      : item.type === "mcpToolCall" ? { kind: "integration" as const } : undefined;
  return {
    ...previous, id: item.id, kind,
    title: String(item.command ?? item.tool ?? previous?.title ??
      (kind === "file" ? "文件更改" : kind === "plan" ? "计划" : kind === "thought" ? "思考" : item.query ?? item.type) ?? "工具"),
    ...(command && { toolType: "command" }),
    ...(toolActivity && { toolActivity }),
    ...(Array.isArray(item.commandActions) && !toolActivity && { toolActivity: undefined }),
    status: typeof failure === "string" ? "failed" : String(item.status ?? (complete ? "completed" : "running")),
    ...(toolResult || { text: recentTimelineText(String((!complete && previous?.text) || output ||
      (plan && planSearchText(plan)) || previous?.text || "")), toolOutputBytes: undefined }),
    ...(typeof item.exitCode === "number" && { exitCode: item.exitCode }),
    ...(fileChanges && { fileChanges }),
    ...(plan && { plan }),
  };
}
