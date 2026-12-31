export { serverFingerprint } from "./role-mcp.js";
import { acpSession } from "./acp.js";
import { codexSession } from "./codex.js";
export { inspectCodexTextTarget, runCodexTextTask } from "./codex-text-task.js";
export { inspectAgyTextTarget, runAgyTextTask } from "./agy-text-task.js";
export { readCodexTokenHistory, findCodexConversationLog, listCodexModels, readCodexHistory, readCodexConversationPreview } from "./codex.js";
export { listAcpModels } from "./acp.js";
export { readPlanUsage } from "./plan-usage.js";
export { listAgyModels } from "./agy-models.js";
import { launchEnvironment, type Launch } from "./rpc.js";
import { resolveExecutable } from "./probe.js";
import type { NativeMessage } from "./history.js";
import type { AgentControls, AgentQuestion, ApprovalContext, ChatAttachment, ChatWorkerResponse, PermissionRequest, ProviderApproval, ProviderInfo, TimelineItem } from "@agentboard2/protocol";

export interface RunHooks {
  firstRoleTurn?: boolean;
  roleContext?: string;
  teamTool?(name: string, args: unknown): Promise<unknown>;
  tokens?(usage: import("@agentboard2/protocol").TokenCounts, mode: "session" | "turn", last?: import("@agentboard2/protocol").TokenCounts): void;
  surface?(update: import("@agentboard2/protocol").SurfaceUpdate): void;
  command?: "compact";
  text(text: string, parts?: string[]): void;
  started?(nativeTurnId: string): void;
  interrupted?(): void;
  questions?(questions: AgentQuestion[]): Promise<Record<string, string>>;
  permission(title: string, options: PermissionRequest["options"], context?: ApprovalContext): Promise<string>;
  question?(title: string, options: Array<{ id: string; label: string }>, allowText: boolean): Promise<string>;
  timeline?(item: TimelineItem): void;
  controls?(controls: AgentControls): void;
}

export interface AgentSession {
  readonly id: string;
  readonly closed: boolean;
  readonly history?: NativeMessage[];
  run(prompt: string, hooks: RunHooks, attachments?: ChatAttachment[]): Promise<string>;
  close(): void | Promise<void>;
  cancel?(): void | Promise<void>;
  stopWorker?(id: string): Promise<void>;
  hasWorker?(id: string): boolean;
  workerPrompt?(id: string): PermissionRequest | undefined;
  respondToWorker?(id: string, promptId: string, response: ChatWorkerResponse): void;
  steer?(text: string, attachments: ChatAttachment[], messageId: string): Promise<string | undefined>;
  fork?(lastTurnId?: string): Promise<string>;
  rewind?(beforeTurnId: string): Promise<void>;
  nativeTail?(): Promise<string | null>;
  goal?(action: "set" | "pause" | "resume" | "clear", objective?: string): Promise<AgentControls>;
  controls?(): AgentControls;
  refreshControls?(): Promise<AgentControls>;
  setOption?(id: string, value: string): Promise<AgentControls>;
}

export interface ProviderPlugin {
  id: string;
  name: string;
  command: string;
  args: string[];
  native?: "codex" | "acp";
  terminal?: { command: string; resumeArgs?: (id: string) => string[] };
  login?: { command: string; args: string[]; profileEnv?: string };
  accountSupport?: ProviderInfo["accountSupport"];
  installUrl?: string;
  defaultEnabled?: boolean;
  chatPrerequisite?(launch: Launch): string | undefined;
  open(launch: Launch, sessionId?: string, signal?: AbortSignal): Promise<AgentSession>;
}

const acp = (id: string, name: string, command: string, args: string[], installUrl: string,
  options: Partial<ProviderPlugin> = {}): ProviderPlugin => ({
  id, name, command, args, installUrl, native: "acp", defaultEnabled: false,
  terminal: { command }, open: acpSession, ...options,
});

export const builtInProviders: readonly ProviderPlugin[] = [
  {
    id: "codex", name: "Codex", command: "codex", args: ["app-server"], native: "codex",
    terminal: { command: "codex", resumeArgs: (id) => ["resume", id] },
    login: { command: "codex", args: ["login", "--device-auth"], profileEnv: "CODEX_HOME" },
    accountSupport: "isolated", installUrl: "https://github.com/openai/codex", open: codexSession,
  },
  {
    id: "antigravity", name: "Antigravity", command: "agy", args: ["acp"], native: "acp",
    terminal: { command: "agy", resumeArgs: (id) => ["--conversation", id] },
    accountSupport: "antigravity", installUrl: "https://antigravity.google/",
    open: (launch, sessionId, signal) => acpSession(launch, sessionId, signal, true),
  },
  acp("cursor", "Cursor", "cursor-agent", ["acp"], "https://cursor.com/docs/cli/overview", {
    defaultEnabled: true, login: { command: "cursor-agent", args: ["login"] }, accountSupport: "provider",
    terminal: { command: "cursor-agent", resumeArgs: (id) => ["--resume", id] },
  }),
  acp("codebuddy", "CodeBuddy", "codebuddy", ["--acp"], "https://www.codebuddy.cn/cli/", {
    defaultEnabled: true, terminal: { command: "codebuddy", resumeArgs: (id) => ["--resume", id] },
  }),
  acp("claude", "Claude Code", "claude-agent-acp", [], "https://github.com/agentclientprotocol/claude-agent-acp", {
    terminal: { command: "claude", resumeArgs: (id) => ["--resume", id] },
    login: { command: "claude", args: ["auth", "login"], profileEnv: "CLAUDE_CONFIG_DIR" }, accountSupport: "isolated",
  }),
  acp("opencode", "OpenCode", "opencode", ["acp"], "https://opencode.ai/", {
    terminal: { command: "opencode", resumeArgs: (id) => ["--session", id] },
  }),
  acp("copilot", "GitHub Copilot CLI", "copilot", ["--acp"], "https://github.com/github/copilot-cli"),
  acp("gemini", "Gemini CLI", "gemini", ["--acp"], "https://github.com/google-gemini/gemini-cli"),
  acp("grok", "Grok", "grok", ["agent", "stdio"], "https://x.ai/cli"),
  acp("goose", "Goose", "goose", ["acp"], "https://github.com/block/goose"),
  acp("kilo", "Kilo", "kilo", ["acp"], "https://kilocode.ai/"),
  acp("hermes", "Hermes Agent", "hermes", ["acp"], "https://github.com/NousResearch/hermes-agent"),
  acp("qwen", "Qwen Code", "qwen", ["--acp"], "https://github.com/QwenLM/qwen-code"),
  acp("pi", "Pi", "pi-acp", [], "https://github.com/svkozak/pi-acp#readme", {
    terminal: { command: "pi", resumeArgs: (id) => ["--session", id] },
    chatPrerequisite(launch) {
      if (launch.command !== "pi-acp") return;
      const env = launchEnvironment(launch);
      const command = env.PI_ACP_PI_COMMAND ?? (process.platform === "win32" ? "pi.cmd" : "pi");
      if (!resolveExecutable(command, launch.env, launch.cwd)) return "pi-acp 需要 Pi CLI，请安装 Pi 或配置 PI_ACP_PI_COMMAND";
    },
  }),
  acp("omp", "Oh My Pi", "omp", ["acp"], "https://github.com/can1357/oh-my-pi"),
  acp("cline", "Cline", "cline", ["--acp"], "https://cline.bot/"),
  acp("auggie", "Auggie", "auggie", ["--acp"], "https://www.augmentcode.com/"),
  acp("kiro", "Kiro CLI", "kiro-cli", ["acp"], "https://kiro.dev/"),
];

const terminalApprovals: Partial<Record<ProviderApproval, Record<string, string[]>>> = {
  manual: {
    codex: ["-a", "on-request", "-s", "read-only", "-c", "approvals_reviewer=user"],
    claude: ["--permission-mode", "default"], grok: ["--permission-mode", "default"],
  },
  "accept-edits": { claude: ["--permission-mode", "acceptEdits"] },
  automatic: {
    codex: ["--approve-for-me"], claude: ["--permission-mode", "auto"], cursor: ["--auto-review"],
    antigravity: ["--mode", "auto"],
  },
  "full-access": {
    codex: ["--dangerously-bypass-approvals-and-sandbox"], claude: ["--dangerously-skip-permissions"],
    antigravity: ["--dangerously-skip-permissions"], codebuddy: ["--dangerously-skip-permissions"],
    cursor: ["--yolo"], qwen: ["--approval-mode", "yolo"], kiro: ["--trust-all-tools"],
    copilot: ["--yolo"], hermes: ["--yolo"], grok: ["--permission-mode", "bypassPermissions"],
  },
};

export function terminalApprovalArgs(providerId: string, approval?: ProviderApproval): string[] {
  return approval ? terminalApprovals[approval]?.[providerId] ?? [] : [];
}

export function chatApprovalModes(providerId: string): { automatic: boolean; acceptEdits: boolean } {
  return {
    automatic: ["codex", "claude", "codebuddy"].includes(providerId),
    acceptEdits: ["claude", "antigravity", "codebuddy"].includes(providerId),
  };
}

export { probeProvider, resolveExecutable } from "./probe.js";
export { createConversationPreview, listNativeConversations, sameConversationLog, type NativeConversationLog, type NativeHistoryRow, type NativeHistorySelection } from "./history.js";
export { fileConversations, findFileConversationLog, readFileConversationPreview, searchFileConversations } from "./file-history.js";
export { findAcpConversationLogs, isAcpTranscriptProvider, listCursorTerminalConversations, readAcpConversationPreview, readAcpTranscriptHistory, reconcileAcpTranscriptHistory,
  searchAcpTranscriptFiles } from "./acp-transcript-files.js";
export { readCodexSearchLines } from "./codex.js";
export { cursorTerminalSession } from "./cursor-terminal-session.js";
export type { NativeSearchLine } from "./history.js";
export { launchEnvironment, stopProviderProcess, type Launch } from "./rpc.js";
