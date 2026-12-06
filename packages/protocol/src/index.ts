import { Buffer } from "buffer";
import { z } from "zod";

const id = z.string().min(1).max(256);
const text = z.string().trim().min(1).max(100_000);
const label = z.string().trim().min(1).max(180);

export const stages = ["todo", "running", "review", "done"] as const;
export type Stage = typeof stages[number];

export interface Project {
  id: string;
  name: string;
  path: string;
}

export interface AgentQuestion {
  id: string;
  title: string;
  options: Array<{ id: string; label: string; description?: string }>;
  allowText?: boolean;
}

export interface PermissionRequest {
  id: string;
  title: string;
  options: Array<{ id: string; label: string }>;
  kind?: "permission" | "question";
  allowText?: boolean;
  questions?: AgentQuestion[];
}

export interface Task {
  id: string;
  projectId: string;
  title: string;
  description: string;
  cwd: string;
  stage: Stage;
  providerId?: string;
  active: boolean;
  error?: string;
  permission?: PermissionRequest;
  createdAt: string;
  updatedAt: string;
  kind?: "chat";
  archived?: boolean;
  controls?: AgentControls;
  chatApproval?: ProviderApproval;
  selectedOptions?: Record<string, string>;
  terminal?: { active: boolean; transcript: string };
  nativeConversationPending?: boolean;
}

export const chatAttachment = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("image"), name: label, mimeType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]), data: z.string().min(1).max(2_800_000).regex(/^[A-Za-z0-9+/]+={0,2}$/u) }),
  z.object({ kind: z.literal("text"), name: label, text: z.string().max(100_000) }),
  z.object({ kind: z.literal("reference"), name: label, path: text }),
]);
export type ChatAttachment = z.infer<typeof chatAttachment>;
const attachments = z.array(chatAttachment).max(3);
const chatDraft = z.object({ text: z.string().trim().max(100_000), attachments: attachments.optional() })
  .refine((draft) => Boolean(draft.text || draft.attachments?.length), "请输入消息或添加附件");
export interface QueuedMessage {
  id: string;
  text: string;
  attachments?: ChatAttachment[];
}

export interface AgentOption {
  id: string;
  category?: "model";
  label: string;
  current?: string;
  choices: Array<{ id: string; label: string }>;
}

export interface AgentControls {
  options: AgentOption[];
  commands: Array<{ name: string; description?: string; kind?: "skill" }>;
  image?: boolean;
  resume?: boolean;
  steer?: boolean;
  fork?: boolean;
  rewind?: boolean;
  goal?: { objective: string; status: string } | null;
  usage?: Array<{ label: string; usedPercent: number; resetsAt?: number }>;
  context?: { used: number; total: number };
}

export interface TimelineItem {
  id: string;
  kind: "tool" | "thought" | "plan" | "worker" | "file";
  title: string;
  text?: string;
  status?: string;
  paths?: string[];
}

export interface Message {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  at: string;
  pending?: boolean;
  nativeTurnId?: string;
  attachments?: ChatAttachment[];
  timeline?: TimelineItem;
}

export interface Conversation {
  task: Task;
  messages: Message[];
  queued?: QueuedMessage[];
  queuePaused?: boolean;
  sideView?: "chat" | "terminal";
}

export interface ConversationPage extends Conversation {
  start: number;
  total: number;
  epoch: number;
}

export interface NativeConversation {
  id: string;
  title: string;
  updatedAt?: string;
}

const providerSurface = z.enum(["chat", "cli"]);
const providerApproval = z.enum(["manual", "automatic", "full-access", "own", "accept-edits"]);
export type ProviderApproval = z.infer<typeof providerApproval>;
export const providerDefaults = z.object({
  surface: providerSurface.optional(), approval: providerApproval.optional(),
  fallbackApproval: z.enum(["own", "full-access"]).optional(),
  codexHistoryHome: z.string().trim().max(8192).nullable().optional(),
});
export type ProviderDefaults = z.infer<typeof providerDefaults>;

export const providerConfig = z.object({
  enabled: z.boolean().optional(),
  command: z.string().min(1).nullable().optional(),
  args: z.array(z.string()).max(128).nullable().optional(),
  launchArgs: z.array(z.string()).max(128).optional(),
  env: z.record(z.string().regex(/^[^=\u0000]+$/), z.string()).optional(),
  surface: providerSurface.nullable().optional(),
  approval: providerApproval.nullable().optional(),
});
export type ProviderConfig = z.infer<typeof providerConfig>;

export interface ProviderInfo {
  id: string;
  name: string;
  enabled: boolean;
  command: string;
  args: string[];
  defaultCommand?: string;
  defaultArgs?: string[];
  launchArgs?: string[];
  envKeys: string[];
  default?: boolean;
  surface?: "chat" | "cli";
  approval?: ProviderApproval;
  approvalOverride?: ProviderApproval;
  automaticApproval?: boolean;
  acceptEditsApproval?: boolean;
  terminal?: boolean;
  installUrl?: string;
  detection?: { installed: boolean; path?: string; version?: string; chat: boolean; detail?: string };
  accountSupport?: "isolated" | "provider" | "antigravity";
  nativeHistory?: boolean;
}

export interface ProviderAccount {
  id: string;
  label: string;
  status: "ready" | "pending" | "error";
}

export interface ProviderAccounts {
  providerId: string;
  selected?: string;
  accounts: ProviderAccount[];
  signIn?: { accountId: string; url?: string; code?: string; message?: string };
}

export const antigravityChatAuth = z.discriminatedUnion("method", [
  z.object({ method: z.literal("oauth-personal") }),
  z.object({ method: z.literal("oauth-business"), gcpProject: z.string().trim().min(1).max(255), gcpLocation: z.string().trim().min(1).max(255) }),
  z.object({ method: z.literal("gemini-api-key") }),
  z.object({ method: z.literal("agent-platform"), gcpProject: z.string().trim().max(255).optional(), gcpLocation: z.string().trim().max(255).optional() }),
]);
export type AntigravityChatAuth = z.infer<typeof antigravityChatAuth>;

export interface AntigravityChatAccount {
  auth: AntigravityChatAuth;
  savedKey: boolean;
  environmentKey: boolean;
  flow?: {
    id?: string;
    url?: string;
    phase: "starting" | "waiting" | "verifying" | "signedIn" | "failed" | "expired" | "cancelled";
    error?: string;
  };
}

// This is the encrypted client/daemon RPC protocol, independent of Relay routing.
export const rpcVersions = { min: 1, max: 2 } as const;
export const legacyRpcVersions = { min: 1, max: 1 } as const;
export const rpcVersionRange = z.object({
  min: z.number().int().positive(),
  max: z.number().int().positive(),
}).refine(({ min, max }) => min <= max);
export type RpcVersionRange = z.infer<typeof rpcVersionRange>;
export type UpgradeSide = "client" | "daemon";

export function negotiateRpc(client: RpcVersionRange, daemon: RpcVersionRange): number | UpgradeSide {
  if (client.max < daemon.min) return "client";
  if (daemon.max < client.min) return "daemon";
  return Math.min(client.max, daemon.max);
}

export function protocolUpgradeMessage(side: UpgradeSide) {
  return side === "client"
    ? "此机器需要更新的 AgentBoard2 客户端。请检查客户端更新。"
    : "此机器的 AgentBoard2 daemon 版本过旧。请在该机器上更新 AgentBoard2。";
}

export const rpcV2Methods: ReadonlySet<string> = new Set([
  "chat.page", "chat.send", "chat.queue.edit", "chat.queue.move", "chat.queue.remove",
  "chat.queue.send", "chat.queue.resume", "chat.question", "chat.find",
  "chat.fork", "chat.rewind", "chat.continue", "chat.session.info", "chat.file", "chat.approval", "chat.goal", "chat.handoff", "chat.switchProvider", "chat.terminal.history",
]);

export interface Snapshot {
  host: { id: string; name: string };
  rpc?: { version: number; supported: RpcVersionRange; localBuild?: string };
  projects: Project[];
  tasks: Task[];
  providers: ProviderInfo[];
  chats?: Task[];
  capabilities?: { providerDetection?: boolean; providerSettings?: boolean; providerModels?: boolean; chatProviderSwitch?: boolean; relaySettings?: boolean };
  providerDefaults?: ProviderDefaults;
  defaultProvider?: string;
}

export const relayEndpointSchema = z.string().trim().max(512).transform((value, ctx) => {
  try {
    if (/^wss?:\/\/[^@/?#\\\s]+\/?$/iu.test(value)) {
      const origin = new URL(value.replace(/^wss?/iu, (scheme) => scheme.length === 3 ? "https" : "http")).origin;
      if (origin) return origin.replace(/^http/u, "ws");
    }
  } catch { /* Report the same validation error for malformed URLs. */ }
  ctx.addIssue({ code: "custom", message: "Relay 地址只能包含 ws/wss 协议、主机和端口" });
  return z.NEVER;
});

const relayConnection = z.object({
  kind: z.literal("relay"),
  url: z.url({ protocol: /^wss?$/ }),
  serverId: id,
  publicKey: id,
  token: id,
});
export const connectionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("direct"), url: z.url({ protocol: /^wss?$/ }), token: id }),
  relayConnection,
  relayConnection.omit({ token: true }).extend({
    kind: z.literal("relayGroup"), groupId: z.string().min(1).max(128), ticket: z.string().min(1).max(2048),
  }),
]);
export type Connection = z.infer<typeof connectionSchema>;

export * from "./relay-groups.js";

export interface RelayPairing {
  name: string;
  connection: Extract<Connection, { kind: "relay" }>;
}

export const relayPairingSchema = z.object({
  name: label,
  connection: relayConnection,
});

export const relaySettingsSchema = z.object({
  endpoint: relayEndpointSchema.optional(),
  publicEndpoint: relayEndpointSchema.optional(),
}).refine(({ endpoint, publicEndpoint }) => endpoint || !publicEndpoint, "请先设置 Relay 地址");
export type RelaySettings = z.infer<typeof relaySettingsSchema>;

export interface RelayStatus extends RelaySettings {
  managed: boolean;
  connected: boolean;
  groupCreationAuthorized?: boolean;
  pairing?: RelayPairing;
}

export const pairingLinkPrefix = "agentboard2://pair#offer=";

export function createPairingLink(pairing: RelayPairing): string {
  return pairingLinkPrefix + Buffer.from(JSON.stringify(pairing), "utf8").toString("base64")
    .replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

export function parsePairingInput(input: string): RelayPairing {
  const value = input.trim();
  try {
    if (value.length > 16_384) throw new Error();
    let json = value;
    if (value.startsWith(pairingLinkPrefix)) {
      const offer = value.slice(pairingLinkPrefix.length);
      if (!/^[\w-]+$/u.test(offer)) throw new Error();
      json = Buffer.from(offer, "base64").toString("utf8");
    }
    const pairing = relayPairingSchema.parse(JSON.parse(json));
    pairing.connection.url = relayEndpointSchema.parse(pairing.connection.url);
    return pairing;
  } catch {
    throw new Error("配对链接或 JSON 无效，请从主机的 Relay 设置复制完整链接。");
  }
}

export const requests = {
  "relay.groups": z.object({}),
  "relay.group.create": z.object({ name: z.string().trim().min(1).max(80), creationKey: z.string().min(16).max(256).optional() }),
  "relay.group.join": z.object({ link: z.string().max(16_384) }),
  "relay.group.leave": z.object({ groupId: z.string().min(1).max(128) }),
  "board.get": z.object({}),
  "project.add": z.object({ name: label.optional(), path: text }),
  "provider.set": z.object({ providerId: id, config: providerConfig }),
  "provider.detect": z.object({ providerId: id.optional() }),
  "provider.models": z.object({ providerId: id }),
  "provider.default": z.object({ providerId: id.optional() }),
  "provider.defaults": providerDefaults,
  "provider.environment": z.object({
    providerId: id, name: z.string().trim().regex(/^[^=\u0000\s]+$/u).max(256), value: z.string().max(100_000).optional(),
  }),
  "provider.accounts": z.object({ providerId: id }),
  "provider.account.add": z.object({ providerId: id, label }),
  "provider.account.select": z.object({ providerId: id, accountId: id.optional() }),
  "provider.account.remove": z.object({ providerId: id, accountId: id }),
  "provider.account.rename": z.object({ providerId: id, accountId: id, label }),
  "provider.antigravity.auth": z.object({}),
  "provider.antigravity.configure": z.object({
    auth: antigravityChatAuth, apiKey: z.string().trim().min(1).max(4096).regex(/^\S+$/u).nullable().optional(),
  }),
  "provider.antigravity.login": z.object({}),
  "provider.antigravity.answer": z.object({ flowId: id, answer: z.string().trim().min(1).max(16_384) }),
  "provider.antigravity.cancel": z.object({ flowId: id }),
  "project.files": z.object({ projectId: id, taskId: id.optional(), query: z.string().max(180) }),
  "chat.terminal.history": z.object({ taskId: id, sessionId: id.optional() }),
  "chat.file": z.object({ taskId: id, path: text }),
  "chat.approval": z.object({ taskId: id, approval: providerApproval.nullable() }),
  "chat.goal": z.object({ taskId: id, action: z.enum(["set", "pause", "resume", "clear"]), objective: z.string().trim().min(1).max(8000).optional() }),
  "chat.handoff": z.object({ taskId: id, providerId: id }),
  "chat.switchProvider": z.object({ taskId: id, providerId: id, model: id.optional() }),
  "chat.page": z.object({ taskId: id, before: z.number().int().nonnegative().optional() }),
  "chat.find": z.object({ taskId: id, query: z.string().trim().min(1).max(180), before: z.number().int().nonnegative().optional() }),
  "chat.send": z.object({ taskId: id, messageId: id, draft: chatDraft, intent: z.enum(["queue", "steer"]).optional() }),
  "chat.queue.edit": z.object({ taskId: id, messageId: id, draft: chatDraft }),
  "chat.queue.move": z.object({ taskId: id, messageId: id, direction: z.enum(["up", "down"]) }),
  "chat.queue.remove": z.object({ taskId: id, messageId: id }),
  "chat.queue.send": z.object({ taskId: id, messageId: id }),
  "chat.queue.resume": z.object({ taskId: id }),
  "chat.question": z.object({ taskId: id, permissionId: id, answers: z.record(id, z.string().max(16_384)) }),
  "chat.fork": z.object({ taskId: id, messageId: id.optional(), projectId: id.optional() }),
  "chat.rewind": z.object({ taskId: id, messageId: id }),
  "chat.continue": z.object({ taskId: id, surface: z.enum(["chat", "terminal"]) }),
  "chat.session.info": z.object({ taskId: id }),
  "chat.create": z.object({ projectId: id, providerId: id, title: label.optional(), cwd: text.optional() }),
  "chat.history": z.object({ projectId: id, providerId: id, taskId: id.optional() }),
  "chat.adopt": z.object({ projectId: id, providerId: id, taskId: id.optional(), sessionId: id, copy: z.boolean().optional(), surface: z.enum(["chat", "terminal"]).optional() }),
  "chat.rename": z.object({ taskId: id, title: label }),
  "chat.archive": z.object({ taskId: id, archived: z.boolean() }),
  "chat.controls": z.object({ taskId: id }),
  "chat.option": z.object({ taskId: id, option: id, value: id }),
  "chat.terminal.open": z.object({ taskId: id }),
  "chat.terminal.input": z.object({ taskId: id, text: z.string().min(1).max(4096) }),
  "chat.terminal.close": z.object({ taskId: id }),
  "chat.terminal.newChat": z.object({ taskId: id }),
  "task.create": z.object({ projectId: id, title: label, description: text, cwd: text.optional() }),
  "task.get": z.object({ taskId: id }),
  "task.start": z.object({ taskId: id, providerId: id }),
  "task.message": z.object({ taskId: id, text, attachments: z.array(chatAttachment).max(3).optional() }),
  "task.cancel": z.object({ taskId: id }),
  "task.finish": z.object({ taskId: id }),
  "task.permission": z.object({ taskId: id, permissionId: id, optionId: id, answer: text.optional() }),
} as const;

export type Method = keyof typeof requests;
export type Params<M extends Method> = z.input<(typeof requests)[M]>;
export interface Results {
  "relay.groups": import("./relay-groups.js").RelayGroupSession[];
  "relay.group.create": import("./relay-groups.js").RelayGroupSession;
  "relay.group.join": import("./relay-groups.js").RelayGroupSession;
  "relay.group.leave": boolean;
  "board.get": Snapshot;
  "project.add": Project;
  "provider.set": ProviderInfo;
  "provider.detect": ProviderInfo[];
  "provider.models": Pick<AgentOption, "choices" | "current">;
  "provider.default": ProviderInfo[];
  "provider.defaults": ProviderDefaults;
  "provider.environment": ProviderInfo;
  "provider.accounts": ProviderAccounts;
  "provider.account.add": ProviderAccounts;
  "provider.account.select": ProviderAccounts;
  "provider.account.remove": ProviderAccounts;
  "provider.account.rename": ProviderAccounts;
  "provider.antigravity.auth": AntigravityChatAccount;
  "provider.antigravity.configure": AntigravityChatAccount;
  "provider.antigravity.login": AntigravityChatAccount;
  "provider.antigravity.answer": AntigravityChatAccount;
  "provider.antigravity.cancel": AntigravityChatAccount;
  "project.files": string[];
  "chat.terminal.history": { messages: Message[]; candidates: NativeConversation[]; sessionId?: string };
  "chat.file": ChatAttachment;
  "chat.approval": Task;
  "chat.goal": AgentControls;
  "chat.handoff": Task;
  "chat.switchProvider": Task;
  "chat.page": ConversationPage;
  "chat.find": { matches: Array<{ id: string; excerpt: string; index: number }>; next?: number };
  "chat.send": Task;
  "chat.queue.edit": Task;
  "chat.queue.move": Task;
  "chat.queue.remove": Task;
  "chat.queue.send": Task;
  "chat.queue.resume": Task;
  "chat.question": Task;
  "chat.fork": Task;
  "chat.rewind": Task;
  "chat.continue": Task;
  "chat.session.info": { id?: string; cwd: string; providerId?: string };
  "chat.create": Task;
  "chat.history": NativeConversation[];
  "chat.adopt": Task;
  "chat.rename": Task;
  "chat.archive": Task;
  "chat.controls": AgentControls;
  "chat.option": AgentControls;
  "chat.terminal.open": Task;
  "chat.terminal.input": Task;
  "chat.terminal.close": Task;
  "chat.terminal.newChat": Task;
  "task.create": Task;
  "task.get": Conversation;
  "task.start": Task;
  "task.message": Task;
  "task.cancel": Task;
  "task.finish": Task;
  "task.permission": Task;
}

export const requestEnvelope = z.object({
  id: z.number().int().nonnegative(),
  method: z.string(),
  params: z.unknown(),
});

export type ServerFrame =
  | { id: number; result: unknown }
  | { id: number; error: string; upgrade?: UpgradeSide }
  | { event: "board"; data: Snapshot }
  | { event: "conversation"; data: Conversation; dirtyIndex?: number }
  | { event: "chat.page"; data: ConversationPage };

export function relayUrl(
  endpoint: string,
  serverId: string,
  role: "client" | "server",
  connectionId?: string,
): string {
  const params = new URLSearchParams();
  params.set("serverId", serverId);
  params.set("role", role);
  params.set("v", "2");
  if (connectionId) params.set("connectionId", connectionId);
  return `${relayEndpointSchema.parse(endpoint)}/ws?${params}`;
}
