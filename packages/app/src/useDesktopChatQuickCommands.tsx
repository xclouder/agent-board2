import { useEffect, useId, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { randomUUID } from "expo-crypto";
import type { BoardClient } from "@agentboard2/client";
import type { ChatQuickCommand, ChatQuickCommandSummary, ProviderInfo } from "@agentboard2/protocol";
import { copyChatText, reserveClipboardWrite } from "./chatWorkspaceClipboard";
import { ComposerIcon, ProviderIcon } from "./ComposerIcons";
import type { ChatContextAction } from "./DesktopChatContextMenu";
import { Button, Dialog, ErrorText, Field, palette } from "./ui";

type CommandDraft = Omit<ChatQuickCommand, "revision"> & { revision?: string };

export function useDesktopChatQuickCommands({ host, taskId, toolbar, projectId, projectLabel, cwd, providers, providerId,
  change, onChange, open, canOpenEditor, reportError }: {
  host?: BoardClient; taskId?: string; toolbar: boolean; projectId: string; projectLabel: string; cwd?: string;
  providers: readonly ProviderInfo[]; providerId?: string; change: number; onChange(): void;
  open(taskId: string): void; canOpenEditor(): boolean; reportError(error: string): void;
}) {
  const [commands, setCommands] = useState<ChatQuickCommandSummary[]>();
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [dialog, setDialog] = useState<"manage" | CommandDraft>();
  const [confirmRemove, setConfirmRemove] = useState<ChatQuickCommandSummary>();
  const [advanced, setAdvanced] = useState(false);
  const [pending, setPending] = useState(false);
  const [recentId, setRecentId] = useState<string>();
  const revision = useRef(0);
  const listRequest = useRef(0);
  const actionRef = useRef(false);
  const launchIds = useRef(new Map<string, string>());
  const editorId = useId();
  const { height } = useWindowDimensions();

  const scopeTaskId = toolbar ? undefined : taskId;
  const scope = scopeTaskId ? { taskId: scopeTaskId } : { projectId };
  const available = host && (toolbar || scopeTaskId);
  const pickable = providers.filter(({ enabled, surface, detection }) => enabled && surface !== "cli" && detection?.chat !== false);

  useEffect(() => {
    revision.current++;
    actionRef.current = false;
    setLoading(false);
    setPending(false);
    setCommands(undefined);
    return () => { revision.current++; };
  }, [host, scopeTaskId, projectId, toolbar]);
  useEffect(() => { setConfirmRemove(undefined); setDialog(undefined); }, [scopeTaskId, projectId]);

  function reload() {
    if (!host || !available) return;
    const current = revision.current;
    const request = ++listRequest.current;
    const latest = () => revision.current === current && listRequest.current === request;
    setLoading(true);
    setFailure(undefined);
    void host.call("chat.quick.list", { ...scope, ...(toolbar && { preview: true }) }).then(
      (rows) => { if (latest()) setCommands(rows); },
      (error: unknown) => { if (latest()) setFailure(error instanceof Error ? error.message : String(error)); },
    ).finally(() => {
      if (latest()) setLoading(false);
    });
  }
  useEffect(() => { if (toolbar) reload(); }, [host, scopeTaskId, projectId, toolbar, change]);

  async function perform<T>(request: (host: BoardClient) => Promise<T>, done: (result: T) => void,
    { reportExternally = false, deliverAfterScopeChange = false } = {}) {
    if (!host || actionRef.current) return;
    const current = revision.current;
    actionRef.current = true;
    setPending(true);
    setFailure(undefined);
    try {
      const result = await request(host);
      if (revision.current === current || deliverAfterScopeChange) done(result);
    } catch (error) {
      if (revision.current !== current) return;
      const message = error instanceof Error ? error.message : String(error);
      if (reportExternally) { reportError(message); if (toolbar) reload(); }
      else setFailure(message);
    } finally {
      if (revision.current === current) {
        actionRef.current = false;
        setPending(false);
      }
    }
  }

  function begin() {
    const target = pickable.find(({ id }) => id === providerId) ?? pickable[0];
    if (!target) return;
    setFailure(undefined);
    setAdvanced(false);
    setDialog({ id: randomUUID(), providerId: target.id, label: "", prompt: "", scope: "project" });
  }

  function run(command: ChatQuickCommandSummary) {
    if (!available || actionRef.current || !pickable.some(({ id }) => id === command.providerId)) return;
    const key = JSON.stringify([scopeTaskId ?? projectId, toolbar ? cwd : null, command.id, command.revision]);
    const requestId = launchIds.current.get(key) ?? randomUUID();
    launchIds.current.set(key, requestId);
    const current = revision.current;
    void perform((client) => client.call("chat.quick.run", { ...scope, ...(toolbar && cwd && { cwd }),
      id: command.id, revision: command.revision, requestId }), (result) => {
      launchIds.current.delete(key);
      if (revision.current === current) setRecentId(command.id);
      open(result.taskId);
    }, { reportExternally: true, deliverAfterScopeChange: true });
  }

  const edit = (command: ChatQuickCommandSummary) => void perform(
    (client) => client.call("chat.quick.get", { ...scope, id: command.id }),
    (row) => { if (dialog === "manage" || canOpenEditor()) { setAdvanced(false); setDialog(row); } },
    { reportExternally: dialog !== "manage" },
  );
  function copy(command: ChatQuickCommandSummary, copied: () => void) {
    const intent = reserveClipboardWrite();
    const current = revision.current;
    return perform(async (client) => {
      const { prompt, revision: savedRevision } = await client.call("chat.quick.get", { ...scope, id: command.id });
      if (current !== revision.current) return false;
      if (savedRevision !== command.revision) throw new Error("快捷命令已变化，请重新打开后重试");
      return copyChatText(prompt, intent);
    }, (success) => { if (success) copied(); }, { reportExternally: true });
  }

  function remove(command: ChatQuickCommandSummary) {
    void perform((client) => client.call("chat.quick.remove", { ...scope, id: command.id, revision: command.revision }), () => {
      listRequest.current++;
      setLoading(false);
      setCommands((rows) => rows?.filter(({ id }) => id !== command.id));
      setConfirmRemove(undefined);
      setDialog(dialog ? "manage" : undefined);
      onChange();
    });
  }

  const disabledRow = (label: string): ChatContextAction => ({ label, icon: "play", disabled: true, run: () => {} });
  const listed = commands ?? [];
  const project = listed.filter((row) => row.scope === "project");
  const global = listed.filter((row) => row.scope === "global");
  const pick: ChatContextAction[][] = [project, global].map((rows) => rows.map((row, index) => {
    const provider = pickable.find(({ id }) => id === row.providerId);
    return { key: row.id, label: row.label, icon: "play" as const, provider, disabled: loading || pending || !provider,
      section: index === 0 ? row.scope === "project" ? projectLabel : "全局" : undefined,
      run: () => run(row) };
  })).filter((group) => group.length);
  const submenu: ChatContextAction[][] = [
    ...(pick.length ? pick : [[disabledRow(loading || !commands && !failure ? "正在加载…" : failure ?? "暂无快捷命令")]]),
    [{ label: "添加快捷命令…", icon: "plus", disabled: !pickable.length || pending, run: begin },
      ...(listed.length ? [{ label: "管理快捷命令…", icon: "settings" as const, run: () => { setFailure(undefined); setDialog("manage"); } }] : [])],
  ];
  const action: ChatContextAction | undefined = available ? { label: "快捷命令", icon: "play", run: reload, submenu } : undefined;
  const close = () => { if (!actionRef.current) { setDialog(undefined); setFailure(undefined); } };
  const editing = !!dialog && dialog !== "manage";
  const exists = editing && !!dialog.revision;
  const patch = (change: Partial<CommandDraft>) => setDialog((state) => state && state !== "manage" ? { ...state, ...change } : state);
  const providerAvailable = editing && pickable.some(({ id }) => id === dialog.providerId);
  const canSave = available && editing && !pending && providerAvailable && dialog.label.trim().length > 0 &&
    dialog.label.trim().length <= 180 && dialog.prompt.trim().length > 0 && dialog.prompt.trim().length <= 100_000;
  function save() {
    if (!canSave || !editing) return;
    void perform((client) => client.call("chat.quick.save", { ...scope, command: dialog }), ({ id, label, providerId, scope, prompt, revision }) => {
      listRequest.current++;
      setLoading(false);
      const updated = { id, label, providerId, scope, revision, preview: prompt.replace(/\s+/gu, " ").slice(0, 240) };
      setCommands((rows) => rows?.some((item) => item.id === id)
        ? rows.map((item) => item.id === id ? updated : item) : [...(rows ?? []), updated]);
      setDialog(undefined);
      onChange();
    });
  }
  useEffect(() => {
    if (!editing || confirmRemove) return;
    const keyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
      if (!(event.target instanceof Element) || !document.getElementById(editorId)?.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      save();
    };
    window.addEventListener("keydown", keyDown, true);
    return () => window.removeEventListener("keydown", keyDown, true);
  }, [dialog, editing, confirmRemove, editorId, canSave, pending, host, scopeTaskId, projectId, onChange]);

  return { action, listed: [...project, ...global], recent: listed.find(({ id }) => id === recentId) ?? project[0] ?? global[0],
    pending, loading, failure, canAdd: pickable.length > 0, canRun: (row: ChatQuickCommandSummary) =>
      !!available && !pending && pickable.some(({ id }) => id === row.providerId),
    reload, run, edit, copy, begin,
    requestRemove: (command: ChatQuickCommandSummary) => { setFailure(undefined); setConfirmRemove(command); },
    dialogs: <>
    {dialog === "manage" && <Dialog title="管理快捷命令" close={close} maxWidth={480}>
      <ScrollView style={styles.list} contentContainerStyle={styles.rows}>
        {listed.map((command) => <View key={command.id} style={styles.row}>
          <View style={styles.grow}>
            <Text style={styles.label}>{command.label}</Text>
            <Text style={styles.hint}>{providers.find(({ id }) => id === command.providerId)?.name ?? command.providerId}
              {command.scope === "global" ? " · 全局" : " · 当前项目"}</Text>
          </View>
          <Button kind="ghost" disabled={pending} label={`编辑 ${command.label}`} onPress={() => edit(command)}>编辑</Button>
        </View>)}
      </ScrollView>
      <ErrorText error={failure} />
      <Button kind="ghost" onPress={begin} disabled={!pickable.length || pending}>添加快捷命令…</Button>
    </Dialog>}
    {editing && !confirmRemove && <Dialog title={exists ? "编辑快捷命令" : "添加快捷命令"} close={close} maxWidth={896}
      subtitle="保存后可从快捷命令菜单运行。">
      <View nativeID={editorId} style={{ gap: 14 }}>
      <Field label="标签" value={dialog.label} onChange={(label) => patch({ label })} placeholder="例如，检查最近的改动" autoFocus />
      <Field multiline label="提示" value={dialog.prompt} onChange={(prompt) => patch({ prompt })}
        placeholder="在新会话中交给 Agent 的任务"
        inputStyle={{ height: Math.max(130, Math.min(365, height - (advanced ? 510 : 430))) }} />
      <View style={{ alignSelf: "flex-start" }}>
        <Button kind="ghost" onPress={() => setAdvanced(!advanced)}>
          高级 · {dialog.scope === "project" ? projectLabel : "全局"} <ComposerIcon name="chevron" size={13} />
        </Button>
      </View>
      {advanced && <View style={styles.fields}>
        <Text style={styles.label}>Agent</Text>
        <View style={styles.row}>
          {pickable.map((provider) => <Button key={provider.id} label={provider.name}
            kind={dialog.providerId === provider.id ? "primary" : "ghost"} onPress={() => patch({ providerId: provider.id })}>
            <ProviderIcon id={provider.id} label={provider.name} size={13} /> {provider.name}
          </Button>)}
        </View>
        <Text style={styles.label}>适用范围</Text>
        <View style={styles.row}>
          <Button kind={dialog.scope === "project" ? "primary" : "ghost"} onPress={() => patch({ scope: "project" })}>当前项目</Button>
          <Button kind={dialog.scope === "global" ? "primary" : "ghost"} onPress={() => patch({ scope: "global" })}>全局</Button>
        </View>
      </View>}
      <ErrorText error={failure} />
      <View style={styles.row}>
        {exists && advanced && dialog.revision && <Button kind="ghost" disabled={pending} onPress={() =>
          setConfirmRemove({ ...dialog, revision: dialog.revision! })}>删除命令</Button>}
        <View style={styles.grow} />
        <Button kind="ghost" disabled={pending} onPress={close}>取消</Button>
        <Button kind="primary" label="保存" disabled={!canSave} onPress={save}>保存 · Ctrl+Enter</Button>
      </View>
      </View>
    </Dialog>}
    {confirmRemove && <Dialog title="删除快捷命令" close={() => { if (!pending) setConfirmRemove(undefined); }} maxWidth={400}>
      <Text style={styles.hint}>确定删除「{confirmRemove.label}」？</Text>
      <ErrorText error={failure} />
      <View style={styles.row}>
        <View style={styles.grow} />
        <Button disabled={pending} onPress={() => setConfirmRemove(undefined)}>取消</Button>
        <Button kind="primary" disabled={!available || pending} onPress={() => remove(confirmRemove)}>删除</Button>
      </View>
    </Dialog>}
  </> };
}

const styles = StyleSheet.create({
  list: { maxHeight: 320 },
  rows: { gap: 6 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
  fields: { gap: 5 },
  grow: { flex: 1, minWidth: 0 },
  label: { color: palette.ink, fontWeight: "600", fontSize: 13 },
  hint: { color: palette.muted, fontSize: 12 },
});
