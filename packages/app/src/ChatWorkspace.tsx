import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { NativeConversation, Project, Task } from "@agentboard2/protocol";
import { ChatPane } from "./ChatPane";
import { ChoiceList } from "./forms";
import { Button, Dialog, ErrorText, Field, Pending, palette } from "./ui";
import type { Machine, useFleet } from "./useFleet";

type Fleet = ReturnType<typeof useFleet>;
type Tabs = { ids: string[]; selected?: string };

export function preferredProvider(machine: Machine) {
  const available = machine.snapshot?.providers.filter((provider) => provider.enabled) ?? [];
  return available.find((provider) => provider.default) ??
    available.find((provider) => provider.detection?.installed) ?? available[0];
}

function newTab(tabs: Tabs, id: string): Tabs {
  return { ids: tabs.ids.includes(id) ? tabs.ids : [...tabs.ids, id], selected: id };
}

export function ChatWorkspace({ machine, project, fleet, focus, compact }: {
  machine: Machine;
  project: Project;
  fleet: Fleet;
  focus?: string;
  compact: boolean;
}) {
  const key = `agentboard2:tabs:${machine.key}:${project.id}`;
  const [tabs, setTabs] = useState<Tabs>({ ids: [] });
  const [ready, setReady] = useState(false);
  const [creating, setCreating] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [cliHistory, setCliHistory] = useState<{ task?: Task }>();
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [split, setSplit] = useState<{ id: string; direction: "right" | "down" }>();
  const [provider, setProvider] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const chats = (machine.snapshot?.chats ?? machine.snapshot?.tasks?.filter((task) => task.stage !== "todo") ?? [])
    .filter((task) => task.projectId === project.id);
  const usable = machine.snapshot?.providers.filter((item) => item.enabled) ?? [];
  const client = () => fleet.clientFor(machine.key);

  useEffect(() => {
    let live = true;
    AsyncStorage.getItem(key).then((value) => {
      if (!value || !live) return;
      const saved: Tabs = JSON.parse(value);
      if (Array.isArray(saved.ids) && saved.ids.every((id) => typeof id === "string")) setTabs(saved);
    }).catch(() => {}).finally(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, [key]);
  useEffect(() => {
    if (ready && focus) setTabs((current) => newTab(current, focus));
  }, [focus, ready]);
  useEffect(() => {
    if (ready) void AsyncStorage.setItem(key, JSON.stringify(tabs)).catch(() => {});
  }, [key, tabs, ready]);

  const selected = chats.find((task) => task.id === tabs.selected);
  const blank = provider === "blank-terminal" || (!provider && machine.snapshot?.defaultProvider === "blank-terminal");
  const launchable = usable.filter((item) => !item.detection || item.detection.installed &&
    (item.surface === "cli" ? item.terminal : item.detection.chat));
  const activeProvider = launchable.find(({ id }) => id === provider) ??
    launchable.find((item) => item.default) ?? launchable.find((item) => item.detection?.installed) ?? launchable[0];
  const activeProviderId = blank ? "blank-terminal" : activeProvider?.id;
  function closeTab(id: string) {
    setTabs((current) => {
      const index = current.ids.indexOf(id);
      const ids = current.ids.filter((value) => value !== id);
      return { ids, selected: current.selected === id ? ids[index] ?? ids.at(-1) : current.selected };
    });
  }

  async function create() {
    if (!activeProviderId) return;
    setError(undefined);
    setBusy(true);
    try {
      const task = await client().call("chat.create", { projectId: project.id, providerId: activeProviderId });
      setTabs((current) => newTab(current, task.id));
      setCreating(false);
      if (blank || activeProvider?.surface === "cli") await client().call("chat.terminal.open", { taskId: task.id });
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }

  async function archive(task: Task) {
    try {
      await client().call("chat.archive", { taskId: task.id, archived: !task.archived });
      if (!task.archived) closeTab(task.id);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  }

  const history = chats.filter((task) => Boolean(task.archived) === showArchived &&
    `${task.title} ${task.providerId ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return <View style={styles.workspace}>
    <View style={styles.projectHeader}>
      <View style={{ flex: 1, minWidth: 70 }}>
        <Text accessibilityRole="header" numberOfLines={1} style={styles.projectTitle}>{project.name}</Text>
        {!compact && <Text numberOfLines={1} style={styles.hint}>{project.path}</Text>}
      </View>
      <Button onPress={() => setHistoryOpen(true)}>会话历史</Button>
      <Button kind="primary" onPress={() => setCreating(true)}>＋ 对话</Button>
    </View>
    <View style={styles.tabs}>
      <ScrollView horizontal keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 5, padding: 6 }}>
        {tabs.ids.map((id) => {
          const chat = chats.find((item) => item.id === id);
          if (!chat) return null;
          return <View key={id} style={[styles.tab, tabs.selected === id && styles.tabSelected]}>
            <Pressable accessibilityRole="button" accessibilityLabel={chat.title}
              onPress={() => setTabs((current) => newTab(current, id))} style={styles.tabHit}>
              <Text numberOfLines={1} style={styles.label}>{chat.active && "● "}{chat.title}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`关闭页签 ${chat.title}`}
              onPress={() => closeTab(id)} hitSlop={6} style={styles.tabClose}><Text style={styles.hint}>×</Text></Pressable>
          </View>;
        })}
      </ScrollView>
    </View>
    <ErrorText error={error} />
    {selected
      ? <View style={{ flex: 1, minHeight: 0, flexDirection: split?.direction === "right" ? "row" : "column" }}>
        <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
          <ChatPane key={selected.id} machine={machine} fleet={fleet} task={selected} compact={compact}
            chooseCliHistory={(task) => setCliHistory({ task })} open={(id) => setTabs((current) => newTab(current, id))}
            split={compact ? undefined : (direction, id) => setSplit({ direction, id })}
            otherChats={chats.filter((row) => row.id !== selected.id && !row.archived)} />
        </View>
        {split && split.id !== selected.id && chats.find((row) => row.id === split.id) && <View style={styles.splitPane}>
          <Button kind="ghost" onPress={() => setSplit(undefined)}>关闭分屏</Button>
          <ChatPane key={split.id} machine={machine} fleet={fleet} task={chats.find((row) => row.id === split.id)!} compact
            chooseCliHistory={(task) => setCliHistory({ task })} open={(id) => setTabs((current) => newTab(current, id))}
            otherChats={[]} />
        </View>}
      </View>
      : <View style={styles.empty}>
        <Text style={styles.emptyTitle}>打开一条对话</Text>
        <Text style={styles.hint}>选择 Agent 开始新的会话，或从此项目的会话历史继续。</Text>
      </View>}
    {creating && <Dialog title="新建对话" close={() => setCreating(false)}>
      <ChoiceList options={[...launchable.map(({ id, name }) => ({ id, label: name })), { id: "blank-terminal", label: "空白终端" }]}
        selected={activeProviderId ?? ""} onChange={setProvider} />
      {!usable.length && <Text style={styles.hint}>请先在设置里启用 Provider。</Text>}
      <ErrorText error={error} />
      <Button kind="primary" disabled={!activeProviderId || busy || machine.status !== "online"} onPress={() => void create()}>打开会话</Button>
    </Dialog>}
    {historyOpen && <Dialog title="会话历史" close={() => setHistoryOpen(false)}>
      <Field label="搜索会话" value={search} onChange={setSearch} placeholder="标题或 Provider" />
      <ChoiceList options={[{ id: "open", label: "会话" }, { id: "archived", label: "已归档" }]}
        selected={showArchived ? "archived" : "open"} onChange={(value) => setShowArchived(value === "archived")} />
      {usable.some((item) => item.nativeHistory) && <Button disabled={machine.status !== "online"}
        onPress={() => { setHistoryOpen(false); setCliHistory({}); }}>导入 CLI 会话</Button>}
      <ScrollView style={{ maxHeight: 330 }} keyboardShouldPersistTaps="handled">
        {history.map((task) => <View key={task.id} style={[styles.historyRow, { flexDirection: "row", alignItems: "center" }]}>
          <Pressable accessibilityRole="button" style={{ flex: 1 }}
            onPress={() => { setTabs((current) => newTab(current, task.id)); setHistoryOpen(false); }}>
            <Text style={styles.label}>{task.title}</Text>
            <Text style={styles.hint}>{task.providerId} · {new Date(task.updatedAt).toLocaleString()}</Text>
          </Pressable>
          {task.kind === "chat" && <Button disabled={task.active || machine.status !== "online"} onPress={() => void archive(task)}>
            {task.archived ? "恢复" : "归档"}
          </Button>}
        </View>)}
        {!history.length && <Text style={styles.hint}>暂无符合条件的会话</Text>}
      </ScrollView>
      <ErrorText error={error} />
    </Dialog>}
    {cliHistory && <CliHistoryDialog machine={machine} project={project} task={cliHistory.task} client={client}
      close={() => setCliHistory(undefined)} open={(id) => {
        setTabs((current) => newTab(current, id));
        setCliHistory(undefined);
      }} />}
  </View>;
}

function CliHistoryDialog({ machine, project, task, client, close, open }: {
  machine: Machine; project: Project; task?: Task;
  client(): ReturnType<Fleet["clientFor"]>; close(): void; open(id: string): void;
}) {
  const providers = machine.snapshot?.providers.filter((item) => item.enabled && item.nativeHistory) ?? [];
  const [provider, setProvider] = useState(task?.providerId ?? providers.find((item) => item.default)?.id ?? providers[0]?.id ?? "");
  const [rows, setRows] = useState<NativeConversation[]>([]);
  const [search, setSearch] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [working, setWorking] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string>();
  const access = useRef(client);
  access.current = client;
  const projectId = project.id;
  const taskId = task?.id;
  const online = machine.status === "online";
  useEffect(() => {
    if (!provider || !online) return;
    let live = true;
    setRows([]);
    setWorking(true);
    setError(undefined);
    void access.current().call("chat.history", { projectId, providerId: provider, taskId }).then((items) => {
      if (live) setRows(items);
    }).catch((err: unknown) => {
      if (live) setError(err instanceof Error ? err.message : String(err));
    }).finally(() => { if (live) setWorking(false); });
    return () => { live = false; };
  }, [online, projectId, taskId, provider, refresh]);

  async function adopt(work: () => Promise<Task>) {
    setImporting(true);
    setError(undefined);
    try { open((await work()).id); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setImporting(false); }
  }

  const canCopy = (machine.protocolVersion ?? 1) >= 2 && provider === "codex";
  const filtered = rows.filter(({ id, title }) => (title + " " + id).toLowerCase().includes(search.trim().toLowerCase()));
  return <Dialog title={task ? "继续 CLI 会话" : "导入 CLI 会话"} close={importing ? () => {} : close}>
    <Text style={styles.hint}>{task?.cwd ?? project.path}</Text>
    {!task && <ChoiceList options={providers.map(({ id, name }) => ({ id, label: name }))}
      selected={provider} onChange={(id) => { if (!importing) setProvider(id); }} />}
    <Field label="搜索 CLI 会话" value={search} onChange={setSearch} placeholder="标题或会话 ID" />
    <ScrollView style={{ maxHeight: 360 }} keyboardShouldPersistTaps="handled">
      {working && <Pending />}
      {!working && !filtered.length && !error && <Text style={styles.hint}>此工作区暂无可接续的 CLI 会话。</Text>}
      {filtered.map((row) => <View key={row.id} style={styles.historyRow}>
        <Pressable accessibilityRole="button" disabled={importing || !online}
          onPress={() => void adopt(() => client().call("chat.adopt", {
            projectId, providerId: provider, taskId, sessionId: row.id, ...(canCopy && { copy: true }),
          }))}>
          <Text style={styles.label}>{row.title}</Text>
          <Text style={styles.hint}>{row.updatedAt ? new Date(row.updatedAt).toLocaleString() : row.id}</Text>
        </Pressable>
        {canCopy && <Button kind="ghost" disabled={importing || !online} onPress={() => void adopt(() => client().call("chat.adopt", {
          projectId, providerId: provider, taskId, sessionId: row.id, copy: true, surface: "terminal",
        }))}>在新终端继续</Button>}
      </View>)}
    </ScrollView>
    {importing && <Pending />}
    <ErrorText error={error} />
    <View style={styles.actions}>
      <Button disabled={importing || working || !provider || !online} onPress={() => setRefresh((value) => value + 1)}>刷新 CLI 会话</Button>
      {taskId && <Button disabled={importing || !online}
        onPress={() => void adopt(() => client().call("chat.terminal.newChat", { taskId }))}>开始新的 Chat</Button>}
    </View>
  </Dialog>;
}

const styles = StyleSheet.create({
  workspace: { flex: 1, minHeight: 0, backgroundColor: palette.paper },
  projectHeader: { flexDirection: "row", alignItems: "center", gap: 8, padding: 13, borderBottomWidth: 1, borderColor: palette.edge },
  projectTitle: { color: palette.ink, fontSize: 22, fontWeight: "700" },
  empty: { flex: 1, padding: 20, alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: palette.canvas },
  emptyTitle: { fontSize: 19, fontWeight: "700", color: palette.ink },
  tabs: { backgroundColor: palette.canvas, borderBottomWidth: 1, borderColor: palette.edge },
  tab: { flexDirection: "row", borderRadius: 8, alignItems: "center", borderWidth: 1, borderColor: "transparent" },
  tabSelected: { backgroundColor: palette.paper, borderColor: palette.edge },
  tabHit: { paddingLeft: 9, paddingVertical: 8, maxWidth: 182 },
  tabClose: { padding: 8 },
  splitPane: { flex: 1, minWidth: 0, minHeight: 0, borderWidth: 1, borderColor: palette.edge },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 },
  historyRow: { borderTopWidth: 1, borderColor: palette.edge, paddingVertical: 10, gap: 3 },
  hint: { color: palette.secondary, fontSize: 12 },
  label: { fontSize: 13, fontWeight: "600", color: palette.ink },
});
