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

export const internalTaskProjectId = "internal-task-workspace";

const taskExecution = z.object({
  providerId: id, model: id.nullable().optional(), effort: id.nullable().optional(),
});
export type TaskExecution = z.infer<typeof taskExecution>;

export interface PermissionRequest {
  id: string;
  title: string;
  options: Array<{ id: string; label: string }>;
  kind?: "permission" | "question";
  allowText?: boolean;
}

export interface Task {
  id: string;
  projectId: string;
  title: string;
  description: string;
  cwd: string;
  stage: Stage;
  providerId?: string;
  execution?: TaskExecution | null;
  active: boolean;
  error?: string;
  permission?: PermissionRequest;
  createdAt: string;
  updatedAt: string;
  kind?: "chat";
  archived?: boolean;
  controls?: AgentControls;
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

export interface AgentOption {
  id: string;
  category?: string;
  label: string;
  current?: string;
  choices: Array<{ id: string; label: string }>;
}

export interface TaskOptions {
  model?: AgentOption;
  effort?: AgentOption;
  modelEfforts?: Array<{ model: string; effort?: AgentOption }>;
}

export interface AgentControls {
  options: AgentOption[];
  commands: Array<{ name: string; description?: string; kind?: "skill" }>;
  image?: boolean;
  resume?: boolean;
  context?: { used: number; total: number };
}

export interface TimelineItem {
  id: string;
  kind: "tool" | "thought" | "plan";
  title: string;
  text?: string;
  status?: string;
}

export interface Message {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  at: string;
  pending?: boolean;
  attachments?: ChatAttachment[];
  timeline?: TimelineItem;
}

export interface Conversation {
  task: Task;
  messages: Message[];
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

export interface Snapshot {
  host: { id: string; name: string };
  projects: Project[];
  tasks: Task[];
  providers: ProviderInfo[];
  chats?: Task[];
  capabilities?: {
    providerDetection?: boolean; providerSettings?: boolean; relaySettings?: boolean;
    optionalTaskTitle?: boolean; taskEditing?: boolean;
  };
  providerDefaults?: ProviderDefaults;
  defaultProvider?: string;
}

export const relayEndpointSchema = z.string().trim().max(512).transform((value, ctx) => {
  try {
    const url = new URL(value);
    if (/^wss?:\/\/[^@/?#\\\s]+\/?$/iu.test(value)) return url.origin;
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
]);
export type Connection = z.infer<typeof connectionSchema>;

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
  "board.get": z.object({}),
  "project.add": z.object({ name: label.optional(), path: text }),
  "provider.set": z.object({ providerId: id, config: providerConfig }),
  "provider.detect": z.object({ providerId: id.optional() }),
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
  "chat.create": z.object({ projectId: id, providerId: id, title: label.optional(), cwd: text.optional() }),
  "chat.history": z.object({ projectId: id, providerId: id, taskId: id.optional() }),
  "chat.adopt": z.object({ projectId: id, providerId: id, taskId: id.optional(), sessionId: id }),
  "chat.rename": z.object({ taskId: id, title: label }),
  "chat.archive": z.object({ taskId: id, archived: z.boolean() }),
  "chat.controls": z.object({ taskId: id }),
  "chat.option": z.object({ taskId: id, option: id, value: id }),
  "chat.terminal.open": z.object({ taskId: id }),
  "chat.terminal.input": z.object({ taskId: id, text: z.string().min(1).max(4096) }),
  "chat.terminal.close": z.object({ taskId: id }),
  "chat.terminal.newChat": z.object({ taskId: id }),
  "task.create": z.object({
    projectId: id.optional(), title: z.string().trim().max(180).optional(), description: text,
    cwd: text.optional(), execution: taskExecution.nullable().optional(),
  }),
  "task.update": z.object({
    taskId: id, projectId: id.nullable().optional(), title: z.string().trim().max(180).optional(), description: text,
    cwd: text.nullable().optional(), execution: taskExecution.nullable().optional(),
  }),
  "task.delete": z.object({ taskId: id }),
  "task.options": z.object({ projectId: id.optional(), cwd: text.optional(), providerId: id, model: id.optional() }),
  "task.get": z.object({ taskId: id }),
  "task.start": z.object({ taskId: id, providerId: id.optional() }),
  "task.message": z.object({ taskId: id, text, attachments: z.array(chatAttachment).max(3).optional() }),
  "task.cancel": z.object({ taskId: id }),
  "task.finish": z.object({ taskId: id }),
  "task.permission": z.object({ taskId: id, permissionId: id, optionId: id, answer: text.optional() }),
} as const;

export type Method = keyof typeof requests;
export type Params<M extends Method> = z.input<(typeof requests)[M]>;
export interface Results {
  "board.get": Snapshot;
  "project.add": Project;
  "provider.set": ProviderInfo;
  "provider.detect": ProviderInfo[];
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
  "task.update": Task;
  "task.delete": boolean;
  "task.options": TaskOptions;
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
  | { id: number; error: string }
  | { event: "board"; data: Snapshot }
  | { event: "conversation"; data: Conversation };

export function relayUrl(
  endpoint: string,
  serverId: string,
  role: "client" | "server",
  connectionId?: string,
): string {
  const url = new URL("/ws", endpoint);
  url.searchParams.set("serverId", serverId);
  url.searchParams.set("role", role);
  url.searchParams.set("v", "2");
  if (connectionId) url.searchParams.set("connectionId", connectionId);
  return url.toString();
}
