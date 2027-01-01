import { useContext, useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { PanelPlugin, PluginItem, Task } from "@agentboard2/protocol";
import { desktopBridge } from "../connectionStorage";
import { ComposerIconButton } from "../ComposerIcons";
import { PluginFields, TaskSource, type usePanelPlugins } from "../PanelPlugins";
import { Button, Dialog, ErrorText, Field, palette } from "../ui";
import { MenuItem, styles } from "../WorkbenchUI";
import { ChatDock } from "./ChatFrame";
import { useEntries } from "./Slot";
import { useClient } from "./context";
import { useLayout } from "./LayoutContext";
import { NavItem } from "./shell";
import type { Conversation } from "./slots";

type Manager = ReturnType<typeof usePanelPlugins>;
type Request = { id: string; label: string; task?: Task; insert?(text: string): void };
type Active = PanelPlugin & { manifest: NonNullable<PanelPlugin["manifest"]> };

function Picker({ request, manager, close }: { request: Request; manager: Manager; close(): void }) {
  const { id, label, task, insert } = request;
  const client = manager.client!;
  const [items, setItems] = useState<PluginItem[]>();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const linked = new Set(manager.machine?.snapshot?.tasks.filter(t => t.source?.pluginId === id).map(t => t.source!.key));
  useEffect(() => {
    if (task?.source) return;
    let active = true;
    void client.call("plugin.refresh", { id }).then(result => {
      if (!active) return;
      if (result.stale) setError("工单信息已过期，请重新同步后再试");
      else setItems(result.items);
    }).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [client, id, task]);
  const filtered = items?.filter(item => (insert || !item.hidden && !linked.has(item.key)) &&
    [item.key, item.title, item.status].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  async function choose(key: string) {
    if (!task || busy) return;
    setBusy(true);
    try {
      await client.call("plugin.link", { id, key, taskId: task.id, unlink: !!task.source });
      close();
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  return <Dialog title={label} close={close}>
    {task?.source ? <>
      <Text>解除与 {task.source.label} 的关联后，任务及会话将保留。</Text>
      <Button loading={busy} onPress={() => void choose(task.source!.key)}>确认解除</Button>
    </> : <>
      <Field label="搜索工单" value={query} onChange={setQuery} placeholder="标题、单号或状态" autoFocus />
      <Text style={styles.cardScope}>{insert ? "选中后追加到当前草稿，由你确认发送。" : "只关联未绑定的工单，保留任务原有标题和描述。"}</Text>
      <ScrollView style={{ maxHeight: 360 }} keyboardShouldPersistTaps="handled">
        {!items && !error && <Text>正在同步…</Text>}
        {filtered?.length === 0 && <Text>没有符合条件的工单</Text>}
        {filtered?.map(item => <Pressable key={item.key} accessibilityRole="button" accessibilityLabel={item.title}
          disabled={busy} onPress={() => {
            if (!insert) return void choose(item.key);
            insert(item.title + "\n" + item.url);
            close();
          }} style={({ pressed }) => ({ padding: 12, borderBottomWidth: 1, borderColor: palette.edge,
            backgroundColor: pressed ? palette.accentSoft : palette.paper })}>
          <Text style={styles.cardTitle}>{item.title}</Text>
          <Text style={styles.providerTag}>{[item.priority, item.status].filter(Boolean).join(" · ")}</Text>
        </Pressable>)}
      </ScrollView>
    </>}
    <ErrorText error={error} />
  </Dialog>;
}

function PluginOptions({ id, label, manager }: { id: string; label: string; manager: Manager }) {
  const [open, setOpen] = useState(false);
  const plugin = manager.plugins.find(p => p.id === id);
  const { client, machine, busy, run } = manager;
  if (!plugin?.manifest || !client || !machine) return null;
  return <>
    <Button onPress={() => setOpen(true)}>{label}</Button>
    {open && <Dialog title={label} close={() => setOpen(false)}>
      <ScrollView style={{ flexShrink: 1, maxHeight: 540 }}>
        <PluginFields plugin={plugin} machine={machine} client={client} busy={busy}
          save={values => void run(async c => {
            const result = await c.call("plugin.configure", { id, values });
            setOpen(false);
            return result;
          })} />
        <ErrorText error={manager.error} />
      </ScrollView>
    </Dialog>}
  </>;
}

function IssueHeader({ task, label }: Conversation & { label: string }) {
  const dock = useContext(ChatDock);
  const { config } = useLayout();
  const panels = useEntries("workspace.panels");
  if (!task.source) return null;
  const source = task.source;
  if (!panels.some(p => p.id === source.pluginId) || config.hidden.includes("workspace.panels/" + source.pluginId))
    return <TaskSource task={task} />;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: dock.open }}
    onPress={dock.toggle} style={{ flexDirection: "row", gap: 10, backgroundColor: palette.accentSoft,
      paddingVertical: 8, paddingHorizontal: 14 }}>
    <Text numberOfLines={1} style={{ flex: 1, color: config.accent, fontWeight: "600" }}>
      {[source.label, source.status, source.priority, task.title].filter(Boolean).join("  ·  ")}
    </Text>
    <Text style={{ color: config.accent }}>{dock.open ? "收起详情" : "查看详情"}</Text>
  </Pressable>;
}

function Details({ task, label, client }: { task: Task; label: string; client: BoardClient }) {
  const { open, toggle } = useContext(ChatDock);
  const { config } = useLayout();
  const { width } = useWindowDimensions();
  const bottom = width < 960 || config.positions["workspace.panels"] === "bottom";
  const [item, setItem] = useState<PluginItem>();
  const [error, setError] = useState<string>();
  const source = task.source!;
  useEffect(() => {
    if (!open) return;
    let active = true;
    setError(undefined);
    setItem(undefined);
    void client.call("plugin.refresh", { id: source.pluginId }).then(content => {
      if (!active) return;
      const issue = content.items.find(i => i.key === source.key);
      if (!issue) setError("原始工单暂时不可见");
      setItem(issue);
    }).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [client, open, source.key, source.pluginId]);
  if (!open) return null;
  return <View style={{ borderColor: palette.edge, borderWidth: 1, padding: config.spacing, gap: 8,
    backgroundColor: palette.paper, ...(bottom ? { height: "35%" } : { width: config.dockWidth, maxWidth: "45%" }) }}>
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <Text accessibilityRole="header" style={[styles.cardTitle, { flex: 1 }]}>{label}</Text>
      <Button kind="ghost" onPress={toggle}>收起</Button>
    </View>
    <Text style={styles.providerTag}>{[source.label, source.status, source.priority].filter(Boolean).join(" · ")}</Text>
    <ErrorText error={error} />
    <ScrollView style={{ flex: 1 }}>
      <Text selectable style={{ fontSize: config.font, lineHeight: config.font + 8, color: palette.ink }}>
        {item?.description ?? (error ? task.description : "正在加载详情…")}
      </Text>
    </ScrollView>
    {/^https:\/\//u.test(source.url) && <Button onPress={() => void desktopBridge?.openExternal(source.url)}>在浏览器打开原文</Button>}
  </View>;
}

// Only host-owned React components are admitted here. A manifest cannot supply
// JS callbacks, unfiltered RPC names, arbitrary URLs or HTML to the renderer.
function Mounted({ plugin, client, request }: {
  plugin: Active; client: BoardClient; request(value: Request): void;
}) {
  const { ctx } = useClient();
  const [error, setError] = useState<string>();
  const { id, manifest } = plugin;
  const signature = JSON.stringify([manifest.name, manifest.tasks, manifest.contributes]);
  useEffect(() => {
    let active = true;
    setError(undefined);
    const mounted = ctx.plugin({
      name: "panel-ui-" + id,
      inject: ["slots"],
      apply({ slots }) {
        for (const panel of manifest.contributes.panels) {
          const key = id + "/" + panel.id;
          slots.register("sidebar.items", { id: "panel." + key, label: panel.title, order: 20,
            component: nav => <NavItem label={panel.title} icon="board" selected={nav.page === key}
              onPress={() => nav.actions.page(key)} /> });
        }
        const mine = ({ task, machine }: Conversation) => machine.key === "local" && task.source?.pluginId === id;
        for (const { slot, label, order } of manifest.contributes.ui ?? []) {
          // Menu and toolbar IDs share a namespace with the built-in commands.
          const command = slot === "task.contextMenu" || slot === "composer.toolbar";
          const base = { id: command ? "panel." + id : id, label, order };
          switch (slot) {
            case "task.badges":
              slots.register(slot, { ...base, select: mine, component: ({ task }) =>
                <Text numberOfLines={1} style={styles.providerTag}>
                  {[task.source?.label, task.source?.status, task.source?.priority].filter(Boolean).join(" · ")}
                </Text> });
              break;
            case "task.contextMenu":
              if (!manifest.tasks) break;
              slots.register(slot, { ...base, select: ({ task, machine }) => machine.key === "local" && machine.status === "online"
                && !task.teamId && !task.roleLabel && (!task.source || task.source.pluginId === id),
                component: ({ task, close }) => {
                  const title = task.source ? "解除关联 · " + manifest.name : label;
                  return <MenuItem label={title} run={() => { close(); request({ id, label: title, task }); }} />;
                } });
              break;
            case "composer.toolbar":
              slots.register(slot, { ...base, select: v => v.machine.key === "local",
                component: ({ insert, disabled }) => <ComposerIconButton icon="link" label={label} hoverTip disabled={disabled}
                  onPress={() => request({ id, label, insert })} /> });
              break;
            case "chat.header":
              slots.register(slot, { ...base, select: mine, component: v => <IssueHeader {...v} label={label} /> });
              break;
            case "workspace.panels":
              slots.register(slot, { ...base, select: mine,
                component: ({ task }) => <Details key={task.id} task={task} client={client} label={label} /> });
              break;
            case "settings.sections":
              slots.register(slot, { ...base, select: v => v.section === "plugins",
                component: ({ plugins }) => <PluginOptions id={id} manager={plugins} label={label} /> });
              break;
            case "board.toolbar":
              slots.register(slot, { ...base, component: ({ setFilter }) =>
                <Button onPress={() => setFilter(id)}>{label}</Button> });
              break;
            case "message.actions":
              slots.register(slot, { ...base, select: mine,
                component: ({ task, quote }) => <Button onPress={() => quote(task.source!.url)}>{label}</Button> });
          }
        }
      },
    });
    void Promise.resolve(mounted).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; if (mounted.uid !== null) void mounted.dispose(); };
  }, [ctx, client, id, signature, request]);
  return error ? <ErrorText error={error} /> : null;
}

export function PanelExtensions({ manager }: { manager: Manager }) {
  const [request, setRequest] = useState<Request>();
  const enabled = manager.plugins.filter((p): p is Active => !!p.enabled && !!p.manifest);
  const available = manager.client && enabled.some(p => p.id === request?.id);
  useEffect(() => { if (request && !available) setRequest(undefined); }, [available, request]);
  if (!manager.client) return null;
  return <>
    {enabled.map(p => <Mounted key={p.id} plugin={p} client={manager.client!} request={setRequest} />)}
    {request && available &&
      <Picker request={request} manager={manager} close={() => setRequest(undefined)} />}
  </>;
}
