import { useClient } from "./client/context";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import { effortChoice, type PanelPlugin, type ProviderInfo, type Results, type Task } from "@agentboard2/protocol";
import { desktopBridge } from "./connectionStorage";
import { canChat, preferredProvider } from "./forms";
import { cachedProviderModels, loadProviderModels, providerModelSignature } from "./providerModelsCache";
import { SettingMenu, SettingsGroup, ui } from "./ProviderSettings";
import { Button, Dialog, ErrorText, Field, palette, stageStyle, taskDisplayStage } from "./ui";
import type { Machine, useFleet } from "./useFleet";

export function usePanelPlugins(fleet: ReturnType<typeof useFleet>) {
  const machine = fleet.machines.find(m => m.key === "local");
  const client = machine?.status === "online" ? fleet.connectedClient("local") : undefined;
  const [plugins, setPlugins] = useState<PanelPlugin[]>([]);
  const [error, setError] = useState<string>();
  const [listError, setListError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const mutation = useRef(0);
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    setPlugins([]);
    setError(undefined);
    setListError(undefined);
    async function check() {
      if (!client) return;
      const before = mutation.current;
      try {
        const list = await client.call("plugin.list", {});
        if (!current || before !== mutation.current) return;
        setListError(undefined);
        setPlugins(previous => {
          // Editors sometimes replace the manifest in several writes. Retain
          // the open frame, but surface the error until a valid revision arrives.
          const next = list.map(p => {
            if (!p.enabled || !p.error) return p;
            const last = previous.find(item => item.enabled && item.id === p.id && item.path === p.path);
            return last?.manifest ? { ...last, error: p.error } : p;
          });
          return JSON.stringify(next) === JSON.stringify(previous) ? previous : next;
        });
      } catch {
        if (current && before === mutation.current) setListError("无法读取插件列表，请检查本机服务版本和插件配置");
      } finally {
        if (current && watch) timer = setTimeout(check, 2000);
      }
    }
    const watch = !!desktopBridge;
    void check();
    return () => { current = false; clearTimeout(timer); mutation.current++; };
  }, [client, machine?.connectionEpoch]);
  async function run(action: (client: BoardClient) => Promise<PanelPlugin[]>) {
    if (!client || busy) return;
    setBusy(true);
    setError(undefined);
    const ticket = ++mutation.current;
    try {
      const list = await action(client);
      if (ticket === mutation.current) setPlugins(list);
    } catch (e) {
      if (ticket === mutation.current) setError(e instanceof Error ? e.message : String(e));
    } finally { mutation.current++; setBusy(false); }
  }
  const panels = plugins.flatMap(p => p.enabled && p.manifest
    ? p.manifest.contributes.panels.map(panel => ({ ...panel, key: p.id + "/" + panel.id, plugin: p })) : []);
  return { client, machine, plugins, panels, error: error ?? listError, busy, run };
}

type Manager = ReturnType<typeof usePanelPlugins>;
type Panel = Manager["panels"][number];

const styles = StyleSheet.create({
  section: { paddingHorizontal: 12, paddingVertical: 16, gap: 12, borderTopWidth: 1, borderColor: palette.edge },
  directoryRow: { flexDirection: "row", alignItems: "flex-end", flexWrap: "wrap", gap: 10 },
  directoryField: { flexGrow: 1, flexShrink: 1, flexBasis: 260, minWidth: 0 },
  directoryActions: { flexDirection: "row", gap: 10, marginLeft: "auto" },
  directoryButton: { minHeight: 40, minWidth: 68 },
  controls: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 },
});

export function PluginSettings({ manager, initial }: { manager: Manager; initial?: string }) {
  const graph = useClient();
  const [path, setPath] = useState("");
  const [editing, setEditing] = useState(initial ?? "");
  const [removing, setRemoving] = useState("");
  const { client, plugins, run, busy, machine } = manager;
  if (!client || !machine) return <Text style={ui.hint}>请连接本机服务。</Text>;
  return <>
    <SettingsGroup title="添加本地插件" description="选择包含 agentboard-plugin.json 的文件夹。">
      <View style={styles.section}>
        <View style={styles.directoryRow}>
          <View style={styles.directoryField}>
            <Field label="插件目录" value={path} onChange={setPath} placeholder="插件所在文件夹的完整路径"
              inputStyle={{ height: 40, paddingVertical: 8 }} />
          </View>
          <View style={styles.directoryActions}>
            <Button style={styles.directoryButton} onPress={() => void desktopBridge?.pickFolder().then(p => { if (p) setPath(p); })}>浏览</Button>
            <Button style={styles.directoryButton} kind="primary" disabled={busy || !path.trim()} onPress={() => void run(async c => {
              const list = await c.call("plugin.install", { path });
              setPath("");
              setEditing(list.at(-1)?.id ?? "");
              return list;
            })}>添加</Button>
          </View>
        </View>
        <Text style={ui.hint}>插件启用后可用当前用户权限执行代码，请只启用可信插件。</Text>
      </View>
    </SettingsGroup>
    <ErrorText error={manager.error} />
    {plugins.map(plugin => {
      const { id, enabled, manifest } = plugin;
      return <SettingsGroup key={id} title={manifest ? manifest.name + "  ·  " + manifest.version : id}
        description={manifest?.description} action={<Switch accessibilityLabel={"启用 " + (manifest?.name ?? id)}
          disabled={busy || (!enabled && !manifest)} value={enabled} trackColor={{ true: palette.accent }}
          onValueChange={value => void run(c => c.call("plugin.configure", { id, enabled: value }))} />}>
        <View style={styles.section}>
          <Text selectable style={ui.hint}>{plugin.path}</Text>
          <ErrorText error={plugin.error} />
          <View style={styles.controls}>
            {!!manifest?.contributes.settings.length && <Button onPress={() => setEditing(editing === id ? "" : id)}>
              {editing === id ? "收起设置" : "插件设置"}
            </Button>}
            {removing === id ? <>
              <Text style={ui.hint}>移除本机配置，保留任务和插件文件。</Text>
              <Button onPress={() => setRemoving("")}>取消</Button>
              <Button disabled={busy} onPress={() => void run(c => c.call("plugin.remove", { id }))}>确认移除</Button>
            </> : <Button kind="ghost" onPress={() => setRemoving(id)}>移除</Button>}
          </View>
        </View>
        {editing === id && manifest && <PluginFields plugin={plugin} machine={machine} client={client} busy={busy}
          save={values => void run(async c => {
            const list = await c.call("plugin.configure", { id, values });
            setEditing("");
            return list;
          })} />}
      </SettingsGroup>;
    })}
    <SettingsGroup title="客户端 Cordis" description="重新加载内置功能和界面入口，保留当前工作区。"
      action={<Button onPress={graph.reload}>重新加载客户端插件</Button>}>
      <View style={styles.section}>
        <Text selectable style={ui.hint}>当前版本 {graph.revision} · {graph.names.join("、")}</Text>
      </View>
    </SettingsGroup>
    <CordisStatus client={client} />
  </>;
}

function CordisStatus({ client }: { client: BoardClient }) {
  const [status, setStatus] = useState<Results["plugin.runtime"]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (busy) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const value = await client.call("plugin.runtime", {});
        if (!current) return;
        setStatus(value);
        setError(undefined);
        timer = setTimeout(check, 4000);
      } catch {
        // Older daemons and personal workspaces do not expose local runtime management.
        if (current) setStatus(undefined);
      }
    };
    void check();
    return () => { current = false; clearTimeout(timer); };
  }, [client, busy]);
  if (!status) return null;
  async function reload() {
    setBusy(true);
    try { setStatus(await client.call("plugin.reload", {})); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  return <SettingsGroup title="Cordis 热更新" description="本机服务会自动加载 settings.json 中的插件配置和入口文件变更。"
    action={<Button disabled={busy} onPress={() => void reload()}>{busy ? "加载中…" : "重新加载"}</Button>}>
    <View style={styles.section}>
      <Text selectable style={ui.hint}>当前版本 {status.revision} · {status.plugins.join("、")}</Text>
      {status.providers.length > 0 && <Text selectable style={ui.hint}>自定义 Provider · {status.providers.join("、")}</Text>}
      <ErrorText error={error || (status.error && "加载失败，已保留上一版。" + status.error)} />
    </View>
  </SettingsGroup>;
}

function PluginModel({ client, provider, title, value, change, values, effortTitle, speedTitle, setOption }: {
  client: BoardClient; provider?: ProviderInfo; title: string; value: string; change(value: string): void;
  values: PanelPlugin["values"]; effortTitle?: string; speedTitle?: string;
  setOption(key: "modelEffort" | "modelSpeed", value: string): void;
}) {
  const id = provider?.id;
  const signature = providerModelSignature(provider);
  const [catalog, setCatalog] = useState(() => id ? cachedProviderModels(client, id, signature) : undefined);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!id) return;
    let active = true;
    setError(undefined);
    setLoading(true);
    void loadProviderModels(client, id, { signature, refresh: retry > 0 }).then(
      result => { if (active) setCatalog(result); },
      e => { if (active) setError(String(e)); },
    ).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [client, id, signature, retry]);
  const options = [{ id: "", label: "跟随 Agent 默认模型" }, ...(catalog?.choices ?? [])];
  const settings = value ? catalog?.settings?.[value] : undefined;
  const efforts = (settings?.efforts ?? []).map(level => effortChoice(id, level));
  const defaultEffort = efforts.find(o => o.id === settings?.defaultEffort);
  function optionRow(key: "modelEffort" | "modelSpeed", label: string, choices: { id: string; label: string }[], fallback: string) {
    const selected = values[key] || "";
    const items = [{ id: "", label: fallback }, ...choices];
    return <View style={styles.controls}>
      <Text style={[ui.label, { flex: 1 }]}>{label}</Text>
      {!choices.length && !selected ? <Text style={ui.hint}>当前模型不支持</Text> :
        <SettingMenu label={label} options={items} onSelect={next => setOption(key, next)}
          value={items.find(o => o.id === selected)?.label ?? "请重新选择"} />}
    </View>;
  }
  return <>
    <View style={styles.controls}>
      <Text style={[ui.label, { flex: 1 }]}>{title}</Text>
      <SettingMenu label={title} options={options} disabled={!id}
        value={id ? options.find(o => o.id === value)?.label ?? value : "请先选择 Agent"} onSelect={change} />
      <Button kind="ghost" label="刷新模型列表" disabled={!id || loading} onPress={() => setRetry(n => n + 1)}>
        {loading ? "加载中…" : "刷新"}
      </Button>
    </View>
    <ErrorText error={error} />
    {id && (catalog || error) && !catalog?.choices.length &&
      <Field label="模型 ID（可选）" value={value} onChange={change} />}
    {!value && (effortTitle || speedTitle) && <Text style={ui.hint}>选择具体模型后可配置其支持的执行选项。</Text>}
    {value && catalog && <View style={{ gap: 12 }}>
      {effortTitle && optionRow("modelEffort", effortTitle, efforts, defaultEffort ? "模型默认 · " + defaultEffort.label : "模型默认")}
      {effortTitle && id === "codex" && values.modelEffort === "persistent" &&
        <Text style={ui.hint}>Codex 将持续处理长任务，可随时停止。</Text>}
      {speedTitle && optionRow("modelSpeed", speedTitle, settings?.fast ?
        [{ id: "priority", label: "开启" }, { id: "default", label: "关闭" }] : [], "跟随 Agent 默认")}
    </View>}
  </>;
}

export function PluginFields({ plugin, machine, client, busy, save }: {
  plugin: PanelPlugin; machine: Machine; client: BoardClient; busy: boolean; save(values: PanelPlugin["values"]): void;
}) {
  const [values, setValues] = useState(plugin.values);
  const providers = machine.snapshot?.providers.filter(canChat);
  const preferred = preferredProvider(machine);
  const provider = values.providerId ? providers?.find(p => p.id === values.providerId) : preferred;
  const settings = plugin.manifest?.contributes.settings ?? [];
  const modelField = settings.find(s => s.picker === "model");
  const effortField = modelField && settings.find(s => s.key === "modelEffort");
  const speedField = modelField && settings.find(s => s.key === "modelSpeed");
  return <View style={[styles.section, { gap: 18 }]}>
    {settings.map(({ key, title, description, type, picker }) => {
      if (key === effortField?.key || key === speedField?.key) return null;
      const value = values[key] ?? "";
      const change = (next: string) => setValues(prev => {
        const updated = { ...prev, [key]: next };
        if (modelField && (key === "providerId" || key === modelField.key) && next !== prev[key]) {
          if (key === "providerId") updated[modelField.key] = "";
          if (effortField) updated[effortField.key] = "";
          if (speedField) updated[speedField.key] = "";
        }
        // A concrete model belongs to the Agent whose catalog it came from.
        if (picker === "model" && next && provider) updated.providerId = provider.id;
        return updated;
      });
      const options = type === "project"
        ? [{ id: "", label: "请选择项目" }, ...(machine.snapshot?.projects ?? []).map(p => ({ id: p.id, label: p.name, detail: p.path }))]
        : [{ id: "", label: "本机默认" + (preferred ? " · " + preferred.name : "") },
          ...(providers ?? []).map(({ id, name }) => ({ id, label: name }))];
      return <View key={key} style={{ gap: 6 }}>
        {picker === "model" ? <PluginModel key={provider?.id} client={client} provider={provider}
          title={title} value={value} change={change} values={values}
          effortTitle={effortField?.title} speedTitle={speedField?.title}
          setOption={(option, next) => setValues(prev => ({ ...prev, [option]: next }))} /> :
        type === "project" || type === "provider" || type === "boolean" ?
          <View style={[styles.controls, { justifyContent: "space-between" }]}>
            <Text style={ui.label}>{title}</Text>
            {type === "boolean" ? <Switch accessibilityLabel={title} value={value === "true"} onValueChange={v => change(String(v))} /> :
              <SettingMenu label={title} options={options} value={options.find(o => o.id === value)?.label ?? "请重新选择"}
                search={type === "project" ? { label: "搜索项目", placeholder: "按项目名称或路径搜索…", empty: "没有匹配的项目" } : undefined}
                onSelect={change} />}
          </View> : <Field label={title} value={value} onChange={change} multiline={type === "multiline"} />}
        {description && <Text style={ui.hint}>{description}</Text>}
      </View>;
    })}
    <Button kind="primary" disabled={busy} onPress={() => save(values)}>保存插件设置</Button>
  </View>;
}

export function TaskSource({ task }: { task: Task }) {
  const [details, setDetails] = useState(false);
  const source = task.source;
  if (!source) return null;
  return <>
    <Pressable accessibilityRole="button" onPress={() => setDetails(true)}
      style={{ flexDirection: "row", backgroundColor: palette.accentSoft, paddingHorizontal: 16, paddingVertical: 6, gap: 10 }}>
      <Text style={{ fontSize: 13, color: palette.accent, fontWeight: "600" }}>{source.label} · {source.status}</Text>
      <Text numberOfLines={1} style={[ui.hint, { flex: 1 }]}>{task.title}</Text>
      <Text style={{ color: palette.accent, fontSize: 13 }}>查看详情</Text>
    </Pressable>
    {details && <Dialog title={source.label + " · " + source.status} close={() => setDetails(false)}>
      <ScrollView style={{ maxHeight: 430 }}><Text selectable style={{ color: palette.ink, lineHeight: 22 }}>{task.description}</Text></ScrollView>
      {/^https:\/\//.test(source.url) && <Button onPress={() => void desktopBridge?.openExternal(source.url)}>在浏览器打开原文</Button>}
    </Dialog>}
  </>;
}

const policy = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"
 content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">`;

function panelFrame() {
  const bundle = new URL("/panels/runtime.js", window.location.href).href;
  const nonce = crypto.randomUUID();
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; script-src 'nonce-${nonce}' blob:; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
    <style>body { margin: 0 }</style><script nonce="${nonce}" src="${bundle}" defer></script>`;
}

export function PluginPanel({ client, machine, panel, open, configure }: {
  client: BoardClient; machine: Machine; panel: Panel; open(task: Task): void; configure(): void;
}) {
  const id = panel.plugin.id;
  const revision = panel.plugin.clientRevisions?.[panel.id];
  const [html, setHtml] = useState(() => revision ? panelFrame() : "");
  const [clientError, setClientError] = useState<string>();
  const [port, setPort] = useState<MessagePort>();
  const [content, setContent] = useState<Results["plugin.refresh"]>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState<string>();
  const frame = useRef<HTMLIFrameElement>(null);
  const loadTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tasks = machine.snapshot?.tasks;
  const action = useRef<(message: { type: string; key: string; background?: boolean }) => void>(() => {});
  const refreshing = useRef(false);
  const sequence = useRef(0);
  async function refresh(force = false, preferCached = false) {
    if (refreshing.current) return;
    refreshing.current = true;
    const ticket = ++sequence.current;
    setError(undefined);
    setLoading(true);
    try {
      const result = await client.call("plugin.refresh", { id, force, preferCached });
      if (sequence.current !== ticket) return;
      setContent(result);
      if (result.stale) {
        const fresh = await client.call("plugin.refresh", { id });
        if (sequence.current === ticket) setContent(fresh);
      }
    }
    catch (e) {
      if (sequence.current !== ticket) return;
      setContent(previous => previous && { ...previous, stale: true });
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (sequence.current === ticket) { refreshing.current = false; setLoading(false); }
    }
  }
  useEffect(() => {
    if (revision && !port) return;
    let current = true;
    const timer = revision ? setTimeout(() => {
      if (current) setClientError("面板加载超时，请检查客户端入口");
    }, 15000) : undefined;
    loadTimeout.current = timer;
    void client.call("plugin.panel", { id, panel: panel.id, cordis: !!revision }).then(source => {
      if (!current) return;
      if (revision) port?.postMessage({ type: "client", source });
      else { setClientError(undefined); setHtml(policy + source); }
    }).catch(e => { clearTimeout(timer); if (current) setClientError(String(e)); });
    return () => { current = false; clearTimeout(timer); };
  }, [client, id, panel.id, revision, revision ? port : undefined]);
  useEffect(() => {
    void refresh(false, true);
    const timer = setInterval(() => void refresh(), 60_000);
    return () => { sequence.current++; refreshing.current = false; clearInterval(timer); };
  }, [client, id, panel.id, panel.plugin.hostRevision]);
  useEffect(() => () => port?.close(), [port]);
  useEffect(() => {
    const links = tasks?.filter(t => t.source?.pluginId === id).map(t => ({
      key: t.source!.key, stage: stageStyle[taskDisplayStage(t)].title,
    }));
    port?.postMessage({ type: "state", content, links, loading, starting, error });
  }, [port, content, tasks, loading, starting, error]);

  action.current = ({ type, key, background }) => {
    if (type === "refresh" && !loading) return void refresh(true);
    if (!navigator.userActivation.isActive) return;
    if (type === "settings") return configure();
    const item = content?.items.find(i => i.key === key);
    if (!item || starting) return;
    if (type === "external") return void desktopBridge?.openExternal(item.url).catch(e => setError(String(e)));
    if (type !== "task") return;
    const linked = tasks?.find(t => t.source?.pluginId === id && t.source.key === key);
    if (linked) {
      if (!background) open(linked);
      return;
    }
    if (item.hidden || content?.stale || loading || error) return;
    if (!panel.plugin.values.projectId) return configure();
    setStarting(key);
    void client.call("plugin.start", { id, key }).then(task => {
      if (!background) open(task);
    }).catch(e => setError(e.message)).finally(() => setStarting(undefined));
  };

  return <View style={{ flex: 1, padding: 20, gap: 12 }}>
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
      <Text accessibilityRole="header" style={{ flex: 1, fontSize: 22, fontWeight: "700", color: palette.ink }}>{panel.title}</Text>
      {content && <Text style={ui.hint}>{content.stale ? "缓存于 " + new Date(content.syncedAt).toLocaleString() :
        "同步于 " + new Date(content.syncedAt).toLocaleTimeString()}</Text>}
      <Button disabled={loading} onPress={() => void refresh(true)}>{loading ? "同步中…" : "刷新"}</Button>
      <Button onPress={configure}>插件设置</Button>
    </View>
    <ErrorText error={error} />
    <ErrorText error={panel.plugin.error || clientError} />
    {html && <iframe title={panel.title} ref={frame} sandbox="allow-scripts" referrerPolicy="no-referrer"
      style={{ flex: 1, width: "100%", border: 0, minHeight: 0 }} srcDoc={html}
      onLoad={() => {
        const channel = new MessageChannel();
        // The sandbox has no storage access. Only expose this panel's own preferences.
        const storageKey = "agentboard2.panel.preferences/" + panel.key;
        let preferences: string | null = null;
        try { preferences = localStorage.getItem(storageKey); } catch {}
        channel.port1.onmessage = ({ data }) => {
          if (data?.type === "client-ready" || data?.type === "client-error") {
            clearTimeout(loadTimeout.current);
            setClientError(data.type === "client-error" ? "面板加载失败。" + String(data.error) : undefined);
          } else if (data?.type === "preferences") {
            try {
              if (data.value === null) localStorage.removeItem(storageKey);
              else if (typeof data.value === "string" && data.value.length <= 65536) localStorage.setItem(storageKey, data.value);
            } catch { /* Keep the panel usable if storage is unavailable. */ }
          } else if (data) action.current(data);
        };
        frame.current?.contentWindow?.postMessage({ type: "agentboard", panel: panel.id, preferences }, "*", [channel.port2]);
        setPort(channel.port1);
      }} />}
  </View>;
}
