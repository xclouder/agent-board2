import { createHash } from "node:crypto";
import { record, type JsonRpcProcess, type Launch } from "./rpc.js";

// Compare effective connection identity without storing credentials in the library.
export function serverFingerprint(config: unknown) {
  const { enabled, environment_id, tool_timeout_sec, ...fields } = record(config);
  if (environment_id && environment_id !== "local") fields.environment_id = environment_id;
  if (tool_timeout_sec != null) fields.tool_timeout_sec = tool_timeout_sec;
  const text = JSON.stringify(fields, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  );
  return createHash("sha256").update(text).digest("hex");
}

export async function mcpOverrides(launch: Launch, rpc: JsonRpcProcess) {
  const policy = launch.roleMcp;
  if (!policy) return {};
  const config = record(record(await rpc.request("config/read", { cwd: launch.cwd })).config);
  if (!config.mcp_servers || typeof config.mcp_servers !== "object")
    throw new Error("无法读取当前 MCP 配置，已停止启动");
  const existing = record(config.mcp_servers);
  const overrides: Record<string, unknown> = Object.create(null);
  if (policy.mode === "only") for (const name of Object.keys(existing)) overrides[name] = { enabled: false };
  for (const server of policy.servers) {
    const { alias, native, tools } = server;
    if (!native && Object.hasOwn(existing, alias)) throw new Error("MCP 别名已被占用，请修改：" + alias);
    const prior = record(existing[alias]);
    if (native && (prior.enabled === false || serverFingerprint(prior) !== server.digest))
      throw new Error("原生 MCP 配置已变化或存在同名覆盖，请重新检查：" + alias);
    const allowed = prior.enabled_tools;
    if (
      tools.some(
        (name) =>
          (Array.isArray(allowed) && !allowed.includes(name)) ||
          (Array.isArray(prior.disabled_tools) && prior.disabled_tools.includes(name)),
      )
    )
      throw new Error("角色请求了未授权工具");
    overrides[alias] = { ...server.config, enabled: true, ...(tools.length && { enabled_tools: tools }) };
  }
  return { config: { mcp_servers: overrides } };
}

export async function verifyMcp(launch: Launch, rpc: JsonRpcProcess, threadId: string) {
  const policy = launch.roleMcp;
  if (!policy) return;
  for (let attempt = 0; attempt < 20; attempt++) {
    const ready = new Set<string>();
    let cursor: string | undefined;
    do {
      const response = record(
        await rpc.request("mcpServerStatus/list", { threadId, cursor, detail: "toolsAndAuthOnly" }, 10000),
      );
      if (!Array.isArray(response.data)) throw new Error("无法核实 MCP 工具清单");
      for (const server of response.data) {
        if (server.runtimeStatus === "disabled") continue;
        const spec = policy.servers.find((s) => s.alias === server.name);
        if (!spec && policy.mode === "only") throw new Error("执行器未隔离额外的 MCP：" + server.name);
        if (!spec || server.runtimeStatus !== "connected" || server.toolsError) continue;
        const tools = Object.keys(record(server.tools));
        if (
          spec.tools.length &&
          (tools.some((t) => !spec.tools.includes(t)) || spec.tools.some((t) => !tools.includes(t)))
        )
          throw new Error("MCP 工具与角色授权不匹配：" + server.name);
        ready.add(spec.alias);
      }
      cursor = typeof response.nextCursor === "string" ? response.nextCursor : undefined;
    } while (cursor);
    if (ready.size === policy.servers.length) return;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error("角色需要的 MCP 尚未连接，请检查认证和工具配置");
}
