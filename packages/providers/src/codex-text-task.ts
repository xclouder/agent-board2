import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { JsonRpcProcess, launchEnvironment, record, type Launch } from "./rpc.js";
import { initializeCodex } from "./history.js";

const disabledFeatures = [
  "apps", "plugins", "hooks", "shell_tool", "unified_exec", "view_image", "image_generation",
  "browser_use", "in_app_browser", "computer_use", "multi_agent", "multi_agent_v2", "memories",
  "request_permissions_tool", "standalone_web_search", "apply_patch_freeform", "js_repl", "remote_compaction",
];
const managedOverlays = new Set(["legacyManagedConfigTomlFromFile", "legacyManagedConfigTomlFromMdm"]);
const outputSchema = {
  type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false,
};

type Recipient = { label: string; fingerprint: string; modelProvider: string };

function textTaskConfig(response: unknown) {
  const data = record(response);
  if (!data.config || typeof data.config !== "object" || Array.isArray(data.config) ||
      !data.origins || typeof data.origins !== "object" || Array.isArray(data.origins)) throw new Error("无法读取 Codex 的工具配置");
  const servers = record(data.config).mcp_servers;
  if (servers !== undefined && (servers === null || typeof servers !== "object" || Array.isArray(servers))) {
    throw new Error("无法确认 Codex 的 MCP 配置");
  }
  const origins = record(data.origins);
  const config = Object.fromEntries(disabledFeatures.map((feature) => [`features.${feature}`, false])) as Record<string, unknown>;
  config.web_search = "disabled";
  config.include_apps_instructions = false;
  config.include_permissions_instructions = false;
  config.skills = { config: [] };
  for (const server of Object.keys(record(servers))) {
    const key = `mcp_servers.${server}.enabled`;
    if (!/^[A-Za-z0-9_-]+$/u.test(server)) throw new Error("此 Codex 配置无法关闭 MCP 工具");
    config[key] = false;
  }
  if (Object.keys(config).some((key) => managedOverlays.has(String(record(record(origins[key]).name).type)))) {
    throw new Error("Codex 受管配置覆盖了修订权限");
  }
  return config;
}

function openTextTask(launch: Launch, signal: AbortSignal) {
  return new JsonRpcProcess({
    ...launch, args: [...launch.args, "-c", "features.plugins=false", "-c", "features.hooks=false"],
    terminateTree: true,
  }, false, signal);
}

async function recipientFor(rpc: JsonRpcProcess, launch: Launch, config: Record<string, unknown>): Promise<Recipient> {
  const auth = record(await rpc.request("account/read", { refreshToken: false }));
  const account = record(auth.account);
  const listing = record(await rpc.request("modelProvider/list", {}));
  const modelProvider = config.model_provider ?? listing.defaultProviderId;
  if (typeof modelProvider !== "string" || !Array.isArray(listing.data)) throw new Error("无法确认 Codex 模型服务");
  const selected = listing.data.map(record).find((row) => row.id === modelProvider);
  if (!selected) throw new Error("无法确认 Codex 模型服务");
  const provider = record(record(config.model_providers)[modelProvider]);
  const env = launchEnvironment(launch);
  const isChatGPT = account.type === "chatgpt";
  const route = record(auth.workspaceRouting);
  const endpoint = selected.baseUrl ?? provider.base_url ?? (modelProvider === "openai" &&
    (config.openai_base_url ?? env.OPENAI_BASE_URL ?? (isChatGPT ? config.chatgpt_base_url ?? "https://chatgpt.com/backend-api/"
      : "https://api.openai.com/v1/")));
  if (typeof endpoint !== "string") throw new Error("无法确认 Codex 文本修订的服务地址");
  const url = new URL(endpoint);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("无法确认 Codex 文本修订的服务地址");
  const providerCredential = typeof provider.env_key === "string" ? env[provider.env_key] : undefined;
  const home = env.CODEX_HOME ?? join(homedir(), ".codex");
  let apiKey: string | undefined;
  if (account.type === "apiKey") {
    apiKey = env.CODEX_API_KEY || env.OPENAI_API_KEY || providerCredential;
    if (!apiKey && config.cli_auth_credentials_store !== "keyring") {
      const stored = await readFile(join(home, "auth.json"), "utf8").then((value) => record(JSON.parse(value))).catch(() => ({}));
      if ("OPENAI_API_KEY" in stored && typeof stored.OPENAI_API_KEY === "string") apiKey = stored.OPENAI_API_KEY;
    }
    if (!apiKey) throw new Error("无法确认 Codex API 密钥身份");
  } else if (isChatGPT) {
    if (!auth.userId || !route.chatgptAccountId) throw new Error("无法确认 Codex 登录账号和工作区");
  } else if (auth.requiresOpenaiAuth !== false || modelProvider === "openai" || !!account.type) {
    throw new Error("无法确认 Codex 登录身份");
  }
  const fingerprint = createHash("sha256").update(JSON.stringify([
    modelProvider, provider, selected.settings, url.href, home, config.openai_base_url, env.OPENAI_BASE_URL,
    config.chatgpt_base_url, config.forced_chatgpt_workspace_id, auth.userId, route, account.type, apiKey, providerCredential,
  ])).digest("hex");
  return { label: `${url.host}${typeof account.email === "string" && account.email ? ` · ${account.email}` : ""}`,
    fingerprint, modelProvider };
}

export async function inspectCodexTextTarget(launch: Launch, signal: AbortSignal): Promise<Pick<Recipient, "label" | "fingerprint">> {
  const rpc = openTextTask(launch, signal);
  try {
    await initializeCodex(rpc);
    const response = await rpc.request("config/read", { cwd: launch.cwd });
    textTaskConfig(response);
    return await recipientFor(rpc, launch, record(record(response).config));
  } finally {
    await rpc.close();
  }
}

export async function runCodexTextTask(launch: Launch, input: { prompt: string; model?: string; effort?: string; question?: boolean },
  authorized: (fingerprint: string) => boolean, signal: AbortSignal) {
  const rpc = openTextTask(launch, signal);
  try {
    await initializeCodex(rpc);
    const response = await rpc.request("config/read", { cwd: launch.cwd });
    const config = textTaskConfig(response);
    const recipient = await recipientFor(rpc, launch, record(record(response).config));
    if (!authorized(recipient.fingerprint)) return undefined;
    signal.throwIfAborted();
    const started = record(await rpc.request("thread/start", {
      cwd: launch.cwd, ephemeral: true, permissions: ":read-only", approvalPolicy: "never", config,
      environments: [], runtimeWorkspaceRoots: [], dynamicTools: [], selectedCapabilityRoots: [],
      modelProvider: recipient.modelProvider, allowProviderModelFallback: false,
      baseInstructions: input.question ? "Answer the user directly in their language without tools."
        : "Revise only the given dictation. Return a text response without tools.",
      developerInstructions: "",
      ...(input.model && { model: input.model }),
    }));
    if (started.approvalPolicy !== "never" || record(started.activePermissionProfile).id !== ":read-only" ||
        record(started.sandbox).type !== "readOnly" || started.modelProvider !== recipient.modelProvider ||
        !Array.isArray(started.runtimeWorkspaceRoots) || started.runtimeWorkspaceRoots.length !== 0 ||
        !Array.isArray(started.instructionSources) || started.instructionSources.length !== 0 ||
        record(started.thread).ephemeral !== true) throw new Error("Codex 无法建立隔离的文本修订会话");
    const threadId = record(started.thread).id;
    if (typeof threadId !== "string" || !threadId) throw new Error("Codex 未创建临时会话");
    let turnId: string | undefined;
    let lastText = "";
    const early: Array<{ method: string; params: Record<string, unknown> }> = [];
    const result = Promise.withResolvers<string>();
    void result.promise.catch(() => {});
    rpc.onClose = result.reject;
    rpc.onRequest = async () => {
      result.reject(new Error("纯文本修订不允许工具或交互请求"));
      throw new Error("纯文本修订不允许工具或交互请求");
    };
    const receive = (method: string, params: Record<string, unknown>) => {
      const turn = record(params.turn);
      if ((params.turnId ?? turn.id) !== turnId) return;
      if (method === "item/started" || method === "item/completed") {
        const item = record(params.item);
        if (item.type === "agentMessage" && typeof item.text === "string" && item.text.length <= 24_000) {
          if (method === "item/completed") lastText = item.text;
        } else if (!["agentMessage", "userMessage", "reasoning", "plan"].includes(String(item.type))) {
          result.reject(new Error("Codex 修订尝试使用工具"));
          void rpc.close();
        }
      } else if (method === "turn/completed") {
        if (turn.status === "completed") result.resolve(lastText);
        else result.reject(new Error("Codex 未完成文本修订"));
      }
    };
    rpc.onNotify = (method, params) => {
      if (params.threadId !== threadId || !["item/started", "item/completed", "turn/completed"].includes(method)) return;
      if (turnId) receive(method, params);
      else if (early.length < 64) early.push({ method, params });
    };
    const currentConfig = record(record(await rpc.request("config/read", { cwd: launch.cwd })).config);
    const currentRecipient = await recipientFor(rpc, launch, currentConfig);
    if (currentRecipient.fingerprint !== recipient.fingerprint || !authorized(currentRecipient.fingerprint)) return undefined;
    signal.throwIfAborted();
    const turn = record(record(await rpc.request("turn/start", {
      threadId,
      ...(input.effort && { effort: input.effort }),
      input: [{ type: "text", text: input.prompt, text_elements: [] }],
      outputSchema,
    })).turn);
    if (typeof turn.id !== "string" || !turn.id) throw new Error("Codex 未启动文本修订");
    turnId = turn.id;
    for (const event of early) receive(event.method, event.params);
    const output = record(JSON.parse(await result.promise));
    if (typeof output.text !== "string" || !output.text.trim() || output.text.length > 20_000) {
      throw new Error("Codex 未返回有效修订文本");
    }
    return output.text.trim();
  } finally {
    await rpc.close();
  }
}
