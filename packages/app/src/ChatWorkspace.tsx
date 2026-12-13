import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Clipboard from "expo-clipboard";
import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import { Buffer } from "buffer";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator, Image, KeyboardAvoidingView, Linking, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View,
  type NativeScrollEvent, type NativeSyntheticEvent,
} from "react-native";
import type { ChatAttachment, Message, NativeConversation, Project, Task } from "@agentboard2/protocol";
import { desktopBridge } from "./connectionStorage";
import { ChoiceList } from "./forms";
import { TaskCardButton } from "./TaskCardButton";
import { Button, Dialog, ErrorText, Field, palette, Pending, stageStyle } from "./ui";
import type { Machine, useFleet } from "./useFleet";

type Fleet = ReturnType<typeof useFleet>;
type Draft = { text: string; attachments: ChatAttachment[] };
type Tabs = { ids: string[]; selected?: string };
const emptyDraft: Draft = { text: "", attachments: [] };

function getDraftFile(key: string) {
  const directory = new Directory(Paths.document, "agentboard2-drafts");
  directory.create({ intermediates: true, idempotent: true });
  return new File(directory, encodeURIComponent(key) + ".json");
}

async function readDraft(key: string): Promise<string | null> {
  if (Platform.OS === "web") return AsyncStorage.getItem(key);
  const file = getDraftFile(key);
  return file.exists ? file.text() : null;
}

async function writeDraft(key: string, draft: Draft): Promise<void> {
  const value = draft.text || draft.attachments.length ? JSON.stringify(draft) : undefined;
  if (Platform.OS === "web") {
    if (value) await AsyncStorage.setItem(key, value);
    else await AsyncStorage.removeItem(key);
  } else {
    const file = getDraftFile(key);
    if (value) file.write(value);
    else if (file.exists) file.delete();
  }
}

function newTab(tabs: Tabs, id: string): Tabs {
  return { ids: tabs.ids.includes(id) ? tabs.ids : [...tabs.ids, id], selected: id };
}

export function ChatWorkspace({ machine, project, fleet, focus, compact, editTask }: {
  machine: Machine;
  project: Project;
  fleet: Fleet;
  focus?: string;
  compact: boolean;
  editTask(task: Task): void;
}) {
  const key = `agentboard2:tabs:${machine.key}:${project.id}`;
  const [tabs, setTabs] = useState<Tabs>({ ids: [] });
  const [ready, setReady] = useState(false);
  const [creating, setCreating] = useState(false);
  const [showTodo, setShowTodo] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [cliHistory, setCliHistory] = useState<{ task?: Task }>();
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [provider, setProvider] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const todo = machine.snapshot?.tasks.filter((task) => task.projectId === project.id && task.stage === "todo") ?? [];
  const chats = [
    ...(machine.snapshot?.chats ?? machine.snapshot?.tasks ?? []).filter((task) => task.projectId === project.id && task.stage !== "todo"),
    ...todo,
  ];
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

  const history = chats.filter((task) => task.stage !== "todo" && Boolean(task.archived) === showArchived &&
    `${task.title} ${task.providerId ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return <View style={styles.workspace}>
    <View style={styles.projectHeader}>
      <View style={{ flex: 1, minWidth: 70 }}>
        <Text accessibilityRole="header" numberOfLines={1} style={styles.projectTitle}>{project.name}</Text>
        {!compact && <Text numberOfLines={1} style={styles.hint}>{project.path}</Text>}
      </View>
      {!!todo.length && <Button onPress={() => setShowTodo(true)}>待办 {todo.length}</Button>}
      <Button onPress={() => setHistoryOpen(true)}>会话历史</Button>
      <Button kind="primary" onPress={() => setCreating(true)}>＋ 对话</Button>
    </View>
    <View style={styles.tabs}>
      <ScrollView horizontal keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 5, padding: 6 }}>
        {tabs.ids.map((id) => {
          const chat = chats.find((item) => item.id === id);
          if (!chat) return null;
          const title = chat.title || chat.description;
          const tabButton = {
            accessibilityLabel: title,
            onPress: () => setTabs((current) => newTab(current, id)),
            style: styles.tabHit,
            children: <Text numberOfLines={1} style={styles.label}>{chat.active && "● "}{title}</Text>,
          };
          return <View key={id} style={[styles.tab, tabs.selected === id && styles.tabSelected]}>
            {chat.kind === "chat" ? <Pressable {...tabButton} accessibilityRole="button" />
              : <TaskCardButton {...tabButton} edit={() => editTask(chat)} />}
            <Pressable accessibilityRole="button" accessibilityLabel={`关闭页签 ${title}`}
              onPress={() => closeTab(id)} hitSlop={6} style={styles.tabClose}><Text style={styles.hint}>×</Text></Pressable>
          </View>;
        })}
      </ScrollView>
    </View>
    {showTodo && <Dialog title="项目待办" close={() => setShowTodo(false)}>
      <ScrollView style={{ maxHeight: 330 }}>
        {todo.map((task) => <TaskCardButton key={task.id} style={styles.historyRow}
          onPress={() => { setShowTodo(false); setTabs((current) => newTab(current, task.id)); }}
          edit={() => { setShowTodo(false); editTask(task); }}>
          <Text numberOfLines={2} style={styles.label}>{task.title || task.description}</Text>
        </TaskCardButton>)}
      </ScrollView>
    </Dialog>}
    <ErrorText error={error} />
    {selected
      ? <ChatView key={selected.id} machine={machine} fleet={fleet} task={selected} compact={compact}
        editTask={() => editTask(selected)} chooseCliHistory={(task) => setCliHistory({ task })} />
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

  const filtered = rows.filter(({ id, title }) => (title + " " + id).toLowerCase().includes(search.trim().toLowerCase()));
  return <Dialog title={task ? "继续 CLI 会话" : "导入 CLI 会话"} close={importing ? () => {} : close}>
    <Text style={styles.hint}>{task?.cwd ?? project.path}</Text>
    {!task && <ChoiceList options={providers.map(({ id, name }) => ({ id, label: name }))}
      selected={provider} onChange={(id) => { if (!importing) setProvider(id); }} />}
    <Field label="搜索 CLI 会话" value={search} onChange={setSearch} placeholder="标题或会话 ID" />
    <ScrollView style={{ maxHeight: 360 }} keyboardShouldPersistTaps="handled">
      {working && <Pending />}
      {!working && !filtered.length && !error && <Text style={styles.hint}>此工作区暂无可接续的 CLI 会话。</Text>}
      {filtered.map((row) => <Pressable key={row.id} accessibilityRole="button" disabled={importing || !online}
        onPress={() => void adopt(() => client().call("chat.adopt", { projectId, providerId: provider, taskId, sessionId: row.id }))}
        style={styles.historyRow}>
        <Text style={styles.label}>{row.title}</Text>
        <Text style={styles.hint}>{row.updatedAt ? new Date(row.updatedAt).toLocaleString() : row.id}</Text>
      </Pressable>)}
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

async function chooseAttachments(): Promise<ChatAttachment[]> {
  const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
  if (result.canceled) return [];
  return Promise.all(result.assets.slice(0, 3).map(async (asset): Promise<ChatAttachment> => {
    const input = Platform.OS === "web" ? asset.file : new File(asset.uri);
    if (!input) throw new Error("无法读取附件");
    const name = asset.name.slice(0, 180);
    const type = asset.mimeType ?? ("type" in input ? input.type : undefined);
    if (type === "image/png" || type === "image/jpeg" || type === "image/webp" || type === "image/gif") {
      if ((asset.size ?? input.size ?? 0) > 2_000_000) throw new Error("图片附件需小于 2 MB");
      const bytes = await input.arrayBuffer();
      if (bytes.byteLength > 2_000_000) throw new Error("图片附件需小于 2 MB");
      return { kind: "image", name, mimeType: type, data: Buffer.from(bytes).toString("base64") };
    }
    if ((asset.size ?? input.size ?? 0) > 100_000) throw new Error("文本附件需小于 100 KB");
    const text = await input.text();
    if (text.length > 100_000 || text.includes("\0")) throw new Error("请选择文本文件或支持的图片");
    return { kind: "text", name, text };
  }));
}

export function ChatView({ task: currentTask, machine, fleet, compact, chooseCliHistory, editTask }: {
  task: Task; machine: Machine; fleet: Fleet; compact: boolean; chooseCliHistory?(task: Task): void; editTask(): void;
}) {
  const conversation = fleet.conversations[`${machine.key}/${currentTask.id}`];
  const task = currentTask;
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [rename, setRename] = useState<string>();
  const [refs, setRefs] = useState<string[]>([]);
  const [answer, setAnswer] = useState("");
  const [terminalInput, setTerminalInput] = useState("");
  const commandCatalogRequested = useRef(false);
  const calls = useRef(fleet);
  calls.current = fleet;
  const key = `agentboard2:draft:${machine.key}:${task.id}`;
  const online = machine.status === "online";
  const client = () => calls.current.clientFor(machine.key);
  const permission = task.permission;
  const refQuery = /(?:^|\s)@([^\s]*)$/u.exec(draft.text)?.[1];
  const commandPrefix = /^\/([^\s]*)$/u.exec(draft.text)?.[1];
  const commands = commandPrefix === undefined ? [] :
    (task.controls?.commands ?? []).filter(({ name }) => name.startsWith(commandPrefix)).slice(0, 7);

  useEffect(() => {
    let live = true;
    void readDraft(key).then((value) => {
      if (live && value) {
        const saved: Draft = JSON.parse(value);
        if (typeof saved.text === "string" && Array.isArray(saved.attachments)) setDraft(saved);
      }
    }).catch(() => {}).finally(() => { if (live) setDraftLoaded(true); });
    return () => { live = false; };
  }, [key]);
  useEffect(() => {
    if (!draftLoaded) return;
    void writeDraft(key, draft).catch(() => setError("无法在设备上保存草稿"));
  }, [draft, draftLoaded, key]);
  useEffect(() => {
    if (online) void calls.current.openTask(machine.key, task.id).catch((err: unknown) => setError(String(err)));
  }, [machine.key, task.id, online]);
  useEffect(() => {
    if (!online || commandPrefix === undefined || task.active || task.nativeConversationPending || commandCatalogRequested.current) return;
    commandCatalogRequested.current = true;
    void calls.current.clientFor(machine.key).call("chat.controls", { taskId: task.id }).catch(() => {
      commandCatalogRequested.current = false;
    });
  }, [machine.key, task.id, online, task.active, task.nativeConversationPending, commandPrefix]);
  useEffect(() => {
    if (!online || refQuery === undefined) { setRefs([]); return; }
    let current = true;
    const timer = setTimeout(() => {
      void calls.current.clientFor(machine.key).call("project.files", { projectId: task.projectId, taskId: task.id, query: refQuery })
        .then((paths) => { if (current) setRefs(paths.slice(0, 7)); }).catch(() => {});
    }, 150);
    return () => { current = false; clearTimeout(timer); };
  }, [machine.key, online, refQuery, task.id, task.projectId]);

  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try { await work(); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }

  function send() {
    if (!online || busy || task.active || (!draft.text.trim() && !draft.attachments.length)) return;
    void act(async () => {
      await client().call("task.message", {
        taskId: task.id, text: draft.text.trim() || "请查看附件", attachments: draft.attachments,
      });
      setDraft(emptyDraft);
    });
  }

  function addReference(path: string) {
    setDraft((value) => ({
      text: value.text.replace(/(^|\s)@[^\s]*$/u, "$1"),
      attachments: [...value.attachments, { kind: "reference" as const, name: path, path }].slice(0, 3),
    }));
  }

  const terminal = task.terminal?.active;
  const blankTerminal = task.providerId === "blank-terminal";
  const showTerminal = terminal || blankTerminal || task.nativeConversationPending;
  const provider = machine.snapshot?.providers.find(({ id }) => id === task.providerId);
  const canReply = !blankTerminal && !task.nativeConversationPending && (task.stage === "running" || task.stage === "review");
  const keyboardBehavior = Platform.OS === "android" ? "height" : Platform.OS === "ios" ? "padding" : undefined;
  return <KeyboardAvoidingView behavior={keyboardBehavior} style={{ flex: 1, minHeight: 0 }}>
    <View style={styles.chatHeader}>
      <View style={{ flex: 1, minWidth: 60 }}>
        <Text style={styles.label} numberOfLines={1}>
          {task.stage === "todo" || !chooseCliHistory ? task.title || task.description
            : blankTerminal ? "空白终端" : provider?.name ?? task.providerId ?? "Agent"}
        </Text>
        <Text style={styles.hint}>{task.kind === "chat" ? "项目会话" : stageStyle[task.stage].title}
          {task.controls?.context ? ` · ${task.controls.context.used}/${task.controls.context.total}` : ""}</Text>
      </View>
      {task.stage === "todo"
        ? <Button onPress={editTask}>配置执行</Button>
        : task.kind === "chat" && <Button label="重命名会话" onPress={() => setRename(task.title)}>重命名</Button>}
      {chooseCliHistory && task.stage !== "todo" && <Button disabled={busy || !online || task.active} onPress={() => void act(async () => {
        if (terminal) {
          const updated = await client().call("chat.terminal.close", { taskId: task.id });
          if (updated.nativeConversationPending) chooseCliHistory(updated);
        } else if (task.nativeConversationPending) chooseCliHistory(task);
        else await client().call("chat.terminal.open", { taskId: task.id });
      })}>{terminal && blankTerminal ? "关闭终端" : terminal || task.nativeConversationPending ? "继续聊天" : "终端"}</Button>}
    </View>
    <ChatTranscript key={showTerminal ? "terminal" : "messages"} messages={showTerminal ? undefined : conversation?.messages}
      pending={task.active && !permission}>
      {task.stage === "todo" && <Text selectable style={styles.markdown}>{task.description}</Text>}
      {showTerminal && <Text selectable style={styles.code}>{task.terminal?.transcript}</Text>}
    </ChatTranscript>
    <View style={styles.composer}>
      {!online && <Text style={styles.hint}>机器离线，显示最近同步的对话。</Text>}
      <ErrorText error={error ?? task.error} />
      {terminal && <>
        <Field label="终端输入" value={terminalInput} onChange={setTerminalInput} />
        <View style={styles.actions}>
          <Button disabled={!online} onPress={() => void act(async () => {
            await client().call("chat.terminal.input", { taskId: task.id, text: terminalInput + "\r" });
            setTerminalInput("");
          })}>送入终端</Button>
          <Button disabled={!online} onPress={() => void act(() => client().call("chat.terminal.input", { taskId: task.id, text: "\x03" }))}>Ctrl+C</Button>
        </View>
      </>}
      {permission && !terminal && <View style={styles.permission}>
        <Text style={styles.label}>{permission.title}</Text>
        {permission.allowText && <Field label="回复 Agent 提问" value={answer} onChange={setAnswer} />}
        <View style={styles.actions}>
          {permission.options.map((option) => <Button key={option.id} disabled={!online || busy} onPress={() =>
            void act(() => client().call("task.permission", { taskId: task.id, permissionId: permission.id, optionId: option.id }))}>{option.label}</Button>)}
          {permission.allowText && <Button kind="primary" disabled={!online || !answer.trim()} onPress={() => void act(async () => {
            await client().call("task.permission", { taskId: task.id, permissionId: permission.id, optionId: "answer", answer });
            setAnswer("");
          })}>提交回答</Button>}
        </View>
      </View>}
      {!terminal && canReply && <>
        {refs.length > 0 && <ScrollView style={{ maxHeight: 145 }} keyboardShouldPersistTaps="handled">
          {refs.map((path) => <Pressable key={path} style={styles.suggestion} onPress={() => addReference(path)}>
            <Text style={styles.label}>@{path}</Text>
          </Pressable>)}
        </ScrollView>}
        {commands.map((command) => <Pressable key={command.name} style={styles.suggestion}
          onPress={() => setDraft((value) => ({ ...value, text: `/${command.name} ` }))}>
          <Text style={styles.label}>/{command.name} {command.description ?? ""}</Text>
        </Pressable>)}
        {draft.attachments.length > 0 && <View style={styles.actions}>
          {draft.attachments.map((attachment, index) => <Button key={`${attachment.name}/${index}`}
            onPress={() => setDraft((value) => ({ ...value, attachments: value.attachments.filter((_, position) => position !== index) }))}>
            {attachment.name.length > 22 ? attachment.name.slice(0, 20) + "…" : attachment.name} ×
          </Button>)}
        </View>}
        {!task.active && <Field label={task.stage === "review" ? "审核反馈" : "继续对话"} value={draft.text}
          onChange={(text) => setDraft((value) => ({ ...value, text }))} multiline placeholder="@ 文件 · / 命令" />}
        <View style={styles.actions}>
          {task.active
            ? <Button disabled={!online || busy} onPress={() => void act(() => client().call("task.cancel", { taskId: task.id }))}>停止</Button>
            : <>
              <Button disabled={!online || !draftLoaded || draft.attachments.length >= 3}
                onPress={() => void act(async () => {
                  const items = await chooseAttachments();
                  setDraft((value) => ({ ...value, attachments: [...value.attachments, ...items].slice(0, 3) }));
                })}>附件</Button>
              <Button disabled={!online || busy} onPress={() => void act(async () => {
                await client().call("chat.controls", { taskId: task.id });
                setOptionsOpen(true);
              })}>{compact ? "选项" : "模型与选项"}</Button>
              <Button kind="primary" disabled={!online || !draftLoaded || busy || (!draft.text.trim() && !draft.attachments.length)} onPress={send}>
                {task.stage === "review" ? "退回继续执行" : "发送消息"}
              </Button>
              {task.stage === "review" && <Button disabled={!online || busy} onPress={() => void act(() => client().call("task.finish", { taskId: task.id }))}>验收完成</Button>}
            </>}
        </View>
      </>}
    </View>
    {optionsOpen && <Dialog title="Agent 会话选项" close={() => setOptionsOpen(false)}>
      <ScrollView style={{ maxHeight: 410 }}>
        {(task.controls?.options ?? []).map((option) => <View key={option.id} style={{ paddingBottom: 11, gap: 5 }}>
          <Text style={styles.label}>{option.label}</Text>
          <ChoiceList options={option.choices} selected={option.current ?? ""} onChange={(value) => void act(() =>
            client().call("chat.option", { taskId: task.id, option: option.id, value }))} />
        </View>)}
        {!task.controls?.options.length && <Text style={styles.hint}>此 Agent 暂未提供在线选项。</Text>}
        {(task.controls?.commands ?? []).slice(0, 14).map((command) => <Pressable key={command.name}
          onPress={() => { setDraft((old) => ({ ...old, text: `/${command.name} ` })); setOptionsOpen(false); }} style={styles.suggestion}>
          <Text style={styles.label}>/{command.name} {command.description ?? ""}</Text>
        </Pressable>)}
      </ScrollView>
      <ErrorText error={error} />
    </Dialog>}
    {rename !== undefined && <Dialog title="重命名会话" close={() => setRename(undefined)}>
      <Field label="会话名称" value={rename} onChange={setRename} />
      <Button kind="primary" disabled={!rename.trim() || !online || busy} onPress={() => void act(async () => {
        await client().call("chat.rename", { taskId: task.id, title: rename });
        setRename(undefined);
      })}>保存</Button>
    </Dialog>}
  </KeyboardAvoidingView>;
}

const historyPageSize = 30;

function ChatTranscript({ messages, pending, children }: { messages?: Message[]; pending: boolean; children: ReactNode }) {
  const [firstShown, setFirstShown] = useState<number>();
  const [loading, setLoading] = useState<"inline" | "pull">();
  const transcript = useRef<ScrollView>(null);
  const loadTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scroll = useRef({ offset: 0, height: 0, followLatest: true });
  const prepend = useRef<{ offset: number; height: number } | undefined>(undefined);
  const messageCount = messages?.length ?? 0;
  const start = Math.min(firstShown ?? Math.max(0, messageCount - historyPageSize), messageCount);
  const canLoad = start > 0;

  useEffect(() => {
    if (messageCount) setFirstShown((current) => current ?? Math.max(0, messageCount - historyPageSize));
  }, [messageCount]);
  useEffect(() => () => clearTimeout(loadTimer.current), []);

  function loadOlder(source: "inline" | "pull") {
    if (!canLoad || loadTimer.current !== undefined || prepend.current) return;
    setLoading(source);
    // History is already synced, so allow time for the progress indicator to be visible.
    loadTimer.current = setTimeout(() => {
      loadTimer.current = undefined;
      const { offset, height } = scroll.current;
      prepend.current = { offset: Math.max(0, offset), height };
      setFirstShown(Math.max(0, start - historyPageSize));
      setLoading(undefined);
    }, 320);
  }

  function onScroll({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) {
    const offset = nativeEvent.contentOffset.y;
    const reachedTop = scroll.current.offset > 24 && offset <= 24;
    scroll.current.offset = offset;
    scroll.current.followLatest = nativeEvent.contentSize.height - nativeEvent.layoutMeasurement.height - offset <= 40;
    if (Platform.OS === "web" && reachedTop) loadOlder("inline");
  }

  function onContentSizeChange(_width: number, height: number) {
    scroll.current.height = height;
    const previous = prepend.current;
    if (previous) {
      prepend.current = undefined;
      const offset = Math.max(0, previous.offset + height - previous.height);
      scroll.current.offset = offset;
      transcript.current?.scrollTo({ y: offset, animated: false });
    } else if (scroll.current.followLatest) {
      transcript.current?.scrollToEnd({ animated: false });
    }
  }

  return <ScrollView ref={transcript} style={{ flex: 1 }} contentContainerStyle={styles.transcript}
    onScroll={onScroll} scrollEventThrottle={16} onContentSizeChange={onContentSizeChange}
    refreshControl={Platform.OS === "android" || (Platform.OS === "ios" && canLoad) ? <RefreshControl
      enabled={canLoad} refreshing={loading === "pull"} onRefresh={() => loadOlder("pull")}
      colors={[palette.accent]} tintColor={palette.accent} /> : undefined}>
    {canLoad && <Pressable accessibilityRole="button" accessibilityState={{ busy: !!loading }}
      disabled={!!loading} onPress={() => loadOlder("inline")} style={styles.olderMessages}>
      {loading === "inline" && <ActivityIndicator size="small" color={palette.accent} />}
      <Text style={styles.hint}>{loading ? "正在加载更早的消息" : "加载更早的消息"}</Text>
    </Pressable>}
    {children}
    {messages?.slice(start).map((entry) => <ChatMessage key={entry.id} entry={entry} />)}
    {pending && <Pending />}
  </ScrollView>;
}

function ChatMessage({ entry }: { entry: Message }) {
  const [expanded, setExpanded] = useState(false);
  if (entry.timeline) return <View style={styles.event}>
    <Pressable accessibilityRole="button" onPress={() => setExpanded((open) => !open)}>
      <Text style={styles.label}>{expanded ? "▾" : "▸"} {entry.timeline.title} {entry.timeline.status ?? ""}</Text>
    </Pressable>
    {expanded && !!entry.timeline.text && <Text selectable style={styles.code}>{entry.timeline.text}</Text>}
  </View>;
  return <View style={[styles.bubble, entry.role === "user" && styles.userBubble]}>
    <View style={styles.actions}>
      <Text style={[styles.hint, { flex: 1 }]}>{entry.role === "user" ? "你" : entry.role === "assistant" ? "Agent" : "系统"}</Text>
      {!!entry.text && !entry.pending && <Pressable accessibilityRole="button" accessibilityLabel="复制消息"
        onPress={() => void Clipboard.setStringAsync(entry.text)}><Text style={styles.hint}>复制</Text></Pressable>}
    </View>
    <ChatMarkdown text={entry.text} />
    {entry.attachments?.map((attachment, index) => attachment.kind === "image"
      ? <Image key={index} accessibilityLabel={attachment.name} source={{ uri: `data:${attachment.mimeType};base64,${attachment.data}` }}
        style={{ width: "100%", height: 135 }} resizeMode="contain" />
      : <Text key={index} selectable style={styles.hint}>📎 {attachment.name}</Text>)}
  </View>;
}

function ChatMarkdown({ text }: { text: string }) {
  return <View style={{ gap: 7 }}>
    {text.split(/(```[^\n]*\n[\s\S]*?(?:```|$))/gu).filter(Boolean).map((block, index) => {
      if (block.startsWith("```")) {
        const code = block.replace(/^```[^\n]*\n/u, "").replace(/```$/u, "");
        return <View key={index} style={{ gap: 4 }}>
          <Pressable accessibilityRole="button" onPress={() => void Clipboard.setStringAsync(code)}><Text style={styles.hint}>复制代码</Text></Pressable>
          <Text selectable style={styles.code}>{code}</Text>
        </View>;
      }
      return <Text selectable key={index} style={styles.markdown}>
        {block.split(/(\*\*[^*]+\*\*|`[^`\n]+`|\[[^\]]+\]\(https:\/\/[^)]+\))/gu).map((part, inner) => {
          const link = /^\[([^\]]+)\]\((https:\/\/[^)]+)\)$/u.exec(part);
          if (link) return <Text key={inner} style={{ color: palette.accent }} onPress={() =>
            void (desktopBridge ? desktopBridge.openExternal(link[2]) : Linking.openURL(link[2]))}>{link[1]}</Text>;
          if (part.startsWith("**")) return <Text key={inner} style={{ fontWeight: "700" }}>{part.slice(2, -2)}</Text>;
          if (part.startsWith("`")) return <Text key={inner} style={styles.code}>{part.slice(1, -1)}</Text>;
          return part.replace(/^#{1,6}\s+/gmu, "");
        })}
      </Text>;
    })}
  </View>;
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
  chatHeader: { flexDirection: "row", alignItems: "center", gap: 6, padding: 9, paddingHorizontal: 13, borderBottomWidth: 1, borderColor: palette.edge },
  transcript: { padding: 14, gap: 11, backgroundColor: palette.paper },
  olderMessages: { minHeight: 36, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  composer: { borderTopWidth: 1, borderColor: palette.edge, padding: 11, gap: 8, backgroundColor: palette.paper },
  historyRow: { borderTopWidth: 1, borderColor: palette.edge, paddingVertical: 10, gap: 3 },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 7 },
  bubble: { borderRadius: 10, backgroundColor: palette.canvas, padding: 10, gap: 7, maxWidth: "100%" },
  userBubble: { backgroundColor: palette.accentSoft, alignSelf: "flex-end" },
  hint: { color: palette.secondary, fontSize: 12 },
  label: { fontSize: 13, fontWeight: "600", color: palette.ink },
  markdown: { color: palette.ink, lineHeight: 21, fontSize: 14 },
  code: { fontFamily: Platform.OS === "android" ? "monospace" : "Consolas", color: palette.ink, backgroundColor: palette.canvas, fontSize: 12 },
  event: { borderWidth: 1, borderColor: palette.edge, padding: 8, borderRadius: 7 },
  permission: { padding: 7, borderRadius: 7, borderWidth: 1, borderColor: palette.edge, gap: 6 },
  suggestion: { padding: 7, borderBottomWidth: 1, borderColor: palette.edge },
});
