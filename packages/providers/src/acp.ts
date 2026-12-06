import { JsonRpcProcess, record, type Launch } from "./rpc.js";
import { compactHistory, initializeAcp, type NativeMessage } from "./history.js";
import type { AgentSession, RunHooks } from "./index.js";
import type { AgentControls, AgentOption, ChatAttachment } from "@agentboard2/protocol";

function controlsFromOptions(data: unknown): AgentOption[] {
  return (Array.isArray(data) ? data : []).map(record).flatMap((option) => {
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
      throw new Error("此 Provider 的模型列表仅在会话内提供，请打开输入框旁的模型菜单。");
    }
    const result = record(await rpc.request("session/new", { cwd: launch.cwd, mcpServers: [] }, 15_000));
    const { sessionId } = result;
    if (typeof sessionId !== "string" || !sessionId) throw new Error("Provider 未返回探测会话 ID");
    try {
      const configured = controlsFromOptions(result.configOptions).find(({ id, category }) => id === "model" || category === "model");
      if (configured) return { current: configured.current, choices: configured.choices };
      const models = record(result.models);
      return {
        current: typeof models.currentModelId === "string" ? models.currentModelId : undefined,
        choices: nativeModelChoices(models.availableModels),
      };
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
  let text = "";
  let currentSession: string | undefined;
  const controls: AgentControls = { options: [], commands: [] };
  const thought = new Map<string, string>();
  const optionMethods = new Map<string, string>();
  const history: NativeMessage[] = [];
  let replaying = Boolean(launch.captureHistory && previousId);
  function optionsFrom(result: Record<string, unknown>) {
    if (Array.isArray(result.configOptions)) {
      controls.options = controlsFromOptions(result.configOptions);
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
      const choices = option.data.map(record).flatMap((row) => typeof row[option.key] === "string"
        ? [{ id: String(row[option.key]), label: String(row.name ?? row[option.key]) }] : []);
      if (!choices.length || controls.options.some((current) => current.id === option.id)) continue;
      controls.options.push({ id: option.id, label: option.label, choices,
        current: typeof option.current === "string" ? option.current : undefined });
      optionMethods.set(option.id, option.method);
    }
  }
  rpc.onNotify = (method, params) => {
    if (method !== "session/update" || (currentSession && params.sessionId !== currentSession)) return;
    const update = record(params.update);
    const content = record(update.content);
    if (replaying && params.sessionId === previousId && content.type === "text" && typeof content.text === "string" &&
        (update.sessionUpdate === "user_message_chunk" || update.sessionUpdate === "agent_message_chunk")) {
      const role = update.sessionUpdate === "user_message_chunk" ? "user" : "assistant";
      const last = history.at(-1);
      if (last?.role === role) last.text += content.text;
      else history.push({ role, text: content.text });
    }
    if (update.sessionUpdate === "agent_message_chunk" && content.type === "text" && typeof content.text === "string") {
      if (!hooks) return;
      text += content.text;
      hooks.text(text);
    }
    if (update.sessionUpdate === "agent_thought_chunk" && typeof content.text === "string") {
      const key = String(update.messageId ?? "thought");
      const next = (thought.get(key) ?? "") + content.text;
      thought.set(key, next);
      hooks?.timeline?.({ id: key, kind: "thought", title: "思考", text: next });
    }
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      const details = Array.isArray(update.content) ? update.content.flatMap((item) => {
        const block = record(item);
        const value = record(block.content).text;
        return typeof value === "string" ? [value] : [];
      }).join("\n") : undefined;
      hooks?.timeline?.({
        id: String(update.toolCallId), kind: "tool", title: String(update.title ?? update.kind ?? "工具调用"),
        status: typeof update.status === "string" ? update.status : undefined,
        text: details,
      });
    }
    if (update.sessionUpdate === "plan" && Array.isArray(update.entries)) {
      hooks?.timeline?.({ id: "plan", kind: "plan", title: "计划", text: update.entries.map(record)
        .map((entry) => `${entry.status === "completed" ? "✓" : "○"} ${String(entry.content ?? "")}`).join("\n") });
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
      const answer = await hooks?.question?.(String(params.message ?? params.prompt ?? "Agent 提问"), [], true);
      return answer ? { action: "accept", content: { answer } } : { action: "cancel" };
    }
    if (method !== "session/request_permission") throw new Error(`Unsupported ACP request: ${method}`);
    const options = Array.isArray(params.options) ? params.options.map(record).flatMap((option) =>
      typeof option.optionId === "string" && typeof option.name === "string"
        ? [{ id: option.optionId, label: option.name }] : []) : [];
    if (!hooks || params.sessionId !== currentSession || !options.length) {
      return { outcome: { outcome: "cancelled" } };
    }
    const tool = record(params.toolCall);
    const allowed = launch.approval === "full-access" && Array.isArray(params.options)
      ? params.options.map(record).find((option) => option.kind === "allow_once")?.optionId : undefined;
    const optionId = typeof allowed === "string" ? allowed : await hooks.permission(String(tool.title ?? "Agent permission"), options);
    return { outcome: { outcome: "selected", optionId } };
  };
  try {
    const init = await initializeAcp(rpc, launch.authMethod);
    const params = { cwd: launch.cwd, mcpServers: [] };
    const capabilities = record(init.agentCapabilities);
    controls.image = record(capabilities.promptCapabilities).image === true;
    controls.resume = capabilities.loadSession === true || Boolean(record(capabilities.sessionCapabilities).resume);
    controls.fork = Boolean(record(capabilities.sessionCapabilities).fork);
    if (previousId) {
      const resume = record(capabilities.sessionCapabilities).resume;
      if (capabilities.loadSession && (replaying || !resume)) {
        optionsFrom(record(await rpc.request("session/load", { sessionId: previousId, ...params })));
      } else if (resume) optionsFrom(record(await rpc.request("session/resume", { sessionId: previousId, ...params })));
      else throw new Error("This CLI version cannot restore the prior ACP session");
      currentSession = previousId;
      replaying = false;
    } else {
      const result = record(await rpc.request("session/new", params));
      if (typeof result.sessionId !== "string" || !result.sessionId) throw new Error("ACP session ID was missing");
      currentSession = result.sessionId;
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
    return {
      id: currentSession,
      ...(launch.captureHistory && previousId && { history: compactHistory(history) }),
      get closed() { return rpc.closed; },
      controls: () => structuredClone(controls),
      cancel: () => rpc.notify("session/cancel", { sessionId: currentSession }),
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
        const valueParam = method === "session/set_config_option" ? { configId: id, value }
          : method === "session/set_mode" ? { modeId: value } : { modelId: value };
        optionsFrom(record(await rpc.request(method, { sessionId: currentSession, ...valueParam })));
        const current = controls.options.find((option) => option.id === id);
        if (current) current.current = value;
        return structuredClone(controls);
      },
      async run(prompt, runHooks, attachments = []) {
        hooks = runHooks;
        text = "";
        thought.clear();
        try {
          if (!controls.image && attachments.some((item) => item.kind === "image")) throw new Error("该 Provider 不支持图片附件");
          const result = record(await rpc.request("session/prompt", {
            sessionId: currentSession,
            prompt: [{ type: "text", text: prompt }, ...attachments.map(attachmentContent)],
          }, 60 * 60_000));
          if (result.stopReason === "cancelled") return text;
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
        } finally { hooks = undefined; }
      },
      close: () => rpc.close(),
    };
  } catch (error) {
    await rpc.close();
    throw error;
  }
}
