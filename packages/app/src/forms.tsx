import { canManageTeams, TeamNavigation } from "./teamNavigation";
import { SettingMenu } from "./ProviderSettings";
import { useContext, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { effortChoice, internalTaskProjectId, type ChatAttachment, type Params, type Project, type Results, type Task } from "@agentboard2/protocol";
import { TaskAttachments, TaskInput, useTaskAttachments } from "./TaskAttachments";
import type { Machine } from "./useFleet";
import { desktopBridge } from "./connectionStorage";
import { cachedProviderModels, loadProviderModels, providerModelSignature } from "./providerModelsCache";
import { Button, Dialog, ErrorText, Field, palette } from "./ui";
import { ProjectPicker, ProjectRow } from "./ProjectPicker";
import { PairingEditor } from "./PairingEditor";

export type FormName = "task" | "project" | "relay";
type Fleet = ReturnType<typeof import("./useFleet").useFleet>;

export function ChoiceList({ options, selected, onChange }: {
  options: Array<{ id: string; label: string }>;
  selected: string;
  onChange(id: string): void;
}) {
  return <View style={style.choices}>
    {options.map((option) => <Pressable key={option.id} accessibilityRole="button"
      accessibilityState={{ selected: selected === option.id }} onPress={() => onChange(option.id)}
      style={[style.choice, selected === option.id && style.selected]}>
      <Text style={{ color: selected === option.id ? palette.accent : palette.ink, fontSize: 13 }}>{option.label}</Text>
    </Pressable>)}
  </View>;
}

export function canChat(provider: NonNullable<Machine["snapshot"]>["providers"][number]) {
  return provider.enabled && provider.detection?.chat !== false;
}

export function preferredProvider(machine: Machine) {
  const available = machine.snapshot?.providers.filter(canChat) ?? [];
  return available.find((provider) => provider.default) ??
    available.find((provider) => provider.detection?.installed) ?? available[0];
}

export function useTaskExecution(fleet: Fleet, machine?: Machine, task?: Task, onEdit?: () => void) {
  const providers = machine?.snapshot?.providers.filter(canChat) ?? [];
  const [provider, setProvider] = useState(task?.providerId ?? task?.execution?.providerId);
  const activeProvider = providers.find(({ id }) => id === provider) ?? (machine && preferredProvider(machine));
  const providerId = activeProvider?.id;
  const providerSignature = providerModelSignature(activeProvider);
  const [model, setModel] = useState(task?.selectedOptions?.model ?? task?.execution?.model ?? undefined);
  const [effort, setEffort] = useState(task?.selectedOptions?.effort ?? task?.execution?.effort ?? undefined);
  const [fast, setFast] = useState(task?.selectedOptions?.speed === "priority");
  const supported = machine?.snapshot?.capabilities?.taskSettings;
  const client = machine?.status === "online" && supported ? fleet.clientFor(machine.key) : undefined;
  const [catalog, setCatalog] = useState<Results["provider.models"] | undefined>(() =>
    providerId ? cachedProviderModels(client, providerId, providerSignature) : undefined);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string>();
  const requestId = useRef(0);

  useEffect(() => () => { requestId.current++; }, []);

  useEffect(() => {
    const seq = ++requestId.current;
    setError(undefined);
    setRefreshing(false);
    if (!client || !providerId) {
      setCatalog(undefined);
      return;
    }
    const cached = cachedProviderModels(client, providerId, providerSignature);
    if (cached) {
      setCatalog(cached);
      return;
    }
    setCatalog(undefined);
    void loadProviderModels(client, providerId, { signature: providerSignature }).then(
      (result) => { if (requestId.current === seq) setCatalog(result); },
      (failure: unknown) => { if (requestId.current === seq) setError(failure instanceof Error ? failure.message : String(failure)); },
    );
  }, [client, providerId, providerSignature]);

  function refreshModels() {
    if (!client || !providerId || refreshing) return;
    const seq = ++requestId.current;
    setError(undefined);
    setRefreshing(true);
    void loadProviderModels(client, providerId, { refresh: true, signature: providerSignature }).then(
      (result) => { if (requestId.current === seq) setCatalog(result); },
      (failure: unknown) => { if (requestId.current === seq) setError(failure instanceof Error ? failure.message : String(failure)); },
    ).finally(() => { if (requestId.current === seq) setRefreshing(false); });
  }

  const choices = catalog?.choices ?? [];
  const selected = choices.find(({ id }) => id === model)?.id ??
    choices.find(({ id }) => id === (catalog?.current ?? catalog?.defaultModel))?.id ?? choices[0]?.id;
  const settings = selected ? catalog?.settings?.[selected] : undefined;
  const efforts = settings?.efforts ?? [];
  const intensity = [effort, settings?.defaultEffort].find((id) => id && efforts.includes(id)) ?? efforts[0];
  const execution: Params<"task.create">["execution"] = providerId && (!supported || catalog) ? {
    providerId, options: selected ? {
      model: selected, effort: intensity, speed: settings?.fast ? fast ? "priority" : "default" : undefined,
    } : undefined,
  } : undefined;
  function changeModel(id?: string) {
    setModel(id);
    setEffort(undefined);
    setFast(false);
  }
  const fields = <>
    <Text style={style.choiceLabel}>Provider</Text>
    <ChoiceList options={providers.map(({ id, name }) => ({ id, label: name }))} selected={providerId ?? ""}
      onChange={(id) => {
        if (id === providerId) return;
        onEdit?.();
        const nextProvider = providers.find((item) => item.id === id);
        setCatalog(cachedProviderModels(client, id, providerModelSignature(nextProvider)));
        setProvider(id);
        changeModel();
      }} />
    {!providerId ? <Text style={style.hint}>请先启用可用的 Provider</Text>
      : !supported ? <Text style={style.hint}>升级主机后可设置模型、推理强度和 Fast。</Text>
      : error && !catalog ? <>
        <ErrorText error={error} />
        <Button disabled={refreshing} onPress={refreshModels}>{refreshing ? "正在刷新…" : "重新加载模型"}</Button>
        <Button onPress={() => { setError(undefined); setCatalog({ choices: [] }); }}>使用 Provider 默认模型</Button>
      </>
      : !catalog ? <Text style={style.hint}>正在加载模型…</Text>
      : !selected ? <View style={style.row}>
        <Text style={style.hint}>使用 Provider 默认模型</Text>
        <Button kind="ghost" label="刷新模型列表" disabled={refreshing} onPress={refreshModels}>{refreshing ? "刷新中…" : "刷新"}</Button>
      </View> : <>
        <View style={style.row}>
          <Text style={style.choiceLabel}>模型</Text>
          <Button kind="ghost" label="刷新模型列表" disabled={refreshing} onPress={refreshModels}>{refreshing ? "刷新中…" : "刷新"}</Button>
        </View>
        {error && <ErrorText error={error} />}
        <ChoiceList options={choices} selected={selected} onChange={(id) => { if (id !== selected) { onEdit?.(); changeModel(id); } }} />
        {!!intensity && <>
          <Text style={style.choiceLabel}>推理强度</Text>
          <ChoiceList options={efforts.map((id) => effortChoice(providerId, id))} selected={intensity} onChange={(id) => { if (id !== intensity) { onEdit?.(); setEffort(id); } }} />
          {providerId === "codex" && intensity === "persistent" && <Text style={style.hint}>Codex 将持续处理长任务，可随时停止。</Text>}
        </>}
        {settings?.fast && <View style={style.row}>
          <Text style={style.choiceLabel}>Fast</Text>
          <Switch accessibilityLabel="Fast" value={fast} onValueChange={(value) => { onEdit?.(); setFast(value); }} />
        </View>}
      </>}
  </>;
  function reset() {
    setProvider(undefined);
    setCatalog(undefined);
    changeModel();
  }
  return { execution, fields, reset };
}

export function BoardForm({ kind, fleet, machine: requested, project, task: draft, close, pairingLink, openChat }: {
  kind: FormName; fleet: Fleet; machine?: Machine; project?: Project; task?: Task; close(): void; pairingLink?: string; openChat(machine: string, task: Task): void;
}) {
  const online = fleet.machines.filter((machine) => machine.status === "online");
  const [key, setKey] = useState((draft || requested?.status === "online" ? requested : online[0])?.key ?? "");
  const machine = online.find((item) => item.key === key);
  const [projectId, setProjectId] = useState(draft?.projectId ?? project?.id ?? "");
  const navigate = useContext(TeamNavigation);
  const [catalog, setCatalog] = useState<import("@agentboard2/protocol").Catalog>();
  const [mode, setMode] = useState("agent");
  const [choice, chooseMode] = useState("");
  const availableTeams = !draft && kind==="task" && canManageTeams(machine) && !!navigate;
  const custom = mode!=="agent";
  const libraryClient = availableTeams ? fleet.connectedClient(key) : undefined;
  useEffect(()=>{
    let live=true;
    setCatalog(undefined);
    if (libraryClient) void libraryClient.call("team.library",{}).then(data=>{if(live)setCatalog(data);}).catch(()=>{});
    return ()=>{live=false;};
  },[libraryClient]);
  const [picking, setPicking] = useState(false);
  const projects = machine?.snapshot?.projects ?? [];
  const supportsWorkspace = machine?.snapshot?.capabilities?.taskWorkspace;
  const selectedProject = projectId ? projects.find((item) => item.id === projectId) : supportsWorkspace ? undefined : projects[0];
  const unassigned = supportsWorkspace && (!projectId || projectId === internalTaskProjectId);
  const [title, setTitle] = useState(draft?.title ?? "");
  const [body, setBody] = useState(draft?.description ?? "");
  const [path, setPath] = useState(draft && selectedProject && draft.cwd !== selectedProject.path ? draft.cwd : "");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [edited, setEdited] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  const markEdited = () => setEdited(true);
  const { fields, execution, reset } = useTaskExecution(fleet, configured ? machine : undefined, draft, markEdited);
  const files = useTaskAttachments(fleet.connectedClient(key), draft);
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState<string>();
  const unsupported = files.items.length > 0 && machine && !machine.snapshot?.capabilities?.taskAttachments;
  function editFiles(items: ChatAttachment[]) {
    markEdited();
    setFileError(undefined);
    files.setChanges(items);
  }
  async function addFiles(read: () => Promise<ChatAttachment[]>) {
    if (busy || reading || files.pending) return;
    setReading(true);
    setFileError(undefined);
    try {
      const next = await read();
      if (files.items.length + next.length > 3) throw new Error("每个任务最多添加 3 个附件");
      if (next.length) editFiles([...files.items, ...next]);
    } catch (failure) {
      setFileError(failure instanceof Error ? failure.message : String(failure));
    } finally { setReading(false); }
  }

  function requestClose() {
    if (busy || reading) return;
    if (kind === "task" && !draft && edited) setConfirmExit(true);
    else close();
  }

  const canSave = !busy && !reading && !files.pending && !unsupported && !!machine && (!!selectedProject || unassigned) &&
    (!!body.trim() || !!files.items.length);
  const labels = { task: draft ? "编辑任务" : "新建任务", project: "添加项目", relay: "连接远程机器" };

  async function run(action: () => Promise<unknown> | unknown) {
    setBusy(true);
    setError(undefined);
    try { await action(); close(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  }

  async function browse() {
    try {
      const selected = await desktopBridge?.pickFolder();
      if (selected) setPath(selected);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  const machines = online.length ? <ChoiceList selected={key} onChange={(next) => {
    if (key === next) return;
    markEdited();
    reset(); setMode("agent"); chooseMode("");
    setKey(next);
    setProjectId("");
    setPath("");
  }} options={online.map(({ key, name }) => ({ id: key, label: name }))} />
    : <Text style={style.hint}>连接机器后可以在这里配置项目、任务和 Provider。</Text>;

  async function save(start: boolean) {
    if (!machine || !canSave || (start && !execution && !custom)) return;
    if (custom && !availableTeams) throw new Error("团队管理权限已关闭，请重新选择执行方式");
    if (custom && (!selectedProject || path.trim() || files.items.length)) throw new Error("角色和团队任务请选择工程机上的项目，使用项目目录和纯文本描述");
    if (custom && mode==="team") {
      navigate?.({machineKey:key,projectId:selectedProject!.id,goal:body.trim(),taskTitle:title.trim(),rosterId:choice||undefined});
      return;
    }
    const client = fleet.clientFor(key);
    const supported = machine.snapshot?.capabilities?.taskSettings;
    const description = body.trim() || "请查看附件";
    const task = custom ? await client.call("team.roleTask",{projectId:selectedProject!.id,roleId:choice,title,description})
      : draft ? await client.call("task.update", {
      taskId: draft.id, title, description, attachments: files.changes, projectId: selectedProject?.id ?? null,
      cwd: path.trim() || null, execution: configured ? execution : undefined,
    }) : await client.call("task.create", {
      projectId: selectedProject?.id, title: title.trim() || (supported ? undefined : Array.from(description).slice(0, 70).join("")),
      description, attachments: files.changes, cwd: path.trim() || undefined, execution: supported ? execution : undefined,
    });
    if (start && (execution || custom)) {
      try {
        openChat(key, await client.call("task.start", { taskId: task.id, ...(custom ? {} : execution) }));
      } catch (failure) {
        setEdited(false);
        if (!draft) { setBody(""); files.setChanges([]); }
        throw new Error(`任务已加入待办，请在看板查看。启动失败：${failure instanceof Error ? failure.message : failure}`);
      }
    }
  }

  if (picking && machine) return <ProjectPicker machine={machine} client={fleet.connectedClient(key)}
    selected={selectedProject?.id} close={() => setPicking(false)} choose={(next) => {
      if (selectedProject?.id !== next.id) { markEdited(); setPath(""); }
      setProjectId(next.id);
      setPicking(false);
    }} />;

  return <Dialog title={labels[kind]} close={requestClose}>
    <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 470, flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ gap: 12 }}>
      {kind === "project" && machines}
      {kind === "task" && <>
        <View style={style.section}>
          <Text style={style.heading}>点子</Text>
          <TaskInput add={addFiles} disabled={busy || reading || files.pending} remaining={3 - files.items.length}
            error={unsupported ? "请更新主机 Daemon 后再保存带附件的任务" : fileError}>
            <Field label={draft ? "任务描述" : "任务详情"} value={body} onChange={(value) => { markEdited(); setBody(value); }} multiline autoFocus={!expanded} placeholder="想做什么？希望得到什么结果？" />
          </TaskInput>
          <TaskAttachments files={files} edit={editFiles} disabled={busy || reading} />
          <Field label="任务标记（可选）" value={title} onChange={(value) => { markEdited(); setTitle(value); }} placeholder="留空将在执行时根据详情生成" />
        </View>
        <View style={style.section}>
          <Pressable accessibilityRole="button" accessibilityLabel="执行设置" accessibilityState={{ expanded }}
            style={style.row} onPress={() => { setConfigured(true); setExpanded(!expanded); }}>
            <Text style={style.heading}>执行设置</Text>
            <Text numberOfLines={1} style={[style.hint, { flexShrink: 1 }]}>{expanded ? "收起 ⌃" : `${selectedProject?.name ?? "选择工程"}  ﹀`}</Text>
          </Pressable>
          {expanded && <>
            <Text style={style.choiceLabel}>机器</Text>
            {draft ? <Text style={style.hint}>{machine?.name}</Text> : machines}
            <Text style={style.choiceLabel}>工程</Text>
            {machine && <ProjectRow label="选择项目" project={selectedProject} onPress={() => setPicking(true)} />}
            {supportsWorkspace && selectedProject && <Button onPress={() => { markEdited(); setProjectId(""); setPath(""); }}>取消关联项目</Button>}
            {custom && !availableTeams && <Button onPress={()=>{setMode("agent");chooseMode("");}}>团队权限已关闭，切回单个 Agent</Button>}
            {availableTeams && catalog && <>
              <Text style={style.choiceLabel}>执行方式</Text>
              <ChoiceList selected={mode} options={[{id:"agent",label:"单个 Agent"},{id:"role",label:"使用角色"},{id:"team",label:"团队协作"}]}
                onChange={id=>{setMode(id);chooseMode("");markEdited();}}/>
              {mode==="team" && <SettingMenu label="选择团队" value={catalog.rosters.find(r=>r.id===choice)?.name||"临时组队"}
                options={[{id:"",label:"临时组队"},...catalog.rosters.map(r=>({id:r.id,label:r.name}))]} onSelect={chooseMode}/>}
              {mode==="role" && <SettingMenu label="选择角色" value={catalog.roles.find(r=>r.id===choice)?.name||"选择角色"}
                disabled={!catalog.roles.length} options={catalog.roles.map(r=>({id:r.id,label:r.name}))} onSelect={chooseMode}/>}
              {mode==="role" && !catalog.roles.length && <Text style={style.hint}>请先在「角色管理」新建角色。</Text>}
            </>}
            {machine && !custom && fields}
            {selectedProject && (!custom || !!path) && <Field label="已有 Git worktree（可选）" value={path} onChange={(value) => { markEdited(); setPath(value); }} placeholder="默认使用项目目录" />}
          </>}
        </View>
        {!selectedProject && <Text style={style.hint}>{unassigned ? "未关联项目，启动后使用主机的默认任务目录。" : "请在执行设置中选择或新建项目。"}</Text>}
      </>}
      {kind === "project" && machine && <>
        <Field label="项目目录" value={path} onChange={setPath} placeholder="输入所选机器上的目录路径" />
        {key === "local" && desktopBridge && <Button onPress={() => void browse()}>浏览目录</Button>}
        <Field label="显示名称（可选）" value={title} onChange={setTitle} />
        <Button kind="primary" disabled={busy || !path.trim()} onPress={() => void run(() =>
          fleet.clientFor(key).call("project.add", { path, name: title.trim() || undefined }))}>添加项目</Button>
      </>}
      {kind === "relay" && <>
        <PairingEditor key={pairingLink ?? ""} initial={pairingLink} ready={fleet.storageReady} groupsReady={fleet.relayGroups.ready} busy={busy}
          onConnect={(pair) => void run(() => fleet.addPair(pair))}
          onJoin={(link, invite, name) => void run(() => fleet.relayGroups.join(link, invite, name))} />
        <ErrorText error={fleet.storageError ?? fleet.relayGroups.storageError} />
        {fleet.pairs.map(({ name, connection }) => {
          const item = fleet.machines.find(({ key }) => key === connection.serverId);
          return <View key={connection.serverId} style={style.machine}>
          <View style={{ flex: 1 }}>
            <Text style={style.choiceLabel}>{item?.name ?? name}</Text>
            {!!item?.error && <Text style={style.hint}>{item.error}</Text>}
          </View>
          <Button disabled={busy} onPress={() => void run(() => fleet.removePair(connection.serverId))}>移除连接</Button>
        </View>;
        })}
      </>}
      <ErrorText error={error} />
    </ScrollView>
    {kind === "task" && <View style={style.actions}>
      <Button kind={expanded ? "secondary" : "primary"} disabled={!canSave || custom && mode==="role" && !choice} onPress={() => void run(() => save(false))}>{custom && mode==="team" ? "配置团队计划" : draft ? "保存修改" : "加入待办"}</Button>
      {expanded && (!custom || mode==="role") && <Button kind="primary" disabled={!canSave || (custom ? !choice : !execution)} onPress={() => void run(() => save(true))}>启动任务</Button>}
    </View>}
    {confirmExit && <Dialog confirmation title="放弃新建任务？" close={() => setConfirmExit(false)}>
      <Text style={style.confirmText}>退出后，已填写的任务内容和执行设置将丢失。</Text>
      <View style={style.actions}>
        <Button kind="primary" onPress={() => setConfirmExit(false)}>继续编辑</Button>
        <Button onPress={close}>放弃并退出</Button>
      </View>
    </Dialog>}
  </Dialog>;
}

const style = StyleSheet.create({
  confirmText: { color: palette.secondary, fontSize: 14, lineHeight: 21, marginBottom: 12 },
  section: { gap: 10, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: palette.edge },
  heading: { color: palette.ink, fontSize: 16, fontWeight: "700" },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  choice: { borderRadius: 7, borderWidth: 1, borderColor: palette.edge, paddingHorizontal: 9, paddingVertical: 7 },
  selected: { backgroundColor: palette.accentSoft, borderColor: "#c8c5ff" },
  choiceLabel: { color: palette.ink, fontWeight: "600", fontSize: 14 },
  hint: { color: palette.muted, fontSize: 13 },
  machine: { flexDirection: "row", alignItems: "center", gap: 10, borderTopColor: palette.edge, borderTopWidth: 1, paddingTop: 10 },
});
