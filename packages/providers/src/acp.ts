import { teamBridge } from "./team-mcp.js";
import { JsonRpcProcess, record, type Launch } from "./rpc.js";
import { initializeAcp } from "./history.js";
import { acpFileChanges } from "./file-edits.js";
import { acpItemKey, AcpTurnUpdates } from "./acp-items.js";
import { AcpHistory } from "./acp-history.js";
import type { AgentSession, RunHooks } from "./index.js";
import type { AgentControls, AgentOption, ApprovalOptionKind, ChatAttachment } from "@agentboard2/protocol";

function approvalContext(tool: Record<string, unknown>) {
  const raw = record(tool.rawInput);
  const args = Array.isArray(raw.args) ? raw.args : [];
  const command = Array.isArray(raw.command) ? raw.command : typeof raw.command === "string" ? [raw.command, ...args] : [];
  const workingDirectory = typeof raw.cwd === "string" ? raw.cwd.slice(0, 2_000) : undefined;
  if (tool.kind === "execute" || command.length) {
    const invocation = command.length && command.every((part) => typeof part === "string")
      ? command.map((part) => /\s/u.test(part) && command.length > 1 ? JSON.stringify(part) : part).join(" ")
      : typeof tool.rawInput === "string" ? tool.rawInput : undefined;
    return { action: "command" as const, detail: invocation?.slice(0, 16_000), cwd: workingDirectory };
  }
  if (tool.kind === "edit" || tool.kind === "delete" || tool.kind === "move") {
    const paths = new Set<string>();
    const sections: string[] = [];
    for (const file of acpFileChanges(tool.content)?.files ?? []) {
      paths.add(file.path);
      if (file.patch) sections.push(`${file.path}\n${file.patch}`);
    }
    for (const location of Array.isArray(tool.locations) ? tool.locations.slice(0, 100) : []) {
      const path = record(location).path;
      if (typeof path === "string") paths.add(path);
    }
    for (const key of ["path", "filePath", "file_path", "old_path", "new_path", "oldPath", "newPath"]) {
      if (typeof raw[key] === "string") paths.add(raw[key]);
    }
    const detail = [[...paths].join("\n"), ...sections].filter(Boolean).join("\n\n") ||
      (typeof tool.rawInput === "string" ? tool.rawInput : undefined);
    return { action: "files" as const, detail: detail?.slice(0, 16_000), cwd: workingDirectory };
  }
}

// Preserve native values for set_config_option. Leave multi-tier selectors intact.
function speedBinding(rows: Record<string, unknown>[]) {
  const row = rows.find(({ id }) => id === "speed") ??
    rows.find(({ id }) => typeof id === "string" && /^(service_?tier|fast_?mode|fast)$/i.test(id));
  if (!row || typeof row.id !== "string" || row.category === "model") return;
  const configId = row.id;
  if (row.type === "boolean" && typeof row.currentValue === "boolean") {
    return { configId, priority: true, default: false };
  }
  if (row.type !== "select" || !Array.isArray(row.options) || row.options.length !== 2) return;
  const ids = row.options.map(item => record(item).value);
  for (const [priority, normal] of [["priority", "default"], ["fast", "default"], ["fast", "normal"],
    ["fast", "standard"], ["on", "off"], ["true", "false"], ["enabled", "disabled"]] as const) {
    if (ids.includes(priority) && ids.includes(normal)) return { configId, priority, default: normal };
  }
}

function controlsFromOptions(data: unknown) {
  const rows = (Array.isArray(data) ? data : []).map(record);
  const speed = speedBinding(rows);
  const options = rows.flatMap<AgentOption>((option) => {
    if (speed && option.id === speed.configId) {
      return [{
        id: "speed", label: "Fast",
        current: option.currentValue === speed.priority ? "priority" : option.currentValue === speed.default ? "default" : undefined,
        choices: [{ id: "default", label: "关闭" }, { id: "priority", label: "开启" }],
      }];
    }
    if (typeof option.id !== "string" || option.type !== "select") return [];
    const choices = (Array.isArray(option.options) ? option.options : []).map(record)
      .flatMap((row) => Array.isArray(row.options) ? row.options.map(record) : [row])
      .flatMap((row) => typeof row.value === "string"
        ? [{ id: row.value, label: String(row.name ?? row.value) }] : []);
    return choices.length ? [{
      id: option.id, label: String(option.name ?? option.id),
      ...(option.category === "model" && { category: "model" as const }),
      current: typeof option.currentValue === "string" ? option.currentValue : undefined, choices,
    }] : [];
  });
  return { options, speed };
}

function nativeModelChoices(data: unknown): AgentOption["choices"] {
  return (Array.isArray(data) ? data.map(record) : []).flatMap((model) =>
    typeof model.modelId === "string" ? [{ id: model.modelId, label: String(model.name ?? model.modelId) }] : []);
}

export async function listAcpModels(providerId: string, launch: Launch, signal: AbortSignal) {
  const rpc = new JsonRpcProcess(launch, true, signal);
  try {
    const init = await initializeAcp(rpc, launch.authMethod);
    if (providerId === "cursor") {
      const result = record(await rpc.request("cursor/list_available_models", {}, 12_000));
      const choices = (Array.isArray(result.models) ? result.models.map(record) : []).flatMap((model) =>
        typeof model.value === "string" ? [{ id: model.value, label: String(model.name ?? model.value) }] : []);
      return { choices };
    }
    if (!record(record(init.agentCapabilities).sessionCapabilities).delete) {
      throw new Error("此 Provider 的模型列表仅在会话内提供，请打开「模型与选项」。");
    }
    const result = record(await rpc.request("session/new", { cwd: launch.cwd, mcpServers: [] }, 15_000));
    const { sessionId } = result;
    if (typeof sessionId !== "string" || !sessionId) throw new Error("Provider 未返回探测会话 ID");
    try {
      const { options, speed } = controlsFromOptions(result.configOptions);
      const configured = options.find(({ id, category }) => id === "model" || category === "model");
      const models = record(result.models);
      const current = configured?.current ?? (typeof models.currentModelId === "string" ? models.currentModelId : undefined);
      const choices = configured?.choices ?? nativeModelChoices(models.availableModels);
      const effort = options.find(({ id }) => ["effort", "thought_level", "reasoning_effort", "reasoning"].includes(id));
      // ACP reports speed for the active model only.
      const settings = (effort || speed) && Object.fromEntries(choices.map(({ id }) => [id, {
        efforts: effort?.choices.map((choice) => choice.id) ?? [], defaultEffort: effort?.current,
        fast: Boolean(speed) && id === current,
      }]));
      return { current, choices, settings };
    } finally { await rpc.request("session/delete", { sessionId }, 3000); }
  } finally { await rpc.close(); }
}

function attachmentContent(attachment: ChatAttachment) {
  if (attachment.kind === "image") return { type: "image", data: attachment.data, mimeType: attachment.mimeType };
  if (attachment.kind === "reference") return { type: "text", text: `@${attachment.path}` };
  return { type: "text", text: `Attachment: ${attachment.name}\n${attachment.text}` };
}

export async function acpSession(
  launch: Launch, previousId?: string, signal?: AbortSignal, antigravity = false,
): Promise<AgentSession> {
  const rpc = new JsonRpcProcess(launch, true, signal);
  let hooks: RunHooks | undefined;
  let bridge: Awaited<ReturnType<typeof teamBridge>> | undefined;
  rpc.onClose=()=>bridge?.close();
  let text = "";
  let turnUpdates = new AcpTurnUpdates();
  const activeItems = new Set<string>();
  const settledItems = new Set<string>();
  let currentSession: string | undefined;
  const controls: AgentControls = { options: [], commands: [] };
  let pendingPrompt: Promise<unknown> | undefined;
  function sendPrompt(text: string, attachments: ChatAttachment[]) {
    if (!controls.image && attachments.some((item) => item.kind === "image")) throw new Error("该 Provider 不支持图片附件");
    return rpc.request("session/prompt", {
      sessionId: currentSession,
      prompt: [{ type: "text", text }, ...attachments.map(attachmentContent)],
    }, 60 * 60_000);
  }
  let piAdapter = false;
  let speed: ReturnType<typeof speedBinding>;
  const optionMethods = new Map<string, string>();
  const history = launch.captureHistory && previousId ? new AcpHistory() : undefined;
  let replaying = false;
  let opening: Record<string, unknown>[] | undefined;
  function optionsFrom(result: Record<string, unknown>) {
    if (Array.isArray(result.configOptions)) {
      ({ options: controls.options, speed } = controlsFromOptions(result.configOptions));
      for (const option of controls.options) optionMethods.set(option.id, "session/set_config_option");
    }
    const modes = record(result.modes);
    const models = record(result.models);
    const nativeOptions = [
      { id: "mode", label: "模式", current: modes.currentModeId, data: modes.availableModes, key: "id", method: "session/set_mode" },
      { id: "model", label: "模型", current: models.currentModelId, data: models.availableModels, key: "modelId", method: "session/set_model" },
    ];
    for (const option of nativeOptions) {
      if (!Array.isArray(option.data)) continue;
      // pi-acp also reports thinking levels as legacy modes.
      if (piAdapter && option.id === "mode" && controls.options.some(({ id }) => id === "thought_level")) continue;
      const choices = option.data.map(record).flatMap((row) => typeof row[option.key] === "string"
        ? [{ id: String(row[option.key]), label: String(row.name ?? row[option.key]) }] : []);
      if (!choices.length || controls.options.some((current) => current.id === option.id)) continue;
      controls.options.push({ id: option.id, label: option.label, choices,
        current: typeof option.current === "string" ? option.current : undefined });
      optionMethods.set(option.id, option.method);
    }
  }
  rpc.onNotify = (method, params) => {
    if (replaying && (method === "_x.ai/session/update" || method === "_x.ai/session_notification") && params.sessionId === previousId) {
      const update = record(params.update);
      if (update.sessionUpdate === "turn_completed") history?.observe(params, update);
      return;
    }
    if (method !== "session/update") return;
    const selected = currentSession ?? previousId;
    const update = record(params.update);
    if (!selected) {
      if (opening && opening.length < 32 && typeof params.sessionId === "string" && /^(?:available_commands|config_option|current_mode|usage)_update$/u.test(String(update.sessionUpdate)) &&
          Buffer.byteLength(JSON.stringify(update)) <= 100_000) opening.push(params);
      return;
    }
    if (params.sessionId !== selected) return;
    const markedReplay = record(params._meta).isReplay === true;
    if (replaying) history?.observe(params, update);
    if (hooks && !markedReplay) {
      const key = acpItemKey(update);
      if (!key || !settledItems.has(key)) {
        if (key && activeItems.size < 1500) activeItems.add(key);
        const event = turnUpdates.observe(update);
        if (event && "reply" in event) {
          const parts = turnUpdates.parts();
          text = parts.join("\n\n");
          hooks.text(text, parts);
        } else if (event) hooks.timeline?.(event.timeline);
      }
    }
    if (update.sessionUpdate === "available_commands_update" && Array.isArray(update.availableCommands)) {
      controls.commands = update.availableCommands.map(record).flatMap((option) => typeof option.name === "string"
        ? [{ name: option.name, description: typeof option.description === "string" ? option.description : undefined }] : []);
      hooks?.controls?.(controls);
    }
    if (update.sessionUpdate === "config_option_update") {
      optionsFrom(update);
      hooks?.controls?.(controls);
    }
    if (update.sessionUpdate === "current_mode_update" && typeof update.currentModeId === "string") {
      const mode = controls.options.find((option) => option.id === "mode");
      if (mode) mode.current = update.currentModeId;
      hooks?.controls?.(controls);
    }
    if (update.sessionUpdate === "usage_update" && typeof update.used === "number" && typeof update.size === "number") {
      controls.context = { used: update.used, total: update.size };
      hooks?.controls?.(controls);
    }
  };
  rpc.onRequest = async (method, params) => {
    if (method === "session/request_input" || method === "session/elicitation") {
      if (!hooks || !currentSession || (params.sessionId !== undefined && params.sessionId !== currentSession)) return { action: "cancel" };
      const answer = await hooks?.question?.(String(params.message ?? params.prompt ?? "Agent 提问"), [], true);
      return answer ? { action: "accept", content: { answer } } : { action: "cancel" };
    }
    if (method !== "session/request_permission") throw new Error(`Unsupported ACP request: ${method}`);
    const options = Array.isArray(params.options) ? params.options.map(record).flatMap((option) => {
      if (typeof option.optionId !== "string" || typeof option.name !== "string") return [];
      const approvalKind: ApprovalOptionKind | undefined = option.kind === "allow_once" || option.kind === "allow_always" ||
        option.kind === "reject_once" || option.kind === "reject_always" ? option.kind : undefined;
      return [{ id: option.optionId, label: option.name, approvalKind }];
    }) : [];
    if (!hooks || params.sessionId !== currentSession || !options.length) {
      return { outcome: { outcome: "cancelled" } };
    }
    const tool = record(params.toolCall);
    const allowed = launch.approval === "full-access" ? options.find((option) => option.approvalKind === "allow_once")?.id : undefined;
    const optionId = typeof allowed === "string" ? allowed : await hooks.permission(
      String(tool.title ?? "Agent permission"), options, approvalContext(tool));
    return { outcome: { outcome: "selected", optionId } };
  };
  try {
    const init = await initializeAcp(rpc, launch.authMethod);
    piAdapter = record(init.agentInfo).name === "pi-acp";
    const tools = [...(launch.teamTools ?? []), ...(launch.localSkills ? [{name:"create_local_skill"}] : [])];
    if (tools.length && !launch.roleMcp) {
      bridge=await teamBridge(tools,()=>hooks?.teamTool);
      if (rpc.closed) { bridge.close(); throw Error("ACP 会话已关闭"); }
    }
    const params = { cwd: launch.cwd, mcpServers: bridge ? [bridge.config] : [] };
    const capabilities = record(init.agentCapabilities);
    controls.image = record(capabilities.promptCapabilities).image === true;
    if (antigravity) controls.steer = true;
    controls.resume = capabilities.loadSession === true || Boolean(record(capabilities.sessionCapabilities).resume);
    controls.fork = Boolean(record(capabilities.sessionCapabilities).fork);
    if (previousId) {
      const resume = record(capabilities.sessionCapabilities).resume;
      replaying = Boolean(history);
      if (capabilities.loadSession && (history || !resume)) {
        optionsFrom(record(await rpc.request("session/load", { sessionId: previousId, ...params })));
      } else if (resume) optionsFrom(record(await rpc.request("session/resume", { sessionId: previousId, ...params })));
      else throw new Error("This CLI version cannot restore the prior ACP session");
      currentSession = previousId;
      replaying = false;
    } else {
      opening = [];
      const result = record(await rpc.request("session/new", params));
      if (typeof result.sessionId !== "string" || !result.sessionId) throw new Error("ACP session ID was missing");
      currentSession = result.sessionId;
      for (const notification of opening) rpc.onNotify("session/update", notification);
      opening = undefined;
      optionsFrom(result);
    }
    if (launch.approval === "automatic" || launch.approval === "accept-edits") {
      const supported = launch.approval === "automatic" ? ["auto", "smart", "askwhenneeded"] : ["acceptedits", "autoedit", "code"];
      const matches = (id: string) => supported.includes(id.toLowerCase().replace(/[^a-z]/gu, ""));
      const mode = controls.options.find((option) => /mode|permission/iu.test(option.id) && option.choices.some(({ id }) => matches(id)));
      const value = mode?.choices.find(({ id }) => matches(id))?.id;
      const method = mode && optionMethods.get(mode.id);
      if (!mode || !method || !value) throw new Error("此版本的 Agent 不支持所选的 Chat 权限模式");
      if (mode.current !== value) {
        const params = method === "session/set_config_option" ? { configId: mode.id, value } : { modeId: value };
        optionsFrom(record(await rpc.request(method, { sessionId: currentSession, ...params })));
        const updated = controls.options.find(({ id }) => id === mode.id);
        if (updated) updated.current = value;
      }
    }
    const restored = history?.messages();
    return {
      id: currentSession,
      ...(restored && { history: restored.length ? restored : [{ role: "system", text: "Provider 未提供可显示的旧会话记录。" }] }),
      get closed() { return rpc.closed; },
      controls: () => structuredClone(controls),
      cancel: () => rpc.notify("session/cancel", { sessionId: currentSession }),
      ...(antigravity && { async steer(text: string, attachments: ChatAttachment[]) {
        const previous = pendingPrompt;
        if (!previous) throw new Error("当前轮次无法接收插话");
        // agy acknowledges steering by completing the previous prompt. The new
        // request stays open for the rest of the same streamed reply.
        const next = sendPrompt(text, attachments);
        pendingPrompt = next;
        try {
          await Promise.race([previous, next]);
        } catch (error) {
          if (pendingPrompt === next) pendingPrompt = previous;
          throw error;
        }
        return undefined;
      } }),
      ...(controls.fork && { async fork(lastTurnId?: string) {
        if (lastTurnId) throw new Error("此 Agent 只支持复制完整会话");
        const result = record(await rpc.request("session/fork", { sessionId: currentSession, ...params }));
        if (typeof result.sessionId !== "string" || !result.sessionId || result.sessionId === currentSession) {
          throw new Error("Provider 未创建新会话");
        }
        return result.sessionId;
      } }),
      async setOption(id, value) {
        const method = optionMethods.get(id);
        const entry = controls.options.find((option) => option.id === id);
        if (!method || !entry?.choices.some((choice) => choice.id === value)) throw new Error("Agent 不支持该选项");
        const valueParam = id === "speed" && speed
          ? { configId: speed.configId, value: value === "priority" ? speed.priority : speed.default }
          : method === "session/set_config_option" ? { configId: id, value }
          : method === "session/set_mode" ? { modeId: value } : { modelId: value };
        optionsFrom(record(await rpc.request(method, { sessionId: currentSession, ...valueParam })));
        const current = controls.options.find((option) => option.id === id);
        if (current) current.current = value;
        return structuredClone(controls);
      },
      async run(prompt, runHooks, attachments = []) {
        hooks = runHooks;
        text = "";
        turnUpdates = new AcpTurnUpdates();
        try {
          pendingPrompt = sendPrompt(prompt, attachments);
          let current: Promise<unknown>;
          let result: Record<string, unknown>;
          do {
            current = pendingPrompt;
            result = record(await current);
            const { inputTokens, outputTokens, totalTokens, cachedReadTokens } = record(result.usage);
            if (typeof inputTokens === "number" && typeof outputTokens === "number") {
              runHooks.tokens?.({ input: inputTokens, output: outputTokens,
                total: typeof totalTokens === "number" ? totalTokens : inputTokens + outputTokens,
                cached: typeof cachedReadTokens === "number" ? cachedReadTokens : undefined }, "turn");
            }
          } while (current !== pendingPrompt);
          if (result.stopReason === "cancelled") {
            runHooks.interrupted?.();
            return text;
          }
          if (result.stopReason !== "end_turn") {
            const detail = record(result._meta)["codebuddy.ai/errorMessage"];
            if (typeof detail === "string" && detail.trim()) throw new Error(detail.trim());
            throw new Error(`Agent stopped: ${String(result.stopReason ?? "unknown")}`);
          }
          if (antigravity) {
            const failure = /(?:^|\n⚠\uFE0F?\s*)((?:agent executor error|failed to construct executor): [^\r\n]+)\n?$/u.exec(text);
            if (failure) throw new Error(failure[1]);
            if (/^⚠\uFE0F?\s*Verification Required$/iu.test(text.trim())) {
              throw new Error("Antigravity 账号需要验证，请在对应机器的官方 CLI 完成验证后继续。");
            }
          }
          return text;
        } finally {
          pendingPrompt = undefined;
          hooks = undefined;
          for (const item of activeItems) settledItems.add(item);
          activeItems.clear();
          while (settledItems.size > 1500) settledItems.delete(settledItems.values().next().value!);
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
