import { realpathSync } from "node:fs";
import { stat } from "node:fs/promises";
import { chatPlanDocumentText, type Message, type NativeConversation, type ResumeConversationPreview } from "@agentboard2/protocol";
import { record, JsonRpcProcess, type Launch } from "./rpc.js";

export type NativeMessage = Omit<Message, "id" | "at" | "pending"> & { at?: string };
export type NativeSearchLine = { role: "user" | "assistant"; text: string };
export type NativeConversationLog = { path: string; dev: bigint; ino: bigint; birthtimeNs: bigint };

export async function conversationLogIdentity(path: string): Promise<NativeConversationLog | undefined> {
  const info = await stat(path, { bigint: true }).catch(() => undefined);
  if (info?.isFile()) return { path, dev: info.dev, ino: info.ino, birthtimeNs: info.birthtimeNs };
}

export function sameConversationLog(expected: NativeConversationLog,
  actual: Pick<NativeConversationLog, "dev" | "ino" | "birthtimeNs"> | undefined) {
  return actual?.dev === expected.dev && actual.ino === expected.ino && actual.birthtimeNs === expected.birthtimeNs;
}

function excerpt(text: string, limit: number) {
  if (text.length <= limit) return text;
  const last = text.charCodeAt(limit - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit) + "…";
}

export function createConversationPreview(title: string, fullPrompt = false) {
  const result: ResumeConversationPreview = { recent: [] };
  const promptLimit = fullPrompt ? 256 * 1024 : 600;
  const normalize = (text: string) => text.trim().replace(/\s+/gu, " ").toLowerCase();
  const titleText = normalize(title);
  let lastText: string | undefined;
  let lastRole: NativeSearchLine["role"] | undefined;
  function captureFirstPrompt(text: string) {
    if (!result.firstPrompt && text) result.firstPrompt = excerpt(text, promptLimit);
  }
  return {
    result,
    captureFirstPrompt,
    add(message: Pick<NativeMessage, "role" | "text" | "timeline">, capturePrompt = true) {
      const plan = chatPlanDocumentText(message.timeline);
      const role = plan ? "assistant" : message.role;
      const text = plan ?? (message.timeline ? "" : message.text);
      if ((role !== "assistant" && role !== "user") || !text.trim()) return;
      const preview = text.trim();
      const snippet = excerpt(preview, 600);
      if (capturePrompt && role === "user") captureFirstPrompt(preview);
      const normalized = normalize(snippet);
      if (role === "user" && (normalized === titleText ||
          (titleText.length >= 24 && normalized.startsWith(titleText)))) return;
      if (lastRole === role && lastText === normalized) return;
      lastRole = role;
      lastText = normalized;
      result.recent.push({ role, excerpt: snippet });
      if (result.recent.length > 3) result.recent.shift();
    },
  };
}

export function historyTimestamp(value: unknown): string | undefined {
  const stamp = typeof value === "number" ? value * 1000 : typeof value === "string" ? Date.parse(value) : NaN;
  if (Number.isFinite(stamp) && Math.abs(stamp) <= 8.64e15) return new Date(stamp).toISOString();
}

export function agentClientInfo() {
  return { name: "agentboard2", title: "AgentBoard2", version: "0.0.15" };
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

export type NativeHistorySelection = {
  limit?: number;
  ids?: ReadonlySet<string>;
  exclude?: ReadonlySet<string>;
  signal?: AbortSignal;
  onPartial?(error: unknown): void;
};
export type NativeHistoryRow = NativeConversation & { titleFromPreview?: true };

export async function listNativeConversations(launch: Launch, native: "codex" | "acp", signal?: AbortSignal,
  includePreview = false, selection?: NativeHistorySelection): Promise<NativeHistoryRow[]> {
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
    return await readNativeConversationRows(rpc, launch.cwd, codex, includePreview, selection && { ...selection, signal });
  } finally { await rpc.close(); }
}

export async function readNativeConversationRows(rpc: Pick<JsonRpcProcess, "request">, cwd: string, codex: boolean,
  includePreview = false, selection?: NativeHistorySelection): Promise<NativeHistoryRow[]> {
  const limit = selection?.limit ?? (selection?.ids ? selection.ids.size : 50);
  const rows: NativeHistoryRow[] = [];
  const seen = new Set<string>();
  const cursors = new Set<string>();
  const workspaces = new Map<string, boolean>();
  let cursor: string | undefined;
  for (let page = 0; (selection || page < 4) && rows.length < limit; page++) {
    let response: Record<string, unknown>;
    try {
      selection?.signal?.throwIfAborted();
      response = record(await rpc.request(codex ? "thread/list" : "session/list", {
        cwd, ...(cursor ? { cursor } : {}),
        ...(codex ? { limit: 50, sortKey: "updated_at", sourceKinds: ["cli", "exec"] } : {}),
      }, 15_000));
    } catch (error) {
      if (!selection?.onPartial || !rows.length) throw error;
      selection.onPartial(error);
      break;
    }
    const values = codex ? response.data : response.sessions;
    for (const row of Array.isArray(values) ? values.map(record) : []) {
      const id = codex ? row.id : row.sessionId;
      if (typeof id !== "string" || !id || id.length > 256 || typeof row.cwd !== "string" ||
          seen.has(id) || selection?.exclude?.has(id) || (selection?.ids && !selection.ids.has(id))) continue;
      let workspaceMatches = workspaces.get(row.cwd);
      if (workspaceMatches === undefined) {
        workspaceMatches = sameWorkspace(row.cwd, cwd);
        workspaces.set(row.cwd, workspaceMatches);
      }
      if (!workspaceMatches) continue;
      seen.add(id);
      const explicit = [row.title, row.name].find((item): item is string => typeof item === "string" && !!item.trim());
      const prompt = typeof row.preview === "string" ? row.preview.trim() : "";
      const createdAt = historyTimestamp(row.createdAt);
      rows.push({
        id, title: (explicit?.trim() || prompt || id).slice(0, 180),
        ...(!explicit && prompt && { titleFromPreview: true as const }),
        ...(createdAt && { createdAt }),
        ...(typeof row.messageCount === "number" && Number.isSafeInteger(row.messageCount) && row.messageCount >= 0 &&
          { messageCount: row.messageCount }),
        updatedAt: historyTimestamp(row.updatedAt),
        preview: includePreview && typeof row.preview === "string" ? row.preview.trim().slice(0, 400) : undefined,
      });
    }
    const next = response.nextCursor;
    if (typeof next !== "string" || !next) break;
    if (cursors.has(next)) {
      selection?.onPartial?.(new Error("Provider repeated a history cursor"));
      break;
    }
    cursors.add(next);
    cursor = next;
  }
  return rows.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")).slice(0, limit);
}
