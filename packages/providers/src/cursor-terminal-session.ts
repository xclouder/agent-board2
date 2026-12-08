import { createInterface } from "node:readline";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import spawn from "cross-spawn";
import type { AgentControls, ChatAttachment, TimelineItem } from "@agentboard2/protocol";
import type { AgentSession, RunHooks } from "./index.js";
import { listCursorTerminalConversations } from "./acp-transcript-files.js";
import { sameWorkspace } from "./history.js";
import { launchEnvironment, record, stopProviderProcess, type Launch } from "./rpc.js";

function promptText(prompt: string, attachments: ChatAttachment[]): string {
  const parts = [prompt];
  for (const attachment of attachments) {
    if (attachment.kind === "image") throw new Error("旧 Cursor CLI 会话不支持通过此入口发送图片");
    if (attachment.kind === "reference") parts.push(`@${attachment.path}`);
    else parts.push(`附件 ${attachment.name}\n${attachment.text}`);
  }
  return parts.filter(Boolean).join("\n\n");
}

function timelineEvent(event: Record<string, unknown>): TimelineItem | undefined {
  const call = Object.entries(record(event.tool_call))[0];
  if (!call || typeof event.call_id !== "string" || (event.subtype !== "started" && event.subtype !== "completed")) return;
  const [name, payload] = call;
  const { args, result } = record(payload);
  const detail = record(args);
  const text = [detail.command, detail.path, detail.filePath].find((value): value is string => typeof value === "string");
  return {
    id: event.call_id, kind: "tool", toolType: /^shell/iu.test(name) ? "command" : undefined,
    title: name.replace(/ToolCall$/u, "").slice(0, 96),
    status: event.subtype === "started" ? "in_progress" : record(result).error ? "failed" : "completed",
    text: text?.slice(0, 2000),
  };
}

async function runCursor(launch: Launch, id: string, model: string | undefined, input: string, hooks: RunHooks, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const acp = launch.args.indexOf("acp");
  const prefix = acp < 0 ? [] : launch.args.slice(0, acp);
  if (prefix.some((arg) => arg.startsWith("-"))) throw new Error("Cursor CLI 的启动参数无法用于原会话接续");
  const args = [...prefix, "--print", `--resume=${id}`, "--workspace", launch.cwd, "--output-format=stream-json", "--stream-partial-output"];
  if (model) args.push(`--model=${model}`);
  if (!launch.approval || launch.approval === "manual" || launch.approval === "accept-edits") args.push("--mode=ask");
  if (launch.approval === "automatic") args.push("--auto-review");
  if (launch.approval === "full-access") args.push("--force");
  const child = spawn(launch.command, args, {
    cwd: launch.cwd, env: launchEnvironment(launch), windowsHide: true, stdio: "pipe",
  }) as ChildProcessWithoutNullStreams;
  const done = Promise.withResolvers<void>();
  let stopped = false;
  let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (child.exitCode === null && child.signalCode === null) stopProviderProcess(child, true);
    cleanupTimer = setTimeout(done.resolve, 2500);
  };
  let diagnostic = "";
  let text = "";
  let thinking = "";
  let result: string | undefined;
  let failure: string | undefined;
  let confirmed = false;
  let finishTimer: ReturnType<typeof setTimeout> | undefined;
  const deadline = setTimeout(() => {
    failure = "等待 Cursor CLI 回复超时";
    stop();
  }, 30 * 60_000);
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => { diagnostic = (diagnostic + chunk).slice(-4096); });
  child.stdin.on("error", () => { /* Closing the CLI may close stdin before it reads the prompt. */ });
  child.once("error", () => done.reject(new Error("无法启动 Cursor CLI")));
  child.once("close", () => done.resolve());
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  try {
    lines.on("line", (line) => {
      if (!line || line.length > 4 * 1024 * 1024 || failure || result !== undefined || signal.aborted) return;
      let event: Record<string, unknown>;
      try { event = record(JSON.parse(line)); } catch { return; }
      if (typeof event.session_id === "string" && event.session_id !== id) {
        failure = "Cursor CLI 返回了不同的会话标识";
        stop();
        return;
      }
      if (event.type === "system" && event.subtype === "init") {
        if (typeof event.cwd === "string" && !sameWorkspace(event.cwd, launch.cwd)) {
          failure = "Cursor CLI 返回了不同的工作区";
          stop();
        }
        confirmed = event.session_id === id;
        return;
      }
      if (!confirmed) return;
      if (event.type === "assistant" || event.type === "assistant_delta") {
        // Cursor also emits buffered assistant copies at tool boundaries and before the final result.
        const isDelta = event.type === "assistant_delta" || typeof event.delta === "string" ||
          (typeof event.timestamp_ms === "number" && typeof event.model_call_id !== "string");
        if (!isDelta) return;
        const content = record(event.message).content;
        const part = typeof event.delta === "string" ? event.delta : Array.isArray(content)
          ? content.map(record).filter(({ type }) => type === "text").map(({ text }) => typeof text === "string" ? text : "").join("")
          : "";
        if (part) {
          text += part;
          hooks.text(text);
        }
      } else if (event.type === "thinking" && typeof event.text === "string") {
        const completed = event.subtype === "completed";
        thinking = completed && event.text.startsWith(thinking) ? event.text : thinking + event.text;
        hooks.timeline?.({ id: "cursor-cli-thinking", kind: "thought", title: "思考",
          text: thinking.slice(-16000), status: completed ? "completed" : "in_progress" });
      } else if (event.type === "tool_call") {
        const item = timelineEvent(event);
        if (item) hooks.timeline?.(item);
      } else if (event.type === "result") {
        if (event.is_error === true || event.subtype === "error") failure = "Cursor CLI 未能完成当前回复";
        else if (event.session_id === id && typeof event.result === "string") {
          result = event.result;
          hooks.text(result);
        } else failure = "Cursor CLI 未确认原会话的回复";
        finishTimer = setTimeout(stop, 5000);
      }
    });
    child.stdin.end(input);
    await done.promise;
    if (result !== undefined) return result;
    if (signal.aborted) {
      hooks.interrupted?.();
      return text;
    }
    if (failure) throw new Error(failure);
    if (/trust|untrusted/i.test(diagnostic)) throw new Error("请先在 Cursor CLI 中完成工作区信任");
    if (/log.?in|not signed in|unauthenticated|api key/i.test(diagnostic)) throw new Error("请先登录 Cursor CLI");
    throw new Error("Cursor CLI 未返回已完成的回复");
  } finally {
    lines.close();
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    clearTimeout(finishTimer);
    clearTimeout(deadline);
    clearTimeout(cleanupTimer);
    signal.removeEventListener("abort", stop);
    if (!stopped && child.exitCode === null && child.signalCode === null) stopProviderProcess(child, true);
  }
}

export function cursorTerminalSession(launch: Launch, id: string, lifetime: AbortSignal, initialModel?: string): AgentSession {
  let closed = lifetime.aborted;
  let running: AbortController | undefined;
  let model = initialModel;
  const controls = (): AgentControls => ({
    commands: [], image: false, resume: true, manualApproval: "read-only",
    options: [{ id: "model", category: "model", label: "模型", current: model ?? "auto",
      choices: [{ id: "auto", label: "自动" }, ...(model && model !== "auto" ? [{ id: model, label: model }] : [])] }],
  });
  const close = () => {
    closed = true;
    running?.abort();
    lifetime.removeEventListener("abort", close);
  };
  if (!closed) lifetime.addEventListener("abort", close, { once: true });
  return {
    id,
    get closed() { return closed; },
    controls,
    async setOption(option, value) {
      if (option !== "model") throw new Error("旧 Cursor CLI 会话只支持调整模型");
      if (!value.trim() || /^[\s-]|[\x00-\x1f]/u.test(value)) throw new Error("Cursor 模型名称无效");
      model = value;
      return controls();
    },
    close,
    cancel() { running?.abort(); },
    async run(prompt, hooks, attachments = []) {
      if (closed || running) throw new Error("Cursor CLI 会话当前无法发送消息");
      const input = promptText(prompt, attachments);
      running = new AbortController();
      const signal = AbortSignal.any([running.signal, lifetime]);
      try {
        if (!(await listCursorTerminalConversations(launch, signal, [id])).length) {
          throw new Error("Cursor CLI 的原会话已不可用");
        }
        return await runCursor(launch, id, model, input, hooks, signal);
      } catch (error) {
        if (!signal.aborted) throw error;
        hooks.interrupted?.();
        return "";
      } finally { running = undefined; }
    },
  };
}
