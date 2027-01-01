import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// Keep credentials in the worker. Never follow SSO redirects carrying custom headers.
export async function connect(settings) {
  const file = settings.config || join(process.env.TAPD_CLI_CONFIG_DIR || join(homedir(), ".tapd-cli"), "config.json");
  let token = process.env.TAPD_MCP_ACCESS_TOKEN;
  if (settings.config || !token) {
    try { token = JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, "")).access_token; }
    catch { throw new Error("无法读取 TAPD CLI 配置。请运行 tapd auth login 或检查配置文件路径。"); }
  }
  if (!token) throw new Error("请先运行 tapd auth login 登录 TAPD");
  const version = "2025-03-26";
  let id = 0, session;
  async function rpc(method, params, notification = false) {
    const requestId = notification ? undefined : ++id;
    const res = await fetch("https://mcp-idc.tapd.woa.com/mcp/", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(25_000),
      headers: { Accept: "application/json, text/event-stream", "Content-Type": "application/json",
        "MCP-Protocol-Version": version, "X-Tapd-Access-Token": token,
        ...(session && { "Mcp-Session-Id": session }) },
      body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
    }).catch(() => { throw new Error("无法连接 TAPD，请检查公司网络和登录状态"); });
    if (!res.ok) throw new Error("TAPD HTTP " + res.status + "，请检查内网连接和登录状态");
    session = res.headers.get("Mcp-Session-Id") || session;
    const body = await res.text();
    if (notification) return;
    const payload = res.headers.get("Content-Type")?.includes("text/event-stream")
      ? body.split(/\r?\n\r?\n/).map(event => event.split(/\r?\n/).filter(line => line.startsWith("data:"))
        .map(line => line.slice(5)).join("\n")).filter(Boolean).map(line => JSON.parse(line)).find(entry => entry.id === requestId)
      : JSON.parse(body);
    if (!payload?.result || payload.error) throw new Error("TAPD 请求失败，请检查登录和项目权限");
    return payload.result;
  }
  await rpc("initialize", { protocolVersion: version, capabilities: {}, clientInfo: { name: "agentboard2-tapd", version: "1.0" } });
  await rpc("notifications/initialized", {}, true);
  return async (name, args) => {
    const result = await rpc("tools/call", { name: "proxy_execute_tool", arguments: { tool_name: name, tool_args: args } });
    const text = result.content?.[0]?.text?.trim() || "";
    if (/^(未查询到符合条件的缺陷记录|没有找到符合条件的迭代|暂无待办缺陷|没有待办缺陷)/.test(text)) return [];
    if (!result.isError) {
      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed) || Array.isArray(parsed?.data)) return parsed;
      } catch {}
    }
    throw new Error("TAPD " + name + " 查询失败，请检查 TAPD CLI 登录状态、项目 ID 和访问权限");
  };
}

// Same authenticated detail endpoint and login error semantics as TapdDebuger/tapd-bug-logs.py.
export async function webDescription(directory, workspace, id) {
  const cookie = process.env.TAPD_COOKIE || (await readFile(join(directory, "tapd_cookie.txt"), "utf8")).trim();
  const url = new URL("https://tapd.tencent.com/api/entity/workitems/get_workitem_description");
  url.search = new URLSearchParams({ workspace_id: workspace, entity_id: id, entity_type: "bug" });
  const response = await fetch(url, { headers: { Cookie: cookie, Referer: url.origin + "/", "X-Requested-With": "XMLHttpRequest" },
    redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error("TAPD 网页请求失败");
  const { meta, data } = await response.json();
  if (!["0", "200"].includes(String(meta?.code ?? 0)) || !data) throw new Error("TAPD 网页登录已过期");
  return data.description;
}
