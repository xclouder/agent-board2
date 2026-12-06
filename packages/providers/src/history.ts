import { realpathSync } from "node:fs";
import { record, JsonRpcProcess, type Launch } from "./rpc.js";

export type NativeMessage = { role: "user" | "assistant"; text: string; nativeTurnId?: string };

export function compactHistory(messages: NativeMessage[]): NativeMessage[] {
  return messages.filter(({ text }) => text.trim()).slice(-100)
    .map(({ role, text, nativeTurnId }) => ({ role, text: text.slice(0, 16_000), ...(nativeTurnId && { nativeTurnId }) }));
}
import type { NativeConversation } from "@agentboard2/protocol";

export function agentClientInfo() {
  return { name: "agentboard2", title: "AgentBoard2", version: "0.0.1" };
}

export async function initializeAcp(rpc: JsonRpcProcess, authMethod?: string): Promise<Record<string, unknown>> {
  const init = record(await rpc.request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: agentClientInfo() }));
  if (init.protocolVersion !== 1) throw new Error("Unsupported ACP protocol version");
  if (authMethod) {
    const methods = Array.isArray(init.authMethods) ? init.authMethods.map(record) : [];
    if (!methods.some(({ id }) => id === authMethod)) throw new Error("当前 Agent 版本不支持所选 Chat 登录方式");
    try { await rpc.request("authenticate", { methodId: authMethod }); }
    catch { throw new Error("Chat 登录失败，请检查所选账户和凭据"); }
  }
  return init;
}

export async function initializeCodex(rpc: JsonRpcProcess): Promise<void> {
  await rpc.request("initialize", { clientInfo: agentClientInfo(), capabilities: { experimentalApi: true } });
  rpc.notify("initialized");
}

export function sameWorkspace(left: string, right: string): boolean {
  try {
    const a = realpathSync(left);
    const b = realpathSync(right);
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch { return false; }
}

export async function listNativeConversations(launch: Launch, native: "codex" | "acp", signal?: AbortSignal): Promise<NativeConversation[]> {
  const codex = native === "codex";
  const rpc = new JsonRpcProcess(launch, !codex, signal);
  try {
    if (codex) await initializeCodex(rpc);
    else {
      const init = await initializeAcp(rpc, launch.authMethod);
      const capabilities = record(init.agentCapabilities);
      const session = record(capabilities.sessionCapabilities);
      if (!session.list || (!session.resume && !capabilities.loadSession)) {
        throw new Error("该 Agent 版本未提供可接续的 CLI 会话列表");
      }
    }
    const rows: NativeConversation[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 4 && rows.length < 50; page++) {
      const response = record(await rpc.request(codex ? "thread/list" : "session/list", {
        cwd: launch.cwd, ...(cursor ? { cursor } : {}),
        ...(codex ? { limit: 50, sortKey: "updated_at", sourceKinds: ["cli", "exec"] } : {}),
      }, 15_000));
      const values = codex ? response.data : response.sessions;
      for (const row of Array.isArray(values) ? values.map(record) : []) {
        const id = codex ? row.id : row.sessionId;
        if (typeof id !== "string" || !id || id.length > 256 || typeof row.cwd !== "string" ||
            !sameWorkspace(row.cwd, launch.cwd) || rows.some((item) => item.id === id)) continue;
        const title = [row.title, row.name, row.preview].find((item) => typeof item === "string" && item.trim());
        const stamp = typeof row.updatedAt === "number" ? row.updatedAt * 1000 :
          typeof row.updatedAt === "string" ? Date.parse(row.updatedAt) : Number.NaN;
        const date = new Date(stamp);
        rows.push({
          id, title: typeof title === "string" ? title.trim().slice(0, 180) : id.slice(0, 180),
          updatedAt: Number.isNaN(date.getTime()) ? undefined : date.toISOString(),
        });
      }
      const next = response.nextCursor;
      if (typeof next !== "string" || !next || next === cursor) break;
      cursor = next;
    }
    return rows.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")).slice(0, 50);
  } finally { await rpc.close(); }
}
