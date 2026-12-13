import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type {
  AgentControls, AgentOption, ChatAttachment, Conversation, Message, Params, PermissionRequest, ProviderInfo, ServerFrame, Snapshot, Task, TaskOptions,
} from "@agentboard2/protocol";
import { internalTaskProjectId } from "@agentboard2/protocol";
import { chatApprovalModes, fileConversations, listNativeConversations, probeProvider, terminalApprovalArgs, type AgentSession, type Launch, type ProviderPlugin } from "@agentboard2/providers";
import { AntigravityAccount } from "./antigravity-account.js";
import { Store, type StoredTask } from "./store.js";
import { Accounts } from "./accounts.js";
import { TerminalSessions } from "./terminal.js";

const now = () => new Date().toISOString();
const message = (role: Message["role"], text: string): Message => ({ id: randomUUID(), role, text, at: now() });
function taskTitle(description: string) {
  const firstLine = description.trim().split(/[\r\n\u2028\u2029]/u, 1)[0].trim();
  return Array.from(firstLine).slice(0, 70).join("").trimEnd();
}

function directory(path: string): string {
  const realPath = realpathSync(resolve(path));
  if (!statSync(realPath).isDirectory()) throw new Error("请选择目录");
  return realPath;
}

function gitPath(cwd: string, flag: string): string {
  return realpathSync(execFileSync("git", ["rev-parse", "--path-format=absolute", flag], {
    cwd, encoding: "utf8", windowsHide: true, timeout: 5_000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim());
}

function workDirectory(projectPath: string, value?: string): string {
  if (!value) return directory(projectPath);
  const cwd = directory(resolve(projectPath, value));
  if (cwd === projectPath) return cwd;
  try {
    if (cwd === gitPath(cwd, "--show-toplevel") &&
        gitPath(cwd, "--git-common-dir") === gitPath(projectPath, "--git-common-dir")) return cwd;
  } catch { /* Expose a path validation error shared by Git and plain-folder projects. */ }
  throw new Error("请指定此项目的目录或属于同一仓库的已有 worktree");
}

interface ActiveRun {
  draft?: Message;
  timeline: Map<string, Message>;
  updateTimer?: ReturnType<typeof setTimeout>;
  cancelled?: boolean;
  permission?: {
    detail: PermissionRequest;
    resolve(option: string): void;
    reject(error: Error): void;
  };
}

function executionOptions(controls?: AgentControls & Pick<TaskOptions, "modelEfforts">): TaskOptions {
  return {
    model: controls?.options.find((option) => option.category === "model" || option.id === "model"),
    effort: controls?.options.find((option) => option.category === "thought_level" ||
      ["effort", "reasoning_effort", "thought_level", "reasoning"].includes(option.id)),
    modelEfforts: controls?.modelEfforts,
  };
}

async function selectExecutionOption(session: AgentSession, option: AgentOption | undefined, value: string | null, label: string) {
  if (!option && value === null) return;
  if (!option || value === null || !option.choices.some(({ id }) => id === value)) {
    throw new Error(`请选择可用的${label}`);
  }
  if (option.current === value) return;
  if (!session.setOption) throw new Error(`该 Provider 无法设置${label}`);
  return session.setOption(option.id, value);
}

export class Board {
  private readonly sessions = new Map<string, AgentSession>();
  private readonly sessionAccounts = new Map<string, { id?: string; revision?: number }>();
  private readonly opening = new Map<string, Promise<AgentSession>>();
  private readonly terminalOpening = new Set<string>();
  private readonly starting = new Set<string>();
  private readonly adopting = new Set<string>();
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
      capabilities: { providerDetection: true, providerSettings: true, optionalTaskTitle: true, taskEditing: true },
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
    return this.active.size > 0 || this.opening.size > 0 || this.starting.size > 0 || this.terminalOpening.size > 0 || this.adopting.size > 0 ||
      this.terminals.active || this.antigravity.busy || this.agyCredentialBusy;
  }

  conversation(taskId: string): Conversation {
    const { task, messages } = this.entry(taskId);
    const run = this.active.get(taskId);
    return {
      task: this.visibleTask(task),
      messages: run ? [...messages, ...run.timeline.values(), ...(run.draft ? [run.draft] : [])] : messages,
    };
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
    if (config.command !== undefined || config.args !== undefined || pathChanged || (config.env && provider.chatPrerequisite)) {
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
        }, plugin.native, terminalCommand, this.lifetime.signal, plugin.chatPrerequisite);
        if (this.stopping || this.detecting.get(plugin.id) !== request) return;
        this.detection.set(plugin.id, result);
        this.publishBoard();
      } catch (error) { if (!this.stopping) throw error; }
    }));
    this.track(detection.then(() => undefined));
    await detection;
    return [...this.providers.values()].map((plugin) => this.providerInfo(plugin));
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
    if (reused) {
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
      await session.close();
      session = undefined;
      if (this.stopping) throw new Error("Daemon 已关闭");
      const saved = this.store.update((state) => {
        const row = task ? state.tasks.find(({ task: candidate }) => candidate.id === task.id) : undefined;
        const next = row ?? { task: {
          id: randomUUID(), projectId: project.id, title: selected.title, description: "", kind: "chat" as const,
          cwd, stage: "running" as const, providerId: provider.id, active: false, createdAt: now(), updatedAt: now(),
        }, messages: [] };
        next.task.title = selected.title;
        next.task.updatedAt = now();
        next.task.controls = controls;
        delete next.task.nativeConversationPending;
        next.messages.push(...history.map(({ role, text }) => message(role, text)));
        const entry = Object.assign(next, { sessionId: selected.id, sessionAccountId: accountId, sessionAuthority: authority });
        if (!row) state.tasks.push(entry);
        return entry.task;
      });
      this.publishTask(saved.id);
      return saved;
    } finally {
      try { await session?.close(); }
      finally {
        this.adopting.delete(nativeKey);
        if (task) this.terminalOpening.delete(task.id);
      }
    }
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
    if (!entry.task.providerId || entry.task.active) return entry.task.controls ?? { commands: [], options: [] };
    const session = await this.ensureSession(taskId, this.provider(entry.task.providerId));
    const controls = await session.refreshControls?.() ?? session.controls?.() ?? { commands: [], options: [] };
    return this.updateControls(taskId, controls);
  }

  async chatOption({ taskId, option, value }: Params<"chat.option">): Promise<AgentControls> {
    const { task } = this.entry(taskId);
    if (task.active || !task.providerId) throw new Error("请在当前轮次结束后更新设置");
    const session = await this.ensureSession(taskId, this.provider(task.providerId));
    if (!session.setOption) throw new Error("该 Provider 不支持在线调整");
    const controls = await session.setOption(option, value);
    this.change(taskId, ({ task }) => { (task.selectedOptions ??= {})[option] = value; });
    return this.updateControls(taskId, controls);
  }

  async terminalOpen(taskId: string): Promise<Task> {
    const entry = this.entry(taskId);
    const { task } = entry;
    if (this.stopping || task.active || this.opening.has(taskId) || this.terminalOpening.has(taskId) || !task.providerId) {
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
      if (!entry.sessionId && plugin.native) {
        this.change(taskId, (row) => { row.task.nativeConversationPending = true; row.sessionAccountId = terminalAccount; });
        this.publishTask(taskId);
      }
      if (this.stopping) await this.terminals.close(taskId);
    } finally {
      this.terminalOpening.delete(taskId);
    }
    return this.visibleTask(this.entry(taskId).task);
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

  create({ projectId, title = "", description, cwd, execution }: Params<"task.create">): Task {
    const workspace = this.taskWorkspace(projectId, cwd);
    const task: Task = {
      id: randomUUID(), title, description, ...workspace,
      execution: execution === undefined && workspace.projectId === internalTaskProjectId ? null : execution,
      stage: "todo", active: false, createdAt: now(), updatedAt: now(),
    };
    this.store.update((state) => state.tasks.push({ task, messages: [] }));
    this.publishBoard();
    return task;
  }

  updateTask({ taskId, projectId, title = "", description, cwd, execution }: Params<"task.update">): Task {
    const task = this.editableTask(taskId);
    if (task.stage !== "todo" && (projectId !== undefined || cwd !== undefined || execution !== undefined)) {
      throw new Error("任务启动后只能修改标题和描述");
    }
    const changed = this.change(taskId, (entry) => {
      Object.assign(entry.task, { title: title || (task.stage === "todo" ? "" : taskTitle(description)), description });
      if (task.stage === "todo") {
        if (projectId !== undefined || cwd !== undefined) {
          const nextProject = projectId === undefined ? task.projectId : projectId ?? internalTaskProjectId;
          const nextCwd = cwd !== undefined ? cwd ?? undefined
            : nextProject === task.projectId && nextProject !== internalTaskProjectId ? task.cwd : undefined;
          Object.assign(entry.task, this.taskWorkspace(nextProject, nextCwd));
        }
        if (execution !== undefined) entry.task.execution = execution;
        if (entry.task.projectId === internalTaskProjectId) entry.task.execution ??= null;
      }
    });
    this.publishTask(taskId);
    return changed.task;
  }

  async deleteTask(taskId: string): Promise<boolean> {
    this.editableTask(taskId);
    this.store.update((state) => { state.tasks = state.tasks.filter(({ task }) => task.id !== taskId); });
    this.publishBoard();
    await this.closeSession(taskId);
    return true;
  }

  private editableTask(taskId: string): Task {
    const { task } = this.entry(taskId);
    if (task.kind === "chat") throw new Error("此操作仅支持任务");
    if (task.active || this.active.has(taskId) || this.starting.has(taskId) || this.opening.has(taskId) ||
        this.terminalOpening.has(taskId) || this.terminals.state(taskId)?.active) {
      throw new Error("请先结束当前执行或关闭终端");
    }
    return task;
  }

  async taskOptions({ providerId, projectId, cwd, model }: Params<"task.options">): Promise<TaskOptions> {
    const plugin = this.provider(providerId);
    const { session } = await this.openNewTaskSession(plugin, this.taskWorkspace(projectId, cwd).cwd, true);
    try {
      const controls = await (session.executionControls?.() ?? session.refreshControls?.()) ?? session.controls?.();
      const options = executionOptions(controls);
      if (model === undefined) return options;
      const known = options.modelEfforts?.find((entry) => entry.model === model);
      if (known) return { ...options, effort: known.effort };
      const updated = await selectExecutionOption(session, options.model, model, "模型");
      return updated ? { ...options, effort: executionOptions(updated).effort } : options;
    } finally {
      await session.close();
    }
  }

  private async openNewTaskSession(plugin: ProviderPlugin, cwd: string, preview = false) {
    const provider = this.providerInfo(plugin);
    if (this.stopping || !provider.enabled) throw new Error("此 Provider 无法启动");
    const accountId = this.accounts.status(plugin).selected;
    const revision = plugin.id === "antigravity" ? this.antigravity.revision : undefined;
    const authority = this.sessionAuthority(plugin);
    const launch = await this.prepareLaunch(plugin, provider, cwd, accountId);
    const session = await plugin.open({ ...launch, preview }, undefined, this.lifetime.signal);
    return { session, accountId, revision, authority };
  }

  async start({ taskId, providerId }: Params<"task.start">): Promise<Task> {
    const { task } = this.entry(taskId);
    if (task.stage !== "todo" || this.starting.has(taskId)) throw new Error("只能启动未在执行的待办任务");
    if (task.execution === undefined && providerId) return this.queue(taskId, providerId, task.description);
    const execution = task.execution;
    if (!execution || execution.model === undefined || execution.effort === undefined) {
      throw new Error("请先完成执行设置");
    }
    this.validateWorkspace(task);
    const plugin = this.provider(execution.providerId);
    this.starting.add(taskId);
    let prepared: Awaited<ReturnType<Board["openNewTaskSession"]>> | undefined;
    try {
      prepared = await this.openNewTaskSession(plugin, task.cwd);
      const { session } = prepared;
      const controls = await (session.executionControls?.() ?? session.refreshControls?.()) ?? session.controls?.();
      const options = executionOptions(controls);
      const updated = await selectExecutionOption(session, options.model, execution.model, "模型");
      const effort = updated ? executionOptions(updated).effort : options.effort;
      await selectExecutionOption(session, effort, execution.effort, "推理强度");
      const selectedOptions: Record<string, string> = {};
      if (options.model && execution.model !== null) selectedOptions[options.model.id] = execution.model;
      if (effort && execution.effort !== null) selectedOptions[effort.id] = execution.effort;
      if (prepared.accountId !== this.accounts.status(plugin).selected || prepared.authority !== this.sessionAuthority(plugin) ||
          (plugin.id === "antigravity" && prepared.revision !== this.antigravity.revision)) {
        throw new Error("Provider 账号设置已变化，请重试");
      }
      const started = this.queue(taskId, plugin.id, task.description, [], { ...prepared, selectedOptions });
      prepared = undefined;
      return started;
    } finally {
      this.starting.delete(taskId);
      await prepared?.session.close();
    }
  }

  send({ taskId, text, attachments }: Params<"task.message">): Task {
    const { task } = this.entry(taskId);
    if ((task.stage !== "running" && task.stage !== "review") || !task.providerId) {
      throw new Error("当前阶段无法继续对话");
    }
    return this.queue(taskId, task.providerId, text, attachments);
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
    delete run.permission;
    permission.resolve(typedAnswer || optionId);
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

  private queue(taskId: string, providerId: string, text: string, attachments: ChatAttachment[] = [], prepared?: {
    session: AgentSession; accountId?: string; revision?: number; authority?: string; selectedOptions: Record<string, string>;
  }): Task {
    const { task } = this.entry(taskId);
    if (this.stopping || task.active) throw new Error("任务正在执行");
    if (this.terminalOpening.has(taskId) || this.terminals.state(taskId)?.active) throw new Error("请先关闭此会话的终端");
    if (task.nativeConversationPending) throw new Error("请先选择接续的 CLI 会话，或明确开始新的 Chat");
    this.validateWorkspace(task);
    const plugin = this.provider(providerId);
    if (!this.providerInfo(plugin).enabled) throw new Error("此 Provider 未启用");
    for (const attachment of attachments) {
      if (attachment.kind !== "reference") continue;
      const path = realpathSync(resolve(task.cwd, attachment.path));
      const inner = relative(task.cwd, path);
      if (!inner || isAbsolute(inner) || inner === ".." || /^\.\.[/\\]/u.test(inner) || !statSync(path).isFile()) {
        throw new Error("附件引用必须指向项目中的文件");
      }
    }
    const entry = this.change(taskId, (entry) => {
      const { task, messages } = entry;
      if (task.stage === "todo" && !task.title && task.kind !== "chat") {
        task.title = taskTitle(task.description);
      }
      task.providerId = providerId;
      // Keep the underlying review state so a follow-up returns to review even after a restart.
      if (task.stage === "todo") task.stage = "running";
      task.active = true;
      if (prepared) {
        task.selectedOptions = prepared.selectedOptions;
        task.controls = prepared.session.controls?.();
        entry.sessionId = prepared.session.id;
        entry.sessionAccountId = prepared.accountId;
        entry.sessionAuthority = prepared.authority;
      }
      delete task.error;
      if (task.kind === "chat" && task.title === "新对话" && messages.length === 0) task.title = text.split("\n")[0].slice(0, 70);
      messages.push({ ...message("user", text), ...(attachments.length && { attachments }) });
    });
    if (prepared) {
      this.sessions.set(taskId, prepared.session);
      this.sessionAccounts.set(taskId, { id: prepared.accountId, revision: prepared.revision });
    }
    this.publishTask(taskId);
    this.track(this.run(entry, plugin, text, attachments));
    return this.visibleTask(entry.task);
  }

  private async run(entry: StoredTask, plugin: ProviderPlugin, input: string, attachments: ChatAttachment[]): Promise<void> {
    const taskId = entry.task.id;
    const run: ActiveRun = { timeline: new Map() };
    this.active.set(taskId, run);
    const marker = `[[AGENTBOARD2_SUBMIT:${randomBytes(16).toString("hex")}]]`;
    const prompt = entry.task.kind === "chat" ? input : `${input}\n\nAgentBoard2 workflow: If you are explicitly submitting completed work for the human to review, give your summary followed by this exact standalone line as the last line of your reply: ${marker}\nOmit that line when giving an interim update, asking a question, or waiting for input.`;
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
      const text = await session.run(prompt, {
        text: (partial) => {
          const cleaned = partial.replace(/(?:^|\r?\n)\[\[AGENTBOARD2_SUBMIT[^\r\n]*$/u, "").trim();
          run.draft = { ...message("assistant", cleaned), id: run.draft?.id ?? randomUUID(), pending: true };
          publishDraft();
        },
        permission: (title, options) => ask(title, options, "permission"),
        question: (title, options, allowText) => ask(title, options, "question", allowText),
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
      if (this.stopping) return;
      const lines = text.trimEnd().split(/\r?\n/u);
      const submitted = !run.cancelled && entry.task.kind !== "chat" && lines.at(-1)?.trim() === marker;
      const summary = (submitted ? lines.slice(0, -1).join("\n") : text).trim();
      this.change(taskId, ({ task, messages }) => {
        messages.push(...run.timeline.values());
        if (summary) messages.push({ ...message("assistant", summary), id: run.draft?.id ?? randomUUID() });
        if (run.cancelled) messages.push(message("system", "本轮已停止"));
        task.active = false;
        if (submitted && summary) task.stage = "review";
      });
    } catch (error) {
      if (!run.cancelled) await this.closeSession(taskId);
      if (!this.stopping) {
        this.change(taskId, ({ task, messages }) => {
          task.active = false;
          if (run.cancelled) messages.push(message("system", "本轮已停止"));
          else task.error = error instanceof Error ? error.message : String(error);
          messages.push(...run.timeline.values());
          if (run.draft?.text) messages.push({ ...run.draft, pending: undefined });
        });
      }
    } finally {
      clearTimeout(run.updateTimer);
      run.permission?.reject(new Error("Agent turn ended"));
      this.active.delete(taskId);
      if (!this.stopping) this.publishTask(taskId);
    }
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
      const session = await plugin.open(launch, entry.sessionId, this.lifetime.signal);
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
        const option = session.controls?.().options.find(({ id }) => id === key);
        if (option?.current !== value && option?.choices.some(({ id }) => id === value)) {
          try { await session.setOption?.(key, value); }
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
    if (id === internalTaskProjectId) {
      const path = join(directory(this.home), "task-workspace");
      mkdirSync(path, { recursive: true, mode: 0o700 });
      return { id, name: "", path: directory(path) };
    }
    const project = this.store.state.projects.find((item) => item.id === id);
    if (!project) throw new Error("项目不存在");
    return project;
  }

  private taskWorkspace(projectId = internalTaskProjectId, cwd?: string) {
    const project = this.project(projectId);
    if (projectId === internalTaskProjectId && cwd) throw new Error("选择项目后才能指定 worktree");
    return { projectId, cwd: workDirectory(project.path, cwd) };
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
    const stage = task.active && task.stage === "review" ? "running" : task.stage;
    return permission || terminal || stage !== task.stage ? { ...task, stage, permission, terminal } : task;
  }

  private publishTask(taskId: string): void {
    this.publishBoard();
    this.publish({ event: "conversation", data: this.conversation(taskId) });
  }

  private publishBoard(): void {
    this.publish({ event: "board", data: this.snapshot() });
  }
}
