import { createHash } from "node:crypto";
import { readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { panelManifest, panelRegistry, pluginContent, requests, type PanelPlugin, type Params, type Results } from "@agentboard2/protocol";
import type { Board } from "./board.js";
import { readJson, writeJson } from "./store.js";

type Registration = Pick<PanelPlugin, "id" | "path" | "enabled" | "values">;
type Refresh = Results["plugin.refresh"];
const interval = 5 * 60_000;
const previewLifetime = 24 * 60 * 60_000;

function previewKey(p: PanelPlugin) {
  const parts = [p.path, p.manifest?.version, p.values];
  if (p.hostRevision) parts.push(p.hostRevision);
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function file(root: string, entry: string) {
  const path = realpathSync(resolve(root, entry));
  const rel = relative(root, path);
  const info = statSync(path);
  if (isAbsolute(rel) || rel.startsWith(".." + sep) || !info.isFile() || info.size > 1_000_000) {
    throw new Error("插件入口必须是插件目录内不超过 1 MB 的文件");
  }
  return path;
}

function manifest(path: string) {
  const value = panelManifest.parse(JSON.parse(readFileSync(file(path, "agentboard-plugin.json"), "utf8").replace(/^\uFEFF/, "")));
  if (value.main) file(path, value.main);
  if (value.cordis?.host) file(path, value.cordis.host);
  for (const entry of value.cordis?.watch ?? []) file(path, entry);
  for (const panel of value.contributes.panels) {
    if (panel.entry) file(path, panel.entry);
    if (panel.client) file(path, panel.client);
  }
  return value;
}

// A worker bounds the impact of a slow plugin. Enabled Node modules are trusted local code.
const bundled = typeof __filename === "string" && __filename.endsWith(".cjs");
const workerPath = join(import.meta.dirname, bundled ? "panel-worker.cjs" : "panel-worker.js");

export class PanelPlugins {
  private readonly config: string;
  private registrations: Registration[] = [];
  private configError?: Error;
  private cache = new Map<string, { value: Refresh; revision?: string }>();
  private running = new Map<string, { worker: Worker; result: Promise<Refresh>; revision?: string }>();
  private timer?: NodeJS.Timeout;
  private digests = new Map<string, { stamp: string; digest: string }>();

  // A connected desktop checks revisions regularly. Only read the contents of
  // changed modules, including files replaced by an editor's atomic rename.
  private revision(path: string, entries: string[], inputs?: unknown) {
    const hash = createHash("sha256");
    if (inputs) hash.update(JSON.stringify(inputs));
    for (const entry of entries) {
      const target = file(path, entry);
      const stat = statSync(target, { bigint: true });
      const stamp = [stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join("/");
      let known = this.digests.get(target);
      if (!known || known.stamp !== stamp) {
        known = { stamp, digest: createHash("sha256").update(readFileSync(target)).digest("hex") };
        if (this.digests.size >= 1024) this.digests.clear();
        this.digests.set(target, known);
      }
      hash.update(JSON.stringify([entry, known.digest]));
    }
    return hash.digest("hex");
  }

  constructor(home: string, private board: Board) {
    this.config = join(home, "panel-plugins.json");
    try {
      this.registrations = panelRegistry.parse(readJson(this.config, () => []));
    } catch {
      this.configError = new Error("无法读取 panel-plugins.json，请检查配置文件后重启本机服务");
    }
  }

  startPolling() {
    const poll = () => {
      if (!this.registrations.some(p => p.enabled)) return;
      const linked = new Set(this.board.snapshot().tasks.map(task => task.source?.pluginId));
      for (const plugin of this.registrations) {
        if (plugin.enabled && linked.has(plugin.id)) void this.refresh({ id: plugin.id }).catch(() => {});
      }
    };
    poll();
    this.timer = setInterval(poll, 60_000);
  }

  close() {
    clearInterval(this.timer);
    for (const id of this.running.keys()) this.invalidate(id);
  }

  private invalidate(id: string) {
    this.cache.delete(id);
    void this.running.get(id)?.worker.terminate();
    this.running.delete(id);
  }

  private previewFile(id: string) {
    return this.config + "." + id + ".preview";
  }

  // Disk previews are for display only. Never seed the task/sync cache with them.
  private readPreview(p: PanelPlugin): Refresh | undefined {
    try {
      const saved = readJson<{ key: string; syncedAt: string; content: unknown } | null>(this.previewFile(p.id), () => null);
      if (!saved || saved.key !== previewKey(p)) return;
      const age = Date.now() - Date.parse(saved.syncedAt);
      if (!(age >= 0 && age < previewLifetime)) return;
      return { ...pluginContent.parse(saved.content), syncedAt: saved.syncedAt, stale: true };
    } catch { return; }
  }

  list(): PanelPlugin[] {
    if (this.configError) throw this.configError;
    return this.registrations.map(p => {
      try {
        const info = manifest(p.path);
        if (info.id !== p.id) throw new Error("插件 ID 已改变，请重新添加");
        const values = Object.fromEntries(info.contributes.settings.map(s => [s.key, p.values[s.key] ?? s.default ?? ""]));
        const clients = info.contributes.panels.filter(panel => panel.client);
        const clientRevisions = p.enabled && clients.length ? Object.fromEntries(clients.map(panel =>
          [panel.id, this.revision(p.path, [panel.client!])])) : undefined;
        // Updating a sidebar label or adding a UI entry must not restart a sync.
        const hostRevision = p.enabled && info.cordis?.host
          ? this.revision(p.path, [info.cordis.host, ...info.cordis.watch],
            [info.version, info.tasks, info.cachePreview, info.contributes.settings]) : undefined;
        return { ...p, manifest: info, values, hostRevision, clientRevisions };
      } catch (e) {
        return { ...p, error: String(e).slice(0, 500) };
      }
    });
  }

  private active(id: string) {
    const plugin = this.list().find(p => p.id === id);
    if (!plugin?.enabled || !plugin.manifest) throw new Error(plugin?.error || "插件未启用");
    return { ...plugin, manifest: plugin.manifest };
  }

  private save(id: string, next: Registration[]) {
    if (this.configError) throw this.configError;
    writeJson(this.config, next);
    this.invalidate(id);
    try { rmSync(this.previewFile(id), { force: true }); } catch { /* Optional cache. */ }
    this.registrations = next;
    return this.list();
  }

  install({ path }: Params<"plugin.install">) {
    if (!isAbsolute(path)) throw new Error("请选择插件目录的绝对路径");
    path = realpathSync(path);
    const { id } = manifest(path);
    if (this.registrations.some(p => p.id === id)) throw new Error("已添加同名插件");
    return this.save(id, [...this.registrations, { path, id, enabled: false, values: {} }]);
  }

  configure({ id, enabled, values }: Params<"plugin.configure">) {
    const current = this.registrations.find(p => p.id === id);
    if (!current) throw new Error("插件不存在");
    if (enabled || values) {
      const info = manifest(current.path);
      if (info.id !== id || Object.keys(values ?? {}).some(key => !info.contributes.settings.some(s => s.key === key))) {
        throw new Error("插件配置已变化，请刷新");
      }
    }
    return this.save(id, this.registrations.map(p => p !== current ? p :
      { ...p, enabled: enabled ?? p.enabled, values: values ?? p.values }));
  }

  remove({ id }: Params<"plugin.remove">) {
    return this.save(id, this.registrations.filter(p => p.id !== id));
  }

  panel({ id, panel, cordis }: Params<"plugin.panel">) {
    const p = this.active(id);
    const target = p.manifest.contributes.panels.find(item => item.id === panel);
    const entry = cordis ? target?.client : target?.entry;
    if (!entry) throw new Error("面板不存在");
    return readFileSync(file(p.path, entry), "utf8");
  }

  async refresh({ id, force, preferCached }: Params<"plugin.refresh">): Promise<Refresh> {
    const p = this.active(id);
    const entry = p.manifest.cordis?.host ?? p.manifest.main;
    const record = this.cache.get(id);
    const cached = record?.revision === p.hostRevision ? record?.value : undefined;
    const age = cached ? Date.now() - Date.parse(cached.syncedAt) : Infinity;
    if (cached && !force && age >= 0 && age < interval) return cached;
    if (!entry) return { items: [], syncedAt: new Date().toISOString(), data: p.values };
    if (preferCached && !force && p.manifest.cachePreview) {
      if (cached && age >= 0 && age < previewLifetime) return { ...cached, stale: true };
      const preview = this.readPreview(p);
      if (preview) return preview;
    }
    const pending = this.running.get(id);
    if (pending && pending.revision === p.hostRevision) return pending.result;
    if (pending) this.invalidate(id);
    const linkedKeys = this.board.snapshot().tasks.flatMap(t => t.source?.pluginId === id ? [t.source.key] : []);
    const worker = new Worker(workerPath, {
      execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 128 },
      workerData: { url: pathToFileURL(file(p.path, entry)).href, cordis: !!p.manifest.cordis?.host,
        context: { settings: p.values, linkedKeys } },
    });
    const result = new Promise<unknown>((done, fail) => {
      worker.once("message", done);
      worker.once("error", fail);
      worker.once("exit", () => fail(new Error("插件运行中断")));
    }).then(raw => {
      if (this.running.get(id)?.worker !== worker || (p.hostRevision && this.active(id).hostRevision !== p.hostRevision)) throw new Error("插件配置已变化");
      const content = pluginContent.parse(raw);
      if (JSON.stringify(content).length > 4_000_000) throw new Error("插件结果过大，请缩小查询范围");
      if (new Set(content.items.map(i => i.key)).size !== content.items.length) throw new Error("插件返回了重复条目");
      if (p.manifest.tasks) this.board.syncPluginItems(id, content.items);
      const value = { ...content, syncedAt: new Date().toISOString() };
      this.cache.set(id, { value, revision: p.hostRevision });
      if (p.manifest.cachePreview) {
        const items = content.items.map(item => ({ ...item, description: item.label }));
        try {
          writeJson(this.previewFile(id), { key: previewKey(p), syncedAt: value.syncedAt, content: { data: content.data, items } });
        } catch { /* A cache write failure must not fail a successful refresh. */ }
      }
      return value;
    }).finally(() => {
      clearTimeout(timeout);
      if (this.running.get(id)?.worker === worker) this.running.delete(id);
      void worker.terminate();
    });
    const timeout = setTimeout(() => void worker.terminate(), 110_000);
    this.running.set(id, { worker, result, revision: p.hostRevision });
    return result;
  }

  link({ taskId, id, key, unlink }: Params<"plugin.link">) {
    const p = this.active(id);
    if (!p.manifest.tasks || !p.manifest.contributes.ui?.some(row => row.slot === "task.contextMenu"))
      throw Error("插件未声明任务关联");
    if (unlink) return this.board.linkPluginItem(taskId, id, key);
    const record = this.cache.get(id);
    const item = record?.value.items.find(item => item.key === key && !item.hidden);
    if (!record || !item || record.revision !== p.hostRevision || Date.now() - Date.parse(record.value.syncedAt) >= interval)
      throw Error("请先刷新面板再关联");
    return this.board.linkPluginItem(taskId, id, key, item);
  }

  async start({ id, key }: Params<"plugin.start">, signal: AbortSignal) {
    const p = this.active(id);
    if (!p.manifest.tasks) throw new Error("此插件未声明任务功能");
    const snapshot = this.board.snapshot();
    const existing = snapshot.tasks.find(t => t.source?.pluginId === id && t.source.key === key);
    if (existing) return existing;
    const record = this.cache.get(id);
    const item = record?.revision === p.hostRevision && record?.value.items.find(i => i.key === key && !i.hidden);
    if (!item) throw new Error("请刷新面板后重试");
    const { projectId, providerId } = p.values;
    if (!snapshot.projects.some(project => project.id === projectId)) throw new Error("请在插件设置中选择任务项目");
    const providers = snapshot.providers.filter(provider => provider.enabled && provider.detection?.chat !== false);
    const provider = providerId ? providers.find(v => v.id === providerId) :
      providers.find(v => v.default) ?? providers.find(v => v.detection?.installed) ?? providers[0];
    if (!provider) throw new Error("请在插件设置中选择可用的 Agent");
    const modelField = p.manifest.contributes.settings.find(s => s.picker === "model");
    const model = modelField && p.values[modelField.key]?.trim();
    const effort = p.values.modelEffort?.trim();
    const speed = p.values.modelSpeed;
    signal.throwIfAborted();
    const task = this.board.create(requests["task.create"].parse({
      projectId, title: item.title, description: item.description,
      execution: { providerId: provider.id, options: model ? {
        model, ...(effort && { effort }), ...(speed && { speed }),
      } : undefined },
    }), { pluginId: id, key, url: item.url, label: item.label, status: item.status, priority: item.priority });
    return this.board.start({ taskId: task.id }, signal);
  }
}
