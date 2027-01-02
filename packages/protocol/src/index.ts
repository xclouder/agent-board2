export * from "./team-canvas.js";
import {canvasSchema,type TeamCanvas,type CanvasRun} from "./team-canvas.js";
import { Buffer } from "buffer";
import { z } from "zod";
import { sourceConfig, type SourceConfig, libraryChange, type Library, type RoleLock, roleConfig } from "./library.js";
export * from "./library.js";
import { makeTeamTools } from "./team-tools.js";
export * from "./agent-ui.js";
export * from "./chat-file-link.js";
import type { WorkspacePullRequestDiscussionUpdate, WorkspacePullRequestFileView, WorkspacePullRequestFileViews,
  WorkspacePullRequestOverview, WorkspacePullRequestSection, WorkspacePullRequestTarget } from "./pull-request.js";
export * from "./pull-request.js";
import type { ChatOutlineEntry } from "./chat-outline.js";
export * from "./chat-outline.js";
import type { ChatFindPage } from "./chat-find.js";
export * from "./chat-find.js";
export * from "./chat-turns.js";
export * from "./chat-plan.js";
export * from "./workspace-diff.js";
import { dictationTerm, dictationTermChange, MAX_DICTATION_TERMS, type DictationTerm } from "./dictation-words.js";
export * from "./dictation-words.js";
import { chatBrowserRequest, type ChatBrowserResult } from "./chat-browser.js";
export * from "./chat-browser.js";
import { previewRequest, type PreviewReply } from "./port-preview.js";
export * from "./port-preview.js";
import type { LinkPreviewResult } from "./chat-link-preview.js";
export * from "./chat-link-preview.js";
import type { GitHubLinkPreviewResult, GitHubLinkRepository } from "./github-link-preview.js";
export * from "./github-link-preview.js";

export const workspaceFileLimit = 2_000_000;
export const workspaceImageLimit = 20_000_000;
export function workspaceSizeError(size: number, action: "预览" | "编辑", limit = workspaceFileLimit) {
  return `文件大小为 ${size.toLocaleString("en-US")} 字节，超过${action}上限 ${limit / 1_000_000} MB`;
}

const id = z.string().min(1).max(256);
const text = z.string().trim().min(1).max(100_000);
const label = z.string().trim().min(1).max(180);
const chatQuickCommand = z.object({ id, label, providerId: id, prompt: text, scope: z.enum(["project", "global"]) });
export type ChatQuickCommand = z.infer<typeof chatQuickCommand> & { revision: string };
export type ChatQuickCommandSummary = Omit<ChatQuickCommand, "prompt"> & { preview?: string };
function inQuickCommandProject<T extends z.ZodRawShape>(fields: T) {
  return z.union([z.object({ ...fields, taskId: id }), z.object({ ...fields, projectId: id })]);
}
const workspaceGitHubRepository = z.object({
  owner: z.string().max(39).regex(/^[a-z0-9][a-z0-9-]*$/iu),
  name: z.string().max(100).regex(/^(?!\.{1,2}$)[a-z0-9_.-]+$/iu),
});
const workspacePullRequestTarget = z.object({ repository: workspaceGitHubRepository, number: z.number().int().min(1).max(2_147_483_647) });
const workspacePrThread = z.string().max(256).regex(/^[A-Za-z0-9_+/=-]+$/u);
const workspacePrComment = z.string().trim().min(1).max(8000).refine((value) => !value.includes("\0"));
const workspacePrOid = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu);
const workspacePrRevision = { headOid: workspacePrOid, baseOid: workspacePrOid.optional() };
const workspacePrPath = z.string().min(1).max(4096).refine((path) => !path.includes("\0") &&
  !path.split("/").some((part) => part === "" || part === "." || part === ".."));
const workspacePrFile = { taskId: id, target: workspacePullRequestTarget, ...workspacePrRevision,
  path: workspacePrPath, page: z.number().int().min(1).max(100) };

export const stages = ["todo", "running", "review", "done"] as const;
export type Stage = typeof stages[number];

export interface Project {
  id: string;
  name: string;
  path: string;
  logicalId?: string;
  dictationTerms?: readonly DictationTerm[];
}

export const logicalProjectId = (project: Pick<Project, "id" | "logicalId">, hostId: string) =>
  project.logicalId ?? JSON.stringify([hostId, project.id]);

export interface AgentQuestion {
  formTitle?: string;
  checkbox?: boolean;
  id: string;
  title: string;
  options: Array<{ id: string; label: string; description?: string }>;
  allowText?: boolean;
}

// Multiple choice is expanded into yes/no questions for older clients.
const formLabel = z.string().trim().min(1).max(512);
export const agentForm = z.object({
  title: formLabel,
  fields: z.array(z.object({
    id: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/).refine(key => !(key in Object.prototype) && key !== "prototype"),
    label: formLabel,
    multiple: z.boolean().optional(),
    options: z.array(formLabel).min(2).max(20).refine(values => new Set(values).size === values.length).optional(),
  }).strict()).min(1).max(12).refine(fields => new Set(fields.map(field => field.id)).size === fields.length &&
    fields.every(field => !field.multiple || field.options && field.options.every(o => field.label.length + o.length <= 509))),
}).strict();

export const expandedAgentForm = agentForm.extend({ fields: agentForm.shape.fields.element.array().min(1).max(240) });
type ExpandedField = { id: string; label: string; options?: string[]; checkbox: boolean; original: string; option?: string };
export function expandForm(fields: z.infer<typeof agentForm>["fields"]) {
  return fields.flatMap<ExpandedField>((field, i) => field.multiple && field.options
    ? field.options.map((option, j) => ({ id: `ui_${i}_${j}`, label: field.label + " · " + option,
        options: ["是", "否"], checkbox: true, original: field.id, option }))
    : [{ id: `ui_${i}`, label: field.label, options: field.options, checkbox: false, original: field.id, option: undefined }]);
}

export interface ApprovalContext {
  action: "command" | "files";
  detail?: string;
  reason?: string;
  cwd?: string;
}

export type ApprovalOptionKind = "allow_once" | "allow_always" | "reject_once" | "reject_always";

export interface PermissionRequest {
  id: string;
  title: string;
  options: Array<AgentQuestion["options"][number] & { interruptsTurn?: boolean; approvalKind?: ApprovalOptionKind }>;
  kind?: "permission" | "question";
  allowText?: boolean;
  questions?: AgentQuestion[];
  context?: ApprovalContext;
  timelineItemId?: string;
}

const pluginKey = z.string().regex(/^[a-zA-Z][\w.-]{0,79}$/).refine(key => !Object.hasOwn(Object.prototype, key));
const pluginSetting = z.object({
  key: pluginKey, title: label, description: z.string().max(500).optional(),
  type: z.enum(["string", "multiline", "project", "provider", "boolean"]),
  picker: z.literal("model").optional(),
  default: z.string().max(8000).optional(),
});
export const panelManifest = z.object({
  manifestVersion: z.literal(1), id: pluginKey, name: label, version: label,
  description: z.string().max(500).optional(), main: label.optional(),
  cordis: z.object({ host: label.optional(), watch: z.array(label).max(32).default([]) }).optional(),
  contributes: z.object({
    panels: z.array(z.object({ id: pluginKey, title: label, entry: label.optional(), client: label.optional() })
      .refine(p => p.entry || p.client, "面板缺少入口")).min(1).max(12),
    settings: z.array(pluginSetting).max(40).default([]),
    ui: z.array(z.object({
      slot: z.enum(["task.badges", "task.contextMenu", "chat.header", "workspace.panels", "composer.toolbar",
        "board.toolbar", "settings.sections", "message.actions"]),
      label, order: z.number().int().min(-1000).max(1000).optional(),
    })).max(8).refine(rows => new Set(rows.map(r => r.slot)).size === rows.length, "重复的界面位置").optional(),
  }),
  tasks: z.boolean().default(false),
  cachePreview: z.boolean().optional(),
}).refine(({ contributes: { panels, settings } }) =>
  new Set(panels.map(p => p.id)).size === panels.length && new Set(settings.map(s => s.key)).size === settings.length,
  "面板或设置键重复");
export type PanelManifest = z.infer<typeof panelManifest>;
const pluginValues = z.record(pluginKey, z.string().max(8000));
export const panelRegistry = z.array(z.object({
  id: pluginKey, path: z.string().min(1).max(4096), enabled: z.boolean(), values: pluginValues,
}));
export interface PanelPlugin {
  id: string; path: string; enabled: boolean; values: Record<string, string>; manifest?: PanelManifest; error?: string;
  hostRevision?: string;
  clientRevisions?: Record<string, string>;
}
export const pluginContent = z.object({
  data: z.json().optional(),
  items: z.array(z.object({
    key: id, title: label, description: text, label, status: label, url: z.string().max(2048).url().regex(/^https:\/\//),
    hidden: z.boolean().optional(), priority: z.string().max(80).optional(), data: z.json().optional(),
  })).max(2000).default([]),
});
export type PluginContent = z.infer<typeof pluginContent>;
export type PluginItem = PluginContent["items"][number];

export interface TokenCounts {
  input: number;
  output: number;
  cached?: number;
  total: number;
}
export interface TokenBucket extends TokenCounts {
  providerId: string;
  /** Host-local calendar day. Older or undated counts are folded into a single bucket per provider. */
  day?: string;
}

export interface PlanWindow {
  label: string;
  usedPercent: number;
  /** Unix seconds, as reported by Codex. */
  resetsAt?: number;
}

export interface PlanUsage {
  plan?: string;
  windows: PlanWindow[];
  account?: string;
  detail?: string;
}

export interface Task {
  keyTask?: boolean;
  roleLabel?: string;
  roleDefaults?: { model?: string; effort?: string };
  teamMain?: { label: string; total: number; done: number; issue?: string };
  teamId?: string;
  teamNode?: { goal: string; name?: string; number: number; summary: boolean; historical: boolean };
  tokens?: TokenCounts;
  tokenBuckets?: TokenBucket[];
  source?: Pick<PluginItem, "key" | "label" | "status" | "url" | "priority"> & {
    pluginId: string; customTitle?: boolean; customDescription?: boolean;
  };
  id: string;
  projectId: string;
  title: string;
  description: string;
  cwd: string;
  stage: Stage;
  providerId?: string;
  active: boolean;
  lastChatMessageId?: string;
  activeChatTurn?: string;
  turnStopping?: boolean;
  pendingRewindMessageId?: string;
  error?: string;
  permission?: PermissionRequest;
  createdAt: string;
  updatedAt: string;
  kind?: "chat";
  archived?: boolean;
  controls?: AgentControls;
  chatApproval?: ProviderApproval;
  selectedOptions?: Record<string, string>;
  execution?: TaskExecution | null;
  /** Category at submission, independent of later changes to host settings. */
  executionCategory?: string;
  draftAttachmentCount?: number;
  terminal?: { active: boolean; transcript: string };
  nativeConversationPending?: boolean;
  forkedFrom?: { taskId: string; title: string; throughMessageId?: string; inheritedMessages?: number };
}

export const chatAttachment = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("image"), name: label, mimeType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]), data: z.string().min(1).max(2_800_000).regex(/^[A-Za-z0-9+/]+={0,2}$/u) }),
  z.object({ kind: z.literal("text"), name: label, text: z.string().max(100_000) }),
  z.object({ kind: z.literal("reference"), name: label, path: text }),
]);
export type ChatAttachment = z.infer<typeof chatAttachment>;
const attachments = z.array(chatAttachment).max(3);
const taskAttachments = attachments.refine(items => items.every(item => item.kind !== "reference"), "任务附件仅支持图片和文本文件");
const chatDraft = z.object({ text: z.string().trim().max(100_000), attachments: attachments.optional() })
  .refine((draft) => Boolean(draft.text || draft.attachments?.length), "请输入消息或添加附件");
export interface QueuedMessage {
  id: string;
  text: string;
  attachments?: ChatAttachment[];
  command?: "compact";
  heldByClear?: true;
}

export function effortChoice(providerId: string | undefined, id: string) {
  return { id, label: providerId === "codex" && id === "persistent" ? "∞ 持续" : id };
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
  manualApproval?: "read-only";
  steer?: boolean;
  fork?: boolean;
  rewind?: boolean;
  goal?: { objective: string; status: string } | null;
  usage?: PlanWindow[];
  usageAt?: number;
  plan?: string;
  context?: { used: number; total: number };
}

export interface ChatFileEdit {
  path: string;
  previousPath?: string;
  kind: "added" | "deleted" | "modified" | "renamed";
  patch?: string;
  partial?: boolean;
}

export interface ChatPlanStep {
  text: string;
  state: "pending" | "running" | "completed";
  activeText?: string;
}

export interface ChatPlan {
  steps: ChatPlanStep[];
  source?: "update_plan" | "todowrite" | "acp";
  explanation?: string;
}

export interface ChatWorker {
  id: string;
  name: string;
  parentId?: string;
  state: "pending" | "running" | "completed" | "failed" | "stopped";
  instruction?: string;
  model?: string;
  effort?: string;
  note?: string;
  canStop?: boolean;
  disconnected?: boolean;
  partial?: boolean;
  waiting?: boolean;
}

export interface ChatWorkerState {
  workers: Array<{ worker: ChatWorker; messageId: string; messageIndex: number }>;
  messages?: Message[];
  prompt?: PermissionRequest;
}

const chatWorkerResponse = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("option"), optionId: id }),
  z.object({ kind: z.literal("answers"), answers: z.record(id, z.string().max(16_384)) }),
]);
export type ChatWorkerResponse = z.infer<typeof chatWorkerResponse>;

export interface TimelineItem {
  id: string;
  kind: "tool" | "thought" | "plan" | "worker" | "file" | "input" | "compaction" | "context-clear";
  title: string;
  text?: string;
  status?: string;
  paths?: string[];
  fileChanges?: { files: ChatFileEdit[]; partial?: boolean };
  approval?: ApprovalContext;
  approvalDecision?: { optionId: string; kind?: ApprovalOptionKind };
  toolType?: "command";
  plainCommand?: boolean;
  toolOutputBytes?: number;
  toolActivity?: { kind: "read" | "search" | "listFiles" | "webSearch" | "integration"; path?: string; query?: string };
  exitCode?: number;
  plan?: ChatPlan;
  worker?: ChatWorker;
  workerId?: string;
  workerRole?: "user" | "assistant";
}

export interface WorkspaceEntry {
  name: string;
  path: string;
  kind: "directory" | "file";
}

export interface WorkspaceText {
  kind: "text";
  name: string;
  text: string;
  revision: string;
}

export interface WorkspaceSearchHit {
  line: number;
  column: number;
  length: number;
  text: string;
  snippetStart?: number;
}

export interface WorkspaceChange {
  path: string;
  previousPath?: string;
  index: string;
  worktree: string;
}

export interface WorkspaceGitDestination {
  remote: string;
  branch: string;
  token: string;
  tracking: boolean;
}

export interface WorkspaceGitActions {
  branch?: string;
  head?: string;
  stagedTree?: string;
  stagedCount: number;
  blocked?: string;
  remoteIssue?: string;
  ahead: number;
  behind: number;
  destination?: WorkspaceGitDestination;
}

export interface WorkspaceCommit {
  id: string;
  subject: string;
  author: string;
  date: string;
}

export interface WorkspaceBranchChange {
  path: string;
  previousPath?: string;
  status: string;
  added?: number;
  removed?: number;
}

export interface WorkspaceBranchComparison {
  base: string;
  mergeBase: string;
  head: string;
  files: WorkspaceBranchChange[];
  total: number;
}

export interface WorkspaceLocalBranches {
  current: { branch?: string; head?: string };
  branches: Array<{ name: string; head: string; occupiedPath?: string; committedAt?: number }>;
  blocked?: string;
  details?: {
    dirty: boolean;
    remotes: Array<{ name: string; localName: string; head: string }>;
  };
}

export interface ChatWorkspaceIdentity {
  kind: "folder" | "main" | "worktree";
  path: string;
  name: string;
  branch?: string;
  head?: string;
}

export function validWorkspaceBranchName(value: string): boolean {
  return value.length > 0 && value.length <= 1000 && value !== "HEAD" && value !== "@" && !value.startsWith("-") &&
    !value.endsWith(".") && !value.includes("..") && !value.includes("@{") && !/[\u0000-\u0020\u007f~^:?*\[\\]/u.test(value) &&
    value.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"));
}

const workspaceReviewRange = z.object({ start: z.number().int().min(1).max(10_000_000), end: z.number().int().min(1).max(10_000_000) })
  .refine(({ start, end }) => end >= start);
const workspaceReviewDraft = z.object({
  path: z.string().min(1).max(4096), previousPath: z.string().min(1).max(4096).optional(),
  scope: z.enum(["branch", "staged", "unstaged"]), diff: z.string().regex(/^[0-9a-f]{64}$/u),
  range: workspaceReviewRange.optional(), body: z.string().trim().min(1).max(3000).refine((value) => !value.includes("\0")),
});
const workspaceReviewVersion = z.object({ id: z.uuid(), revision: z.uuid() });
export type WorkspaceReviewDraft = z.infer<typeof workspaceReviewDraft>;
export interface WorkspaceReviewNote extends WorkspaceReviewDraft {
  id: string;
  revision: string;
  updatedAt: string;
  delivery?: { taskId: string; messageId: string; at: string; requestKey: string };
}

export interface WorkspaceReview {
  notes: WorkspaceReviewNote[];
  sessions: Array<Pick<Task, "id" | "title" | "providerId" | "active">>;
  newProvider?: { id: string; label: string };
}

export function formatWorkspaceReviewNotes(notes: readonly WorkspaceReviewDraft[]): string {
  return notes.map(({ path, range, body }) => [
    "File: " + path.replace(/[\r\n]/gu, (character) => character === "\r" ? "\\r" : "\\n"),
    !range ? "Scope: file" : range.start === range.end ? `Line: ${range.start}` : `Lines: ${range.start}-${range.end}`,
    "User comment: " + JSON.stringify(body),
  ].join("\n")).join("\n\n");
}

export interface ChatTurnEnd {
  state: "completed" | "interrupted" | "failed";
  startedAt?: string;
  endedAt?: string;
}

export interface Message {
  savedSkill?: { name:string; version:string; location:string; files:string[] };
  teamReply?: "submitted" | "waiting";
  ui?: import("./agent-ui.js").AgentSurface;
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  at: string;
  pending?: boolean;
  nativeTurnId?: string;
  historyTurnGroup?: string;
  turnEnd?: ChatTurnEnd;
  attachments?: ChatAttachment[];
  command?: "compact";
  timeline?: TimelineItem;
  turnOrder?: number;
  replyParts?: { offset: number; at: string; order?: number }[];
  /** UTF-16 and part offsets of a paged text suffix. Never persisted. */
  textStart?: number;
  replyPartStart?: number;
}

export interface Conversation {
  task: Task;
  messages: Message[];
  queued?: QueuedMessage[];
  queuePaused?: boolean;
  latestPlan?: { messageId: string; plan: ChatPlan };
  sideView?: "chat" | "terminal";
}

export interface ConversationPage extends Conversation {
  /** Live timeline rows follow the saved prefix and can be replaced on each update. */
  persistedTotal?: number;
  /** First row of the current tail window, even for a delta. */
  windowStart?: number;
  precedingPlans?: import("./chat-plan.js").ChatPlanPredecessors;
  start: number;
  total: number;
  epoch: number;
}

export interface NativeConversation {
  id: string;
  title: string;
  createdAt?: string;
  updatedAt?: string;
  resumeKey?: string;
  preview?: string;
  messageCount?: number;
}

export interface ResumeSearchExcerpt {
  role: "user" | "assistant";
  excerpt: string;
}
export interface ResumeConversationPreview {
  firstPrompt?: string;
  accountLabel?: string;
  recent: ResumeSearchExcerpt[];
}
export interface ResumeSessionLog {
  name: string;
  parts: number;
  offset: number;
  nextOffset?: number;
  through?: number;
  size?: number;
  identity?: string;
  checkpoint?: { hash: string; size: number; stamp: string };
  text: string;
}
export interface ResumeSessionSummary {
  taskId: string;
  messageCount: number;
  latest?: ResumeSearchExcerpt;
}
export type ResumeSearchHit = ResumeSearchExcerpt & { taskId: string };
export type NativeResumeSearchHit = ResumeSearchExcerpt & { id: string };
export const resumeSearchQueryLimit = 180;
export const nativeResumeSearchBatchSize = 50;
export const resumeHistoryStep = 250;
const resumeHistoryDepthSchema = z.union([z.number().int().positive().multipleOf(resumeHistoryStep), z.literal("unlimited")]);
export type ResumeHistoryDepth = z.infer<typeof resumeHistoryDepthSchema>;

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
  "plugin.runtime", "plugin.reload", "plugin.call",
  "chat.page", "chat.send", "chat.send.status", "chat.queue.edit", "chat.queue.move", "chat.queue.remove",
  "chat.context.copy", "chat.quick.list", "chat.quick.get", "chat.quick.save", "chat.quick.remove", "chat.quick.run",
  "chat.queue.send", "chat.queue.resume", "chat.queue.editLease", "chat.queue.editStatus", "chat.question", "chat.find", "chat.find.occurrences",
  "chat.outline",
  "chat.workers", "chat.worker.stop", "chat.worker.respond",
  "project.associate", "chat.resume.workspaces", "chat.resume.history", "chat.resume.search", "chat.resume.nativeSearch", "chat.resume.nativeSearch.cancel", "chat.resume.search.configure", "chat.resume.preview", "chat.resume.summaries",
  "chat.resume.handoff.info", "chat.resume.handoff", "chat.resume.log",
  "chat.fork", "chat.rewind", "chat.continue", "chat.session.info", "chat.file", "chat.image", "chat.readRestriction.configure", "chat.approval", "chat.goal", "chat.handoff", "chat.switchProvider", "chat.terminal.history",
  "chat.workspace.entries", "chat.workspace.status", "chat.workspace.diff",
  "chat.workspace.createEntry", "chat.workspace.stage",
  "chat.workspace.gitActions", "chat.workspace.commit", "chat.workspace.push", "chat.workspace.history",
  "chat.workspace.branchCompare", "chat.workspace.branchDiff",
  "chat.workspace.identity", "chat.workspace.branches", "chat.workspace.switchBranch",
  "chat.workspace.pr.get", "chat.workspace.pr.section", "chat.workspace.pr.link",
  "chat.workspace.pr.discussion", "chat.workspace.pr.ask",
  "chat.workspace.pr.fileViews", "chat.workspace.pr.fileViewed", "chat.workspace.pr.fileContext", "chat.workspace.pr.lineComment",
  "chat.workspace.review.get", "chat.workspace.review.save", "chat.workspace.review.remove", "chat.workspace.review.send",
  "chat.workspace.search", "chat.workspace.search.cancel", "chat.workspace.fileLinks", "chat.workspace.nativePath",
  "chat.workspace.open", "chat.workspace.save", "chat.workspace.download", "chat.browser", "chat.preview", "chat.linkPreview",
  "chat.githubReference", "chat.githubLinkPreview",
  "speech.setup", "speech.configure", "speech.download", "speech.record.start", "speech.record.append", "speech.record.finish", "speech.record.cancel",
  "quick.ask", "speech.cleanup.settings", "speech.cleanup.configure", "speech.cleanup.run", "speech.cleanup.cancel", "project.dictation.terms",
]);

export interface DictationSetup {
  enabled: boolean;
  selectedModelId?: string;
  models: Array<{ id: string; label: string; sizeBytes: number; recommended?: boolean;
    status: "missing" | "downloading" | "ready" | "error"; progress?: number; error?: string }>;
  cleanupSupported?: boolean;
}

const dictationCleanupProvider = z.enum(["codex", "antigravity"]);
export type DictationCleanupProvider = z.infer<typeof dictationCleanupProvider>;
export type DictationCleanupSettings = {
  enabled: boolean;
  configured: boolean;
  approved: boolean;
  providerId: DictationCleanupProvider;
  providers: Array<{ id: DictationCleanupProvider; label: string }>;
  target?: { providerId: DictationCleanupProvider; label: string; recipient: string; consent: string };
  model?: string;
  instructions?: string;
  correctionWord?: string;
};
export type DictationCleanupResult = { status: "cleaned"; text: string } |
  { status: "off" | "failed" | "timed-out" | "canceled" };

export interface Snapshot {
  teamTasks?: Task[];
  chatSendStatus?: boolean;
  chatReadRestricted?: boolean;
  resumeSearch?: { enabled: boolean; nativeProviders?: string[] };
  host: { id: string; name: string };
  rpc?: { version: number; supported: RpcVersionRange; relayMux?: 1; localBuild?: string };
  projects: Project[];
  tasks: Task[];
  providers: ProviderInfo[];
  chats?: Task[];
  capabilities?: { teamAccess?: TeamAccess; providerDetection?: boolean; providerSettings?: boolean; providerModels?: boolean; providerUsage?: boolean; chatProviderSwitch?: boolean; personalWorkspaces?: boolean; singleHostBoard?: boolean; chatWorkspace?: boolean; chatWorkspaceWrite?: boolean; chatQueueActions?: boolean; chatQueueEditReceipts?: boolean; chatRewindReceipts?: boolean; chatForkFromReply?: boolean; chatCompaction?: boolean; chatContextClear?: boolean; chatMessageOutline?: boolean; chatFindOccurrences?: boolean; chatFindOrdered?: boolean; chatFindProse?: boolean; chatFindFileEdits?: boolean; chatContextCopy?: boolean; chatQuickCommands?: boolean; chatQuickCommandToolbar?: boolean; chatResumeHistory?: boolean; chatResumeScopes?: boolean; chatResumeHostWide?: boolean; chatResumePreview?: boolean; chatResumeSummaries?: boolean; chatResumeDepth?: boolean; chatResumeActions?: boolean; projectAssociations?: boolean; projectRemoval?: boolean; taskEditing?: boolean; keyTasks?: boolean; taskSettings?: boolean; roleTaskOptions?: boolean; taskReviewActions?: boolean; taskAttachments?: boolean; diagnostics?: boolean; taskWorkspace?: boolean; todoExecution?: boolean; teamCanvas?: boolean; quickAsk?: boolean; dictationVocabulary?: boolean; chatImages?: boolean; chatWorkers?: boolean; chatLinkPreview?: boolean; chatGitHubLinkPreview?: boolean; hostDictation?: boolean; workspaceDocuments?: boolean; workspaceFileLinks?: boolean; workspaceNativePaths?: boolean; workspaceDownload?: boolean; remoteChatBrowser?: boolean; remotePortPreview?: boolean; workspaceGitActions?: boolean; workspaceBranchCompare?: boolean; workspaceBranchSwitch?: boolean; workspaceComposer?: boolean; workspaceReview?: boolean; workspacePullRequest?: boolean; workspacePullRequestDiscussion?: boolean; workspacePullRequestFiles?: boolean; workspacePullRequestLines?: boolean };
  projectParent?: string;
  providerDefaults?: ProviderDefaults;
  defaultProvider?: string;
  /** The first entry is the default. Empty hosts use the built-in fallback. */
  executeConfigs?: ExecuteConfig[];
}

export type BoardMetadata = Omit<Snapshot, "projects" | "tasks" | "chats" | "providers">;

export interface BoardCollectionDelta<T> {
  upserts?: T[];
  order?: string[];
}

export interface BoardDelta {
  metadata?: BoardMetadata;
  projects?: BoardCollectionDelta<Project>;
  tasks?: BoardCollectionDelta<Task>;
  chats?: BoardCollectionDelta<Task>;
  providers?: BoardCollectionDelta<ProviderInfo>;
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

const savedResumeSource = z.object({ source: z.literal("saved"), taskId: id });
const nativeResumeSource = z.object({ source: z.literal("native"), projectId: id, scopeTaskId: id.optional(),
  cwd: text.optional(), providerId: id, sessionId: id, resumeKey: z.string().length(64) });
const resumeSource = z.discriminatedUnion("source", [savedResumeSource, nativeResumeSource]);
export type ResumeSessionSource = z.input<typeof resumeSource>;

const taskOptions = z.object({
  model: id, effort: id.optional(), speed: z.enum(["default", "priority"]).optional(),
});

export const internalTaskProjectId = "internal-task-workspace";
const taskExecution = z.object({
  providerId: id, options: taskOptions.optional(), model: id.nullish(), effort: id.nullish(),
});
export type TaskExecution = z.infer<typeof taskExecution>;
export const executeCategory = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const executeConfig = z.object({
  category: executeCategory, name: label, description: z.string().trim().max(500).optional(),
  execution: z.object({ providerId: id, options: taskOptions.optional() }),
});
export type ExecuteConfig = z.infer<typeof executeConfig>;
export type IntegrationConfig = Omit<ExecuteConfig, "execution"> & { isDefault: boolean };
export interface IntegrationTask {
  taskId: string;
  projectId: string;
  category: string;
  status: Stage | "failed" | "waiting" | "permission";
}
export interface TaskOptions {
  model?: AgentOption;
  effort?: AgentOption;
  modelEfforts?: Array<{ model: string; effort?: AgentOption }>;
}

const diagnosticNumber = z.number().int().nonnegative().max(2_147_483_647);
const diagnosticTrace = z.string().regex(/^[a-f0-9]{32}$/);
export const diagnosticEvent = z.object({
  at: z.number().int().nonnegative().max(8_640_000_000_000_000),
  kind: z.enum(["rpc", "connect", "open", "secure", "online", "disconnect", "retry", "socketError", "connectTimeout",
    "relayProbe", "jsError", "jsFatal", "rejection", "crash", "nativeCrash", "anr", "lowMemory", "launch", "background", "active"]),
  route: z.enum(["direct", "relay", "relayGroup"]).optional(),
  channel: z.enum(["main", "media", "preview"]).optional(),
  method: z.string().max(80).refine((value): boolean => value === "auth" || Object.hasOwn(requests, value)).optional(),
  outcome: z.enum(["ok", "timeout", "error", "disconnected", "sendError"]).optional(),
  trace: diagnosticTrace.optional(),
  ms: diagnosticNumber.optional(),
  daemonMs: diagnosticNumber.optional(),
  relayMs: diagnosticNumber.optional(),
  pending: diagnosticNumber.optional(),
  attempt: diagnosticNumber.optional(),
  code: diagnosticNumber.optional(),
  errorType: z.enum(["Error", "TypeError", "ReferenceError", "RangeError", "SyntaxError", "Other"]).optional(),
  frames: z.array(z.string().regex(/^\d{1,9}:\d{1,9}$/)).max(8).optional(),
});
export type DiagnosticEvent = z.infer<typeof diagnosticEvent>;
export const diagnosticReport = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  androidApi: diagnosticNumber,
  events: z.array(diagnosticEvent).max(1500),
});
export type DiagnosticReport = z.infer<typeof diagnosticReport>;

const route = z.object({ providerId: id, model: id.optional(), effort: id.optional() });
export const defaultDesignerPrompt = "你是固定流程设计师。将用户要求转为可复用的任务依赖图，明确强制步骤、可并行工作、交付物和验收条件。不要指定执行脚本，具体执行方法由成员决定。";
export const workflowDesigner = route.extend({
  prompt: z.string().trim().min(1).max(4000),
}).strict().refine(v => !v.effort || !!v.model, "请先选择设计师模型");
export type WorkflowDesigner = z.infer<typeof workflowDesigner>;
export const teamMode = z.enum(["fixed", "temporary", "autonomous"]);
export type TeamMode = z.infer<typeof teamMode>;
export const teamMember = route.extend({
  roleId: id.optional(),
  standby: z.boolean().optional(),
  capacity: z.number().int().min(1).max(12).optional(),
  resource: z.string().trim().min(1).max(100).optional(),
  group: z.string().trim().min(1).max(60).optional(),
  fallback: route.optional(),
  policy: z.enum(["inherit", "manual"]).optional(),
  role: z.string().trim().min(1).max(80).optional(),
  persona: z.string().trim().max(2000).optional(),
  pool: z.boolean().optional(),
  kind: z.enum(["work", "requirements", "implementation", "verification", "review", "repair", "integration"]).optional(),
  coverage: z.string().trim().max(8000).optional(),
  acceptance: z.string().trim().max(8000).optional(),
  scope: z.string().trim().max(2000).optional(),
  exclude: z.string().trim().max(2000).optional(),
  verify: z.string().trim().max(2000).optional(),
  title: z.string().trim().min(1).max(80),
  instruction: z.string().trim().min(1).max(4000),
  write: z.boolean(),
  // Zero-based indices in the approved plan, always pointing backwards.
  needs: z.array(z.number().int().nonnegative()).max(64),
});
export type TeamMember = z.infer<typeof teamMember>;
// Only a trailing block can be dormant: existing dependency indexes never move.
export function splitTeamPlan(mode: TeamMode | undefined, members: TeamMember[]) {
  const boundary = mode === "autonomous" ? 1 : members.findIndex(m => m.standby);
  const count = boundary < 0 ? members.length : boundary;
  const steps = members.slice(0, count), experts = members.slice(count);
  if (!steps.length || steps[0].standby) throw Error("至少需要一项启动任务");
  if (mode === "autonomous" && !experts.length) throw Error("请为自主协作选择至少一名候选专家");
  if (experts.length && !steps.some(m => !m.pool))
    throw Error("请指定一名支持协作工具的启动成员");
  const names = new Set<string>();
  members.forEach((m,i) => {
    if (m.needs.some(n => n < 0 || n >= i) || new Set(m.needs).size !== m.needs.length)
      throw Error("T" + (i+1) + " 的依赖必须指向前面有效的任务且不能重复");
    if (i < count) {
      if (mode === "fixed" && m.pool) throw Error("固定流程必须明确执行角色");
      return;
    }
    if (!mode || (mode !== "autonomous" && !m.standby) || m.pool || m.needs.length || m.write ||
        m.kind && m.kind !== "work") throw Error("候选专家放在所有任务之后，须为独立只读角色");
    const key = m.roleId || (m.role || m.title).trim().toLowerCase();
    if (names.has(key)) throw Error("候选专家重复，请调整该角色的并发上限");
    names.add(key);
  });
  return { steps, experts };
}

export const teamTools = makeTeamTools(teamMember);
export const teamToolSpecs = Object.entries(teamTools).map(([name, spec]) => ({
  type: "function" as const, name, description: spec.description, inputSchema: z.toJSONSchema(spec.input),
}));
export interface TeamNote {
  id: string;
  from: number;
  to: number;
  text: string;
  delivered: boolean;
}
export type TeamAttempt = { taskId: string; role: string; providerId: string; model?: string; reason: string; at: string };
export const reviewWorkflow = z.object({
  kind: z.literal("mr-review"),
  threshold: z.enum(["P0", "P1", "P2", "P3"]),
  resume: z.boolean(),
  trackMR: z.boolean(),
});
export type ReviewWorkflow = z.infer<typeof reviewWorkflow>;
export const reviewFindings = z.array(z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/), severity: reviewWorkflow.shape.threshold,
  description: z.string().trim().min(1).max(600), file: z.string().trim().min(1).max(300).optional(),
  line: z.number().int().positive().optional(), suggestion: z.string().trim().max(500).optional(),
})).max(40);
export type ReviewFinding = z.infer<typeof reviewFindings>[number];
export const reviewVersion = z.object({
  url: z.string().trim().max(600).url(), branch: z.string().min(1).max(255).regex(/^[^\s~^:?*\[\\]+$/),
  sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
});
export type ReviewVersion = z.infer<typeof reviewVersion>;
export interface ReviewRound {
  at: string; taskId: string; version?: ReviewVersion; findings: ReviewFinding[];
  resolved: string[]; verdict: "pass" | "needs_revision" | "reject";
}
export interface TeamNode extends TeamMember {
  requestedBy?: number[];
  expert?: number;
  purpose?: "ask" | "delegate" | "summon";
  waitingFor?: string;
  activity?: string;
  recentSteps?: string[];
  workflowStep?: boolean;
  revisionRequest?: { id: string; text: string };
  lastUpdate?: string;
  progress?: string;
  taskId?: string; error?: string; submitted?: boolean; removed?: boolean; released?: boolean;
  attempts?: TeamAttempt[]; handoff?: string; round?: number;
  verdict?: string; evidence?: string; failedReply?: string;
  tokens?: TokenCounts;
}
export interface TeamEvent { previous?: string; at: string; text: string; index?: number }
export function teamCoverage(goal: string, members: TeamNode[]) {
  const lines = (s?: string) => s?.split(/\r?\n/).map(x => x.trim()).filter(Boolean) ?? [];
  const assignments = members.map(m => new Set(m.removed ? [] : lines(m.coverage || m.acceptance)));
  return [...new Set(lines(goal))].map(item => {
    const tasks = assignments.flatMap((set, i) => set.has(item) ? [i + 1] : []);
    return { item, tasks, passed: tasks.length > 0 && tasks.every(n => members[n - 1].verdict === "pass" && members[n - 1].submitted) };
  });
}
export interface Team {
  canvas?: TeamCanvas; flow?: CanvasRun; queued?: boolean;
  mode?: TeamMode;
  experts?: TeamMember[];
  memory?: { from: number; text: string; at: string }[];
  workflow?: ReviewWorkflow;
  reviewVersion?: ReviewVersion;
  reviewRounds?: ReviewRound[];
  organizationVersions?:Record<string,number>;
  todoId?: string; rosterId?: string; taskTitle?: string;
  executionPrompt?: string;
  staged?: boolean;
  designerTaskId?: string;
  captainTaskId?: string;
  captainControl?: boolean;
  pendingDecision?: { action: "archive" | "resume"; reason?: string };
  plannerTokens?: TokenCounts;
  id: string;
  projectId: string;
  goal: string;
  status: "running" | "paused" | "cancelled" | "completed";
  manuallyCompleted?: boolean;
  members: TeamNode[];
  name?: string;
  archived?: boolean;
  createdAt?: string;
  events?: TeamEvent[];
  sourceTaskId?: string;
  revision?: number;
  maxParallel?: number;
  maxRepairs?: number;
  mail?: TeamNote[];
  frozen?: boolean;
  notes?: TeamNote[];
}

const teamAccess = z.enum(["off", "shared", "manage"]);
export type TeamAccess = z.infer<typeof teamAccess>;
export const rosterConfig = z.object({
  canvas: canvasSchema.optional(),
  mode: teamMode.optional(),
  workflow: reviewWorkflow.optional(),
  shared: z.boolean().optional(),
  id: z.string().uuid().optional(), name: z.string().trim().min(1).max(100),
  captain: route, members: z.array(teamMember).min(1).max(48),
  maxParallel: z.number().int().min(1).max(12), maxRepairs: z.number().int().min(0).max(5),
  executionPrompt: z.string().trim().max(2000).optional(),
});
export type Roster = z.infer<typeof rosterConfig> & { id: string };
const sharedConfig = z.object({
  roles: z.array(roleConfig.extend({ id: z.string().uuid() })).max(48),
  roster: rosterConfig.extend({ id: z.string().uuid() }).optional(),
});
export type SharedCatalog = { gitSources?:PersonalGitSource[]; roles: Library["roles"]; rosters: Roster[] };
export type OrgReference = {id:string; name:string; revision:number; commit?:string; scope?:string};
export const orgRef = (orgId:string,id:string) => "org:"+orgId+":"+id;
export type Catalog = Library & { gitIssues?:Record<string,string>; syncIssue?:string; references?: Record<string,OrgReference>; organizationSources?: (OrgSource & {organization:OrgReference})[];  origins?: Record<string, { host: string; name: string }>; rosters: Roster[]; history: Library["releases"]; storage: { bytes: number; unused: number } };
export const accountOrigin = z.string().max(512).refine(value=>{
  try {
    const url=new URL(value);
    return url.origin===value && (url.protocol==="https:" || (url.protocol==="http:" && ["127.0.0.1","localhost","[::1]"].includes(url.hostname)));
  }catch{return false}
},"请输入 HTTPS 服务器地址");
export interface AccountHostStatus {
  differentOwner?: boolean; legacyBoard?: boolean;
  bound:boolean; name:string; publicKey?:string; server?:string; email?:string; code?:string; expires?:number; backup?:string;
  online?:boolean; sync?:boolean; issue?:string; id?:string; fingerprint?:string; synced?:number;
}
export interface AccountInfo { bootstrapExpiresAt?:number; service:"agentboard2"; relay:string; registration:"approval"|"bootstrap"|"open"|"invite"|"closed" }
export const personalWorkspace=z.object({id:z.string().uuid(),email:z.string().email(),kind:z.literal("personal")});
export type PersonalWorkspace=z.infer<typeof personalWorkspace>;
export const orgSource=sourceConfig.pick({location:true,ref:true}).extend({
 // Older subscriptions may already pin a discovered namespace.
 scope:sourceConfig.shape.scope.optional(),
 kind:z.literal("git"),
 location:z.string().max(2048).regex(/^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?\/[\w./-]+$|^git@[\w.-]+:[\w./-]+$|^ssh:\/\/git@[\w.-]+(?::\d+)?\/[\w./-]+$/),
 ref:z.string().max(200).regex(/^[a-zA-Z0-9_][\w./-]*$/).optional()
}).strict();
export type OrgSource=z.infer<typeof orgSource>;
export const personalGitSource = orgSource.omit({scope:true}).extend({id:z.string().uuid()}).strict();
export type PersonalGitSource=z.infer<typeof personalGitSource>;
export const accountCatalog = z.object({
  roles:z.array(roleConfig.extend({id:z.string().uuid()})).max(256),
  rosters:z.array(rosterConfig.extend({id:z.string().uuid()})).max(256),
  gitSources:z.array(personalGitSource).max(128).refine(list=>
    new Set(list.map(s=>s.id)).size===list.length &&
    new Set(list.map(s=>JSON.stringify([s.location,s.ref]))).size===list.length
  ).optional()
});
export function portableGitSource(source:SourceConfig & {id:string}){
  if(source.organizationId || source.kind!=="git")return;
  const {kind,location,ref,id}=source;
  return personalGitSource.safeParse({kind,location,ref:ref||undefined,id}).data;
}
export function matchesGitSource(repo:OrgSource, source:{kind:string;location:string;ref?:string;scope?:string}) {
  return source.kind==="git" && source.location===repo.location && source.ref===repo.ref &&
    (!repo.scope || repo.scope===source.scope);
}
export interface Organization {id:string;name:string;owner:boolean;revision:number;sources:OrgSource[];members:{id:string;name:string}[]}
export function displayDefinition(catalog:Catalog|undefined,item:{id:string;name:string}){
 const ref=catalog?.references?.[item.id];
 return ref ? item.name+" · "+ref.name : item.name;
}
export function organizationVersions(catalog?:Catalog){
 return Object.fromEntries(Object.values(catalog?.references??{}).map(r=>[r.id,r.revision]));
}
const todo = z.object({ id, updatedAt: z.string().min(1).max(64) }).optional();
const orgVersions=z.record(z.string(),z.number().int().nonnegative()).optional();
export interface RegistrationRequest { id:string; name:string; email:string; note:string; created:number }
export interface RegistrationStatus { state:"pending"|"approved"|"rejected"; reason?:string }
export interface AccountDirectory {
  preferredHostId?: string | null;
  supportsPersonalGit?:boolean;
  registrations?:RegistrationRequest[]; registration?:AccountInfo["registration"];
  relay?:string;workspace:PersonalWorkspace;organizations:Organization[];
  email:string; name:string; admin:boolean; revision:number; catalog:SharedCatalog;
  hosts:{id:string;name:string;publicKey:string;online:boolean;enabled:boolean;lastSeen:number;owner:true}[];
  sessions:{id:string;name:string;current:boolean;created:number}[];
}
export interface AccountLogin { token:string }
export interface AccountLoginQr { code:string; expires:number }
export const accountLoginQrPrefix = "agentboard2://login#";
export function createAccountLoginQr(server:string,code:string):string{
  const origin=accountOrigin.parse(server.trim().replace(/\/+$/,""));
  const value=code.trim();
  if(value.length<24||value.length>128||/\s/u.test(value))throw new Error("无效的登录二维码凭据");
  return accountLoginQrPrefix+new URLSearchParams({server:origin,code:value}).toString();
}
export function parseAccountLoginQr(raw:string):{server:string;code:string}{
  const text=raw.trim();
  if(!text.startsWith(accountLoginQrPrefix))throw new Error("无效的 AgentBoard2 登录二维码");
  const params=new URLSearchParams(text.slice(accountLoginQrPrefix.length));
  const server=accountOrigin.safeParse(params.get("server")??"");
  const code=(params.get("code")??"").trim();
  if(!server.success||code.length<24||code.length>128||/\s/u.test(code))throw new Error("无效的 AgentBoard2 登录二维码");
  return {server:server.data,code};
}
export class AccountError extends Error {constructor(message:string,readonly status:number){super(message)}}
export async function accountRequest<T>(server:string,action:string,body:unknown={},token?:string):Promise<T>{
  if(!accountOrigin.safeParse(server).success)throw new Error("请输入 HTTPS 服务器地址，不含路径");
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),10000);
  try{
    const reply=await fetch(server+"/api/v1/"+action,{method:"POST",credentials:"omit",redirect:"error",signal:controller.signal,
      headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(body)});
    if(!reply.ok)throw new AccountError((await reply.json().catch(()=>null))?.error||"账号服务不可用",reply.status);
    return await reply.json() as T;
  }finally{clearTimeout(timer)}
}
export const requests = {
  "workspace.open":z.object({server:accountOrigin,token:z.string().min(1).max(256),workspaceId:z.string().uuid()}),
  "account.host":z.discriminatedUnion("op",[
    z.object({op:z.literal("status")}),z.object({op:z.literal("backup")}),z.object({op:z.literal("sync"),enabled:z.boolean()}),z.object({op:z.literal("cancel")}),z.object({op:z.literal("unlink")}),
    z.object({op:z.literal("begin"),replaceId:z.string().min(1).max(256).optional(),server:accountOrigin,name:z.string().trim().min(1).max(100),email:z.string().email().max(200),sync:z.boolean()}),
    z.object({op:z.literal("finish")}),
  ]),
  "team.access": z.object({ access: teamAccess }),
  "team.shared": z.object({}),
  "team.library": z.object({ projectId: id.optional() }),
  "team.manage": z.object({ revision: z.number().int(), change: libraryChange.or(
    z.object({ op: z.literal("importShared"), host: id, name: z.string().min(1).max(200), config: sharedConfig })).or(
    z.object({ op: z.literal("roster"), roster: rosterConfig })).or(z.object({ op: z.literal("deleteRoster"), id })) }),
  "team.previewRole": z.object({ reference:id.optional(), role: roleConfig, projectId: id.optional() }),
  "team.roleTask": z.object({ todo, orgVersions, roleId: id, projectId: id, title: z.string().trim().max(180), description: text,
    execution: z.object({ providerId: id, options: taskOptions }).optional() }),

  "team.list": z.object({}),
  "team.designer": z.object({}),
  "team.configureDesigner": workflowDesigner,
  "team.plan": z.object({ effort:id.optional(), providerId:id.optional(), mode: teamMode.optional(), projectId: id, goal: z.string().trim().min(1).max(8000), model: id.optional() }),
  "team.start": z.object({ queued:z.boolean().optional(), todo, orgVersions, mode: teamMode.optional(),
    workflow: reviewWorkflow.optional(),
    rosterId: id.optional(), taskTitle: z.string().trim().max(180).optional(),
    executionPrompt: z.string().trim().max(2000).optional(),
    stagedId: id.optional(), revision: z.number().int().nonnegative().optional(), captainControl: z.boolean().optional(),
    projectId: id, goal: z.string().trim().min(1).max(8000),
    name: z.string().trim().max(100).optional(), captain: route, sourceTaskId: id.optional(),
    maxParallel: z.number().int().min(1).max(12).optional(),
    maxRepairs: z.number().int().min(0).max(5).optional(),
    members: z.array(teamMember).min(1).max(48),
  }),
  "team.control": z.object({ orgVersions,
    id, action: z.enum(["pause", "resume", "cancel", "complete", "retry", "archive", "restore", "halt", "add", "amend", "remove", "assign", "release", "message", "claim", "dismiss","supplyMR","chooseRoute","allowReturn","finishIssues"]),
    index: z.number().int().nonnegative().optional(), member: teamMember.optional(),
    revision: z.number().int().nonnegative().optional(), text: z.string().trim().min(1).max(4000).optional(),
  }),
  "plugin.list": z.object({}),
  "plugin.runtime": z.object({}),
  "plugin.reload": z.object({}),
  "plugin.call": z.object({ name: z.string().regex(/^[a-z][a-z0-9.-]{0,79}$/u), input: z.unknown() }),
  "plugin.install": z.object({ path: z.string().trim().min(1).max(4096) }),
  "plugin.configure": z.object({ id: pluginKey, enabled: z.boolean().optional(), values: pluginValues.optional() }),
  "plugin.remove": z.object({ id: pluginKey }),
  "plugin.panel": z.object({ id: pluginKey, panel: pluginKey, cordis: z.boolean().optional() }),
  "plugin.refresh": z.object({ id: pluginKey, force: z.boolean().optional(), preferCached: z.boolean().optional() }),
  "plugin.start": z.object({ id: pluginKey, key: id }),
  "plugin.link": z.object({ id: pluginKey, key: id, taskId: id, unlink: z.boolean().optional() }),
  "diagnostics.upload": diagnosticReport,
  "diagnostics.ping": z.object({}),
  "chat.browser": chatBrowserRequest,
  "chat.preview": previewRequest,
  "chat.linkPreview": z.object({ url: z.string().min(1).max(8192) }),
  "chat.githubReference": z.object({ taskId: id }),
  "chat.githubLinkPreview": z.object({ taskId: id, url: z.string().min(1).max(8192) }),
  "relay.groups": z.object({}),
  "relay.group.create": z.object({ name: z.string().trim().min(1).max(80), creationKey: z.string().min(16).max(256).optional() }),
  "relay.group.join": z.object({ link: z.string().max(16_384) }),
  "relay.group.leave": z.object({ groupId: z.string().min(1).max(128) }),
  "board.get": z.object({}),
  "project.setParent": z.object({ path: text }),
  "project.create": z.object({ name: label, parent: text }),
  "project.add": z.object({ name: label.optional(), path: text, logicalId: id.optional() }),
  "project.remove": z.object({ projectId: id }),
  "project.associate": z.object({ projectId: id, logicalId: id.nullable(), expectedLogicalId: id.optional() }),
  "project.dictation.terms": z.object({ projectId: id, change: dictationTermChange }),
  "provider.set": z.object({ providerId: id, config: providerConfig }),
  "provider.detect": z.object({ providerId: id.optional() }),
  "provider.usage": z.object({ providerId: id }),
  "provider.models": z.object({ providerId: id, refresh: z.boolean().optional() }),
  "provider.default": z.object({ providerId: id.optional() }),
  "executeConfig.change": z.discriminatedUnion("op", [
    z.object({ op: z.literal("add"), config: executeConfig }),
    z.object({ op: z.literal("edit"), config: executeConfig }),
    z.object({ op: z.literal("default"), category: executeCategory }),
    z.object({ op: z.literal("delete"), category: executeCategory }),
  ]),
  "integration.projects": z.object({}),
  "integration.configs": z.object({}),
  "integration.create": z.object({
    projectId: id, category: executeCategory.optional(), title: label.optional(), description: text, todo: z.boolean().optional(),
  }).strict(),
  "integration.status": z.object({ taskId: id }),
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
  "chat.image": z.object({ taskId: id, path: text }),
  "speech.setup": z.object({}),
  "speech.configure": z.object({ enabled: z.boolean().optional(), modelId: z.string().max(80).optional() }),
  "speech.download": z.object({ modelId: z.string().min(1).max(80) }),
  "speech.record.start": z.object({ id, words: z.object({
    removeFillers: z.boolean(), terms: z.array(dictationTerm.extend({ hint: z.literal(true).optional() })).max(MAX_DICTATION_TERMS * 2 + 1),
  }).optional(), projectId: id.optional() }),
  "speech.record.append": z.object({ id, pcm: z.string().min(4).max(88_000).regex(/^[A-Za-z0-9+/]+={0,2}$/u) }),
  "speech.record.finish": z.object({ id }),
  "speech.record.cancel": z.object({ id }),
  "quick.ask": z.object({ effort:id.optional(), providerId: dictationCleanupProvider, model: z.string().trim().min(1).max(256).optional(), question: z.string().trim().min(1).max(20_000) }),
  "speech.cleanup.settings": z.object({ providerId: dictationCleanupProvider.optional() }),
  "speech.cleanup.configure": z.object({
    enabled: z.boolean().optional(), consent: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
    providerId: dictationCleanupProvider.optional(),
    expectedProviderId: dictationCleanupProvider.optional(),
    model: id.nullable().optional(), instructions: z.string().max(2000).optional(),
    correctionWord: z.string().max(64).optional(),
  }),
  "speech.cleanup.run": z.object({ id, text: z.string().max(20_000), vocabulary: z.array(dictationTerm.shape.term).max(200).optional() }),
  "speech.cleanup.cancel": z.object({ id }),
  "chat.workspace.entries": z.object({ taskId: id, folder: z.string().max(4096) }),
  "chat.workspace.search": z.object({ taskId: id, searchId: id.optional(), query: z.string().trim().min(1).max(180).refine((value) => !/[\r\n\u0000]/u.test(value)) }),
  "chat.workspace.search.cancel": z.object({ searchId: id }),
  "chat.workspace.fileLinks": z.object({ taskId: id, paths: z.array(z.string().min(1).max(4096)).min(1).max(96), fresh: z.boolean().optional() }),
  "chat.workspace.nativePath": z.object({ taskId: id, path: z.string().max(4096) }),
  "chat.workspace.open": z.object({ taskId: id, path: z.string().min(1).max(4096) }),
  "chat.workspace.download": z.object({ taskId: id, path: z.string().min(1).max(4096), stream: z.boolean().optional(),
    offset: z.number().int().nonnegative(), revision: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  }).refine(({ offset, revision }) => offset === 0 || revision !== undefined),
  "chat.workspace.save": z.object({
    taskId: id, path: z.string().min(1).max(4096), revision: z.string().regex(/^[a-f0-9]{64}$/u),
    text: z.string().max(workspaceFileLimit, {
      error: (issue) => workspaceSizeError(Buffer.byteLength(String(issue.input)), "编辑"),
    }),
  }),
  "chat.workspace.status": z.object({ taskId: id }),
  "chat.workspace.gitActions": z.object({ taskId: id }),
  "chat.workspace.commit": z.object({ taskId: id, branch: z.string().min(1).max(1000), head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u).optional(),
    tree: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u), message: z.string().trim().min(1).max(16_000).refine((value) => !value.includes("\0")) }),
  "chat.workspace.push": z.object({ taskId: id, branch: z.string().min(1).max(1000), head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
    destination: z.string().regex(/^[a-f0-9]{64}$/u) }),
  "chat.workspace.history": z.object({ taskId: id }),
  "chat.workspace.branchCompare": z.object({ taskId: id }),
  "chat.workspace.identity": z.object({ taskId: id }),
  "chat.workspace.branches": z.object({ taskId: id, details: z.boolean().optional() }),
  "chat.workspace.pr.get": z.object({ taskId: id }),
  "chat.workspace.pr.section": z.object({ taskId: id, target: workspacePullRequestTarget, section: z.enum(["checks", "comments", "files"]),
    page: z.number().int().min(1).max(100).default(1), headOid: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu).optional(),
    baseOid: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu).optional() }),
  "chat.workspace.pr.link": z.object({ taskId: id, branch: z.string().min(1).max(1000), target: workspacePullRequestTarget.nullable(),
    expected: workspacePullRequestTarget.nullable() }),
  "chat.workspace.pr.discussion": z.object({ taskId: id, branch: z.string().min(1).max(1000), target: workspacePullRequestTarget,
    action: z.discriminatedUnion("kind", [z.object({ kind: z.literal("comment"), body: workspacePrComment }),
      z.object({ kind: z.literal("reply"), threadId: workspacePrThread, body: workspacePrComment }),
      z.object({ kind: z.literal("resolve"), threadId: workspacePrThread, resolved: z.boolean() })]) }),
  "chat.workspace.pr.ask": z.object({ taskId: id, branch: z.string().min(1).max(1000), target: workspacePullRequestTarget,
    threadId: workspacePrThread, requestId: z.uuid() }),
  "chat.workspace.pr.fileViews": z.object({ taskId: id, target: workspacePullRequestTarget,
    ...workspacePrRevision, cursor: z.string().min(1).max(1024).optional() }),
  "chat.workspace.pr.fileViewed": z.object({ taskId: id, branch: z.string().min(1).max(1000), target: workspacePullRequestTarget,
    ...workspacePrRevision, path: workspacePrPath, viewed: z.boolean() }),
  "chat.workspace.pr.fileContext": z.object(workspacePrFile),
  "chat.workspace.pr.lineComment": z.object({ ...workspacePrFile, branch: z.string().min(1).max(1000), body: workspacePrComment,
    startLine: z.number().int().min(1).max(10_000_000), line: z.number().int().min(1).max(10_000_000) })
    .refine(({ startLine, line }) => startLine <= line, { path: ["startLine"] }),
  "chat.workspace.switchBranch": z.object({ taskId: id,
    branch: z.string().min(1).max(1000),
    targetHead: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
    current: z.object({ branch: z.string().min(1).max(1000).optional(), head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u).optional() }),
    source: z.discriminatedUnion("kind", [z.object({ kind: z.literal("new") }),
      z.object({ kind: z.literal("remote"), name: z.string().refine(validWorkspaceBranchName) })]).optional(),
  }),
  "chat.workspace.branchDiff": z.object({ taskId: id, path: z.string().min(1).max(4096),
    previousPath: z.string().min(1).max(4096).optional(),
    mergeBase: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u), head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u) }),
  "chat.workspace.review.get": z.object({ taskId: id }),
  "chat.workspace.review.save": z.object({ taskId: id, noteId: z.uuid(), revision: z.uuid().optional(), draft: workspaceReviewDraft }),
  "chat.workspace.review.remove": z.object({ taskId: id, notes: z.array(workspaceReviewVersion).min(1).max(200) }),
  "chat.workspace.review.send": z.object({ taskId: id, notes: z.array(workspaceReviewVersion).min(1).max(200),
    target: z.discriminatedUnion("kind", [z.object({ kind: z.literal("existing"), taskId: id }),
      z.object({ kind: z.literal("new"), providerId: id })]) }),
  "chat.workspace.diff": z.object({ taskId: id, path: z.string().min(1).max(4096), staged: z.boolean(),
    previousPath: z.string().min(1).max(4096).optional() }),
  "chat.workspace.createEntry": z.object({ taskId: id, folder: z.string().max(4096), name: z.string().trim().min(1).max(255), kind: z.enum(["file", "directory"]) }),
  "chat.workspace.stage": z.object({ taskId: id, action: z.enum(["stage", "unstage"]), path: z.string().min(1).max(4096).optional() }),
  "chat.approval": z.object({ taskId: id, approval: providerApproval.nullable() }),
  "chat.goal": z.object({ taskId: id, action: z.enum(["set", "pause", "resume", "clear"]), objective: z.string().trim().min(1).max(8000).optional() }),
  "chat.workers": z.object({ taskId: id, workerId: id.optional() }),
  "chat.worker.stop": z.object({ taskId: id, workerId: id }),
  "chat.worker.respond": z.object({ taskId: id, workerId: id, promptId: id, response: chatWorkerResponse }),
  "chat.handoff": z.object({ taskId: id, providerId: id }),
  "chat.switchProvider": z.object({ taskId: id, providerId: id, model: id.optional() }),
  "chat.page": z.object({ taskId: id, before: z.number().int().nonnegative().optional(),
    beforeText: z.object({ id, offset: z.number().int().positive() }).optional(),
    around: z.number().int().nonnegative().optional(), aroundMessageId: id.optional() })
    .refine(({ before, beforeText }) => !beforeText || before !== undefined)
    .refine(({ before, around, aroundMessageId }) => before === undefined || (around === undefined && !aroundMessageId)),
  "chat.outline": z.object({ taskId: id }),
  "chat.find": z.object({ taskId: id, query: z.string().trim().min(1).max(180), before: z.number().int().nonnegative().optional(),
    includePromptReplies: z.boolean().optional() }),
  "chat.find.occurrences": z.object({ taskId: id, query: z.string().trim().min(1).max(180),
    from: z.number().int().nonnegative(), to: z.number().int().nonnegative(), ordinal: z.number().int().nonnegative().optional(),
    ordered: z.boolean().optional(), fileEdits: z.boolean().optional(), proseOnly: z.boolean().optional() })
    .refine(({ from, to }) => to >= from && to - from <= 16_384),
  "chat.send": z.object({ taskId: id, messageId: id, draft: chatDraft, intent: z.enum(["queue", "steer", "revise"]).optional(),
    expectedTurn: id.optional(), command: z.enum(["compact", "clear"]).optional() }),
  "chat.send.status": z.object({ taskId: id, messageId: id }),
  "chat.queue.edit": z.object({ taskId: id, messageId: id, draft: chatDraft, leaseId: id.optional() }),
  "chat.queue.move": z.discriminatedUnion("direction", [
    z.object({ taskId: id, messageId: id, direction: z.enum(["up", "down"]) }),
    z.object({ taskId: id, messageId: id, direction: z.enum(["before", "after"]), relativeTo: id }),
  ]),
  "chat.queue.remove": z.union([
    z.object({ taskId: id, messageId: id }),
    z.object({ taskId: id, messageIds: z.array(id).min(1).max(30) }),
  ]),
  "chat.queue.send": z.object({ taskId: id, messageId: id, expectedTurn: id.nullable().optional() }),
  "chat.queue.resume": z.object({ taskId: id }),
  "chat.queue.editLease": z.object({ taskId: id, messageId: id, leaseId: id, action: z.enum(["acquire", "renew", "release"]) }),
  "chat.queue.editStatus": z.object({ taskId: id, messageId: id, leaseId: id }),
  "chat.question": z.object({ taskId: id, permissionId: id, answers: z.record(id, z.string().max(16_384)) }),
  "chat.fork": z.object({ taskId: id, messageId: id.optional(), projectId: id.optional() }),
  "chat.rewind": z.object({ taskId: id, messageId: id, expectedEpoch: z.number().int().nonnegative().optional(),
    expectedTotal: z.number().int().nonnegative().optional(), requestId: id.optional(), recoveryOnly: z.boolean().optional() }),
  "chat.continue": z.object({ taskId: id, surface: z.enum(["chat", "terminal"]) }),
  "chat.session.info": z.object({ taskId: id }),
  "chat.context.copy": z.object({ taskId: id, epoch: z.number().int().nonnegative().optional() }),
  "chat.quick.list": inQuickCommandProject({ query: z.string().max(1024).optional(), preview: z.boolean().optional() }),
  "chat.quick.get": inQuickCommandProject({ id }),
  "chat.quick.save": inQuickCommandProject({ command: chatQuickCommand.extend({ revision: id.optional() }) }),
  "chat.quick.remove": inQuickCommandProject({ id, revision: id }),
  "chat.quick.run": inQuickCommandProject({ id, revision: id, requestId: id, cwd: z.string().min(1).max(4096).optional() }),
  "chat.create": z.object({ projectId: id, providerId: id, title: label.optional(), cwd: text.optional() }),
  "chat.resume.workspaces": z.object({
    taskId: id.optional(), projectIds: z.array(id).min(1).max(128).optional(), logicalId: id.optional(), scope: z.enum(["project", "all"]),
  }).refine(({ taskId, projectIds, logicalId, scope }) => scope === "all" ? !projectIds && !logicalId :
    projectIds ? !!logicalId : !!taskId && !logicalId,
    { message: "Project scope requires a task or registered projects" }),
  "chat.resume.history": z.discriminatedUnion("action", [
    z.object({ action: z.literal("start"), scanId: id, projectId: id, scopeTaskId: id.optional(), cwd: text.optional(),
      providerId: id, depth: resumeHistoryDepthSchema }),
    z.object({ action: z.literal("next"), scanId: id, offset: z.number().int().positive() }),
    z.object({ action: z.literal("cancel"), scanId: id }),
  ]),
  "chat.resume.search": z.object({
    taskId: id.optional(), projectIds: z.array(id).min(1).max(128).optional(), logicalId: id.optional(),
    scope: z.enum(["workspace", "project", "all"]), providerId: id.optional(),
    providerIds: z.array(id).min(1).max(64).optional(),
    query: z.string().trim().min(1).max(resumeSearchQueryLimit),
  }).refine(({ taskId, projectIds, logicalId, scope }) => scope === "project" ?
    (projectIds ? !!logicalId : !!taskId && !logicalId) : !projectIds && !logicalId && (scope === "all" || !!taskId),
  { message: "Workspace and project scopes require a task or registered projects" }),
  "chat.readRestriction.configure": z.object({ enabled: z.boolean() }),
  "chat.resume.search.configure": z.object({ enabled: z.boolean() }),
  "chat.resume.summaries": z.object({ taskIds: z.array(id).min(1).max(32) }),
  "chat.resume.preview": z.discriminatedUnion("source", [
    savedResumeSource.extend({ fullPrompt: z.literal(true).optional() }),
    nativeResumeSource.extend({ fullPrompt: z.literal(true).optional() }),
  ]),
  "chat.resume.handoff.info": resumeSource,
  "chat.resume.handoff": z.object({ session: resumeSource, providerId: id, model: id.optional(),
    context: z.enum(["focused", "complete"]), title: z.string().trim().min(1).max(160) }),
  "chat.resume.log": z.object({ session: nativeResumeSource, part: z.number().int().min(0).max(10_000),
    offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), identity: z.string().length(64).optional(),
    length: z.number().int().min(64 * 1024).max(1024 * 1024).optional(),
    checkpoint: z.object({ hash: z.string().length(64), size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      stamp: z.string().max(25).regex(/^-?\d+$/u) }).optional() }),
  "chat.resume.nativeSearch": z.object({
    projectId: id, scopeTaskId: id.optional(), cwd: text.optional(), providerId: id, requestId: id.optional(),
    sessions: z.array(z.object({ id, resumeKey: z.string().length(64) }))
      .min(1).max(nativeResumeSearchBatchSize),
    query: z.string().trim().min(1).max(resumeSearchQueryLimit),
  }),
  "chat.resume.nativeSearch.cancel": z.object({ requestId: id }),
  "chat.history": z.object({ projectId: id, providerId: id, taskId: id.optional(), scopeTaskId: id.optional(), cwd: text.optional(), unopenedOnly: z.boolean().optional() }),
  "chat.adopt": z.object({ projectId: id, providerId: id, taskId: id.optional(), scopeTaskId: id.optional(), cwd: text.optional(), sessionId: id,
    resumeKey: z.string().length(64).optional(), copy: z.boolean().optional(), surface: z.enum(["chat", "terminal"]).optional() }),
  "chat.rename": z.object({ taskId: id, title: label }),
  "chat.archive": z.object({ taskId: id, archived: z.boolean() }),
  "chat.controls": z.object({ taskId: id }),
  "chat.option": z.object({ taskId: id, option: id, value: id }),
  "chat.terminal.open": z.object({ taskId: id }),
  "chat.terminal.input": z.object({ taskId: id, text: z.string().min(1).max(4096) }),
  "chat.terminal.close": z.object({ taskId: id }),
  "chat.terminal.newChat": z.object({ taskId: id }),
  "task.create": z.object({
    projectId: id.optional(), title: z.string().trim().max(180).optional(), description: text, cwd: text.optional(),
    execution: taskExecution.nullish(), attachments: taskAttachments.optional(),
  }),
  "task.update": z.object({
    taskId: id, title: z.string().trim().max(180).optional(), description: text,
    projectId: id.nullish(), cwd: text.nullish(), execution: taskExecution.nullish(),
    attachments: taskAttachments.optional(),
  }),
  "task.setKey": z.object({ taskId: id, keyTask: z.boolean(), ifUnset: z.boolean().optional() }),
  "task.delete": z.object({ taskId: id }),
  "task.get": z.object({ taskId: id }),
  "task.options": z.object({ providerId: id, projectId: id.optional(), cwd: text.optional(), model: id.optional() }),
  "task.start": z.object({ taskId: id, providerId: id.optional(), options: taskOptions.nullish() }),
  "task.message": z.object({ taskId: id, text, attachments: z.array(chatAttachment).max(3).optional(), revise: z.boolean().optional() }),
  "task.cancel": z.object({ taskId: id, expectedTurn: id.optional() }),
  "task.finish": z.object({ taskId: id, fromWaiting: z.boolean().optional() }),
  "task.permission": z.object({ taskId: id, permissionId: id, optionId: z.string().min(1).max(16_384), answer: text.optional() }),
} as const;

export type Method = keyof typeof requests;
export const teamDraft = requests["team.start"].extend({
  goal: z.string(), projectId: z.string(),
  members: teamMember.extend({ title: z.string(), instruction: z.string() }).array().max(48),
});

export type Params<M extends Method> = z.input<(typeof requests)[M]>;
export const providerModels = z.object({
  choices: z.array(z.object({ id: z.string(), label: z.string() })),
  current: z.string().optional(),
  defaultModel: z.string().optional(),
  settings: z.record(z.string(), z.object({
    efforts: z.array(z.string()), defaultEffort: z.string().optional(), fast: z.boolean(),
  })).optional(),
});

export interface Results {
  "team.designer": WorkflowDesigner;
  "team.configureDesigner": WorkflowDesigner;
  "team.plan": Task;
  "team.list": Team[];
  "workspace.open": Extract<Connection,{kind:"direct"}>;
  "account.host": AccountHostStatus;
  "team.access": TeamAccess;
  "team.shared": SharedCatalog;
  "team.library": Catalog & { projectRoles?: TeamMember[] };
  "team.manage": Catalog;
  "team.previewRole": RoleLock;
  "team.roleTask": Task;
  "team.start": Team;
  "team.control": Team;
  "plugin.list": PanelPlugin[];
  "plugin.runtime": { revision: number; plugins: string[]; providers: string[]; error?: string };
  "plugin.reload": Results["plugin.runtime"];
  "plugin.call": unknown;
  "plugin.install": PanelPlugin[];
  "plugin.configure": PanelPlugin[];
  "plugin.remove": PanelPlugin[];
  "plugin.panel": string;
  "plugin.refresh": PluginContent & { syncedAt: string; stale?: boolean };
  "plugin.start": Task;
  "plugin.link": Task;
  "diagnostics.upload": { file: string };
  "diagnostics.ping": { relayMs?: number };
  "chat.browser": ChatBrowserResult;
  "chat.preview": PreviewReply;
  "chat.linkPreview": LinkPreviewResult;
  "chat.githubReference": GitHubLinkRepository | null;
  "chat.githubLinkPreview": GitHubLinkPreviewResult;
  "relay.groups": import("./relay-groups.js").RelayGroupSession[];
  "relay.group.create": import("./relay-groups.js").RelayGroupSession;
  "relay.group.join": import("./relay-groups.js").RelayGroupSession;
  "relay.group.leave": boolean;
  "board.get": Snapshot;
  "project.setParent": string;
  "project.create": Project;
  "project.add": Project;
  "project.remove": boolean;
  "project.associate": Project;
  "project.dictation.terms": Project;
  "provider.set": ProviderInfo;
  "provider.detect": ProviderInfo[];
  "provider.usage": PlanUsage;
  "provider.models": z.infer<typeof providerModels>;
  "provider.default": ProviderInfo[];
  "executeConfig.change": ExecuteConfig[];
  "integration.projects": Pick<Project, "id" | "name" | "path">[];
  "integration.configs": IntegrationConfig[];
  "integration.create": IntegrationTask;
  "integration.status": IntegrationTask;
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
  "chat.image": Extract<ChatAttachment, { kind: "image" }>;
  "speech.setup": DictationSetup;
  "speech.configure": DictationSetup;
  "speech.download": DictationSetup;
  "speech.record.start": { ready: boolean };
  "speech.record.append": { preview: string };
  "speech.record.finish": { text: string; cleanup?: boolean };
  "speech.record.cancel": boolean;
  "quick.ask": string;
  "speech.cleanup.settings": DictationCleanupSettings;
  "speech.cleanup.configure": DictationCleanupSettings;
  "speech.cleanup.run": DictationCleanupResult;
  "speech.cleanup.cancel": boolean;
  "chat.workspace.entries": { entries: WorkspaceEntry[]; truncated: boolean };
  "chat.workspace.search": { paths: string[]; files: Array<{ path: string; hits: WorkspaceSearchHit[] }>; truncated: boolean };
  "chat.workspace.search.cancel": boolean;
  "chat.workspace.fileLinks": { files: string[] };
  "chat.workspace.nativePath": { cwd: string; path: string };
  "chat.workspace.open": WorkspaceText | Extract<ChatAttachment, { kind: "image" }>;
  "chat.workspace.download": { name: string; size: number; offset: number; bytes: number; data: string; revision: string };
  "chat.workspace.save": { outcome: "saved" | "conflict"; file: WorkspaceText };
  "chat.workspace.status": { branch: string; changes: WorkspaceChange[]; truncated: boolean };
  "chat.workspace.gitActions": WorkspaceGitActions;
  "chat.workspace.commit": { id: string };
  "chat.workspace.push": { tracking: boolean };
  "chat.workspace.history": WorkspaceCommit[];
  "chat.workspace.branchCompare": WorkspaceBranchComparison | null;
  "chat.workspace.identity": ChatWorkspaceIdentity;
  "chat.workspace.branches": WorkspaceLocalBranches;
  "chat.workspace.pr.get": WorkspacePullRequestOverview;
  "chat.workspace.pr.section": WorkspacePullRequestSection;
  "chat.workspace.pr.link": WorkspacePullRequestTarget | null;
  "chat.workspace.pr.discussion": WorkspacePullRequestDiscussionUpdate;
  "chat.workspace.pr.ask": { taskId: string };
  "chat.workspace.pr.fileViews": WorkspacePullRequestFileViews;
  "chat.workspace.pr.fileViewed": { path: string; state: WorkspacePullRequestFileView };
  "chat.workspace.pr.fileContext": { text?: string };
  "chat.workspace.pr.lineComment": WorkspacePullRequestDiscussionUpdate;
  "chat.workspace.switchBranch": { branch: string; head?: string; warning?: string };
  "chat.workspace.branchDiff": Results["chat.workspace.diff"];
  "chat.workspace.review.get": WorkspaceReview;
  "chat.workspace.review.save": WorkspaceReviewNote;
  "chat.workspace.review.remove": true;
  "chat.workspace.review.send": { taskId: string; notes: WorkspaceReviewNote[] };
  "chat.workspace.diff": { text: string; truncated: boolean };
  "chat.workspace.createEntry": WorkspaceEntry;
  "chat.workspace.stage": { updated: boolean };
  "chat.approval": Task;
  "chat.goal": AgentControls;
  "chat.workers": ChatWorkerState;
  "chat.worker.stop": boolean;
  "chat.worker.respond": boolean;
  "chat.handoff": Task;
  "chat.switchProvider": Task;
  "chat.page": ConversationPage;
  "chat.outline": { epoch: number; total: number; rows: ChatOutlineEntry[]; omitted: number };
  "chat.find": { matches: Array<{ id: string; excerpt: string; index: number }>; next?: number };
  "chat.find.occurrences": ChatFindPage;
  "chat.send": Task;
  "chat.send.status": boolean;
  "chat.queue.edit": Task;
  "chat.queue.move": Task;
  "chat.queue.remove": Task;
  "chat.queue.send": Task;
  "chat.queue.resume": Task;
  "chat.queue.editLease": QueuedMessage | null;
  "chat.queue.editStatus": boolean;
  "chat.question": Task;
  "chat.fork": Task;
  "chat.rewind": Task;
  "chat.continue": Task;
  "chat.session.info": { id?: string; cwd: string; providerId?: string };
  "chat.context.copy": { text: string };
  "chat.quick.list": ChatQuickCommandSummary[];
  "chat.quick.get": ChatQuickCommand;
  "chat.quick.save": ChatQuickCommand;
  "chat.quick.remove": true;
  "chat.quick.run": { taskId: string };
  "chat.create": Task;
  "chat.resume.workspaces": Array<{ projectId: string; cwd: string; branch?: string }>;
  "chat.resume.history": { rows: NativeConversation[]; offset?: number; more?: boolean; partial?: boolean };
  "chat.resume.search": ResumeSearchHit[];
  "chat.resume.nativeSearch": { matches: NativeResumeSearchHit[]; partial?: boolean };
  "chat.resume.nativeSearch.cancel": boolean;
  "chat.readRestriction.configure": { enabled: boolean };
  "chat.resume.search.configure": { enabled: boolean };
  "chat.resume.preview": ResumeConversationPreview;
  "chat.resume.handoff.info": { focused: boolean; complete: boolean };
  "chat.resume.handoff": Task;
  "chat.resume.log": ResumeSessionLog;
  "chat.resume.summaries": ResumeSessionSummary[];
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
  "task.setKey": boolean;
  "task.delete": boolean;
  "task.get": Conversation & { draftAttachments?: ChatAttachment[] };
  "task.options": TaskOptions;
  "task.start": Task;
  "task.message": Task;
  "task.cancel": Task;
  "task.finish": Task;
  "task.permission": Task;
}

export function isMediaRequest(method: string) {
  return method === "chat.image" || method === "chat.workspace.download";
}

export const requestEnvelope = z.object({
  trace: diagnosticTrace.optional(),
  id: z.number().int().nonnegative(),
  method: z.string(),
  params: z.unknown(),
});

export type ServerFrame =
  | { id: number; result: unknown; daemonMs?: number }
  | { id: number; error: string; upgrade?: UpgradeSide; daemonMs?: number }
  | { event: "board"; data: Snapshot }
  | { event: "board.delta"; data: BoardDelta }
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
