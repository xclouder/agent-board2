import type { TimelineItem } from "@agentboard2/protocol";
import { planSearchText, PlanUpdates, toolPlan } from "./chat-plan.js";
import { acpFileChanges } from "./file-edits.js";
import { record } from "./rpc.js";
import { boundedToolOutput } from "./tool-output.js";

type Reply = { id: string; text: string };
type Update = { reply: Reply } | { timeline: TimelineItem };

export function acpItemKey(update: Record<string, unknown>) {
  if ((update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") && typeof update.toolCallId === "string") {
    return `tool:${update.toolCallId}`;
  }
  if ((update.sessionUpdate === "agent_message_chunk" || update.sessionUpdate === "agent_thought_chunk") && typeof update.messageId === "string") {
    return `message:${update.messageId}`;
  }
}

function toolOutput(update: Record<string, unknown>) {
  const blocks = Array.isArray(update.content) ? update.content.map(record) : [];
  const lines = blocks.flatMap((block) => {
    const content = record(block.content);
    return block.type === "content" && content.type === "text" && typeof content.text === "string" ? [content.text] : [];
  });
  if (lines.length) return lines.join("\n");
  const output = update.rawOutput;
  if (typeof output === "string") return output;
  if (output === undefined || output === null) return;
  const streams = record(output);
  const combined = streams.combinedOutput ?? streams.combined_output ?? streams.text;
  if (typeof combined === "string") return combined;
  const text = [streams.stdout, streams.stderr].filter((value): value is string => typeof value === "string");
  return text.length ? text.join("\n") : JSON.stringify(output);
}

function plainAcpCommand(value: unknown): string | undefined {
  const first = typeof value === "string" ? value.trimStart()[0] : undefined;
  if (typeof value === "string" && (first === "{" || first === "[")) {
    try { value = JSON.parse(value); } catch { /* Shell commands may start with a bracket. */ }
  }
  if (typeof value === "string") return value.trim() ? value : undefined;
  const input = record(value);
  const [key, extra] = Object.keys(input);
  if (extra || (key !== "command" && key !== "cmd")) return;
  const command = input[key];
  return typeof command === "string" && command.trim() ? command : undefined;
}

function workTitle(update: Record<string, unknown>, previous: TimelineItem | undefined) {
  const raw = record(update.rawInput);
  const command = raw.command ?? raw.cmd ?? raw.CommandLine ?? raw.command_line ?? raw.commandLine;
  if (typeof command === "string" && command.trim()) return command.trim();
  if (Array.isArray(command) && command.length && command.every((part) => typeof part === "string")) {
    return command.map((part) => /\s/u.test(part) ? JSON.stringify(part) : part).join(" ");
  }
  return String(update.title ?? previous?.title ?? update.kind ?? "工具调用");
}

function toolItem(update: Record<string, unknown>, id: string, previous?: TimelineItem): TimelineItem {
  const meta = record(update._meta);
  const codebuddyTool = meta["codebuddy.ai/toolName"];
  const codebuddyResponse = record(meta["codebuddy.ai/rawResponse"]);
  const output = record(update.rawOutput);
  const input = record(update.rawInput);
  const command = update.kind === "execute" || previous?.toolType === "command" || codebuddyTool === "Bash" ||
    typeof (input.CommandLine ?? input.command_line ?? input.commandLine) === "string";
  const plain = command && (update.rawInput === undefined && previous?.plainCommand ? previous.title : plainAcpCommand(update.rawInput));
  const content = Array.isArray(update.content) ? update.content.map(record).map((block) =>
    block.type === "diff" && block.oldText === "-- /dev/null" && typeof block.newText === "string"
      ? { ...block, oldText: null, newText: block.newText.replace(/^\+\+ b\/[^\n]*\n?/u, "") } : block) : undefined;
  const fileChanges = acpFileChanges(content, previous?.fileChanges);
  const plan = toolPlan(codebuddyTool ?? update.title ?? previous?.title, update.rawInput) ?? previous?.plan;
  const exitCode = output.exitCode ?? output.exit_code ?? codebuddyResponse.exitCode ?? update.exitCode;
  const planError = plan && (update.isError === true || output.isError === true || codebuddyResponse.isError === true);
  const status = planError || command && typeof codebuddyResponse.exitCode === "number" && codebuddyResponse.exitCode !== 0
    ? "failed" : typeof update.status === "string" ? update.status : previous?.status ?? "running";
  const argsOnly = typeof codebuddyTool === "string" && update.status === undefined && update.rawOutput === undefined;
  const activity = update.kind === "read" || update.kind === "search" || update.kind === "listFiles" ? update.kind : undefined;
  const location = Array.isArray(update.locations) ? record(update.locations[0]).path : undefined;
  const previousActivity = previous?.toolActivity?.kind === activity ? previous?.toolActivity : undefined;
  const kind = plan ? "plan" : fileChanges ? "file" : "tool";
  const text = argsOnly ? undefined : toolOutput({ ...update, content });
  const displayed = kind === "tool" && text !== undefined ? boundedToolOutput(text) : {
    text: text?.slice(-50_000) ?? (plan ? planSearchText(plan) : previous?.text),
    toolOutputBytes: kind === "tool" ? previous?.toolOutputBytes : undefined,
  };
  return {
    ...previous,
    id, kind, title: plain || workTitle(update, previous),
    ...(command && { toolType: "command" }),
    ...(plain ? { plainCommand: true } : previous?.plainCommand ? { plainCommand: undefined } : {}),
    ...(activity && { toolActivity: { kind: activity,
      path: typeof location === "string" ? location.slice(0, 4096) : previousActivity?.path,
      query: typeof input.query === "string" ? input.query.slice(0, 4096) : previousActivity?.query } }),
    status: status === "in_progress" ? "inProgress" : status,
    ...displayed,
    ...(typeof exitCode === "number" && Number.isSafeInteger(exitCode) && { exitCode }),
    ...(fileChanges && { fileChanges }),
    ...(plan && { plan }),
  };
}

/** Keep sparse tool updates and numbered text streams consistent between live chat and replay. */
export class AcpTurnUpdates {
  private readonly replies = new Map<string, Reply>();
  private readonly timeline = new Map<string, TimelineItem>();
  private readonly plans = new PlanUpdates();
  private unnamed = 0;
  private activeText?: string;

  parts() { return [...this.replies.values()].map(({ text }) => text); }

  observe(update: Record<string, unknown>): Update | undefined {
    const kind = update.sessionUpdate;
    if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
      const content = record(update.content);
      if (content.type !== "text" || typeof content.text !== "string" || !content.text) return;
      const named = typeof update.messageId === "string" && update.messageId;
      if (!named && this.activeText !== kind) this.unnamed++;
      this.activeText = named ? undefined : kind;
      const key = named ? `named:${update.messageId}` : `stream:${this.unnamed}`;
      const id = kind === "agent_message_chunk" ? `reply:${key}` : `thought:${key}`;
      if (kind === "agent_message_chunk") {
        const reply = { id, text: (this.replies.get(id)?.text ?? "") + content.text };
        this.replies.set(id, reply);
        return { reply };
      }
      return this.set({ id, kind: "thought", title: "思考",
        text: ((this.timeline.get(id)?.text ?? "") + content.text).slice(-50_000) });
    }
    if (kind === "tool_call" || kind === "tool_call_update") {
      this.activeText = undefined;
      if (typeof update.toolCallId !== "string" || !update.toolCallId) return;
      const id = `tool:${update.toolCallId}`;
      return this.set(toolItem(update, id, this.timeline.get(id)));
    }
    if (kind === "plan" && Array.isArray(update.entries)) {
      this.activeText = undefined;
      const plan = this.plans.observe(update.entries, update.explanation, "acp");
      if (plan) return { timeline: plan };
    }
    if (kind === "user_message_chunk") this.activeText = undefined;
  }

  private set(timeline: TimelineItem): Update {
    this.timeline.set(timeline.id, timeline);
    return { timeline };
  }
}
