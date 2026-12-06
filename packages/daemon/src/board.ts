import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, copyFileSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import type {
  AgentControls, AgentOption, AgentQuestion, ChatAttachment, Conversation, ConversationPage, Message, Params, PermissionRequest, ProviderInfo, QueuedMessage, ServerFrame, Snapshot, Task,
} from "@agentboard2/protocol";
import { chatApprovalModes, fileConversations, listAcpModels, listAgyModels, listCodexModels, listNativeConversations, probeProvider, readCodexHistory, terminalApprovalArgs, type AgentSession, type Launch, type ProviderPlugin } from "@agentboard2/providers";
import { AntigravityAccount } from "./antigravity-account.js";
import { Store, type StoredTask } from "./store.js";
import { Accounts } from "./accounts.js";
import { TerminalSessions } from "./terminal.js";

const now = () => new Date().toISOString();
const message = (role: Message["role"], text: string): Message => ({ id: randomUUID(), role, text, at: now() });

function directory(path: string): string {
  const realPath = realpathSync(resolve(path));
  if (!statSync(realPath).isDirectory()) throw new Error("请选择目录");
  return realPath;
}

function gitPaths(cwd: string, ...flags: string[]): string[] {
  const output = execFileSync("git", ["rev-parse", "--path-format=absolute", ...flags], {
    cwd, encoding: "utf8", windowsHide: true, timeout: 9_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const paths = flags.length === 1 ? [output.trim()] : output.trimEnd().split(/\r?\n/u);
  return paths.map((path) => realpathSync(path));
}

function workDirectory(projectPath: string, value?: string): string {
  if (!value) return directory(projectPath);
  const cwd = directory(resolve(projectPath, value));
  if (cwd === projectPath) return cwd;
  try {
    // A single Git startup is faster on Windows, where paths cannot contain newlines.
    const [root, commonDir] = process.platform === "win32"
      ? gitPaths(cwd, "--show-toplevel", "--git-common-dir")
      : gitPaths(cwd, "--show-toplevel");
    if (cwd === root && (commonDir ?? gitPaths(cwd, "--git-common-dir")[0]) ===
        gitPaths(projectPath, "--git-common-dir")[0]) return cwd;
  } catch { /* Expose a path validation error shared by Git and plain-folder projects. */ }
  throw new Error("请指定此项目的目录或属于同一仓库的已有 worktree");
}

interface ActiveRun {
  draft?: Message;
  nativeTurnId?: string;
  timeline: Map<string, Message>;
  updateTimer?: ReturnType<typeof setTimeout>;
  cancelled?: boolean;
  permission?: {
    detail: PermissionRequest;
    resolve(option: string): void;
    resolveAnswers?(answers: Record<string, string>): void;
    legacyAnswers?: Record<string, string>;
    reject(error: Error): void;
  };
}

export class Board {
  private readonly sessions = new Map<string, AgentSession>();
  private readonly sessionAccounts = new Map<string, { id?: string; revision?: number }>();
  private readonly opening = new Map<string, Promise<AgentSession>>();
  private readonly terminalOpening = new Set<string>();
  private readonly adopting = new Set<string>();
  private readonly queueSending = new Map<string, { taskId: string; result: Promise<Task> }>();
  private agyCredentialBusy = false;
  private readonly active = new Map<string, ActiveRun>();
  private readonly jobs = new Set<Promise<void>>();
  private readonly lifetime = new AbortController();
  private stopping = false;
  private readonly detection = new Map<string, NonNullable<ProviderInfo["detection"]>>();
  private readonly detecting = new Map<string, symbol>();
  private readonly accounts: Accounts;
  readonly antigravity: AntigravityAccount;
  private readonly terminals: TerminalSessions;

  constructor(
    private readonly store: Store,
    private readonly host: Snapshot["host"],
    private readonly providers: ReadonlyMap<string, ProviderPlugin>,
    private readonly publish: (frame: ServerFrame) => void,
    private readonly home: string,
  ) {
    this.accounts = new Accounts(home, store);
    this.antigravity = new AntigravityAccount(store, home);
    this.terminals = new TerminalSessions((id) => this.publishTask(id));
  }

  snapshot(): Snapshot {
    return {
      host: this.host,
      capabilities: { providerDetection: true, providerSettings: true, providerModels: true, chatProviderSwitch: true },
      providerDefaults: this.store.state.providerDefaults,
      defaultProvider: this.store.state.defaultProvider,
      projects: this.store.state.projects,
      tasks: this.store.state.tasks.filter(({ task }) => task.kind !== "chat").map(({ task }) => this.visibleTask(task)),
      chats: this.store.state.tasks.filter(({ task }) => task.kind === "chat" || task.stage !== "todo")
        .map(({ task }) => this.visibleTask(task)),
      providers: [...this.providers.values()].map((provider) => this.providerInfo(provider)),
    };
  }

  get busy(): boolean {
    return this.active.size > 0 || this.opening.size > 0 || this.terminalOpening.size > 0 || this.adopting.size > 0 ||
      this.terminals.active || this.antigravity.busy || this.agyCredentialBusy;
  }

  conversation(taskId: string): Conversation {
    const { task, messages, queued, queuePaused } = this.entry(taskId);
    const run = this.active.get(taskId);
    return {
      task: this.visibleTask(task), queued, queuePaused,
      messages: run ? [...messages, ...run.timeline.values(), ...(run.draft ? [run.draft] : [])] : messages,
    };
  }

  conversationPage({ taskId, before }: Params<"chat.page">): ConversationPage {
    const entry = this.entry(taskId);
    const run = this.active.get(taskId);
    const end = Math.min(before ?? entry.messages.length, entry.messages.length);
    let start = end;
    let bytes = 0;
    while (start > 0 && end - start < 40) {
      const size = Buffer.byteLength(JSON.stringify(entry.messages[start - 1]));
      if (start < end && bytes + size > 9_000_000) break;
      bytes += size;
      start--;
    }
    const page = entry.messages.slice(start, end);
    if (before === undefined && run) {
      page.push(...run.timeline.values());
      if (run.draft) page.push(run.draft);
    }
    return {
      task: this.visibleTask(entry.task), messages: page, queued: entry.queued, queuePaused: entry.queuePaused,
      start, total: entry.messages.length, epoch: entry.epoch ?? 0,
    };
  }

  findMessages({ taskId, query, before }: Params<"chat.find">) {
    const { messages } = this.entry(taskId);
    const matches: Array<{ id: string; index: number; excerpt: string }> = [];
    const needle = query.toLowerCase();
    let index = Math.min(before ?? messages.length, messages.length) - 1;
    for (; index >= 0 && matches.length < 25; index--) {
      const row = messages[index];
      const text = row.timeline ? [row.timeline.title, row.timeline.text].filter(Boolean).join(" · ") : row.text;
      const match = text.toLowerCase().indexOf(needle);
      if (match >= 0) matches.push({ id: row.id, index, excerpt: text.slice(Math.max(0, match - 45), match + query.length + 90) });
    }
    return { matches, ...(index >= 0 && { next: index + 1 }) };
  }

  sessionInfo(taskId: string) {
    const { task, sessionId } = this.entry(taskId);
    return { id: sessionId, cwd: task.cwd, providerId: task.providerId };
  }

  previewFile({ taskId, path }: Params<"chat.file">): ChatAttachment {
    const { task } = this.entry(taskId);
    this.validateWorkspace(task);
    const selected = this.workspaceFile(task, path.replace(/:\d+(?::\d+)?$/u, ""));
    const imageTypes = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" } as const;
    const mimeType = imageTypes[extname(selected).toLowerCase() as keyof typeof imageTypes];
    const name = basename(selected).slice(0, 180);
    const fd = openSync(selected, "r");
    try {
      const info = fstatSync(fd);
      if (!info.isFile()) throw new Error("此路径不是普通文件");
      const limit = mimeType ? 2_000_000 : 100_000;
      if (info.size > limit) throw new Error("文件超过预览大小限制");
      const buffer = Buffer.alloc(info.size + 1);
      const bytes = readSync(fd, buffer, 0, buffer.length, 0);
      if (bytes > limit || bytes > info.size) throw new Error("文件正在变化，请重新打开");
      const data = buffer.subarray(0, bytes);
      if (mimeType) return { kind: "image", name, mimeType, data: data.toString("base64") };
      if (data.includes(0)) throw new Error("此文件无法按文本预览");
      return { kind: "text", name, text: data.toString("utf8") };
    } finally { closeSync(fd); }
  }

  async changeApproval({ taskId, approval }: Params<"chat.approval">) {
    const { task } = this.entry(taskId);
    const plugin = this.provider(this.replyProvider(task));
    if (task.active || this.opening.has(taskId) || this.adopting.has(taskId)) throw new Error("请在会话空闲后切换权限");
    const supported = chatApprovalModes(plugin.id);
    if (approval === "automatic" && !supported.automatic || approval === "accept-edits" && !supported.acceptEdits) {
      throw new Error("该 Agent 不支持此权限选项");
    }
    this.adopting.add(taskId);
    try {
      await this.closeSession(taskId);
      const updated = this.change(taskId, ({ task }) => { task.chatApproval = approval ?? undefined; });
      this.publishTask(taskId);
      return updated.task;
    } finally { this.adopting.delete(taskId); }
  }

  async chatGoal({ taskId, action, objective }: Params<"chat.goal">) {
    const task = this.entry(taskId).task;
    const session = await this.ensureSession(taskId, this.provider(this.replyProvider(task)));
    if (!session.goal || session.controls?.().goal === undefined) throw new Error("该 Agent 未提供目标管理");
    if (action === "set" && !objective) throw new Error("请输入目标");
    return this.updateControls(taskId, await session.goal(action, objective));
  }

  handoff({ taskId, providerId }: Params<"chat.handoff">) {
    const { task, messages } = this.entry(taskId);
    const provider = this.provider(providerId);
    if (!this.providerInfo(provider).enabled) throw new Error("此 Provider 未启用");
    const context = messages.filter((row) => row.role !== "system" && row.text).slice(-24).map((row) =>
      `${row.role === "user" ? "用户" : "Agent"}：${row.text.slice(0, 2500)}`).join("\n\n");
    if (!context.trim()) throw new Error("此会话还没有可交接的内容");
    const target = this.createChat({ projectId: task.projectId, providerId, title: `${task.title.slice(0, 155)}（交接）`, cwd: task.cwd });
    return this.queue(target.id, providerId, `请基于以下会话记录继续工作，先核对工作区当前状态。\n\n${context}`);
  }

  async switchProvider({ taskId, providerId, model }: Params<"chat.switchProvider">) {
    const entry = this.entry(taskId);
    const { task } = entry;
    if (this.stopping || task.active || this.adopting.has(taskId) || this.terminalOpening.has(taskId) ||
        this.terminals.state(taskId)?.active || task.nativeConversationPending || entry.pendingRewind || entry.queued?.length) {
      throw new Error("请在会话空闲且队列为空时切换 Provider");
    }
    this.replyProvider(task);
    this.validateWorkspace(task);
    const plugin = this.provider(providerId);
    const target = this.providerInfo(plugin);
    if (!target.enabled || target.detection?.chat === false) throw new Error("所选 Provider 当前不可用于 Chat");
    if (providerId === task.providerId) {
      if (model) await this.chatOption({ taskId, option: "model", value: model });
      return this.entry(taskId).task;
    }
    this.adopting.add(taskId);
    const switching = this.replaceProvider(entry, plugin, target, model);
    this.track(switching.then(() => undefined, () => undefined));
    try { return await switching; }
    finally { this.adopting.delete(taskId); }
  }

  private async replaceProvider({ task }: StoredTask, plugin: ProviderPlugin, target: ProviderInfo, model?: string) {
    const taskId = task.id;
    await this.opening.get(taskId)?.catch(() => undefined);
    const accountId = this.accounts.status(plugin).selected;
    const revision = plugin.id === "antigravity" ? this.antigravity.revision : undefined;
    const supported = chatApprovalModes(plugin.id);
    let approval = task.chatApproval;
    if ((approval === "automatic" && !supported.automatic) || (approval === "accept-edits" && !supported.acceptEdits)) {
      approval = "manual";
    }
    const launch = await this.prepareLaunch(plugin, target, task.cwd, accountId);
    if (approval) launch.approval = approval;
    const next = await plugin.open(launch, undefined, this.lifetime.signal);
    try {
      let controls = await next.refreshControls?.() ?? next.controls?.();
      if (model) {
        const option = controls?.options.find(({ id, category }) => id === "model" || category === "model");
        if (!option?.choices.some(({ id }) => id === model) || !next.setOption) {
          throw new Error("所选模型在此会话中不可用，请选择其他模型");
        }
        if (option.current !== model) controls = await next.setOption(option.id, model);
        if (controls?.options.find(({ id }) => id === option.id)?.current !== model) {
          throw new Error("Provider 未确认所选模型，请重试");
        }
      }
      const currentTarget = () => !this.stopping && !next.closed && this.providerInfo(plugin).enabled &&
        this.accounts.status(plugin).selected === accountId &&
        (plugin.id !== "antigravity" || this.antigravity.revision === revision);
      if (!currentTarget()) throw new Error("Provider 已重新连接，请重试");
      await this.closeSession(taskId);
      if (!currentTarget()) throw new Error("Provider 已重新连接，请重试");
      const updated = this.change(taskId, (row) => {
        const boundary = row.messages.length;
        if (boundary) {
          row.messages = row.messages.map(({ nativeTurnId, ...message }) => message);
          row.epoch = (row.epoch ?? 0) + 1;
          row.sessionContextUntil = boundary;
          row.sessionContextPending = true;
        }
        row.sessionOpenedEpoch = row.epoch;
        row.sessionId = next.id;
        row.sessionAccountId = accountId;
        row.sessionAuthority = this.sessionAuthority(plugin);
        delete row.sessionFromHistory;
        row.task.chatApproval = approval;
        delete row.task.error;
        row.task.controls = controls;
        row.task.providerId = plugin.id;
        row.task.selectedOptions = model ? { model } : undefined;
      });
      this.sessions.set(taskId, next);
      this.sessionAccounts.set(taskId, { id: accountId, revision });
      this.publishTask(taskId);
      return updated.task;
    } finally { if (this.sessions.get(taskId) !== next) await next.close(); }
  }

  addProject({ name, path }: Params<"project.add">) {
    const root = directory(path);
    const saved = this.store.state.projects.find((project) => project.path === root);
    if (saved) return saved;
    const project = { id: randomUUID(), name: name ?? (basename(root) || root), path: root };
    this.store.update((state) => state.projects.push(project));
    this.publishBoard();
    return project;
  }

  setProvider({ providerId, config }: Params<"provider.set">): ProviderInfo {
    const provider = this.provider(providerId);
    const lookupPath = (env?: Record<string, string>) => Object.entries(env ?? {})
      .find(([key]) => key.toUpperCase() === "PATH")?.[1];
    const pathChanged = config.env && lookupPath(config.env) !== lookupPath(this.store.state.providers[providerId]?.env);
    this.store.update((state) => {
      state.providers[providerId] = { ...state.providers[providerId], ...config };
    });
    for (const { task } of this.store.state.tasks) {
      if (task.providerId === providerId && !task.active) this.track(this.closeSession(task.id));
    }
    if (config.command !== undefined || config.args !== undefined || pathChanged) {
      this.detection.delete(providerId);
      this.detecting.delete(providerId);
    }
    this.publishBoard();
    return this.providerInfo(provider);
  }

  async detect(providerId?: string): Promise<ProviderInfo[]> {
    const selected = providerId ? [this.provider(providerId)] : [...this.providers.values()];
    const detection = Promise.all(selected.map(async (plugin) => {
      const info = this.providerInfo(plugin);
      const request = Symbol();
      this.detecting.set(plugin.id, request);
      try {
        const terminalCommand = plugin.terminal?.command === plugin.command ? info.command : plugin.terminal?.command;
        const result = await probeProvider({
          cwd: this.home, command: info.command, args: info.args, env: this.store.state.providers[plugin.id]?.env ?? {},
        }, plugin.native, terminalCommand, this.lifetime.signal);
        if (this.stopping || this.detecting.get(plugin.id) !== request) return;
        this.detection.set(plugin.id, result);
        this.publishBoard();
      } catch (error) { if (!this.stopping) throw error; }
    }));
    this.track(detection.then(() => undefined));
    await detection;
    return [...this.providers.values()].map((plugin) => this.providerInfo(plugin));
  }

  listModels(providerId: string, peer: AbortSignal) {
    const listing = this.queryModels(providerId, peer);
    this.track(listing.then(() => undefined, () => undefined));
    return listing;
  }

  private async queryModels(providerId: string, peer: AbortSignal) {
    const plugin = this.provider(providerId);
    const provider = this.providerInfo(plugin);
    const signal = AbortSignal.any([peer, this.lifetime.signal, AbortSignal.timeout(25_000)]);
    signal.throwIfAborted();
    const cwd = await mkdtemp(join(tmpdir(), "agentboard2-models-"));
    try {
      const accountId = this.accounts.status(plugin).selected;
      const launch = await this.prepareLaunch(plugin, provider, cwd, accountId);
      signal.throwIfAborted();
      if (plugin.native === "codex") return await listCodexModels(launch, signal);
      if (providerId === "antigravity") return await listAgyModels(launch, signal);
      if (plugin.native === "acp") return await listAcpModels(providerId, launch, signal);
      throw new Error("此 Provider 没有提供模型检测接口。");
    } finally { await rm(cwd, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {}); }
  }

  setDefault(providerId?: string): ProviderInfo[] {
    if (providerId && providerId !== "blank-terminal" && !this.providerInfo(this.provider(providerId)).enabled) {
      throw new Error("默认 Provider 必须已启用");
    }
    this.store.update((state) => { state.defaultProvider = providerId; });
    this.publishBoard();
    return this.snapshot().providers;
  }

  setProviderDefaults(defaults: Params<"provider.defaults">) {
    if (defaults.codexHistoryHome) defaults.codexHistoryHome = directory(defaults.codexHistoryHome);
    const next = this.store.update((state) => (
      state.providerDefaults = { ...state.providerDefaults, ...defaults }
    ));
    this.publishBoard();
    return next;
  }

  setProviderEnvironment({ providerId, name, value }: Params<"provider.environment">) {
    const env = { ...this.store.state.providers[providerId]?.env };
    if (process.platform === "win32") {
      for (const key of Object.keys(env)) if (key.toUpperCase() === name.toUpperCase()) delete env[key];
    }
    if (value === undefined) delete env[name];
    else Object.defineProperty(env, name, { value, writable: true, configurable: true, enumerable: true });
    return this.setProvider({ providerId, config: { env } });
  }

  accountStatus({ providerId }: Params<"provider.accounts">) { return this.accounts.status(this.provider(providerId)); }
  accountAdd({ providerId, label }: Params<"provider.account.add">) {
    return this.withAccountChange(providerId, () =>
      this.accounts.add(this.provider(providerId), label, this.store.state.providers[providerId]?.env));
  }
  accountSelect({ providerId, accountId }: Params<"provider.account.select">) {
    return this.withAccountChange(providerId, () => this.accounts.select(this.provider(providerId), accountId));
  }
  accountRemove({ providerId, accountId }: Params<"provider.account.remove">) {
    return this.withAccountChange(providerId, () => this.accounts.remove(this.provider(providerId), accountId));
  }

  accountRename({ providerId, accountId, label }: Params<"provider.account.rename">) {
    return this.accounts.rename(this.provider(providerId), accountId, label);
  }

  async startAntigravityLogin(owner: string, signal: AbortSignal) {
    if (this.agyCredentialBusy) throw new Error("主机正在切换 Antigravity 账号，请稍后再登录");
    const provider = this.providerInfo(this.provider("antigravity"));
    if (!this.antigravity.usesHostLogin) throw new Error("请先保存 Google 账号类型");
    const launch = await this.antigravity.prepare({
      command: provider.command, args: provider.args, cwd: this.home, env: this.store.state.providers.antigravity?.env ?? {},
    });
    signal.throwIfAborted();
    if (this.agyCredentialBusy || this.stopping) throw new Error("主机正在关闭或切换 Antigravity 账号");
    return this.antigravity.start(owner, launch);
  }

  private async withAccountChange<T>(providerId: string, change: () => Promise<T>): Promise<T> {
    if (providerId !== "antigravity") return change();
    if (this.agyCredentialBusy || this.antigravity.busy) throw new Error("主机正在处理 Antigravity 的账号，请稍后再试");
    this.agyCredentialBusy = true;
    try { return await change(); }
    finally { this.agyCredentialBusy = false; }
  }

  files({ projectId, taskId, query }: Params<"project.files">): string[] {
    const project = this.project(projectId);
    const task = taskId ? this.entry(taskId).task : undefined;
    if (task && task.projectId !== projectId) throw new Error("任务不属于此项目");
    if (task) this.validateWorkspace(task);
    const cwd = task?.cwd ?? project.path;
    const filter = query.trim().toLowerCase();
    let paths: string[];
    try {
      paths = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
        cwd, encoding: "utf8", windowsHide: true, maxBuffer: 4 * 1024 * 1024,
        timeout: 3500, stdio: ["ignore", "pipe", "pipe"],
      }).split("\0");
    } catch {
      paths = readdirSync(cwd, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name);
    }
    return [...new Set(paths)].filter((path) => path && path.toLowerCase().includes(filter)).slice(0, 40);
  }

  createChat({ projectId, providerId, title, cwd }: Params<"chat.create">): Task {
    const project = this.project(projectId);
    const blank = providerId === "blank-terminal";
    if (!blank && !this.providerInfo(this.provider(providerId)).enabled) throw new Error("此 Provider 未启用");
    const task: Task = {
      id: randomUUID(), projectId, title: title ?? (blank ? "空白终端" : "新对话"), description: "",
      kind: "chat", cwd: workDirectory(project.path, cwd), stage: "running", providerId,
      active: false, createdAt: now(), updatedAt: now(),
    };
    this.store.update((state) => state.tasks.push({ task, messages: [] }));
    this.publishTask(task.id);
    return task;
  }

  private historyContext({ projectId, providerId, taskId }: Params<"chat.history">) {
    const plugin = this.provider(providerId);
    const provider = this.providerInfo(plugin);
    const native = plugin.native;
    if (!provider.enabled || !native) throw new Error("此 Provider 未启用或不支持 CLI 会话查询");
    const project = this.project(projectId);
    if (directory(project.path) !== project.path) throw new Error("项目目录已经移动");
    const entry = taskId ? this.entry(taskId) : undefined;
    const task = entry?.task;
    if (task && (task.projectId !== projectId || task.providerId !== providerId || !task.nativeConversationPending ||
        task.active || this.terminals.state(task.id)?.active)) throw new Error("请先关闭此项目的 CLI 会话");
    if (task) this.validateWorkspace(task);
    const accountId = entry ? entry.sessionAccountId : this.accounts.status(plugin).selected;
    const files = providerId === "codebuddy" || providerId === "claude";
    return { plugin, provider, native, task, accountId, project, files, cwd: task?.cwd ?? project.path };
  }

  async nativeHistory(params: Params<"chat.history">) {
    const { plugin, provider, native, cwd, accountId, files } = this.historyContext(params);
    const launch = await this.prepareLaunch(plugin, provider, cwd, accountId);
    if (files) return (await fileConversations(launch, provider.id)).conversations;
    const source = provider.id === "codex" && this.store.state.providerDefaults?.codexHistoryHome;
    const historyLaunch = source ? { ...launch, env: { ...launch.env, CODEX_HOME: source } } : launch;
    return listNativeConversations(historyLaunch, native, this.lifetime.signal);
  }

  async adoptHistory(params: Params<"chat.adopt">): Promise<Task> {
    const { plugin, provider, native, task, accountId, project, cwd, files } = this.historyContext(params);
    const authority = this.sessionAuthority(plugin);
    const existing = () => this.store.state.tasks.find((row) =>
      row.sessionId === params.sessionId && row.task.providerId === provider.id && row.task.cwd === cwd &&
      row.sessionAccountId === accountId &&
      (row.sessionAuthority ?? (provider.id === "antigravity" ? '{"method":"oauth-personal"}' : undefined)) === authority);
    const reused = existing();
    if (reused && !params.copy) {
      if (task) throw new Error("此 CLI 会话已打开，请从项目会话历史打开原页签");
      return reused.task;
    }
    if (task && this.terminalOpening.has(task.id)) throw new Error("此会话正在切换界面");
    const nativeKey = JSON.stringify([provider.id, cwd, params.sessionId]);
    if (this.adopting.has(nativeKey)) throw new Error("此 CLI 会话正在导入");
    this.adopting.add(nativeKey);
    if (task) this.terminalOpening.add(task.id);
    let session: AgentSession | undefined;
    try {
      const launch = await this.prepareLaunch(plugin, provider, cwd, accountId);
      const onDisk = files ? await fileConversations(launch, provider.id, params.sessionId) : undefined;
      const source = provider.id === "codex" && this.store.state.providerDefaults?.codexHistoryHome;
      const historyLaunch = source ? { ...launch, env: { ...launch.env, CODEX_HOME: source } } : launch;
      const matches = onDisk?.conversations ?? await listNativeConversations(historyLaunch, native, this.lifetime.signal);
      const selected = matches.find(({ id }) => id === params.sessionId);
      if (!selected) throw new Error("此 CLI 会话不属于当前工作区，或已从 Agent 的历史中移除");
      if (source) this.copyCodexThread(selected.id, source, launch.env.CODEX_HOME, true);
      session = await plugin.open({ ...launch, captureHistory: !onDisk },
        selected.id, this.lifetime.signal);
      if (session.id !== selected.id) throw new Error("Provider 返回了不同的会话标识");
      const controls = session.controls?.();
      const history = onDisk?.history ?? session.history ?? [];
      if (params.surface === "terminal" && (!params.copy || !plugin.terminal?.resumeArgs)) {
        throw new Error("此 Agent 无法在新终端复制会话");
      }
      if (params.copy && !session.fork) throw new Error("此 Agent 不支持将会话复制到新页签");
      const nextSessionId = params.copy ? await session.fork!() : selected.id;
      await session.close();
      session = undefined;
      if (this.stopping) throw new Error("Daemon 已关闭");
      const saved = this.store.update((state) => {
        const row = task && !params.copy ? state.tasks.find(({ task: candidate }) => candidate.id === task.id) : undefined;
        const next = row ?? { task: {
          id: randomUUID(), projectId: project.id, title: selected.title, description: "", kind: "chat" as const,
          cwd, stage: "running" as const, providerId: provider.id, active: false, createdAt: now(), updatedAt: now(),
        }, messages: [] };
        next.task.title = selected.title;
        next.task.updatedAt = now();
        next.task.controls = controls;
        delete next.task.nativeConversationPending;
        next.messages.push(...history.map(({ role, text, nativeTurnId }) => ({ ...message(role, text), nativeTurnId })));
        const entry = Object.assign(next, { sessionId: nextSessionId, sessionFromHistory: true as const,
          sessionAccountId: accountId, sessionAuthority: authority });
        if (!row) state.tasks.push(entry);
        return entry.task;
      });
      this.publishTask(saved.id);
      return params.surface === "terminal" ? await this.terminalOpen(saved.id) : saved;
    } finally {
      try { await session?.close(); }
      finally {
        this.adopting.delete(nativeKey);
        if (task) this.terminalOpening.delete(task.id);
      }
    }
  }

  async forkChat({ taskId, messageId }: Params<"chat.fork">) {
    const source = this.entry(taskId);
    this.assertCanCopy(source);
    const target = messageId ? source.messages.find((row) => row.id === messageId) : undefined;
    if (messageId && !target?.nativeTurnId) throw new Error("找不到这条消息对应的原生轮次");
    const end = target ? source.messages.findLastIndex((row) => row.nativeTurnId === target.nativeTurnId) + 1
      : source.messages.length;
    const provider = this.provider(source.task.providerId!);
    this.adopting.add(taskId);
    try {
      const session = await this.ensureSession(taskId, provider);
      if (!session.fork) throw new Error("此 Agent 不支持分叉");
      const id = await session.fork(target?.nativeTurnId);
      const fresh = this.entry(taskId);
      const task: Task = {
        ...fresh.task, id: randomUUID(), kind: "chat", stage: "running", active: false,
        title: `${fresh.task.title.slice(0, 155)}（分叉）`, createdAt: now(), updatedAt: now(),
        error: undefined, archived: undefined,
      };
      this.store.update((state) => state.tasks.push({
        task, sessionId: id, sessionFromHistory: true, sessionAccountId: fresh.sessionAccountId, sessionAuthority: fresh.sessionAuthority,
        messages: fresh.messages.slice(0, end),
        sessionContextUntil: fresh.sessionContextUntil, sessionContextPending: fresh.sessionContextPending,
      }));
      this.publishTask(task.id);
      return task;
    } finally { this.adopting.delete(taskId); }
  }

  async rewindChat({ taskId, messageId }: Params<"chat.rewind">) {
    const entry = this.entry(taskId);
    this.assertCanCopy(entry, true);
    const selected = entry.messages.find((row) => row.id === messageId && row.role === "user");
    const before = selected?.nativeTurnId;
    if (!before) throw new Error("找不到可回退的原生轮次");
    const cut = entry.messages.findIndex((row) => row.nativeTurnId === before);
    if (entry.queued?.length) throw new Error("请先处理消息队列");
    if (entry.pendingRewind && entry.pendingRewind.target !== before) throw new Error("请先确认上一次回退");
    const plugin = this.provider(entry.task.providerId!);
    if (entry.sessionAccountId !== this.accounts.status(plugin).selected || entry.sessionAuthority !== this.sessionAuthority(plugin)) {
      throw new Error("请切回此会话原先使用的账号后再回退");
    }
    this.adopting.add(taskId);
    try {
      const session = await this.ensureSession(taskId, plugin);
      if (!session.rewind || !session.nativeTail || !session.controls?.().rewind) throw new Error("此 Agent 不支持回退");
      const retainedTail = entry.messages.slice(0, cut).findLast((row) => row.nativeTurnId)?.nativeTurnId ?? null;
      const currentTail = await session.nativeTail();
      const pending = entry.pendingRewind;
      if (!pending) {
        const originalTail = entry.messages.findLast((row) => row.nativeTurnId)?.nativeTurnId;
        if (!originalTail || currentTail !== originalTail) throw new Error("Agent 的原生历史与面板记录不一致");
        this.change(taskId, (row) => { row.pendingRewind = { target: before, originalTail, retainedTail }; });
      } else if (pending.retainedTail !== retainedTail || (currentTail !== pending.originalTail && currentTail !== retainedTail)) {
        throw new Error("上一次回退结果待确认，请保留当前记录");
      }
      if (!pending || currentTail !== retainedTail) {
        try { await session.rewind(before); }
        catch (error) {
          const after = await session.nativeTail().catch(() => undefined);
          if (after === currentTail) this.change(taskId, (row) => { delete row.pendingRewind; });
          if (after !== retainedTail) throw error;
        }
        if (await session.nativeTail() !== retainedTail) throw new Error("Agent 未确认回退后的会话历史");
      }
      const changed = this.change(taskId, (row) => {
        row.messages = row.messages.slice(0, cut);
        if (retainedTail === null && row.sessionContextUntil) row.sessionContextPending = true;
        row.epoch = (row.epoch ?? 0) + 1;
        row.task.error = undefined;
        delete row.pendingRewind;
        if (row.task.stage === "review") row.task.stage = "running";
      });
      this.publishTask(taskId);
      return changed.task;
    } finally { this.adopting.delete(taskId); }
  }

  async continueChat({ taskId, surface }: Params<"chat.continue">) {
    const entry = this.entry(taskId);
    this.assertCanCopy(entry);
    if (surface === "chat" && !this.terminals.state(taskId)) throw new Error("请选择一条 CLI 会话");
    const fromTerminal = surface === "chat" && entry.task.providerId === "codex"
      ? await this.readTerminalHistory({ taskId }) : undefined;
    const target = await this.forkChat({ taskId });
    if (surface === "terminal") return this.terminalOpen(target.id);
    if (fromTerminal?.messages.length) {
      this.change(target.id, (row) => {
        row.messages = fromTerminal.messages;
        row.epoch = 1;
      });
      this.publishTask(target.id);
    }
    return target;
  }

  private assertCanCopy(entry: StoredTask, retryingRewind = false) {
    const { task } = entry;
    if (this.stopping || !entry.sessionId || !task.providerId || task.active || this.adopting.has(task.id) ||
        this.opening.has(task.id) || this.terminalOpening.has(task.id) || this.terminals.state(task.id)?.active) {
      throw new Error("请等待会话空闲后操作");
    }
    if (entry.pendingRewind && !retryingRewind) throw new Error("请先确认上一次回退");
    this.validateWorkspace(task);
  }

  renameChat({ taskId, title }: Params<"chat.rename">): Task {
    const changed = this.change(taskId, ({ task }) => { task.title = title; });
    this.publishTask(taskId);
    return changed.task;
  }

  archiveChat({ taskId, archived }: Params<"chat.archive">): Task {
    const changed = this.change(taskId, ({ task }) => { task.archived = archived; });
    this.publishTask(taskId);
    return changed.task;
  }

  async chatControls(taskId: string): Promise<AgentControls> {
    const entry = this.entry(taskId);
    if (!entry.task.providerId || entry.task.active || this.adopting.has(taskId)) return entry.task.controls ?? { commands: [], options: [] };
    const session = await this.ensureSession(taskId, this.provider(entry.task.providerId));
    const controls = await session.refreshControls?.() ?? session.controls?.() ?? { commands: [], options: [] };
    if (session.closed || this.sessions.get(taskId) !== session) return this.entry(taskId).task.controls ?? { commands: [], options: [] };
    return this.updateControls(taskId, controls);
  }

  async chatOption({ taskId, option, value }: Params<"chat.option">): Promise<AgentControls> {
    const { task } = this.entry(taskId);
    if (task.active || this.adopting.has(taskId) || !task.providerId) throw new Error("请在会话空闲后更新设置");
    this.adopting.add(taskId);
    try {
      const session = await this.ensureSession(taskId, this.provider(task.providerId));
      if (!session.setOption) throw new Error("该 Provider 不支持在线调整");
      const matches = ({ id, category }: AgentOption) => id === option || (option === "model" && category === "model");
      if (!session.controls?.().options.some(matches)) await session.refreshControls?.();
      const setting = session.controls?.().options.find(matches);
      const controls = await session.setOption(setting?.id ?? option, value);
      if (this.stopping || session.closed || this.sessions.get(taskId) !== session) throw new Error("会话已重新连接，请再选一次");
      this.change(taskId, ({ task }) => {
        const selected = (task.selectedOptions ??= {});
        if (option === "model" || setting?.category === "model") {
          selected.model = value;
          if (option !== "model") delete selected[option];
          if (value !== setting?.current && controls.options.find(({ id }) => id === "effort")?.current === undefined) delete selected.effort;
        } else selected[option] = value;
      });
      return this.updateControls(taskId, controls);
    } finally { this.adopting.delete(taskId); }
  }

  async terminalOpen(taskId: string): Promise<Task> {
    const entry = this.entry(taskId);
    const { task } = entry;
    if (this.stopping || task.active || this.adopting.has(taskId) || this.opening.has(taskId) || this.terminalOpening.has(taskId) || !task.providerId) {
      throw new Error("请先停止当前轮次");
    }
    if (task.providerId === "blank-terminal") {
      this.validateWorkspace(task);
      const shell = process.platform === "win32" ? process.env.ComSpec ?? "cmd.exe" : process.env.SHELL ?? "/bin/sh";
      this.terminalOpening.add(taskId);
      try {
        await this.terminals.open(taskId, shell, [], task.cwd, {});
        if (this.stopping) await this.terminals.close(taskId);
        return this.visibleTask(task);
      } finally { this.terminalOpening.delete(taskId); }
    }
    const plugin = this.provider(task.providerId);
    const terminal = plugin.terminal;
    if (!terminal) throw new Error("该 Agent 未提供 CLI 会话");
    if (!this.providerInfo(plugin).enabled) throw new Error("此 Provider 未启用");
    if (this.terminals.state(taskId)?.active) return this.visibleTask(task);
    if (entry.pendingRewind) throw new Error("请先确认上一次回退");
    if (entry.sessionId && !terminal.resumeArgs) throw new Error("该 Agent 无法从已有聊天继续到终端");
    this.validateWorkspace(task);
    this.terminalOpening.add(taskId);
    try {
      await this.closeSession(taskId);
      if (this.stopping) throw new Error("Daemon 已关闭");
      const terminalAccount = entry.sessionId || task.nativeConversationPending ? entry.sessionAccountId : this.accounts.status(plugin).selected;
      const config = this.store.state.providers[plugin.id];
      const terminalCommand = terminal.command === plugin.command ? config?.command ?? terminal.command : terminal.command;
      const args = entry.sessionId ? terminal.resumeArgs?.(entry.sessionId) ?? [] : [];
      const mode = this.providerApproval(plugin, "cli");
      await this.terminals.open(taskId, terminalCommand, [...args, ...terminalApprovalArgs(plugin.id, mode), ...(config?.launchArgs ?? [])], task.cwd, {
        ...this.store.state.providers[plugin.id]?.env, ...this.accounts.environment(plugin, terminalAccount),
        ...(plugin.id === "goose" && mode === "full-access" && { GOOSE_MODE: "auto" }),
      });
      if (plugin.native) {
        this.change(taskId, (row) => {
          if (!entry.sessionId) row.task.nativeConversationPending = true;
          row.sessionAccountId = terminalAccount;
        });
        this.publishTask(taskId);
      }
      if (this.stopping) await this.terminals.close(taskId);
    } finally {
      this.terminalOpening.delete(taskId);
    }
    return this.visibleTask(this.entry(taskId).task);
  }

  async readTerminalHistory({ taskId, sessionId }: Params<"chat.terminal.history">) {
    const entry = this.entry(taskId);
    const { task } = entry;
    const started = this.terminals.startedAt(taskId);
    if (started === undefined || !task.providerId) throw new Error("此页签没有终端记录");
    this.validateWorkspace(task);
    const plugin = this.provider(task.providerId);
    const supported = ["codex", "claude", "codebuddy"].includes(plugin.id);
    if (!supported) throw new Error("此 Agent 暂未提供可实时读取的终端记录");
    const launch = await this.prepareLaunch(plugin, this.providerInfo(plugin), task.cwd, entry.sessionAccountId);
    const candidates = entry.sessionId ? [] : (plugin.id === "codex"
      ? await listNativeConversations(launch, "codex", this.lifetime.signal)
      : (await fileConversations(launch, plugin.id)).conversations)
      .filter(({ updatedAt }) => updatedAt && Date.parse(updatedAt) >= started - 1000);
    const selected = entry.sessionId ?? candidates.find(({ id }) => id === sessionId)?.id ??
      (candidates.length === 1 && !sessionId ? candidates[0].id : undefined);
    if (!selected) return { messages: [], candidates };
    const history = plugin.id === "codex" ? await readCodexHistory(launch, selected, this.lifetime.signal)
      : (await fileConversations(launch, plugin.id, selected)).history ?? [];
    return {
      messages: history.map(({ role, text, nativeTurnId }, index) => ({
        ...message(role, text), id: `${selected}:${index}`, nativeTurnId, at: new Date(started).toISOString(),
      })),
      candidates,
      sessionId: selected,
    };
  }

  terminalInput({ taskId, text }: Params<"chat.terminal.input">): Task {
    if (this.terminalOpening.has(taskId)) throw new Error("此会话正在切换界面");
    this.terminals.write(taskId, text);
    return this.visibleTask(this.entry(taskId).task);
  }

  async terminalClose(taskId: string): Promise<Task> {
    this.entry(taskId);
    if (this.terminalOpening.has(taskId)) throw new Error("此会话正在切换界面");
    this.terminalOpening.add(taskId);
    try {
      await this.terminals.close(taskId);
      return this.visibleTask(this.entry(taskId).task);
    } finally { this.terminalOpening.delete(taskId); }
  }

  terminalNewChat(taskId: string): Task {
    if (this.terminalOpening.has(taskId) || this.terminals.state(taskId)?.active) throw new Error("请先关闭此会话的终端");
    const entry = this.change(taskId, ({ task }) => { delete task.nativeConversationPending; });
    this.publishTask(taskId);
    return entry.task;
  }

  create({ projectId, title, description, cwd }: Params<"task.create">): Task {
    const project = this.store.state.projects.find((item) => item.id === projectId);
    if (!project) throw new Error("项目不存在");
    const task: Task = {
      id: randomUUID(), projectId, title, description, cwd: workDirectory(project.path, cwd),
      stage: "todo", active: false, createdAt: now(), updatedAt: now(),
    };
    this.store.update((state) => state.tasks.push({ task, messages: [] }));
    this.publishBoard();
    return task;
  }

  start({ taskId, providerId }: Params<"task.start">): Task {
    const { task } = this.entry(taskId);
    if (task.stage !== "todo") throw new Error("只能启动待办任务");
    return this.queue(taskId, providerId, task.description);
  }

  send({ taskId, text, attachments }: Params<"task.message">): Task {
    const { task } = this.entry(taskId);
    if ((task.stage !== "running" && task.stage !== "review") || !task.providerId) {
      throw new Error("当前阶段无法继续对话");
    }
    return this.queue(taskId, task.providerId, text, attachments);
  }

  async submitChat({ taskId, messageId, draft, intent }: Params<"chat.send">): Promise<Task> {
    const entry = this.entry(taskId);
    if (entry.accepted?.includes(messageId)) return this.visibleTask(entry.task);
    const inFlight = this.queueSending.get(`${taskId}/${messageId}`);
    if (inFlight) return inFlight.result;
    const providerId = this.replyProvider(entry.task);
    const queued = { id: messageId, ...draft, text: draft.text || "请查看附件" };
    this.validateAttachments(entry.task, queued.attachments ?? []);
    if (intent === "steer" && entry.task.active) return this.steerChat(taskId, queued, false);
    if (entry.task.active || entry.queued?.length) {
      const updated = this.change(taskId, (row) => {
        const next = [...(row.queued ?? []), queued];
        this.validateQueue(next);
        row.queued = next;
        this.acceptMessage(row, messageId);
      });
      this.publishTask(taskId);
      return this.visibleTask(updated.task);
    }
    return this.queue(taskId, providerId, queued.text, queued.attachments, messageId);
  }

  editQueued({ taskId, messageId, draft }: Params<"chat.queue.edit">) {
    const text = draft.text || "请查看附件";
    this.validateAttachments(this.entry(taskId).task, draft.attachments ?? []);
    return this.changeQueue(taskId, messageId, (rows, index) => {
      rows[index] = { id: messageId, text, attachments: draft.attachments };
    });
  }

  moveQueued({ taskId, messageId, direction }: Params<"chat.queue.move">) {
    return this.changeQueue(taskId, messageId, (rows, index) => {
      const next = index + (direction === "up" ? -1 : 1);
      if (rows[next]) [rows[next], rows[index]] = [rows[index], rows[next]];
    });
  }

  removeQueued({ taskId, messageId }: Params<"chat.queue.remove">) {
    return this.changeQueue(taskId, messageId, (rows, index) => { rows.splice(index, 1); });
  }

  async sendQueued({ taskId, messageId }: Params<"chat.queue.send">) {
    const entry = this.entry(taskId);
    const queued = entry.queued?.find(({ id }) => id === messageId);
    if (!queued) return this.visibleTask(entry.task);
    if (entry.task.active) return this.steerChat(taskId, queued, true);
    return this.queue(taskId, this.replyProvider(entry.task), queued.text, queued.attachments, queued.id, true);
  }

  resumeQueue(taskId: string) {
    const entry = this.entry(taskId);
    const first = entry.queued?.[0];
    if (!first || entry.task.active) return this.visibleTask(entry.task);
    return this.queue(taskId, this.replyProvider(entry.task), first.text, first.attachments, first.id, true);
  }

  private changeQueue(taskId: string, messageId: string, edit: (rows: QueuedMessage[], index: number) => void) {
    if (this.queueSending.has(`${taskId}/${messageId}`)) throw new Error("消息正在发送");
    const entry = this.change(taskId, (row) => {
      const index = row.queued?.findIndex(({ id }) => id === messageId) ?? -1;
      if (index < 0 || !row.queued) throw new Error("队列消息已发送或移除");
      edit(row.queued, index);
      this.validateQueue(row.queued);
    });
    this.publishTask(taskId);
    return this.visibleTask(entry.task);
  }

  private validateQueue(rows: QueuedMessage[]) {
    if (rows.length > 30 || Buffer.byteLength(JSON.stringify(rows)) > 9_000_000) throw new Error("消息队列已满");
  }

  private acceptMessage(entry: StoredTask, id: string) {
    if (entry.accepted?.includes(id)) return;
    entry.accepted = [...(entry.accepted ?? []), id].slice(-256);
  }

  private replyProvider(task: Task): string {
    if (this.stopping || (task.stage !== "running" && task.stage !== "review") || !task.providerId) {
      throw new Error("当前阶段无法继续对话");
    }
    if (this.adopting.has(task.id) || this.terminalOpening.has(task.id) || this.terminals.state(task.id)?.active || task.nativeConversationPending) {
      throw new Error("请先接续为 Chat");
    }
    return task.providerId;
  }

  private async steerChat(taskId: string, draft: QueuedMessage, queued: boolean): Promise<Task> {
    const run = this.active.get(taskId);
    const session = this.sessions.get(taskId);
    const key = `${taskId}/${draft.id}`;
    const inFlight = this.queueSending.get(key);
    if (inFlight) return inFlight.result;
    if (!run || run.cancelled || run.permission || !session?.steer) throw new Error("当前轮次无法接收插话");
    const result = (async () => {
      const nativeTurnId = await session.steer!(draft.text, draft.attachments ?? [], draft.id);
      this.change(taskId, (row) => {
        this.acceptMessage(row, draft.id);
        if (queued) row.queued = row.queued?.filter(({ id }) => id !== draft.id);
        row.messages.push({ ...message("user", draft.text), id: draft.id, nativeTurnId, attachments: draft.attachments });
      });
      this.publishTask(taskId);
      return this.visibleTask(this.entry(taskId).task);
    })();
    this.queueSending.set(key, { taskId, result });
    try { return await result; }
    finally { this.queueSending.delete(key); }
  }

  async cancel(taskId: string): Promise<Task> {
    const task = this.entry(taskId).task;
    const run = this.active.get(taskId);
    if (!run) return this.visibleTask(task);
    run.cancelled = true;
    run.permission?.reject(new Error("本轮已停止"));
    delete run.permission;
    const session = this.sessions.get(taskId);
    if (session?.cancel) await session.cancel();
    else if (session) await this.closeSession(taskId);
    this.publishTask(taskId);
    return this.visibleTask(this.entry(taskId).task);
  }

  finish(taskId: string): Task {
    const { task } = this.entry(taskId);
    if (task.kind === "chat" || task.stage !== "review" || task.active) throw new Error("只能验收待审核的任务");
    if (this.entry(taskId).queued?.length) throw new Error("请先处理队列中的审核反馈");
    const entry = this.change(taskId, ({ task }) => { task.stage = "done"; });
    this.track(this.closeSession(taskId));
    this.publishTask(taskId);
    return entry.task;
  }

  decide({ taskId, permissionId, optionId, answer }: Params<"task.permission">): Task {
    const run = this.active.get(taskId);
    const permission = run?.permission;
    const typedAnswer = permission?.detail.allowText && optionId === "answer" && answer;
    if (!run || !permission || permission.detail.id !== permissionId ||
        (!typedAnswer && !permission.detail.options.some((option) => option.id === optionId))) {
      throw new Error("权限请求已失效或选项无效");
    }
    if (permission.detail.questions?.length && permission.resolveAnswers) {
      const answers = permission.legacyAnswers ??= {};
      const questions = permission.detail.questions;
      const current = questions.find(({ id }) => !Object.hasOwn(answers, id));
      if (!current) throw new Error("问题已完成");
      answers[current.id] = typedAnswer || optionId;
      const next = questions.find(({ id }) => !Object.hasOwn(answers, id));
      if (!next) return this.answerQuestions({ taskId, permissionId, answers });
      permission.detail = { ...permission.detail, ...next, id: randomUUID() };
      this.publishTask(taskId);
      return this.visibleTask(this.entry(taskId).task);
    }
    delete run.permission;
    permission.resolve(typedAnswer || optionId);
    this.publishTask(taskId);
    return this.visibleTask(this.entry(taskId).task);
  }

  answerQuestions({ taskId, permissionId, answers }: Params<"chat.question">) {
    const run = this.active.get(taskId);
    const request = run?.permission;
    if (!run || !request?.resolveAnswers || request.detail.id !== permissionId || !request.detail.questions) {
      throw new Error("问题已失效");
    }
    const valid = request.detail.questions.every((question) => {
      const answer = answers[question.id];
      return Boolean(answer?.trim() && (question.allowText || question.options.some(({ id }) => id === answer)));
    });
    if (!valid) throw new Error("请完成所有问题");
    delete run.permission;
    request.resolveAnswers(answers);
    this.publishTask(taskId);
    return this.visibleTask(this.entry(taskId).task);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.lifetime.abort();
    this.accounts.close();
    this.antigravity.close();
    await this.terminals.closeAll();
    for (const run of this.active.values()) {
      clearTimeout(run.updateTimer);
      run.permission?.reject(new Error("Daemon stopped"));
    }
    await Promise.allSettled([...this.opening.values(), ...Array.from(this.sessions.keys(), (id) => this.closeSession(id)), ...this.jobs]);
  }

  private queue(taskId: string, providerId: string, text: string, attachments: ChatAttachment[] = [],
    messageId?: string, dequeue = false): Task {
    const { task } = this.entry(taskId);
    if (this.stopping || task.active || this.adopting.has(taskId)) throw new Error("任务正在执行");
    if (this.entry(taskId).pendingRewind) throw new Error("请先确认上一次回退");
    if (this.terminalOpening.has(taskId) || this.terminals.state(taskId)?.active) throw new Error("请先关闭此会话的终端");
    if (task.nativeConversationPending) throw new Error("请先选择接续的 CLI 会话，或明确开始新的 Chat");
    this.validateWorkspace(task);
    const plugin = this.provider(providerId);
    if (!this.providerInfo(plugin).enabled) throw new Error("此 Provider 未启用");
    this.validateAttachments(task, attachments);
    const entry = this.change(taskId, (row) => {
      const { task, messages } = row;
      if (messageId) this.acceptMessage(row, messageId);
      if (dequeue) {
        row.queued = row.queued?.filter(({ id }) => id !== messageId);
        row.queuePaused = false;
      }
      task.providerId = providerId;
      task.stage = "running";
      task.active = true;
      delete task.error;
      if (task.kind === "chat" && task.title === "新对话" && messages.length === 0) task.title = text.split("\n")[0].slice(0, 70);
      messages.push({ ...message("user", text), ...(messageId && { id: messageId }), ...(attachments.length && { attachments }) });
    });
    this.track(this.run(entry, plugin, text, attachments));
    this.publishTask(taskId);
    return entry.task;
  }

  private validateAttachments(task: Task, attachments: ChatAttachment[]) {
    for (const attachment of attachments) {
      if (attachment.kind === "reference") this.workspaceFile(task, attachment.path);
    }
  }

  private workspaceFile(task: Task, value: string) {
    const path = realpathSync(resolve(task.cwd, value));
    const inner = relative(task.cwd, path);
    if (!inner || isAbsolute(inner) || inner === ".." || /^\.\.[/\\]/u.test(inner) || !statSync(path).isFile()) {
      throw new Error("文件必须位于当前项目工作区内");
    }
    return path;
  }

  private async run(entry: StoredTask, plugin: ProviderPlugin, input: string, attachments: ChatAttachment[]): Promise<void> {
    const taskId = entry.task.id;
    const run: ActiveRun = { timeline: new Map() };
    const promptIndex = entry.messages.length - 1;
    const promptId = entry.messages[promptIndex]?.id;
    this.active.set(taskId, run);
    const marker = `[[AGENTBOARD2_SUBMIT:${randomBytes(16).toString("hex")}]]`;
    const prompt = entry.task.kind === "chat" ? input : `${input}\n\nAgentBoard2 workflow: If you are explicitly submitting completed work for the human to review, give your summary followed by this exact standalone line as the last line of your reply: ${marker}\nOmit that line when giving an interim update, asking a question, or waiting for input.`;
    const history = entry.sessionContextPending
      ? entry.messages.slice(0, entry.sessionContextUntil).filter(({ role, text }) => role !== "system" && text).slice(-24)
        .map(({ role, text }) => `${role === "user" ? "用户" : "Agent"}：${text.slice(0, 2500)}`).join("\n\n")
      : "";
    const firstPrompt = history ? `以下是此会话此前的对话，作为上下文。\n\n${history}\n\n当前用户消息：\n${prompt}` : prompt;
    const publishDraft = () => {
      run.updateTimer ??= setTimeout(() => {
        run.updateTimer = undefined;
        this.publish({ event: "conversation", data: this.conversation(taskId) });
      }, 80);
    };
    const ask = (title: string, options: PermissionRequest["options"], kind: PermissionRequest["kind"], allowText = false) => {
      if (run.permission || run.cancelled) return Promise.reject(new Error("已有等待处理的请求"));
      const decision = Promise.withResolvers<string>();
      run.permission = { detail: { id: randomUUID(), title, options, kind, allowText }, ...decision };
      this.publishTask(taskId);
      return decision.promise;
    };
    try {
      const session = await this.ensureSession(taskId, plugin);
      if (run.cancelled) throw new Error("本轮已停止");
      const selectedModel = entry.task.selectedOptions?.model;
      if (selectedModel && session.controls?.().options.find(({ id, category }) => id === "model" || category === "model")?.current !== selectedModel) {
        throw new Error("当前会话无法使用已选模型，请重新选择模型后发送");
      }
      const text = await session.run(firstPrompt, {
        started: (nativeTurnId) => {
          run.nativeTurnId = nativeTurnId;
          this.change(taskId, ({ messages }) => {
            const prompt = messages[promptIndex];
            if (prompt?.id === promptId) prompt.nativeTurnId = nativeTurnId;
          });
          this.publishTask(taskId, promptIndex);
        },
        text: (partial) => {
          const cleaned = partial.replace(/(?:^|\r?\n)\[\[AGENTBOARD2_SUBMIT[^\r\n]*$/u, "").trim();
          run.draft = { ...message("assistant", cleaned), id: run.draft?.id ?? randomUUID(), pending: true };
          publishDraft();
        },
        permission: (title, options) => ask(title, options, "permission"),
        question: (title, options, allowText) => ask(title, options, "question", allowText),
        questions: (questions: AgentQuestion[]) => {
          if (run.permission || run.cancelled || !questions.length) throw new Error("已有等待处理的请求");
          const decision = Promise.withResolvers<Record<string, string>>();
          const { title, options, allowText } = questions[0];
          run.permission = {
            detail: { id: randomUUID(), title, options, allowText, kind: "question", questions },
            resolve: () => {},
            resolveAnswers: decision.resolve,
            reject: decision.reject,
          };
          this.publishTask(taskId);
          return decision.promise;
        },
        controls: (controls) => { this.updateControls(taskId, controls); },
        timeline: (item) => {
          const previous = run.timeline.get(item.id);
          const previousItem = previous?.timeline;
          run.timeline.set(item.id, {
            ...(previous ?? message("system", "")),
            timeline: { ...item, text: item.text ?? previousItem?.text, status: item.status ?? previousItem?.status,
              title: previousItem && item.title === "工具调用" ? previousItem.title : item.title },
          });
          publishDraft();
        },
      }, attachments);
      await this.settleSteering(taskId);
      if (this.stopping) return;
      const lines = text.trimEnd().split(/\r?\n/u);
      const submitted = !run.cancelled && entry.task.kind !== "chat" && lines.at(-1)?.trim() === marker;
      const summary = (submitted ? lines.slice(0, -1).join("\n") : text).trim();
      this.change(taskId, (row) => {
        const { task, messages } = row;
        messages.push(...Array.from(run.timeline.values(), (row) => ({ ...row, nativeTurnId: run.nativeTurnId })));
        if (summary) messages.push({ ...message("assistant", summary), id: run.draft?.id ?? randomUUID(), nativeTurnId: run.nativeTurnId });
        if (run.cancelled) messages.push(message("system", "本轮已停止"));
        task.active = false;
        if (!run.cancelled) delete row.sessionContextPending;
        if (submitted && summary) task.stage = "review";
      });
    } catch (error) {
      await this.settleSteering(taskId);
      if (!run.cancelled) await this.closeSession(taskId);
      if (!this.stopping) {
        this.change(taskId, ({ task, messages }) => {
          task.active = false;
          if (run.cancelled) messages.push(message("system", "本轮已停止"));
          else task.error = error instanceof Error ? error.message : String(error);
          messages.push(...Array.from(run.timeline.values(), (row) => ({ ...row, nativeTurnId: run.nativeTurnId })));
          if (run.draft?.text) messages.push({ ...run.draft, pending: undefined, nativeTurnId: run.nativeTurnId });
        });
      }
    } finally {
      clearTimeout(run.updateTimer);
      run.permission?.reject(new Error("Agent turn ended"));
      this.active.delete(taskId);
      if (!this.stopping) {
        const updated = this.entry(taskId);
        if (updated.queued?.length && (run.cancelled || updated.task.error || updated.task.stage !== "running")) {
          this.change(taskId, (row) => { row.queuePaused = true; });
        }
        this.publishTask(taskId);
        if (!this.entry(taskId).queuePaused && updated.queued?.length) {
          try { this.resumeQueue(taskId); }
          catch (error) {
            this.change(taskId, (row) => {
              row.queuePaused = true;
              row.task.error = error instanceof Error ? error.message : String(error);
            });
            this.publishTask(taskId);
          }
        }
      }
    }
  }

  private async settleSteering(taskId: string) {
    await Promise.allSettled([...this.queueSending.values()]
      .filter((entry) => entry.taskId === taskId).map((entry) => entry.result));
  }

  private async closeSession(taskId: string): Promise<void> {
    const session = this.sessions.get(taskId);
    this.sessions.delete(taskId);
    this.sessionAccounts.delete(taskId);
    try { await session?.close(); } catch (error) {
      console.error("AgentBoard2 provider cleanup error:", error);
    }
  }

  private async ensureSession(taskId: string, plugin: ProviderPlugin): Promise<AgentSession> {
    this.validateWorkspace(this.entry(taskId).task);
    const opened = this.opening.get(taskId);
    if (opened) return opened;
    const current = this.sessions.get(taskId);
    const accountId = this.accounts.status(plugin).selected;
    const revision = plugin.id === "antigravity" ? this.antigravity.revision : undefined;
    const previous = this.sessionAccounts.get(taskId);
    if (current && !current.closed && previous?.id === accountId && previous?.revision === revision) return current;
    const open = (async () => {
      if (this.stopping || this.terminalOpening.has(taskId) || this.terminals.state(taskId)?.active) throw new Error("会话无法启动");
      await this.closeSession(taskId);
      const entry = this.entry(taskId);
      const provider = this.providerInfo(plugin);
      if (!provider.enabled) throw new Error("此 Provider 未启用");
      if (entry.task.nativeConversationPending) throw new Error("请先选择接续的 CLI 会话，或明确开始新的 Chat");
      if (accountId !== entry.sessionAccountId && entry.sessionId && plugin.id === "codex") {
        this.copyCodexThread(entry.sessionId, this.accounts.profile(plugin, entry.sessionAccountId), this.accounts.profile(plugin, accountId));
      }
      const launch = await this.prepareLaunch(plugin, provider, entry.task.cwd, accountId);
      if (entry.task.chatApproval) launch.approval = entry.task.chatApproval;
      let session: AgentSession;
      try { session = await plugin.open(launch, entry.sessionId, this.lifetime.signal); }
      catch (error) {
        const missingThread = error instanceof Error && /^no rollout found for thread id (\S+)$/iu.exec(error.message.trim())?.[1];
        // Codex creates the rollout only when the first turn starts. Older records can point at an empty thread.
        const empty = !entry.sessionFromHistory && (entry.epoch ?? 0) === (entry.sessionOpenedEpoch ?? 0) && !entry.pendingRewind &&
          entry.messages.slice(entry.sessionContextUntil ?? 0).every(({ role, nativeTurnId }) => role === "user" && !nativeTurnId);
        if (plugin.native !== "codex" || !entry.sessionId || missingThread !== entry.sessionId || !empty) throw error;
        session = await plugin.open(launch, undefined, this.lifetime.signal);
      }
      if (this.stopping) { await session.close(); throw new Error("Daemon 已关闭"); }
      this.sessions.set(taskId, session);
      this.sessionAccounts.set(taskId, { id: accountId, revision });
      this.change(taskId, (updated) => {
        updated.sessionId = session.id;
        updated.sessionAccountId = accountId;
        updated.sessionAuthority = this.sessionAuthority(plugin);
      });
      const options = Object.entries(entry.task.selectedOptions ?? {}).sort(([a], [b]) => Number(b === "model") - Number(a === "model"));
      if (options.length) await session.refreshControls?.();
      for (const [key, value] of options) {
        const option = session.controls?.().options.find(({ id, category }) => id === key || (key === "model" && category === "model"));
        if (option?.current !== value && option?.choices.some(({ id }) => id === value)) {
          try { await session.setOption?.(option.id, value); }
          catch { /* The provider can change the available choices between sessions. */ }
        }
      }
      if (session.controls) this.updateControls(taskId, session.controls());
      return session;
    })();
    this.opening.set(taskId, open);
    try { return await open; } finally { this.opening.delete(taskId); }
  }

  private async prepareLaunch(plugin: ProviderPlugin, provider: ProviderInfo, cwd: string, accountId?: string): Promise<Launch> {
    const launch = {
      cwd, command: provider.command, args: provider.args,
      env: { ...this.store.state.providers[plugin.id]?.env, ...this.accounts.environment(plugin, accountId) },
      approval: this.providerApproval(plugin, "chat"),
    };
    if (plugin.id !== "antigravity") return launch;
    if (this.antigravity.usesHostLogin && (this.antigravity.busy || this.agyCredentialBusy)) {
      throw new Error("请先完成正在进行的 Antigravity 登录或账号切换");
    }
    return this.antigravity.prepare(launch);
  }

  private sessionAuthority(plugin: ProviderPlugin): string | undefined {
    if (plugin.id === "antigravity") return this.antigravity.authority;
    const profileEnv = plugin.login?.profileEnv ?? (plugin.id === "codebuddy" ? "CODEBUDDY_CONFIG_DIR" : undefined);
    if (profileEnv) return this.store.state.providers[plugin.id]?.env?.[profileEnv] ?? process.env[profileEnv];
  }

  private copyCodexThread(id: string, source?: string, target?: string, keepExisting = false) {
    if (!/^[0-9a-f-]{36}$/iu.test(id)) return;
    const system = process.env.CODEX_HOME ?? join(homedir(), ".codex");
    const from = source ?? system;
    const to = target ?? system;
    if (from === to) return;
    function locate(root: string, depth: number): string | undefined {
      if (!existsSync(root)) return;
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        const path = join(root, entry.name);
        if (entry.isFile() && entry.name.endsWith(`${id}.jsonl`)) return path;
        if (entry.isDirectory() && depth > 0) {
          const result = locate(path, depth - 1);
          if (result) return result;
        }
      }
    }
    const file = locate(join(from, "sessions"), 3) ?? locate(join(from, "archived_sessions"), 0);
    if (!file) return;
    const output = join(to, relative(from, file));
    if (keepExisting && (locate(join(to, "sessions"), 3) || locate(join(to, "archived_sessions"), 0))) return;
    mkdirSync(dirname(output), { recursive: true, mode: 0o700 });
    copyFileSync(file, output);
  }

  private updateControls(taskId: string, controls: AgentControls): AgentControls {
    const copy = structuredClone(controls);
    this.change(taskId, ({ task }) => { task.controls = copy; });
    this.publishTask(taskId);
    return copy;
  }

  private project(id: string) {
    const project = this.store.state.projects.find((item) => item.id === id);
    if (!project) throw new Error("项目不存在");
    return project;
  }

  private validateWorkspace(task: Task) {
    const project = this.project(task.projectId);
    if (directory(project.path) !== project.path || workDirectory(project.path, task.cwd) !== task.cwd) {
      throw new Error("项目目录或工作区已经移动");
    }
    return project;
  }

  private track(job: Promise<void>): void {
    this.jobs.add(job);
    void job.catch((error) => {
      console.error("AgentBoard2 task error:", error);
    }).finally(() => this.jobs.delete(job));
  }

  private change(taskId: string, change: (entry: StoredTask) => void): StoredTask {
    return this.store.update((state) => {
      const entry = state.tasks.find(({ task }) => task.id === taskId);
      if (!entry) throw new Error("任务不存在");
      change(entry);
      entry.task.updatedAt = now();
      return entry;
    });
  }

  private entry(taskId: string): StoredTask {
    const entry = this.store.state.tasks.find(({ task }) => task.id === taskId);
    if (!entry) throw new Error("任务不存在");
    return entry;
  }

  private provider(id: string): ProviderPlugin {
    const plugin = this.providers.get(id);
    if (!plugin) throw new Error("Provider 不存在");
    return plugin;
  }

  private providerApproval(plugin: ProviderPlugin, surface: "chat" | "cli") {
    const override = this.store.state.providers[plugin.id]?.approval;
    const defaults = this.store.state.providerDefaults;
    const choice = override ?? defaults?.approval;
    const chat = surface === "chat" ? chatApprovalModes(plugin.id) : undefined;
    if (choice === "automatic" && !(chat?.automatic ?? terminalApprovalArgs(plugin.id, choice).length)) {
      return override ? "manual" : defaults?.fallbackApproval ?? "own";
    }
    if (choice === "accept-edits" && !(chat?.acceptEdits ?? terminalApprovalArgs(plugin.id, choice).length)) return "manual";
    return choice;
  }

  private providerInfo(plugin: ProviderPlugin): ProviderInfo {
    const config = this.store.state.providers[plugin.id] ?? {};
    const defaults = this.store.state.providerDefaults;
    const detected = this.detection.get(plugin.id);
    const surface = plugin.terminal &&
      ((config.surface ?? defaults?.surface) === "cli" || (detected?.installed && !detected.chat)) ? "cli" : "chat";
    const chat = surface === "chat" ? chatApprovalModes(plugin.id) : undefined;
    return {
      id: plugin.id, name: plugin.name, enabled: config.enabled ?? plugin.defaultEnabled ?? true,
      command: config.command ?? plugin.command, args: config.args ?? plugin.args,
      defaultCommand: plugin.command, defaultArgs: plugin.args, launchArgs: config.launchArgs ?? [], terminal: Boolean(plugin.terminal),
      envKeys: Object.keys(config.env ?? {}),
      surface,
      approval: this.providerApproval(plugin, chat ? "chat" : "cli") ?? "manual",
      approvalOverride: config.approval ?? undefined,
      automaticApproval: chat?.automatic ?? terminalApprovalArgs(plugin.id, "automatic").length > 0,
      acceptEditsApproval: chat?.acceptEdits ?? terminalApprovalArgs(plugin.id, "accept-edits").length > 0,
      default: this.store.state.defaultProvider === plugin.id,
      detection: this.detection.get(plugin.id),
      installUrl: plugin.installUrl,
      accountSupport: plugin.accountSupport,
      nativeHistory: Boolean(plugin.native),
    };
  }

  private visibleTask(task: Task): Task {
    const permission = this.active.get(task.id)?.permission?.detail;
    const terminal = this.terminals.state(task.id);
    return permission || terminal ? { ...task, permission, terminal } : task;
  }

  private publishTask(taskId: string, dirtyIndex?: number): void {
    this.publishBoard();
    this.publish({ event: "conversation", data: this.conversation(taskId), dirtyIndex });
  }

  private publishBoard(): void {
    this.publish({ event: "board", data: this.snapshot() });
  }
}
