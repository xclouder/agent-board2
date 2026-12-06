import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Clipboard from "expo-clipboard";
import { getRandomValues } from "expo-crypto";
import { Buffer } from "buffer";
import { useEffect, useRef, useState } from "react";
import { FlatList, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { AgentQuestion, ChatAttachment, ConversationPage, Message, ProviderApproval, QueuedMessage, Results, Task } from "@agentboard2/protocol";
import { AttachmentPreview, ChatMessage } from "./ChatTranscript";
import { chooseAttachments, emptyDraft, readDraft, writeDraft, type Draft, type StoredDraft } from "./chatDrafts";
import { ComposerIcon, ComposerIconButton, ContextUsageButton, iconTarget } from "./ComposerIcons";
import { ComposerPopover } from "./ComposerPopover";
import { ModelPicker } from "./ModelPicker";
import { PromptField, type PromptFieldHandle } from "./PromptField";
import { Button, Dialog, ErrorText, Field, palette, Pending, stageStyle } from "./ui";
import type { Machine, useFleet } from "./useFleet";

function requestId() {
  return Array.from(getRandomValues(new Uint8Array(16)), (part) => part.toString(16).padStart(2, "0")).join("");
}

async function browserAttachments(files: File[]): Promise<ChatAttachment[]> {
  return Promise.all(files.slice(0, 3).map(async (file): Promise<ChatAttachment> => {
    const mimeType = file.type as Extract<ChatAttachment, { kind: "image" }>["mimeType"];
    if (["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mimeType)) {
      if (file.size > 2_000_000) throw new Error("图片大小不能超过 2 MB");
      return { kind: "image", name: file.name, mimeType, data: Buffer.from(await file.arrayBuffer()).toString("base64") };
    }
    if (file.size > 100_000) throw new Error("文本附件不能超过 100 KB");
    const text = await file.text();
    if (text.includes("\u0000")) throw new Error("此文件不是文本附件");
    return { kind: "text", name: file.name, text };
  }));
}

type Fleet = ReturnType<typeof useFleet>;
type Split = "right" | "down";

export function ChatPane({ task: latest, machine, fleet, compact, chooseCliHistory, open, split, otherChats }: {
  task: Task; machine: Machine; fleet: Fleet; compact: boolean;
  chooseCliHistory(task: Task): void; open(id: string): void; split?(direction: Split, id: string): void; otherChats: Task[];
}) {
  const key = `${machine.key}/${latest.id}`;
  const draftKey = `agentboard2:draft:${machine.key}:${latest.id}`;
  const conversation = fleet.conversations[key];
  const task = conversation?.task ?? latest;
  const online = machine.status === "online";
  const modern = (machine.protocolVersion ?? 1) >= 2;
  const terminal = task.terminal?.active;
  const blank = task.providerId === "blank-terminal";
  const terminalChat = modern && ["codex", "claude", "codebuddy"].includes(task.providerId ?? "");
  const canReply = !blank && !task.nativeConversationPending && (task.stage === "running" || task.stage === "review");
  const controls = task.controls;
  const provider = machine.snapshot?.providers.find(({ id }) => id === task.providerId);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [loaded, setLoaded] = useState(false);
  const [edit, setEdit] = useState<QueuedMessage>();
  const [preview, setPreview] = useState<ChatAttachment>();
  const [terminalInput, setTerminalInput] = useState("");
  const [terminalShown, setTerminalShown] = useState(true);
  const [terminalHistory, setTerminalHistory] = useState<Results["chat.terminal.history"]>();
  const [terminalSession, setTerminalSession] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [caret, setCaret] = useState(0);
  const [refs, setRefs] = useState<string[]>([]);
  const [dismissed, setDismissed] = useState("");
  const [suggestion, setSuggestion] = useState(0);
  const [recall, setRecall] = useState<number>();
  const [rename, setRename] = useState<string>();
  const [menu, setMenu] = useState(false);
  const [splitDirection, setSplitDirection] = useState<Split>();
  const [goalEdit, setGoalEdit] = useState<string>();
  const [usage, setUsage] = useState(false);
  const [handoff, setHandoff] = useState(false);
  const [workers, setWorkers] = useState(false);
  const [rewind, setRewind] = useState<Message>();
  const [find, setFind] = useState(false);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Results["chat.find"]>();
  const [anchor, setAnchor] = useState<ConversationPage>();
  const [highlight, setHighlight] = useState<string>();
  const [atBottom, setAtBottom] = useState(true);
  const [outline, setOutline] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [textSize, setTextSize] = useState(14);
  const follow = useRef(true);
  const controlsRequested = useRef(false);
  const delivery = useRef<{ draft: Draft; id: string; intent: "queue" | "steer" }>(undefined);
  const transcript = useRef<FlatList<Message>>(null);
  const prompt = useRef<PromptFieldHandle>(null);
  const calls = useRef(fleet);
  calls.current = fleet;
  const client = () => calls.current.clientFor(machine.key);
  const historyWindow = anchor?.epoch === conversation?.epoch ? anchor : undefined;
  const windowData = historyWindow ?? conversation;
  const terminalChatShown = Boolean(terminal && terminalChat && !terminalShown);
  const messages = terminalChatShown ? terminalHistory?.messages ?? [] : windowData?.messages ?? [];
  const queued = conversation?.queued ?? [];
  const workItems = messages.filter((row) => row.timeline?.kind === "worker" || row.timeline?.kind === "plan").slice(-12);
  const approvalModes: Array<{ id: ProviderApproval; label: string }> = [
    { id: "manual", label: "手动审批" }, { id: "own", label: "Agent 自身设置" }, { id: "full-access", label: "完全访问" },
  ];
  if (provider?.automaticApproval) approvalModes.push({ id: "automatic", label: "自动审批" });
  if (provider?.acceptEditsApproval) approvalModes.push({ id: "accept-edits", label: "允许编辑" });
  const before = draft.text.slice(0, caret);
  const mention = /(?:^|\s)@([^\s]*)$/u.exec(before);
  const slash = /^\/([^\s]*)$/u.exec(before);
  const token = mention?.[0] ?? slash?.[0];
  const suggestions = token === dismissed ? [] : mention
    ? refs.map((path) => ({ label: `@${path}`, path }))
    : slash ? (controls?.commands ?? []).filter(({ name }) => name.toLowerCase().startsWith(slash[1].toLowerCase()))
      .slice(0, 14).map(({ name, description }) => ({ label: `/${name}`, name, description })) : [];
  const hasDraft = Boolean(draft.text.trim() || draft.attachments.length);
  const history = (conversation?.messages ?? []).filter(({ role, text }) => role === "user" && text);

  useEffect(() => {
    let live = true;
    void readDraft(draftKey).then((value) => {
      if (!live || !value) return;
      const saved: StoredDraft = JSON.parse(value);
      if (typeof saved.text === "string" && Array.isArray(saved.attachments)) {
        const restored = { text: saved.text, attachments: saved.attachments };
        if (saved.delivery && typeof saved.delivery.id === "string" &&
            (saved.delivery.intent === "queue" || saved.delivery.intent === "steer")) {
          delivery.current = { ...saved.delivery, draft: restored };
        }
        setDraft(restored);
        setCaret(restored.text.length);
      }
    }).catch(() => {}).finally(() => { if (live) setLoaded(true); });
    void AsyncStorage.getItem("agentboard2:chat-text-size").then((saved) => {
      const size = Number(saved);
      if (live && size >= 12 && size <= 20) setTextSize(size);
    }).catch(() => {});
    return () => { live = false; };
  }, [draftKey]);

  useEffect(() => {
    if (!loaded) return;
    const pending = delivery.current?.draft === draft ? { id: delivery.current.id, intent: delivery.current.intent } : undefined;
    void writeDraft(draftKey, { ...draft, delivery: pending }).catch(() => setError("无法在设备上保存草稿"));
  }, [draft, draftKey, loaded]);

  useEffect(() => {
    if (online) void calls.current.openTask(machine.key, task.id).catch((err: unknown) => setError(String(err)));
  }, [machine.key, task.id, online, modern]);

  useEffect(() => {
    controlsRequested.current = false;
  }, [machine.key, task.id, task.providerId, online]);

  useEffect(() => {
    if (!online || task.active || terminal || !canReply || controlsRequested.current) return;
    controlsRequested.current = true;
    void calls.current.clientFor(machine.key).call("chat.controls", { taskId: task.id }).catch(() => {
      controlsRequested.current = false;
    });
  }, [machine.key, task.id, task.providerId, online, task.active, terminal, canReply]);

  const mentionQuery = mention?.[1];
  useEffect(() => {
    if (!online || mentionQuery === undefined) { setRefs([]); return; }
    let live = true;
    const timer = setTimeout(() => {
      void calls.current.clientFor(machine.key).call("project.files", { projectId: task.projectId, taskId: task.id, query: mentionQuery })
        .then((paths) => { if (live) setRefs(paths.slice(0, 14)); }).catch(() => {});
    }, 120);
    return () => { live = false; clearTimeout(timer); };
  }, [machine.key, task.id, task.projectId, online, mentionQuery]);

  useEffect(() => { setSuggestion(0); setDismissed(""); }, [token]);

  useEffect(() => {
    if (!find || !online || !modern || !query.trim()) { setMatches(undefined); return; }
    let live = true;
    const timer = setTimeout(() => {
      void calls.current.clientFor(machine.key).call("chat.find", { taskId: task.id, query })
        .then((result) => { if (live) setMatches(result); }).catch((err: unknown) => { if (live) setError(String(err)); });
    }, 150);
    return () => { live = false; clearTimeout(timer); };
  }, [find, query, machine.key, task.id, modern, online]);

  useEffect(() => {
    if (Platform.OS !== "web" || (compact && otherChats.length === 0)) return;
    const handle = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setFind(true);
      }
      if (event.key === "Escape" && find && !event.defaultPrevented) setFind(false);
      if (event.ctrlKey && event.shiftKey && event.key === "F11" && terminal && terminalChat) {
        event.preventDefault();
        setTerminalShown((shown) => !shown);
      }
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [find, terminal, terminalChat, compact, otherChats.length]);

  useEffect(() => {
    if (!terminalChatShown || !online) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const history = await calls.current.clientFor(machine.key).call("chat.terminal.history", {
          taskId: task.id, sessionId: terminalSession,
        });
        if (live) setTerminalHistory(history);
      } catch (err) {
        if (live) setError(err instanceof Error ? err.message : String(err));
      } finally { if (live) timer = setTimeout(refresh, 4500); }
    };
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [machine.key, task.id, terminalChatShown, terminalSession, online]);

  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try { await work(); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }

  function send(intent: "queue" | "steer" = "queue") {
    if (!online || !canReply || busy || !loaded || task.permission || !hasDraft || task.active && !modern) return;
    void act(async () => {
      if (modern) {
        if (delivery.current?.draft !== draft) delivery.current = { draft, id: requestId(), intent };
        const pending = { id: delivery.current.id, intent: delivery.current.intent };
        await writeDraft(draftKey, { ...draft, delivery: pending });
        await client().call("chat.send", { taskId: task.id, messageId: pending.id, draft, intent: pending.intent });
      } else await client().call("task.message", { taskId: task.id, text: draft.text.trim() || "请查看附件", attachments: draft.attachments });
      setDraft((current) => current === draft ? emptyDraft : current);
      setRecall(undefined);
      delivery.current = undefined;
    });
  }

  function append(attachments: ChatAttachment[]) {
    setDraft((current) => ({ ...current, attachments: [...current.attachments, ...attachments].slice(0, 3) }));
  }

  function chooseSuggestion(index: number) {
    const item = suggestions[index];
    if (!item || !token) return;
    const start = caret - token.trimStart().length;
    if ("path" in item && draft.attachments.length >= 3) { setError("最多添加 3 个附件"); return; }
    const replacement = "path" in item ? "" : `/${item.name} `;
    setDraft((current) => ({
      text: current.text.slice(0, start) + replacement + current.text.slice(caret),
      attachments: "path" in item ? [...current.attachments, { kind: "reference", name: item.path, path: item.path }] : current.attachments,
    }));
    setDismissed(token);
    setCaret(start + replacement.length);
    prompt.current?.focus(start + replacement.length);
  }

  const stop = () => { if (online && task.active && !busy) void act(() => client().call("task.cancel", { taskId: task.id })); };
  function keys(value: string, modifiers: { shift: boolean; command: boolean }): boolean {
    if (value === "Escape") {
      if (suggestions.length && token) { setDismissed(token); return true; }
      if (find) { setFind(false); return true; }
      if (task.active) { stop(); return true; }
    }
    if (suggestions.length && !modifiers.shift && !modifiers.command) {
      if (value === "ArrowDown" || value === "ArrowUp") {
        setSuggestion((current) => (current + (value === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length);
        return true;
      }
      if (value === "Enter" || value === "Tab") { chooseSuggestion(suggestion); return true; }
    }
    if (value === "Enter" && (modifiers.command || !modifiers.shift)) {
      if (modifiers.command && modifiers.shift && queued[0]) {
        void act(() => client().call("chat.queue.send", { taskId: task.id, messageId: queued[0].id }));
      } else send(modifiers.command && task.active && controls?.steer ? "steer" : "queue");
      return true;
    }
    if ((value === "ArrowUp" || value === "ArrowDown") && (recall !== undefined || !hasDraft && value === "ArrowUp") && history.length) {
      const next = Math.max(0, Math.min(history.length, (recall ?? history.length) + (value === "ArrowUp" ? -1 : 1)));
      const row = history[next];
      setRecall(next);
      setDraft(row ? { text: row.text, attachments: row.attachments ?? [] } : emptyDraft);
      prompt.current?.focus(row?.text.length ?? 0);
      return true;
    }
    return false;
  }

  function quote(text: string) {
    const quoted = text.split("\n").map((line) => `> ${line}`).join("\n") + "\n\n";
    setDraft((current) => ({ ...current, text: quoted + current.text }));
    setCaret(quoted.length);
    prompt.current?.focus(quoted.length);
  }

  function jumpLatest() {
    setAnchor(undefined);
    setHighlight(undefined);
    follow.current = true;
    setAtBottom(true);
    requestAnimationFrame(() => transcript.current?.scrollToEnd({ animated: false }));
  }

  function jump(id: string, index?: number) {
    const loadedIndex = messages.findIndex((row) => row.id === id);
    follow.current = false;
    setHighlight(id);
    if (loadedIndex >= 0) transcript.current?.scrollToIndex({ index: loadedIndex, animated: false, viewPosition: 0.25 });
    else if (index !== undefined) void act(async () => {
      setAnchor(await client().call("chat.page", { taskId: task.id, before: index + 1 }));
      setAtBottom(false);
      requestAnimationFrame(() => transcript.current?.scrollToEnd({ animated: false }));
    });
  }

  function loadOlder() {
    if (!modern || !online || !windowData?.start || loadingHistory) return;
    setLoadingHistory(true);
    const loading = historyWindow
      ? client().call("chat.page", { taskId: task.id, before: historyWindow.start }).then((older) => {
        if (older.epoch === historyWindow.epoch) setAnchor({
          ...historyWindow, start: older.start, messages: [...older.messages, ...historyWindow.messages],
        });
      })
      : calls.current.loadHistory(machine.key, task.id, windowData.start);
    void loading.catch((err: unknown) => setError(String(err))).finally(() => setLoadingHistory(false));
  }

  const fork = (messageId?: string) => void act(async () => {
    const next = await client().call("chat.fork", { taskId: task.id, messageId });
    open(next.id);
  });
  const openFile = (path: string) => {
    if (modern && online) void act(async () => {
      setPreview(await client().call("chat.file", { taskId: task.id, path }));
    });
    else void Clipboard.setStringAsync(path).catch(() => {});
  };
  return <KeyboardAvoidingView behavior={Platform.OS === "android" ? "height" : undefined} style={{ flex: 1, minHeight: 0 }}>
    <View style={styles.header}>
      <View style={{ flex: 1, minWidth: 60 }}>
        <Text numberOfLines={1} style={styles.label}>{task.title}</Text>
        <Text numberOfLines={1} style={styles.hint}>{blank ? "空白终端" : provider?.name ?? task.providerId ?? "Agent"}
          {task.kind !== "chat" ? ` · ${stageStyle[task.stage].title}` : ""}</Text>
      </View>
      <Button label="查找消息" kind="ghost" onPress={() => setFind(!find)}>查找</Button>
      <Button label="消息导航" kind="ghost" onPress={() => setOutline(!outline)}>目录</Button>
      <Button label="会话菜单" kind="ghost" onPress={() => setMenu(true)}>···</Button>
    </View>
    {find && <View style={styles.overlay}>
      <Field label="搜索当前会话" value={query} onChange={setQuery} placeholder="输入要查找的内容" />
      <ScrollView style={{ maxHeight: 145 }} keyboardShouldPersistTaps="handled">
        {(matches?.matches ?? (!modern && query.trim()
          ? messages.filter((row) => row.text.toLowerCase().includes(query.toLowerCase()))
            .map(({ text, id }, index) => ({ excerpt: text, id, index })) : [])).map((match) =>
          <Pressable key={match.id} onPress={() => { jump(match.id, modern ? match.index : undefined); setFind(false); }}
            style={styles.row}><Text numberOfLines={2} style={styles.label}>{match.excerpt}</Text></Pressable>)}
        {matches?.next !== undefined && <Button kind="ghost" disabled={busy} onPress={() => void act(async () => {
          const more = await client().call("chat.find", { taskId: task.id, query, before: matches.next });
          setMatches({ matches: [...matches.matches, ...more.matches], next: more.next });
        })}>更多结果</Button>}
      </ScrollView>
    </View>}
    {outline && <View style={styles.overlay}><ScrollView style={{ maxHeight: 140 }}>
      {messages.filter((row) => row.role === "user").map((row) => <Pressable key={row.id} style={styles.row}
        onPress={() => { jump(row.id); setOutline(false); }}><Text numberOfLines={1} style={styles.label}>{row.text}</Text></Pressable>)}
    </ScrollView></View>}
    {(terminal && !terminalChatShown) || blank || (task.nativeConversationPending && !terminalChatShown)
      ? <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.transcript}>
        <Text selectable style={styles.code}>{task.terminal?.transcript}</Text>
      </ScrollView>
      : <FlatList ref={transcript} style={{ flex: 1 }} contentContainerStyle={styles.transcript}
        data={messages} keyExtractor={(item) => item.id}
        initialNumToRender={15} maxToRenderPerBatch={20} windowSize={9}
        onScrollToIndexFailed={({ index, averageItemLength }) => {
          transcript.current?.scrollToOffset({ offset: index * averageItemLength, animated: false });
        }}
        onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
          const nearEnd = contentSize.height - contentOffset.y - layoutMeasurement.height < 105;
          follow.current = nearEnd && !historyWindow;
          setAtBottom(nearEnd);
        }} scrollEventThrottle={32}
        onContentSizeChange={() => { if (follow.current) transcript.current?.scrollToEnd({ animated: false }); }}
        maintainVisibleContentPosition={Platform.OS === "web" ? undefined : { minIndexForVisible: 1 }}
        ListHeaderComponent={terminalChatShown && !messages.length
          ? <View style={styles.dock}><Text style={styles.hint}>{terminalHistory?.candidates.length
            ? "选择当前终端的对话" : "等待 Agent 保存终端会话"}</Text>
            {terminalHistory?.candidates.map((candidate) => <Button key={candidate.id}
              onPress={() => setTerminalSession(candidate.id)}>{candidate.title}</Button>)}
            <Button kind="ghost" onPress={() => setTerminalShown(true)}>显示终端</Button>
          </View>
          : !terminalChatShown && windowData?.start ? <Button kind="ghost" disabled={loadingHistory || !online} onPress={loadOlder}>
            {loadingHistory ? "正在读取…" : "加载更早的消息"}
          </Button> : null}
        ListFooterComponent={task.active && !task.permission ? <Pending /> : null}
        renderItem={({ item }) => <ChatMessage entry={item} highlighted={highlight === item.id} quote={quote} openFile={openFile}
          fontSize={textSize} fork={modern && !task.active && controls?.fork && item.nativeTurnId ? () => fork(item.id) : undefined}
          rewind={modern && !task.active && controls?.rewind && item.nativeTurnId && item.role === "user" ? () => setRewind(item) : undefined} />} />}
    {(!atBottom || historyWindow) && <View style={{ alignSelf: "center", marginVertical: 4 }}>
      <Button onPress={jumpLatest}>↓ 返回最新</Button></View>}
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
      {!terminal && queued.length > 0 && <View style={styles.dock}>
        <View style={styles.actions}><Text style={[styles.label, { flex: 1 }]}>排队消息 · {queued.length}
          {conversation?.queuePaused ? " · 已暂停" : ""}</Text>
          {conversation?.queuePaused && <Button kind="ghost" disabled={busy || !online}
            onPress={() => void act(() => client().call("chat.queue.resume", { taskId: task.id }))}>继续发送</Button>}
        </View>
        <ScrollView style={{ maxHeight: 125 }} keyboardShouldPersistTaps="handled">
          {queued.map((row, index) => <View key={row.id} style={[styles.actions, styles.row]}>
            <Text numberOfLines={2} style={[styles.hint, { flex: 1, minWidth: 62 }]}>{row.text}
              {row.attachments?.length ? ` · ${row.attachments.length} 个附件` : ""}</Text>
            <Button kind="ghost" label="上移排队消息" disabled={!index || busy || !online}
              onPress={() => void act(() => client().call("chat.queue.move", { taskId: task.id, messageId: row.id, direction: "up" }))}>↑</Button>
            <Button kind="ghost" label="下移排队消息" disabled={index + 1 === queued.length || busy || !online}
              onPress={() => void act(() => client().call("chat.queue.move", { taskId: task.id, messageId: row.id, direction: "down" }))}>↓</Button>
            <Button kind="ghost" disabled={!online || busy} onPress={() => setEdit(row)}>编辑</Button>
            <Button kind="ghost" disabled={!online || busy || (task.active && !controls?.steer)}
              onPress={() => void act(() => client().call("chat.queue.send", { taskId: task.id, messageId: row.id }))}>
              {task.active ? "插话" : "现在发送"}</Button>
            <Button kind="ghost" label="删除排队消息" disabled={!online || busy}
              onPress={() => void act(() => client().call("chat.queue.remove", { taskId: task.id, messageId: row.id }))}>×</Button>
          </View>)}
        </ScrollView>
      </View>}
      {!terminal && workItems.length > 0 && <View style={styles.dock}>
        <Button kind="ghost" onPress={() => setWorkers(!workers)}>{workers ? "▾" : "▸"} 后台任务与计划 · {workItems.length}</Button>
        {workers && <ScrollView style={{ maxHeight: 125 }}>{workItems.map((item) =>
          <Pressable key={item.id} style={styles.row} onPress={() => jump(item.id)}>
            <Text numberOfLines={1} style={styles.label}>{item.timeline?.title} · {item.timeline?.status ?? "进行中"}</Text>
          </Pressable>)}</ScrollView>}
      </View>}
      {!terminal && !task.permission && controls?.goal && <View style={[styles.actions, styles.dock]}>
        <Text numberOfLines={2} style={[styles.label, { flex: 1 }]}>{controls.goal.objective}</Text>
        <Button kind="ghost" onPress={() => setGoalEdit(controls.goal?.objective ?? "")}>编辑目标</Button>
        <Button kind="ghost" disabled={busy || !online} onPress={() => void act(() => client().call("chat.goal", {
          taskId: task.id, action: controls.goal?.status === "active" ? "pause" : "resume",
        }))}>{controls.goal.status === "active" ? "暂停" : "继续"}</Button>
      </View>}
      {task.permission && !terminal && <QuestionCard key={task.permission.id} task={task} disabled={!online || busy}
        submit={(answers) => void act(async () => {
          const permission = task.permission!;
          if (permission.questions && modern) await client().call("chat.question", { taskId: task.id, permissionId: permission.id, answers });
          else {
            const answer = answers[permission.id];
            const choice = permission.options.some(({ id }) => id === answer);
            await client().call("task.permission", { taskId: task.id, permissionId: permission.id,
              optionId: choice ? answer : "answer", ...(!choice && { answer }) });
          }
        })} />}
      {!terminal && canReply && !task.permission && (!task.active || modern) && <View style={styles.promptBox}>
        {suggestions.length > 0 && <ScrollView style={{ maxHeight: 145 }} keyboardShouldPersistTaps="handled">
          {suggestions.map((row, index) => <Pressable key={row.label} accessibilityRole="button"
            style={[styles.row, suggestion === index && { backgroundColor: palette.accentSoft }]}
            onPress={() => chooseSuggestion(index)}>
            <Text style={styles.label}>{row.label}</Text>
            {"description" in row && row.description && <Text style={styles.hint}>{row.description}</Text>}
          </Pressable>)}
        </ScrollView>}
        {draft.attachments.length > 0 && <View style={styles.actions}>{draft.attachments.map((attachment, index) =>
          <View key={`${attachment.name}/${index}`} style={styles.attachment}>
            <Button kind="ghost" onPress={() => setPreview(attachment)}>{attachment.name.slice(0, 24)}</Button>
            <Button kind="ghost" label={`移除附件 ${attachment.name}`}
              onPress={() => setDraft((current) => ({ ...current, attachments: current.attachments.filter((_, offset) => offset !== index) }))}>×</Button>
          </View>)}</View>}
        <PromptField ref={prompt} label={task.stage === "review" ? "审核反馈" : "继续对话"} value={draft.text}
          change={(text) => { setDraft((current) => ({ ...current, text })); setRecall(undefined); }}
          caret={setCaret} keys={keys} receive={(files) => void act(async () => append(await browserAttachments(files)))} />
        <View style={styles.composerToolbar}>
          <ComposerIconButton icon="plus" label="添加附件" disabled={!loaded || busy || draft.attachments.length >= 3}
            onPress={() => void act(async () => append(await chooseAttachments()))} />
          {modern && <ComposerPopover label="访问权限" width={212} height={244} align="start" triggerStyle={iconTarget}
            trigger={<ComposerIcon name="shield" />} disabled={!online || busy || task.active}>
            {(close) => <ScrollView style={styles.accessMenu} keyboardShouldPersistTaps="handled">
              {approvalModes.map(({ id, label }) => {
                const selected = id === (task.chatApproval ?? provider?.approval ?? "own");
                return <Pressable key={id} accessibilityRole="menuitem" accessibilityState={{ selected }}
                  disabled={busy} style={({ pressed }) => [styles.accessRow, (selected || pressed) && styles.accessActive]}
                  onPress={() => void act(async () => {
                    await client().call("chat.approval", { taskId: task.id, approval: id });
                    close();
                  })}>
                  <Text style={styles.label}>{label}</Text>
                  {selected && <ComposerIcon name="check" size={15} />}
                </Pressable>;
              })}
              {task.chatApproval && <Pressable accessibilityRole="menuitem" disabled={busy} style={styles.accessRow}
                onPress={() => void act(async () => {
                  await client().call("chat.approval", { taskId: task.id, approval: null });
                  close();
                })}>
                <Text style={styles.label}>恢复 Provider 默认</Text>
              </Pressable>}
              <ErrorText error={error} />
            </ScrollView>}
          </ComposerPopover>}
          <View style={styles.toolbarSpace} />
          {provider && <ModelPicker provider={provider} providers={machine.snapshot?.providers ?? []}
            options={controls?.options ?? []} selectedModel={task.selectedOptions?.model}
            client={online ? fleet.connectedClient(machine.key) : undefined}
            canList={machine.snapshot?.capabilities?.providerModels} canSwitch={machine.snapshot?.capabilities?.chatProviderSwitch}
            disabled={!online || busy || task.active}
            select={async (option, value) => { await client().call("chat.option", { taskId: task.id, option, value }); }}
            changeProvider={async (providerId, model) => {
              await client().call("chat.switchProvider", { taskId: task.id, providerId, model });
            }} />}
          {(controls?.context || controls?.usage?.length) ? <ContextUsageButton
            percent={controls.context ? Math.max(0, Math.min(100, Math.round(controls.context.used / (controls.context.total || 1) * 100))) : undefined}
            onPress={() => setUsage(true)} /> : null}
          {task.active && hasDraft && <ComposerIconButton icon="stop" label="停止" disabled={!online || busy} onPress={stop} />}
          {task.active && !hasDraft
            ? <ComposerIconButton icon="stop" label="停止" primary disabled={!online || busy} onPress={stop} />
            : <ComposerIconButton icon="send" primary disabled={!online || !loaded || busy || !hasDraft}
              label={task.active ? "加入队列" : task.stage === "review" ? "退回继续执行" : "发送消息"} onPress={() => send()} />}
        </View>
      </View>}
      {!terminal && canReply && task.stage === "review" && !task.active && !task.permission &&
        <View style={styles.reviewActions}><Button disabled={!online || busy}
          onPress={() => void act(() => client().call("task.finish", { taskId: task.id }))}>验收完成</Button></View>}
      {!modern && task.active && !terminal && !task.permission && <Button disabled={!online || busy} onPress={stop}>停止</Button>}
    </View>
    {goalEdit !== undefined && <Dialog title="会话目标" close={() => setGoalEdit(undefined)}>
      <Field label="目标" value={goalEdit} onChange={setGoalEdit} multiline />
      <View style={styles.actions}>
        {controls?.goal && <Button disabled={busy || !online} onPress={() => void act(async () => {
          await client().call("chat.goal", { taskId: task.id, action: "clear" });
          setGoalEdit(undefined);
        })}>移除目标</Button>}
        <Button kind="primary" disabled={busy || !online || !goalEdit.trim()} onPress={() => void act(async () => {
          await client().call("chat.goal", { taskId: task.id, action: "set", objective: goalEdit });
          setGoalEdit(undefined);
        })}>保存目标</Button>
      </View>
      <ErrorText error={error} />
    </Dialog>}
    {usage && <Dialog title="上下文和账号用量" close={() => setUsage(false)}>
      {controls?.context && <Text style={styles.label}>上下文 · {controls.context.used.toLocaleString()} / {controls.context.total.toLocaleString()} tokens</Text>}
      {controls?.usage?.map((item) => <Text key={item.label} style={styles.label}>{item.label} · {item.usedPercent}% 已用
        {item.resetsAt ? ` · ${new Date(item.resetsAt * 1000).toLocaleString()} 重置` : ""}</Text>)}
      <Button disabled={!online || busy || task.active} onPress={() => void act(() => client().call("chat.controls", { taskId: task.id }))}>刷新用量</Button>
    </Dialog>}
    {handoff && <Dialog title="交接给 Agent" close={() => setHandoff(false)}>
      <Text style={styles.hint}>所选 Agent 将在当前工作区开新会话并收到最近对话。</Text>
      <ScrollView style={{ maxHeight: 285 }}>{machine.snapshot?.providers.filter((item) => item.enabled &&
        item.surface !== "cli" && (!item.detection || item.detection.chat)).map((item) => <Button key={item.id} disabled={busy || !online}
          onPress={() => void act(async () => {
            const next = await client().call("chat.handoff", { taskId: task.id, providerId: item.id });
            setHandoff(false);
            open(next.id);
          })}>{item.name}</Button>)}</ScrollView>
      <ErrorText error={error} />
    </Dialog>}
    {preview && <AttachmentPreview attachment={preview} close={() => setPreview(undefined)} />}
    {edit && <Dialog title="编辑排队消息" close={() => setEdit(undefined)}>
      <Field label="排队消息" multiline value={edit.text} onChange={(text) => setEdit({ ...edit, text })} />
      <View style={styles.actions}>
        {edit.attachments?.map((attachment, index) => <Button key={index}
          onPress={() => setEdit({ ...edit, attachments: edit.attachments?.filter((_, offset) => offset !== index) })}>{attachment.name} ×</Button>)}
        <Button disabled={(edit.attachments?.length ?? 0) >= 3} onPress={() => void act(async () => {
          const attachments = await chooseAttachments();
          setEdit((current) => current ? { ...current, attachments: [...current.attachments ?? [], ...attachments].slice(0, 3) } : current);
        })}>＋ 附件</Button>
      </View>
      <ErrorText error={error} />
      <Button kind="primary" disabled={busy || !online || !edit.text.trim() && !edit.attachments?.length}
        onPress={() => void act(async () => {
          await client().call("chat.queue.edit", { taskId: task.id, messageId: edit.id, draft: edit });
          setEdit(undefined);
        })}>保存</Button>
    </Dialog>}
    {menu && <Dialog title="会话操作" close={() => setMenu(false)}>
      <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ gap: 6 }}>
        <Button label="重命名会话" onPress={() => { setMenu(false); setRename(task.title); }}>重命名</Button>
        {modern && controls?.goal !== undefined && canReply && !terminal && <Button disabled={!online || busy}
          onPress={() => { setMenu(false); setGoalEdit(controls.goal?.objective ?? ""); }}>会话目标</Button>}
        {modern && <Button disabled={!online || busy} onPress={() => void act(async () => {
          const info = await client().call("chat.session.info", { taskId: task.id });
          if (!info.id) throw new Error("Agent 尚未启动");
          await Clipboard.setStringAsync(info.id);
          setMenu(false);
        })}>复制 Agent 会话 ID</Button>}
        <Button onPress={() => void act(async () => {
          await Clipboard.setStringAsync(messages.filter((row) => row.text).map((row) => row.text).join("\n\n"));
          setMenu(false);
        })}>复制可见的对话内容</Button>
        {(!terminal || terminalChat) && <Button disabled={!online || busy || task.active} onPress={() => {
          setMenu(false);
          void act(async () => {
            if (terminal) setTerminalShown(!terminalShown);
            else if (task.nativeConversationPending) chooseCliHistory(task);
            else if (modern && controls?.fork && provider?.terminal) {
              const target = await client().call("chat.continue", { taskId: task.id, surface: "terminal" });
              open(target.id);
            } else await client().call("chat.terminal.open", { taskId: task.id });
          });
        }}>{terminal ? terminalShown ? "显示会话记录" : "显示终端" : task.nativeConversationPending ? "继续聊天" : "在终端中继续"}</Button>}
        {terminalChat && !terminal && !task.nativeConversationPending && task.terminal && controls?.fork &&
          <Button disabled={!online || busy || task.active} onPress={() => void act(async () => {
            const next = await client().call("chat.continue", { taskId: task.id, surface: "chat" });
            setMenu(false);
            open(next.id);
          })}>在新 Chat 中继续</Button>}
        {terminal && <Button disabled={!online || busy} onPress={() => void act(async () => {
          await client().call("chat.terminal.close", { taskId: task.id });
          setMenu(false);
        })}>退出终端</Button>}
        {modern && !terminal && <Button disabled={!online || busy || !messages.some((row) => row.role === "user")}
          onPress={() => { setMenu(false); setHandoff(true); }}>交接给 Agent</Button>}
        {modern && controls?.fork && !terminal && <Button disabled={!online || task.active || busy}
          onPress={() => { setMenu(false); fork(); }}>分叉到新对话</Button>}
        {split && otherChats.length > 0 && <View style={styles.actions}>
          <Button onPress={() => { setMenu(false); setSplitDirection("right"); }}>向右分屏</Button>
          <Button onPress={() => { setMenu(false); setSplitDirection("down"); }}>向下分屏</Button>
        </View>}
        <View style={styles.actions}><Text style={[styles.hint, { flex: 1 }]}>消息字号</Text>
          {[-1, 1].map((delta) => <Button key={delta} onPress={() => {
            const next = Math.min(20, Math.max(12, textSize + delta));
            setTextSize(next);
            void AsyncStorage.setItem("agentboard2:chat-text-size", String(next));
          }}>{delta < 0 ? "A−" : "A+"}</Button>)}
        </View>
        <ErrorText error={error} />
      </ScrollView>
    </Dialog>}
    {splitDirection && <Dialog title="打开分屏会话" close={() => setSplitDirection(undefined)}>
      <ScrollView style={{ maxHeight: 340 }}>
        {otherChats.map((row) => <Button key={row.id} onPress={() => {
          split?.(splitDirection, row.id);
          setSplitDirection(undefined);
        }}>{row.title}</Button>)}
      </ScrollView>
    </Dialog>}
    {rename !== undefined && <Dialog title="重命名会话" close={() => setRename(undefined)}>
      <Field label="会话名称" value={rename} onChange={setRename} />
      <Button kind="primary" disabled={!rename.trim() || !online || busy} onPress={() => void act(async () => {
        await client().call("chat.rename", { taskId: task.id, title: rename });
        setRename(undefined);
      })}>保存</Button>
    </Dialog>}
    {rewind && <Dialog title="回退对话" close={() => setRewind(undefined)}>
      <Text style={styles.label}>将从这条消息开始回退会话。工作区已有的文件改动会保留。</Text>
      <Text numberOfLines={3} style={styles.hint}>{rewind.text}</Text>
      <ErrorText error={error} />
      <Button kind="primary" disabled={!online || busy} onPress={() => void act(async () => {
        await client().call("chat.rewind", { taskId: task.id, messageId: rewind.id });
        setDraft({ text: rewind.text, attachments: rewind.attachments ?? [] });
        setRewind(undefined);
        jumpLatest();
      })}>确认回退</Button>
    </Dialog>}
  </KeyboardAvoidingView>;
}

function QuestionCard({ task, disabled, submit }: {
  task: Task; disabled: boolean; submit(answers: Record<string, string>): void;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [step, setStep] = useState(0);
  const permission = task.permission!;
  const questions: AgentQuestion[] = permission.questions ?? [{
    id: permission.id, title: permission.title, options: permission.options, allowText: permission.allowText,
  }];
  const question = questions[step];
  const choose = (answer: string) => {
    const next = { ...answers, [question.id]: answer };
    setAnswers(next);
    if (permission.kind !== "question" && questions.length === 1) submit(next);
    else if (step < questions.length - 1) setStep(step + 1);
  };
  return <View style={styles.dock}>
    <Text style={styles.hint}>{permission.kind === "question" ? "Agent 提问" : "权限审批"}
      {questions.length > 1 ? ` · ${step + 1}/${questions.length}` : ""}</Text>
    <Text selectable style={styles.label}>{question.title}</Text>
    <ScrollView style={{ maxHeight: 200 }} keyboardShouldPersistTaps="handled">
      {question.options.map((option) => <View key={option.id} style={styles.row}>
        <Button disabled={disabled} kind={answers[question.id] === option.id ? "primary" : "secondary"}
          onPress={() => choose(option.id)}>{option.label}</Button>
        {option.description && <Text style={styles.hint}>{option.description}</Text>}
      </View>)}
      {question.allowText && <Field label="回复 Agent 提问" value={answers[question.id] ?? ""}
        onChange={(answer) => setAnswers({ ...answers, [question.id]: answer })} />}
    </ScrollView>
    {permission.kind === "question" && <View style={styles.actions}>
      {step > 0 && <Button onPress={() => setStep(step - 1)}>上一题</Button>}
      {step < questions.length - 1
        ? <Button disabled={disabled || !answers[question.id]?.trim()} onPress={() => setStep(step + 1)}>下一题</Button>
        : <Button kind="primary" disabled={disabled || questions.some(({ id }) => !answers[id]?.trim())}
          onPress={() => submit(answers)}>提交回答</Button>}
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 4, padding: 8, borderBottomWidth: 1, borderColor: palette.edge },
  transcript: { paddingHorizontal: 14, paddingVertical: 10, gap: 10 },
  overlay: { paddingHorizontal: 12, paddingVertical: 6, borderBottomWidth: 1, borderColor: palette.edge },
  composer: { padding: 8, gap: 6, backgroundColor: palette.paper, borderTopWidth: 1, borderColor: palette.edge },
  promptBox: { borderWidth: 1, borderColor: palette.edge, borderRadius: 14, padding: 6, gap: 2 },
  composerToolbar: { flexDirection: "row", alignItems: "center", gap: 2 },
  toolbarSpace: { flex: 1, minWidth: 2 },
  reviewActions: { alignItems: "flex-end" },
  accessMenu: { padding: 5, maxHeight: 230, flexGrow: 0, flexShrink: 1 },
  accessRow: { minHeight: 32, paddingHorizontal: 8, alignItems: "center", justifyContent: "space-between",
    flexDirection: "row", borderRadius: 6 },
  accessActive: { backgroundColor: palette.accentSoft },
  attachment: { flexDirection: "row", borderRadius: 6, backgroundColor: palette.canvas },
  dock: { borderWidth: 1, borderColor: palette.edge, borderRadius: 9, padding: 6, gap: 5 },
  row: { padding: 5, borderBottomWidth: 1, borderColor: palette.edge },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 },
  hint: { color: palette.secondary, fontSize: 12 },
  label: { color: palette.ink, fontSize: 13, fontWeight: "600" },
  code: { fontFamily: Platform.OS === "android" ? "monospace" : "Consolas", color: palette.ink, fontSize: 12 },
});
