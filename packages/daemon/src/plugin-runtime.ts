import { createHash, randomUUID } from "node:crypto";
import { unwatchFile, watchFile } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Context, type Plugin } from "@deepseek-ai/cordis";
import { requests, type Results, type Snapshot } from "@agentboard2/protocol";
import { builtInProviders, type ProviderPlugin } from "@agentboard2/providers";
import builtinRpc from "./rpc/index.js";
import type { Handler, Services } from "./rpc/plugin.js";
import { readJson } from "./store.js";

interface Entry { entry: string; config?: unknown; enabled?: boolean }
interface Module { digest: string; value: unknown }
interface Application {
  ctx: Context;
  methods: Map<string, Handler>;
  pending: Set<Promise<unknown>>;
  names: string[];
}

function paths(home: string, settings: { plugins?: string[]; cordis?: Entry[] }) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw Error("settings.json 必须是对象");
  const { plugins = [], cordis = [] } = settings;
  if (!Array.isArray(plugins) || !Array.isArray(cordis)) throw Error("plugins 和 cordis 必须是数组");
  const path = (file: string) => {
    if (typeof file !== "string" || !file.trim()) throw Error("插件入口路径无效");
    return resolve(home, file);
  };
  const extensions = cordis.map(item => {
    if (!item || typeof item !== "object") throw Error("cordis 条目必须包含 entry");
    if (item.enabled !== undefined && typeof item.enabled !== "boolean") throw Error("插件 enabled 必须是布尔值");
    return { ...item, entry: path(item.entry) };
  }).filter(item => item.enabled !== false);
  return { providers: plugins.map(path), extensions };
}

async function load(file: string, previous?: Module): Promise<Module> {
  const digest = createHash("sha256").update(await readFile(file)).digest("hex");
  if (previous?.digest === digest) return previous;
  // Support both ESM and legacy CommonJS entry points, including atomic renames.
  const require = createRequire(file);
  delete require.cache[require.resolve(file)];
  const url = pathToFileURL(file);
  url.searchParams.set("revision", randomUUID());
  return { digest, value: (await import(url.href)).default };
}

function providerMap(files: string[], modules: Map<string, Module>) {
  const providers = new Map(builtInProviders.map(plugin => [plugin.id, plugin]));
  for (const file of files) {
    const plugin = modules.get(file)?.value as ProviderPlugin | undefined;
    if (!plugin || typeof plugin.id !== "string" || !/^[a-z][a-z0-9-]{0,79}$/u.test(plugin.id) ||
        typeof plugin.name !== "string" || !plugin.name || typeof plugin.command !== "string" || !plugin.command ||
        !Array.isArray(plugin.args) || !plugin.args.every(arg => typeof arg === "string") || typeof plugin.open !== "function") {
      throw Error(`无效的 Provider 插件 ${file}`);
    }
    if (providers.has(plugin.id)) throw Error(`Provider ID 已存在: ${plugin.id}`);
    providers.set(plugin.id, plugin);
  }
  return providers;
}

async function prepare(services: Services, rpc: Plugin[], extensions: Entry[], modules: Map<string, Module>) {
  const ctx = new Context();
  try {
    for (const [name, service] of Object.entries(services)) ctx.provide(name, service);
    const names: string[] = [];
    const mount = async (plugin: Plugin, config?: unknown) => {
      const fiber = await ctx.plugin(plugin, config);
      // Awaiting a pending fiber resolves even when its dependencies are missing.
      if (fiber.signal.aborted) throw Error(`插件 ${fiber.name} 缺少依赖，请检查 inject 和加载顺序`);
      names.push(fiber.name);
    };
    for (const plugin of rpc) await mount(plugin);
    // Freeze the network dispatch table before loading local commands.
    const methods = new Map<string, Handler>();
    for (const method of Object.keys(requests)) {
      const handler = ctx.get("rpc:" + method);
      if (handler) methods.set(method, handler);
    }
    if (!methods.has("board.get")) throw Error("缺少看板 RPC 插件");
    for (const { entry, config } of extensions) await mount(modules.get(entry)!.value as Plugin, config);
    return { ctx, methods, names, pending: new Set<Promise<unknown>>() };
  } catch (error) {
    await ctx.fiber.dispose();
    throw error;
  }
}

async function dispose(app: Application) {
  // No new calls can enter this generation once the pointer has been swapped.
  await Promise.allSettled(app.pending);
  await app.ctx.fiber.dispose();
}

export class PluginRuntime {
  private active?: Application;
  private modules = new Map<string, Module>();
  private revision = 0;
  private error?: string;
  private providerFiles: string[] = [];
  private providerIds: string[] = [];
  private extensions = "";
  private watched = new Set<string>();
  private timer?: NodeJS.Timeout;
  private closed = false;
  private queue = Promise.resolve();
  private retiring = new Set<Promise<void>>();

  constructor(private home: string, private services: Services, private report: (error: unknown) => void,
    private rpcBundle?: string) {}

  private changed = () => {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.reload(false).catch(this.report), 150);
  };

  private watch(files: Set<string>) {
    for (const file of this.watched) if (!files.has(file)) unwatchFile(file, this.changed);
    for (const file of files) {
      if (!this.watched.has(file)) watchFile(file, { persistent: false, interval: 400 }, this.changed);
    }
    this.watched = files;
  }

  private async update(force: boolean) {
    if (this.closed) throw Error("插件运行时已关闭");
    const settings = join(this.home, "settings.json");
    const { providers, extensions } = paths(this.home, readJson(settings, () => ({})));
    const files = new Set([...providers, ...extensions.map(item => item.entry)]);
    if (this.rpcBundle) files.add(this.rpcBundle);
    // Watch failed candidates too, so fixing a missing or invalid entry retries the update.
    this.watch(new Set([settings, ...files]));
    const modules = new Map<string, Module>();
    for (const file of files) modules.set(file, await load(file, this.modules.get(file)));
    const changed = (file: string) => this.modules.get(file) !== modules.get(file);
    const replaceProviders = providers.length !== this.providerFiles.length ||
      providers.some((file, i) => file !== this.providerFiles[i] || changed(file));
    const next = providerMap(providers, modules);
    const config = JSON.stringify(extensions);
    const replaceApp = !this.active || force || this.extensions !== config ||
      extensions.some(item => changed(item.entry)) || (this.rpcBundle && changed(this.rpcBundle));
    const rpc = this.rpcBundle ? modules.get(this.rpcBundle)!.value as Plugin[] : builtinRpc;
    const app = replaceApp ? await prepare(this.services, rpc, extensions, modules) : undefined;
    if (this.closed) {
      if (app) await dispose(app);
      throw Error("插件运行时已关闭");
    }

    if (app) {
      const previous = this.active;
      this.active = app;
      if (previous) {
        const done = dispose(previous).catch(this.report).finally(() => this.retiring.delete(done));
        this.retiring.add(done);
      }
    }
    this.modules = modules;
    this.extensions = config;
    this.providerFiles = providers;
    this.providerIds = [...next.keys()].slice(builtInProviders.length);
    if (app || replaceProviders) this.revision++;
    if (replaceProviders) this.services.board.replaceProviders(next);
  }

  reload(force = true) {
    const update = this.queue.then(() => this.update(force));
    this.queue = update.then(() => { this.error = undefined; }, error => {
      this.error = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    });
    return update.then(() => this.status());
  }

  status(): Results["plugin.runtime"] {
    return { revision: this.revision, plugins: this.active?.names ?? [], providers: this.providerIds, error: this.error };
  }

  publish(snapshot: Snapshot) {
    try { this.active?.ctx.emit("board/update", snapshot); }
    catch (error) { this.report(error); }
  }

  invoke(method: string, input: unknown, owner: string, signal: AbortSignal) {
    const app = this.active;
    if (!app || this.closed) throw Error("插件运行时已关闭");
    let reply: unknown;
    if (method === "plugin.call") {
      const command = requests[method].parse(input);
      const handler = app.ctx.get("command:" + command.name);
      if (typeof handler !== "function") throw Error("插件命令不存在");
      reply = handler(command.input, signal);
    } else {
      const handler = app.methods.get(method);
      if (!handler) throw Error("方法不存在");
      reply = handler(input, owner, signal);
    }
    const pending = Promise.resolve(reply).finally(() => app.pending.delete(pending));
    app.pending.add(pending);
    return pending;
  }

  async close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.watch(new Set());
    await this.queue;
    if (this.active) await dispose(this.active);
    this.active = undefined;
    await Promise.all(this.retiring);
  }
}
