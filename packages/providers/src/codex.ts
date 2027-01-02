import { teamBridge } from "./team-mcp.js";
import { localSkillTool } from "@agentboard2/protocol";
import { codexPlan } from "./plan-usage.js";
import { registerSkills, skillInput } from "./role-skills.js";
import { mcpOverrides, verifyMcp } from "./role-mcp.js";
import { open, realpath } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { JsonRpcProcess, launchEnvironment, record, type Launch } from "./rpc.js";
import { expandedAgentForm, agentSurface, effortChoice, surfaceKey } from "@agentboard2/protocol";
import { historyTimestamp, initializeCodex, sameWorkspace, type NativeMessage, type NativeSearchLine } from "./history.js";
import { codexFileChanges } from "./file-edits.js";
import { CodexWorkers } from "./codex-workers.js";
import { codexConversationPreview, codexSearchLines, importCodexHistory } from "./codex-history.js";
import { codexCompactionItem, codexTimelineItem, recentTimelineText } from "./codex-items.js";
import { ToolOutputBuffer } from "./tool-output.js";
import { PlanUpdates } from "./chat-plan.js";
import type { AgentSession, RunHooks } from "./index.js";
import { isRunningChatPlanDocument, type AgentControls, type AgentOption, type ChatAttachment, type NativeConversation, type TimelineItem } from "@agentboard2/protocol";

const compactCommand = { name: "compact", description: "压缩对话上下文" };

const streamedItems = {
  "item/commandExecution/outputDelta": { kind: "tool", title: "命令", toolType: "command" },
  "item/fileChange/outputDelta": { kind: "file", title: "文件更改" },
  "item/plan/delta": { kind: "plan", title: "计划" },
  "item/reasoning/summaryTextDelta": { kind: "thought", title: "思考" },
} as const satisfies Record<string, Pick<TimelineItem, "kind" | "title" | "toolType">>;

const approvalOptions = [
  { id: "accept", label: "允许一次" },
  { id: "acceptForSession", label: "在此会话中允许" },
  { id: "decline", label: "拒绝" },
  { id: "cancel", label: "停止", interruptsTurn: true },
];

function approvalDetail(content: string | undefined) {
  if (!content || content.length <= 16_000) return content;
  return `${content.slice(0, 15_980)}\n… 内容已截断`;
}

function fileApprovalDetail(changes: unknown) {
  if (!Array.isArray(changes)) return undefined;
  const files = changes.slice(0, 100).map(record).flatMap(({ path, kind, diff }) => {
    if (typeof path !== "string" || !path) return [];
    const { type, move_path } = record(kind);
    const label = `${typeof type === "string" ? `${type} ` : ""}${path}${typeof move_path === "string" ? ` → ${move_path}` : ""}`;
    return [{ path, label, diff: typeof diff === "string" ? diff.slice(0, 16_000) : "" }];
  });
  if (!files.length) return undefined;
  const summary = files.map(({ label }) => label).join("\n");
  const patches = files.flatMap(({ path, diff }) => diff ? [`${path}\n${diff}`] : []);
  const omitted = changes.length > 100 ? `共 ${changes.length} 项文件更改，以下列出前 100 项。` : undefined;
  return [omitted, summary, ...patches].filter(Boolean).join("\n\n");
}

async function respondToCodexPrompt(method: string, params: Record<string, unknown>,
  hooks: Pick<RunHooks, "permission" | "questions" | "question">, itemDetail?: string) {
  if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
    const action = method === "item/commandExecution/requestApproval" ? "command" : "files";
    const reason = typeof params.reason === "string" ? params.reason : undefined;
    const cwd = typeof params.cwd === "string" ? params.cwd : typeof params.grantRoot === "string" ? params.grantRoot : undefined;
    const command = typeof params.command === "string" ? params.command : Array.isArray(params.command) && params.command.every((part) => typeof part === "string")
      ? params.command.join(" ") : undefined;
    const detail = approvalDetail(command ?? fileApprovalDetail(params.changes) ?? itemDetail);
    const advertised = params.availableDecisions;
    const options = Array.isArray(advertised) ? approvalOptions.filter(({ id }) => advertised.includes(id)) : approvalOptions;
    if (!options.length) throw new Error("Codex 未提供支持的审批选项");
    const decision = await hooks.permission((command ?? reason ?? "Codex permission").slice(0, 16_000), options,
      { action, detail, reason: reason?.slice(0, 4000), cwd: cwd?.slice(0, 2000) });
    return { decision };
  }
  if (method === "mcpServer/elicitation/request" && params.serverName === "agentboard2_ui" && params.mode === "form" && hooks.questions) {
    const schema = record(params.requestedSchema);
    const properties = record(schema.properties);
    const required = schema.required;
    if (schema.type !== "object" || !Array.isArray(required) || required.length !== Object.keys(properties).length) {
      return { action: "decline", content: null, _meta: null };
    }
    // Codex sorts properties alphabetically. The bridge keeps display order in required.
    const fields = required.map(id => {
      const field = record(properties[id]);
      return { id, label: field.type === "string" ? field.title : undefined, options: field.enum };
    });
    const parsed = expandedAgentForm.safeParse({ title: params.message, fields });
    if (new Set(required).size !== required.length) return { action: "decline", content: null, _meta: null };
    if (!parsed.success) return { action: "decline", content: null, _meta: null };
    const answers = await hooks.questions(parsed.data.fields.map(({ id, label, options }) => ({
      id, title: label, formTitle: parsed.data.title, allowText: !options,
      checkbox: record(properties[id]).description === "agentboard2:checkbox" && options?.join(",") === "是,否",
      options: (options ?? []).map(value => ({ id: value, label: value })),
    })));
    const content = Object.fromEntries(parsed.data.fields.map(({ id }) => [id, answers[id]]));
    return { action: "accept", content, _meta: null };
  }
  if (method === "item/tool/requestUserInput" && Array.isArray(params.questions) && (hooks.questions || hooks.question)) {
    const mapped = params.questions.map(record).map((question) => {
      const options = Array.isArray(question.options) ? question.options.map(record).flatMap((option) =>
        typeof option.label === "string" && option.label.trim() && option.label.length <= 16_384 ? [{ id: option.label, label: option.label,
          description: typeof option.description === "string" ? option.description : undefined }] : []) : [];
      return { id: String(question.id), title: String(question.question ?? question.header ?? "Codex 提问"),
        options, allowText: options.length === 0 || question.isOther === true };
    });
    let chosen: Record<string, string>;
    if (hooks.questions) chosen = await hooks.questions(mapped);
    else {
      chosen = Object.create(null) as Record<string, string>;
      for (const question of mapped) chosen[question.id] = await hooks.question!(question.title, question.options, question.allowText);
    }
    return { answers: Object.fromEntries(mapped.map(({ id }) => [id, { answers: [chosen[id]] }])) };
  }
  throw new Error(`Unsupported Codex request: ${method}`);
}

function codexInput(attachment: ChatAttachment) {
  if (attachment.kind === "image") return { type: "image", url: `data:${attachment.mimeType};base64,${attachment.data}` };
  const text = attachment.kind === "reference" ? `@${attachment.path}` : `Attachment: ${attachment.name}\n${attachment.text}`;
  return { type: "text", text, text_elements: [] };
}

export async function readCodexHistory(launch: Launch, threadId: string, signal?: AbortSignal, preview = false): Promise<NativeMessage[]> {
  const rpc = new JsonRpcProcess(launch, false, signal);
  try {
    await initializeCodex(rpc);
    const thread = record(record(await rpc.request("thread/read", { threadId, includeTurns: false }, preview ? 5000 : 10_000)).thread);
    if (thread.id !== threadId) throw new Error("Provider 未返回所选会话");
    return await importCodexHistory(rpc, thread, preview);
  } finally { await rpc.close(); }
}

export async function readCodexSearchLines(launch: Launch, ids: readonly string[], signal: AbortSignal,
  cached: (row: NativeConversation) => NativeSearchLine[] | undefined,
  visit: (row: NativeConversation, lines: NativeSearchLine[], partial: boolean) => void): Promise<boolean> {
  const rpc = new JsonRpcProcess(launch, false, signal);
  let partial = false;
  try {
    await initializeCodex(rpc);
    // The daemon already checked each ID's catalogue receipt. Read each thread directly and verify its current cwd.
    const workspaces = new Map<string, boolean>();
    for (let start = 0; start < ids.length; start += 4) {
      signal.throwIfAborted();
      await Promise.all(ids.slice(start, start + 4).map(async (threadId) => {
        try {
          const thread = record(record(await rpc.request("thread/read", { threadId, includeTurns: false }, 10_000)).thread);
          if (thread.id !== threadId || typeof thread.cwd !== "string") return;
          let inWorkspace = workspaces.get(thread.cwd);
          if (inWorkspace === undefined) {
            inWorkspace = sameWorkspace(thread.cwd, launch.cwd);
            workspaces.set(thread.cwd, inWorkspace);
          }
          if (!inWorkspace) return;
          const row = { id: threadId, title: threadId, updatedAt: historyTimestamp(thread.updatedAt) };
          const memory = cached(row);
          if (memory) { visit(row, memory, false); return; }
          const result = await codexSearchLines(rpc, thread);
          partial ||= result.partial;
          if (!signal.aborted) visit(row, result.lines, result.partial);
        } catch { partial = true; }
      }));
    }
    return partial;
  } finally { await rpc.close(); }
}

export async function readCodexConversationPreview(launch: Launch, id: string, signal: AbortSignal, fullPrompt = false) {
  const rpc = new JsonRpcProcess(launch, false, signal);
  try {
    await initializeCodex(rpc);
    const thread = record(record(await rpc.request("thread/read", { threadId: id, includeTurns: false }, 5000)).thread);
    if (thread.id !== id || typeof thread.cwd !== "string" || !sameWorkspace(thread.cwd, launch.cwd)) return { recent: [] };
    const title = [thread.name, thread.title, thread.preview].find((value): value is string => typeof value === "string" && !!value.trim());
    return await codexConversationPreview(rpc, thread, title ?? "", fullPrompt);
  } finally { await rpc.close(); }
}

export async function findCodexConversationLog(launch: Launch, id: string, signal: AbortSignal) {
  const rpc = new JsonRpcProcess(launch, false, signal);
  try {
    await initializeCodex(rpc);
    return await verifiedLog(rpc, launch, id);
  } finally { await rpc.close(); }
}

async function verifiedLog(rpc: JsonRpcProcess, launch: Launch, id: string) {
  const thread = record(record(await rpc.request("thread/read", { threadId: id, includeTurns: false }, 5000)).thread);
  if (thread.id !== id || typeof thread.cwd !== "string" || !sameWorkspace(thread.cwd, launch.cwd) ||
      typeof thread.path !== "string" || !isAbsolute(thread.path)) return [];
  const home = resolve(launch.cwd, launchEnvironment(launch).CODEX_HOME || join(homedir(), ".codex"));
  const profile = await realpath(home).catch(() => undefined);
  const file = await realpath(thread.path).catch(() => undefined);
  if (!profile || !file || !basename(file).toLowerCase().endsWith(`-${id.toLowerCase()}.jsonl`) ||
      !basename(file).startsWith("rollout-")) return [];
  for (const folder of ["sessions", "archived_sessions"]) {
    const root = join(profile, folder);
    if (await realpath(root).catch(() => undefined) !== root) continue;
    const local = relative(root, file);
    if (!local || isAbsolute(local) || local === ".." || local.startsWith(".." + sep)) continue;
    const handle = await open(file, "r");
    try {
      const info = await handle.stat({ bigint: true });
      if (!info.isFile()) return [];
      const buffer = Buffer.alloc(256 * 1024);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const newline = buffer.subarray(0, bytesRead).indexOf(10);
      if (newline < 0) return [];
      const header = record(JSON.parse(buffer.toString("utf8", 0, newline).replace(/^\uFEFF/u, "")));
      const payload = record(header.payload);
      if (header.type === "session_meta" && payload.id === id && typeof payload.cwd === "string" &&
          sameWorkspace(payload.cwd, launch.cwd)) return [{ path: file, dev: info.dev, ino: info.ino, birthtimeNs: info.birthtimeNs }];
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    } finally { await handle.close(); }
  }
  return [];
}

export async function readCodexTokenHistory(launch: Launch, threads: Array<{ id: string; cwd: string }>, signal: AbortSignal) {
  const rpc = new JsonRpcProcess(launch, false, signal);
  const results = new Map<string, import("@agentboard2/protocol").TokenCounts>();
  try {
    await initializeCodex(rpc);
    for (const { id, cwd } of threads) {
      if (signal.aborted) break;
      try {
        const [file] = await verifiedLog(rpc, { ...launch, cwd }, id);
        if (!file) continue;
        const handle = await open(file.path, "r");
        try {
          const stat = await handle.stat({ bigint: true });
          if (stat.dev !== file.dev || stat.ino !== file.ino || stat.birthtimeNs !== file.birthtimeNs) continue;
          // Only the latest cumulative report is needed. Never return transcript contents.
          const buffer = Buffer.alloc(Math.min(Number(stat.size), 512 * 1024));
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, Number(stat.size) - buffer.length);
          for (const line of buffer.toString("utf8", 0, bytesRead).split("\n").reverse()) {
            if (!line.includes('"token_count"') || !line.includes('"total_token_usage"')) continue;
            let event;
            try { event = record(JSON.parse(line)); } catch { continue; }
            const payload = record(event.payload);
            if (event.type !== "event_msg" || payload.type !== "token_count") continue;
            const { input_tokens: input, output_tokens: output, cached_input_tokens: cached, total_tokens: total } =
              record(record(payload.info).total_token_usage);
            if (typeof input !== "number" || typeof output !== "number" || typeof total !== "number") continue;
            results.set(id, { input, output, total, cached: typeof cached === "number" ? cached : undefined });
            break;
          }
        } finally { await handle.close(); }
      } catch { /* Missing, moved or inaccessible rollouts remain unreported. */ }
    }
    return results;
  } finally { await rpc.close(); }
}

async function codexModelRows(rpc: JsonRpcProcess, timeout = 3500) {
  const result = record(await rpc.request("model/list", { limit: 100 }, timeout));
  return Array.isArray(result.data) ? result.data.map(record) : [];
}

function codexModelChoices(models: Record<string, unknown>[]): AgentOption["choices"] {
  return models.flatMap((row) => typeof row.model === "string"
    ? [{ id: row.model, label: String(row.displayName ?? row.model) }] : []);
}

function modelSettings(row: Record<string, unknown>) {
  const efforts = Array.isArray(row.supportedReasoningEfforts)
    ? row.supportedReasoningEfforts.map(record).flatMap(({ reasoningEffort }) =>
      typeof reasoningEffort === "string" ? [reasoningEffort] : []) : [];
  const fast = (Array.isArray(row.serviceTiers) && row.serviceTiers.some((tier) => record(tier).id === "priority")) ||
    (Array.isArray(row.additionalSpeedTiers) && row.additionalSpeedTiers.includes("fast"));
  return { efforts, fast, defaultEffort: typeof row.defaultReasoningEffort === "string" ? row.defaultReasoningEffort : undefined };
}

export async function listCodexModels(launch: Launch, signal: AbortSignal) {
  const rpc = new JsonRpcProcess(launch, false, signal);
  try {
    await initializeCodex(rpc);
    const models = await codexModelRows(rpc, 8000);
    const defaultModel = models.find((row) => row.isDefault === true)?.model;
    return {
      choices: codexModelChoices(models), defaultModel: typeof defaultModel === "string" ? defaultModel : undefined,
      settings: Object.fromEntries(models.filter((row) => typeof row.model === "string").map((row) => [row.model, modelSettings(row)])),
    };
  } finally { await rpc.close(); }
}

const diagramGuidance = "For every supported chart or diagram, use agentboard2_ui show_ui. " +
  "Use FlowChart for workflows, decisions, architecture diagrams, dependencies and data flow, including simple pipelines. " +
  "Represent each component once and connect branches to shared nodes. Give the diagram a descriptive title for chat history. " +
  "Avoid ASCII art, box-drawing characters and text code blocks for diagrams unless explicitly requested. " +
  "Use StateDiagram for states and transitions, and SequenceDiagram for interactions over time. " +
  "Use Mermaid only if the UI tool is unavailable or cannot represent the diagram. ";

const replyGuidance = {
  plain: "Reply in ordinary text or Markdown. Do not use any agentboard2_ui tools, including for questions.",
  auto: "Choose the clearest reply format. Use ordinary text or Markdown for straightforward answers. Use agentboard2_ui request_ui_input when the user needs to choose options or supply parameters. Use show_ui for comparisons, metrics, dashboards or progress when useful. " + diagramGuidance + "Use update_ui with the same surfaceId for changes during this turn.",
  interactive: "Prefer an interactive reply. Use agentboard2_ui show_ui to present results as a concise card, table, chart or progress display. " + diagramGuidance + "Use update_ui with the same surfaceId to refresh a card during this turn. Use request_ui_input for needed choices or parameters. Keep accompanying text brief. Do not ask unnecessary questions.",
};

export function withAgentForm(launch: Launch): Launch {
  const setting = launchEnvironment(launch).AGENTBOARD2_A2UI;
  if (setting === "0" || setting !== "1" && (launch.args.length !== 1 || launch.args[0] !== "app-server")) return launch;
  const script = typeof __filename === "string" && basename(__filename) === "daemon.cjs" ? join(__dirname, "ui-mcp.cjs")
    : resolve(import.meta.dirname, "../../cli/dist/ui-mcp.js");
  if (!existsSync(script)) return launch;
  const config = "mcp_servers.agentboard2_ui=" +
    `{command=${JSON.stringify(process.execPath)},args=[${JSON.stringify(script)}],env={ELECTRON_RUN_AS_NODE="1"},tool_timeout_sec=1800}`;
  return { ...launch, args: [...launch.args, "-c", config] };
}

export async function codexSession(launch: Launch, previousId?: string, signal?: AbortSignal): Promise<AgentSession> {
  const configured = launch.roleMcp?.mode === "only" ? launch : withAgentForm(launch);
  const hasAgentUI = configured !== launch;
  let replyMode: keyof typeof replyGuidance = "auto";
  const declineForm = (method: string, params: Record<string, unknown>) =>
    replyMode === "plain" && method === "mcpServer/elicitation/request" && params.serverName === "agentboard2_ui";
  const rpc = new JsonRpcProcess(configured, false, signal);
  let bridge: Awaited<ReturnType<typeof teamBridge>> | undefined;
  let call: RunHooks["teamTool"];
  try {
    await initializeCodex(rpc);
    const roleSkills = await registerSkills(launch, rpc);
    const approval = launch.approval === "own" ? {} : {
      approvalPolicy: launch.approval === "full-access" ? "never" : "on-request",
      ...(launch.approval === "automatic" && { approvalsReviewer: "auto_review" }),
      ...(launch.approval === "manual" && { approvalsReviewer: "user" }),
      sandbox: launch.approval === "full-access" ? "danger-full-access"
        : launch.approval === "manual" ? "read-only" : "workspace-write",
    };
    const overrides = await mcpOverrides(launch,rpc);
    if (launch.localSkills && launch.roleMcp?.mode !== "only") {
      bridge = await teamBridge([localSkillTool], () => call);
      const {name, command, args, env} = bridge.config;
      const servers = overrides.config?.mcp_servers ?? {};
      if (Object.hasOwn(servers,name)) throw Error("内置能力库 MCP 名称冲突");
      servers[name] = {command,args,env:Object.fromEntries(env.map(item=>[item.name,item.value]))};
      overrides.config = {mcp_servers:servers};
    }
    const response = record(await rpc.request(previousId ? "thread/resume" : "thread/start", {
      ...overrides,
      ...(!previousId && launch.teamTools?.length && { dynamicTools: launch.teamTools }),
      ...(previousId && { threadId: previousId, excludeTurns: true }),
      cwd: launch.cwd,
      ...approval,
    }));
    const thread = record(response.thread);
    const id = thread.id;
    if (typeof id !== "string" || !id) throw new Error("Codex thread ID was missing");
    await verifyMcp(launch,rpc,id);
    const workers = new CodexWorkers(id);
    const background = (method: string, params: Record<string, unknown>) => workers.observe(method, params);
    const backgroundRequest = async (method: string, params: Record<string, unknown>, requestId: string | number) => {
      const { threadId, turnId, itemId } = params;
      if (typeof threadId !== "string" || threadId === id) {
        throw new Error("此请求不属于已知的后台 Agent");
      }
      await workers.awaitOwnership(threadId, turnId, requestId);
      if (declineForm(method, params)) return { action: "decline", content: null, _meta: null };
      return respondToCodexPrompt(method, params, {
        permission: async (title, options, context) => {
          const timelineItemId = typeof itemId === "string" && itemId.length <= 256
            ? `worker-entry:${JSON.stringify([threadId, turnId, itemId])}` : undefined;
          const result = await workers.request(threadId, turnId, { kind: "permission", title, options, context, timelineItemId }, requestId);
          if (result.kind !== "option") throw new Error("后台 Agent 审批响应无效");
          return result.optionId;
        },
        questions: async (questions) => {
          if (!questions.length) throw new Error("后台 Agent 没有提供可回答的问题");
          const { title, options, allowText } = questions[0];
          const result = await workers.request(threadId, turnId, { kind: "question", title, options, allowText, questions }, requestId);
          if (result.kind !== "answers") throw new Error("后台 Agent 提问响应无效");
          return result.answers;
        },
      }, workers.approvalContext(threadId, turnId, itemId));
    };
    const closeWorkers = (error: Error) => { bridge?.close(); workers.close(error); };
    rpc.onNotify = background;
    rpc.onRequest = backgroundRequest;
    rpc.onClose = closeWorkers;
    const controls: AgentControls = {
      options: [], image: true, resume: true, steer: true, fork: true, rewind: thread.historyMode === "paginated", commands: [compactCommand],
    };
    let selectedMode = "default";
    let planAvailable = false;
    let checkedGoal = false;
    let checkedUsageAt = 0;
    let selectedSpeed: string | undefined;
    let selectedModel = typeof response.model === "string" ? response.model : undefined;
    let selectedEffort = typeof response.reasoningEffort === "string" ? response.reasoningEffort : undefined;
    let models: Record<string, unknown>[] = [];
    let loadedSkills = false;
    const skills = new Map<string, string>();
    let activeTurn: string | undefined;
    const retiredTurns = new Set<string>();
    let interrupted = false;
    function updateOptions() {
      const chosen = models.find((row) => row.model === selectedModel || row.id === selectedModel);
      const { efforts, fast } = modelSettings(chosen ?? {});
      controls.options = [{
        id: "model", label: "模型", current: selectedModel,
        choices: codexModelChoices(models),
      }, {
        id: "effort", label: "推理强度", current: selectedEffort,
        choices: efforts.map((id) => effortChoice("codex", id)),
      }, {
        id: "speed", label: "Fast", current: selectedSpeed,
        choices: fast ? [{ id: "default", label: "关闭" }, { id: "priority", label: "开启" }] : [],
      }].filter((option) => option.choices.length);
      if (planAvailable && selectedModel) controls.options.push({
        id: "interactionMode", label: "交互模式", current: selectedMode,
        choices: [{ id: "default", label: "默认" }, { id: "plan", label: "计划" }],
      });
      if (hasAgentUI) controls.options.push({
        id: "replyMode", label: "回复方式", current: replyMode,
        choices: [{ id: "plain", label: "普通回复" }, { id: "auto", label: "自动选择" }, { id: "interactive", label: "交互式 UI" }],
      });
    }
    if (hasAgentUI) updateOptions();
    function setGoal(result: unknown) {
      const goal = record(record(result).goal);
      controls.goal = typeof goal.objective === "string"
        ? { objective: goal.objective, status: String(goal.status ?? "active") } : null;
    }
    function setUsage(result: unknown) {
      const { plan, windows } = codexPlan(result);
      controls.usage = windows;
      controls.usageAt = Date.now();
      controls.plan = plan;
    }
    async function refreshControls() {
        await Promise.all([
          !checkedGoal && rpc.request("thread/goal/get", { threadId: id }, 2500)
            .then(setGoal).catch(() => {}).finally(() => { checkedGoal = true; }),
          Date.now() - checkedUsageAt > 30_000 && rpc.request("account/rateLimits/read", {}, 2500)
            .then(setUsage).catch(() => {}).finally(() => { checkedUsageAt = Date.now(); }),
          !models.length && codexModelRows(rpc).then((rows) => {
            models = rows;
            if (!selectedModel) {
              const preferred = models.find((row) => row.isDefault === true)?.model;
              if (typeof preferred === "string") selectedModel = preferred;
            }
            planAvailable = Boolean(selectedModel);
            updateOptions();
          }).catch(() => {}),
          !loadedSkills && rpc.request("skills/list", { cwds: [launch.cwd] }, 3500).then((answer) => {
            const result = record(answer);
            const folder = Array.isArray(result.data) ? record(result.data[0]) : {};
            const commands = (Array.isArray(folder.skills) ? folder.skills.map(record) : []).flatMap((skill) => {
              if (typeof skill.name !== "string" || typeof skill.path !== "string" || skill.enabled === false || skill.name === compactCommand.name) return [];
              skills.set(skill.name, skill.path);
              const description = skill.shortDescription ?? skill.description;
              return [{ name: skill.name, kind: "skill" as const, description: typeof description === "string" ? description : undefined }];
            });
            controls.commands = [compactCommand, ...commands];
            loadedSkills = true;
          }).catch(() => {}),
        ]);
      return structuredClone(controls);
    }
    async function nativeTail(threadId: string, connection = rpc): Promise<string | null> {
      const answer = record(await connection.request("thread/turns/list", { threadId, sortDirection: "desc", limit: 1 }));
      if (!Array.isArray(answer.data)) throw new Error("Provider 未返回原生会话历史");
      const tail = record(answer.data[0]).id;
      if (typeof tail === "string") return tail;
      if (!answer.data.length) return null;
      throw new Error("Provider 未返回原生轮次标识");
    }
    return {
      id,
      async goal(action, objective) {
        const params = { threadId: id, origin: "user" };
        if (action === "clear") {
          await rpc.request("thread/goal/clear", params);
          controls.goal = null;
        } else setGoal(await rpc.request("thread/goal/set", {
          ...params, ...(objective && { objective }), status: action === "pause" ? "paused" : "active",
        }));
        return structuredClone(controls);
      },
      ...(launch.captureHistory && previousId && { history: await importCodexHistory(rpc, thread) }),
      get closed() { return rpc.closed; },
      nativeTail: () => nativeTail(id),
      controls: () => structuredClone(controls),
      refreshControls,
      async setOption(option, value) {
        if (!controls.options.find((row) => row.id === option)?.choices.some((choice) => choice.id === value)) {
          throw new Error("Agent 不支持该选项");
        }
        if (option === "model") {
          selectedModel = value;
          selectedEffort = undefined;
          selectedSpeed = undefined;
        } else if (option === "speed") selectedSpeed = value;
        else if (option === "interactionMode") selectedMode = value;
        else if (option === "replyMode") replyMode = value as keyof typeof replyGuidance;
        else selectedEffort = value;
        updateOptions();
        return structuredClone(controls);
      },
      async steer(text, attachments, messageId) {
        const expectedTurnId = activeTurn;
        if (!expectedTurnId || interrupted) throw new Error("当前轮次已结束");
        const reply = record(await rpc.request("turn/steer", {
          threadId: id, expectedTurnId, clientUserMessageId: messageId,
          input: [{ type: "text", text, text_elements: [] }, ...attachments.map(codexInput)],
        }));
        if (reply.turnId !== expectedTurnId) throw new Error("Provider 未确认插话目标");
        return expectedTurnId;
      },
      async fork(lastTurnId) {
        // Fork creates a writer lease in the process that requested it.
        const copier = new JsonRpcProcess(launch, false, signal);
        try {
          await initializeCodex(copier);
          const forked = record(record(await copier.request("thread/fork", {
            threadId: id, cwd: launch.cwd, excludeTurns: true, threadSource: "user",
            ...(lastTurnId && { lastTurnId }), ...(selectedModel && { model: selectedModel }),
            ...(selectedEffort && { reasoningEffort: selectedEffort }),
          })).thread);
          if (typeof forked.id !== "string" || !forked.id || forked.id === id) throw new Error("Provider 未创建新会话");
          if (lastTurnId && await nativeTail(forked.id, copier) !== lastTurnId) throw new Error("Provider 未复制到选中的轮次");
          return forked.id;
        } finally { await copier.close(); }
      },
      async rewind(beforeTurnId) {
        if (activeTurn || !controls.rewind) throw new Error("此会话当前无法回退");
        const reverted = record(record(await rpc.request("thread/revert", { threadId: id, beforeTurnId })).thread);
        if (reverted.id !== id) throw new Error("Provider 未确认回退");
      },
      async cancel() {
        interrupted = true;
        if (!activeTurn) return;
        const turnId = activeTurn;
        const interrupt = (threadId: string, turnId: string) => rpc.request("turn/interrupt", { threadId, turnId }, 8000);
        const cancelled = await Promise.allSettled([interrupt(id, turnId),
          ...workers.runningForRoot(turnId).map((workerId) => workers.stop(workerId, interrupt))]);
        const failure = cancelled.find((result) => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      },
      stopWorker: (workerId) => workers.stop(workerId, (threadId, turnId) =>
        rpc.request("turn/interrupt", { threadId, turnId }, 8000)),
      hasWorker: (workerId) => workers.has(workerId),
      workerPrompt: (workerId) => workers.prompt(workerId),
      respondToWorker: (workerId, promptId, response) => workers.respond(workerId, promptId, response),
      async run(prompt: string, hooks: RunHooks, attachments = []): Promise<string> {
        const completion = Promise.withResolvers<string>();
        void completion.promise.catch(() => undefined);
        const messages = new Map<string, string>();
        const timeline = new Map<string, TimelineItem>();
        const commandOutputs = new Map<string, ToolOutputBuffer>();
        const completedCommands = new Set<string>();
        const planUpdates = new PlanUpdates();
        const runItemDetails = new Map<string, string>();
        const publishItem = (item: TimelineItem) => {
          timeline.set(item.id, item);
          hooks.timeline?.(item);
        };
        const publishText = () => {
          const parts = [...messages.values()];
          hooks.text(parts.join("\n\n"), parts);
        };
        const compact = hooks.command === "compact";
        let compactAccepted = false;
        let compacted = false;
        let turnId: string | undefined;
        const boundTurn = Promise.withResolvers<string | undefined>();
        interrupted = false;
        const early: Array<{ method: string; params: Record<string, unknown> }> = [];
        const onNotify = (method: string, params: Record<string, unknown>) => {
          if (params.threadId !== id) return;
          workers.observe(method, params);
          const turn = record(params.turn);
          if (method === "thread/goal/updated" || method === "thread/goal/cleared") {
            setGoal(params);
            hooks.controls?.(controls);
            return;
          }
          const eventTurn = params.turnId ?? turn.id ?? (method === "thread/compacted" ? turnId : undefined);
          if (eventTurn !== turnId) return;
          const item = record(params.item);
          if (method === "thread/compacted" || (method === "item/started" || method === "item/completed") && item.type === "contextCompaction") {
            if (compacted) return;
            compacted = method !== "item/started";
            publishItem(codexCompactionItem(compacted));
            return;
          }
          if (method === "item/agentMessage/delta" && typeof params.delta === "string") {
            const key = String(params.itemId);
            messages.set(key, (messages.get(key) ?? "") + params.delta);
            publishText();
          }
          if (Object.hasOwn(streamedItems, method) && typeof params.itemId === "string" && typeof params.delta === "string") {
            const defaults = streamedItems[method as keyof typeof streamedItems];
            const previous = timeline.get(params.itemId);
            if (method === "item/plan/delta" && previous?.status && !isRunningChatPlanDocument(previous)) return;
            let output: Pick<TimelineItem, "text" | "toolOutputBytes">;
            if (method === "item/commandExecution/outputDelta") {
              if (completedCommands.has(params.itemId)) return;
              let stream = commandOutputs.get(params.itemId);
              if (!stream) {
                stream = new ToolOutputBuffer();
                if (previous?.text && previous.toolOutputBytes === undefined) stream.append(previous.text);
                commandOutputs.set(params.itemId, stream);
              }
              stream.append(params.delta);
              output = stream.output();
            } else output = { text: recentTimelineText((previous?.text ?? "") + params.delta) };
            publishItem({ ...defaults, ...previous, id: params.itemId, status: previous?.status ?? "running", ...output });
          }
          if (method === "item/fileChange/patchUpdated" && typeof params.itemId === "string") {
            const fileChanges = codexFileChanges(params.changes);
            if (fileChanges) {
              const previous = timeline.get(params.itemId);
              publishItem({ id: params.itemId, kind: "file", title: "文件更改", status: "running", ...previous, fileChanges });
            }
          }
          if (replyMode !== "plain" && method === "item/completed" && item.type === "mcpToolCall" && item.server === "agentboard2_ui" &&
              item.status === "completed" && !item.error && item.result) {
            const tool = item.tool;
            if (tool === "close_ui") {
              const parsed = surfaceKey.safeParse(item.arguments);
              if (parsed.success) hooks.surface?.({ tool, surface: parsed.data });
            } else if (tool === "show_ui" || tool === "update_ui") {
              const parsed = agentSurface.safeParse(item.arguments);
              if (parsed.success) hooks.surface?.({ tool, surface: parsed.data });
            }
          }
          if (method === "item/completed" && item.type === "agentMessage" && typeof item.text === "string") {
            messages.set(String(item.id), item.text);
            publishText();
          }
          if (method === "item/started" || method === "item/completed") {
            const row = codexTimelineItem(item, method === "item/completed", typeof item.id === "string" ? timeline.get(item.id) : undefined);
            if (row) {
              if (row.toolType === "command") {
                if (method === "item/completed") {
                  completedCommands.add(row.id);
                  commandOutputs.delete(row.id);
                } else if (!commandOutputs.has(row.id)) {
                  const initial = item.aggregatedOutput ?? item.aggregated_output;
                  if (typeof initial === "string" && initial) {
                    const stream = new ToolOutputBuffer();
                    stream.append(initial);
                    commandOutputs.set(row.id, stream);
                  }
                }
              }
              publishItem(row);
            }
          }
          if (method === "turn/plan/updated" && Array.isArray(params.plan)) {
            const update = planUpdates.observe(params.plan, params.explanation, "update_plan");
            if (update) publishItem(update);
          }
          if (method === "thread/tokenUsage/updated") {
            const tokens = record(params.tokenUsage);
            const { totalTokens: used, inputTokens: input, outputTokens: output, cachedInputTokens: cached } = record(tokens.total);
            const last = record(tokens.last);
            if (typeof input === "number" && typeof output === "number" && typeof used === "number") {
              hooks.tokens?.({ input, output, total: used, cached: typeof cached === "number" ? cached : undefined }, "session",
                typeof last.totalTokens === "number" && typeof last.inputTokens === "number" && typeof last.outputTokens === "number"
                  ? { total: last.totalTokens, input: last.inputTokens, output: last.outputTokens,
                      cached: typeof last.cachedInputTokens === "number" ? last.cachedInputTokens : undefined } : undefined);
            }
            const context = last.totalTokens ?? used;
            if (typeof context === "number" && typeof tokens.modelContextWindow === "number") {
              controls.context = { used: context, total: tokens.modelContextWindow };
              hooks.controls?.(controls);
            }
          }
          if (method === "turn/completed") {
            if (turn.status === "completed" || turn.status === "interrupted") {
              if (turn.status === "interrupted") hooks.interrupted?.();
              if (compact && turn.status === "completed" && !compacted && !interrupted) {
                completion.reject(new Error("Codex 未确认上下文压缩完成"));
                return;
              }
              completion.resolve([...messages.values()].join("\n\n"));
            } else completion.reject(new Error(String(record(turn.error).message ?? `Codex turn ${turn.status}`)));
          }
        };
        const bindTurn = (startedId: string) => {
          turnId = activeTurn = startedId;
          hooks.started?.(startedId);
          boundTurn.resolve(startedId);
          workers.bindTurn(startedId, hooks.timeline);
          if (interrupted) void rpc.request("turn/interrupt", { threadId: id, turnId }).catch(completion.reject);
          let observed = false;
          for (const event of early.splice(0)) {
            if ((event.params.turnId ?? record(event.params.turn).id) === startedId) observed = true;
            // A legacy notification without a turn ID cannot open a new turn.
            if (!observed && event.method === "thread/compacted" && event.params.turnId === undefined) continue;
            onNotify(event.method, event.params);
          }
        };
        const bindCompactTurn = (method: string, params: Record<string, unknown>) => {
          const turn = record(params.turn);
          const atBoundary = method === "thread/compacted" ||
            (method === "item/started" || method === "item/completed") && record(params.item).type === "contextCompaction";
          if (method !== "turn/started" && !atBoundary) return false;
          const startedId = params.turnId ?? turn.id;
          if (typeof startedId !== "string" || retiredTurns.has(startedId)) return false;
          bindTurn(startedId);
          return true;
        };
        rpc.onNotify = (method, params) => {
          if (method === "account/rateLimits/updated") {
            setUsage(params);
            hooks.controls?.(controls);
            return;
          }
          if (params.threadId !== id) { workers.observe(method, params); return; }
          if (method === "item/started") {
            const item = record(params.item);
            if (typeof item.id === "string") {
              const detail = approvalDetail(typeof item.command === "string" ? item.command : fileApprovalDetail(item.changes));
              if (detail) runItemDetails.set(item.id, detail);
            }
          }
          if (turnId === undefined) {
            early.push({ method, params });
            if (compactAccepted) bindCompactTurn(method, params);
          } else onNotify(method, params);
        };
        rpc.onRequest = async (method, params, requestId) => {
          if (typeof params.threadId === "string" && params.threadId !== id) return backgroundRequest(method, params, requestId);
          if (typeof params.turnId === "string") {
            const current = turnId ?? await boundTurn.promise;
            if (!current || params.turnId !== current || activeTurn !== current) {
              throw new Error("此请求不属于当前可交互的主会话轮次");
            }
          }
          if (method === "item/tool/call" && params.threadId === id && typeof params.turnId === "string" &&
              typeof params.tool === "string" && hooks.teamTool && launch.teamTools?.some(t => t.name === params.tool)) {
            try {
              const answer = await hooks.teamTool(params.tool, params.arguments);
              return { success: true, contentItems: [{ type: "inputText", text: JSON.stringify(answer) }] };
            } catch (error) {
              return { success: false, contentItems: [{ type: "inputText", text: error instanceof Error ? error.message : String(error) }] };
            }
          }
          if (declineForm(method, params)) return { action: "decline", content: null, _meta: null };
          return respondToCodexPrompt(method, params, hooks, runItemDetails.get(String(params.itemId)));
        };
        rpc.onClose = (error) => { closeWorkers(error); completion.reject(error); };
        // Persistent effort is a native long-running turn. Keep manual cancellation
        // and RPC disconnect handling, without cutting it off after an hour.
        const timer = !compact && selectedEffort === "persistent" ? undefined
          : setTimeout(() => completion.reject(new Error("Codex turn timed out")), 60 * 60_000);
        try {
          if (compact) {
            await rpc.request("thread/compact/start", { threadId: id });
            compactAccepted = true;
            early.some(({ method, params }) => bindCompactTurn(method, params));
            return await completion.promise;
          }
          call = hooks.teamTool;
          await roleSkills?.verify();
          const skill = /^\/([\w-]+)(?=\s|$)/u.exec(prompt)?.[1];
          if (skill && !loadedSkills) await refreshControls();
          const skillPath = skill ? skills.get(skill) : undefined;
          const result = record(await rpc.request("turn/start", {
            threadId: id,
            // Keep the user's prompt and Codex's built-in plan instructions intact.
            ...(hasAgentUI && { additionalContext: { agentboard2_reply_mode: {
              kind: "application", value: replyGuidance[replyMode] +
                " If a UI tool is unavailable, answer in text. Never use a form for secrets or permission approvals.",
            } } }),
            input: [
              ...skillInput(prompt, hooks.roleContext, hooks.firstRoleTurn && roleSkills ? roleSkills.first : [],
                skill && skillPath ? { name: skill, path: skillPath } : undefined),
              ...attachments.map(codexInput),
            ],
            ...(selectedModel ? { model: selectedModel } : {}),
            ...(selectedEffort ? { effort: selectedEffort } : {}),
            ...(selectedSpeed && { serviceTier: selectedSpeed === "priority" ? "priority" : null }),
            ...(planAvailable && selectedModel && { collaborationMode: {
              mode: selectedMode, settings: { model: selectedModel, reasoning_effort: selectedEffort ?? null, developer_instructions: null },
            } }),
          }));
          const startedId = record(result.turn).id;
          if (typeof startedId !== "string") throw new Error("Codex turn ID was missing");
          bindTurn(startedId);
          return await completion.promise;
        } finally {
          call = undefined;
          boundTurn.resolve(undefined);
          clearTimeout(timer);
          rpc.onNotify = background;
          rpc.onRequest = backgroundRequest;
          rpc.onClose = closeWorkers;
          if (turnId) {
            retiredTurns.add(turnId);
            const oldest = retiredTurns.values().next().value;
            if (retiredTurns.size > 64 && oldest) retiredTurns.delete(oldest);
          }
          activeTurn = undefined;
        }
      },
      close: () => { bridge?.close(); return rpc.close(); },
    };
  } catch (error) {
    bridge?.close();
    await rpc.close();
    throw error;
  }
}
