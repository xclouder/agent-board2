import { cachedLibrary, loadLibrary } from "./libraryCache";
import { CanvasEditor } from "./TeamCanvas";
import { Definitions, ModeTabs, TaskPreview, resolveMembers, type Mode } from "./TaskPreview";
import { SettingMenu } from "./ProviderSettings";
import { canManageTeams, TeamNavigation } from "./teamNavigation";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useWindowDimensions, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { effortChoice, internalTaskProjectId, organizationVersions, type ChatAttachment, type Params, type Project, type Results, type Role, type Task, type TaskExecution } from "@agentboard2/protocol";
import { TaskAttachments, TaskInput, useTaskAttachments } from "./TaskAttachments";
import type { Machine } from "./useFleet";
import { boardMachines } from "./boardMachines";
import { desktopBridge } from "./connectionStorage";
import { preference } from "./preference";
import { cachedProviderModels, loadProviderModels, providerModelSignature } from "./providerModelsCache";
import { Button, Dialog, ErrorText, Field, palette } from "./ui";
import { ProjectPicker, ProjectRow, useRecentProjects } from "./ProjectPicker";


export type FormName = "task" | "project";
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

export function useTaskExecution(fleet: Fleet, machine?: Machine, task?: Partial<Task>, onEdit?: () => void, role?: Role) {
  const providers = machine?.snapshot?.providers.filter(canChat) ?? [];
  const [provider, setProvider] = useState(task?.providerId ?? task?.execution?.providerId);
  const lockedProvider = role?.providerId ?? (task?.roleLabel ? task.providerId : undefined);
  const activeProvider = lockedProvider ? providers.find(p => p.id === lockedProvider)
    : providers.find(({ id }) => id === provider) ?? (machine && preferredProvider(machine));
  const providerId = lockedProvider ?? activeProvider?.id;
  const [roleModel, setRoleModel] = useState<string>();
  useEffect(() => { setRoleModel(undefined); }, [machine?.key, role?.id, lockedProvider]);
  const providerSignature = providerModelSignature(activeProvider);
  const [model, setModel] = useState(task?.selectedOptions?.model ?? task?.execution?.model ?? undefined);
  const [effort, setEffort] = useState(task?.selectedOptions?.effort ?? task?.execution?.effort ?? undefined);
  const effortPreference = useMemo(() => preference<string | undefined>(
    providerId && !lockedProvider ? "agentboard2:task-effort:" + providerId : undefined,
    "", undefined, value => value, String,
  ), [providerId, lockedProvider]);
  const preferredEffort = effortPreference.useVisible();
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

  function reset() {
    setProvider(undefined);
    setCatalog(undefined);
    changeModel();
  }

  const choices = catalog?.choices ?? [];
  if (lockedProvider) {
    const defaults = role ?? task?.roleDefaults ?? task?.selectedOptions;
    const saved = role ? undefined : task?.execution?.options;
    const inherited = defaults?.model ? { model: defaults.model, effort: defaults.effort } : undefined;
    // Undefined keeps the saved choice. An empty selection restores the locked role's defaults.
    const modelId = roleModel ?? saved?.model ?? "";
    const override = modelId && modelId !== defaults?.model ? { model: modelId } : undefined;
    const options: TaskExecution["options"] = roleModel === undefined && saved ? saved : override ?? inherited;
    const defaultLabel = ["角色默认", defaults?.model || "执行器默认模型", defaults?.model && defaults.effort].filter(Boolean).join(" · ");
    const label = override ? choices.find(item => item.id === modelId)?.label ?? modelId : defaultLabel;
    const canChoose = machine?.snapshot?.capabilities?.roleTaskOptions && !task?.teamId;
    const choose = (id: string) => { onEdit?.(); setRoleModel(id); };
    const fields = <>
      {task?.roleLabel && <Text style={style.choiceLabel}>角色 · {task.roleLabel} · {lockedProvider}</Text>}
      {!canChoose ? <Text style={style.hint}>{label}{!task?.teamId && "（升级主机后可选择本次模型）"}</Text> :
        <>
          <View style={[style.row, { flexWrap: "wrap", justifyContent: "flex-start" }]}>
            <Text style={[style.choiceLabel, { width: 66 }]}>本次模型</Text>
            <SettingMenu label="本次模型" align="start" value={label}
              options={[{ id: "", label: defaultLabel }, ...choices.filter(c => c.id !== defaults?.model)]}
              onSelect={choose} />
            <Button kind="ghost" label="刷新模型列表" disabled={refreshing || (!catalog && !error)} onPress={refreshModels}>
              {refreshing || (!catalog && !error) ? "加载中…" : "刷新"}
            </Button>
          </View>
          {error && <ErrorText error={error} />}
          {!choices.length && (catalog || error) && <Field label="模型 ID（可选）" placeholder="留空沿用角色默认模型"
            value={roleModel ?? override?.model ?? ""} onChange={id => choose(id.trim())} />}
        </>}
    </>;
    return { fields, execution: { providerId: lockedProvider, options }, reset,
      roleOverride: role && override ? { providerId: lockedProvider, options: override } : undefined };
  }
  const selected = choices.find(({ id }) => id === model)?.id ??
    choices.find(({ id }) => id === (catalog?.current ?? catalog?.defaultModel))?.id ?? choices[0]?.id;
  const settings = selected ? catalog?.settings?.[selected] : undefined;
  const efforts = settings?.efforts ?? [];
  const effortOptions = efforts.map(id => effortChoice(providerId, id));
  const intensity = [effort, preferredEffort, settings?.defaultEffort].find(id => id && efforts.includes(id)) ?? efforts[0];
  const loadingEffort = efforts.length > 0 && preferredEffort === undefined;
  const execution: Params<"task.create">["execution"] = providerId && (!supported || catalog) && !loadingEffort ? {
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
        {!!intensity && !loadingEffort && <>
          <View style={style.row}>
            <Text style={style.choiceLabel}>推理强度</Text>
            <SettingMenu label="默认推理强度"
              value={`默认 · ${preferredEffort ? effortChoice(providerId, preferredEffort).label : "跟随模型"}`}
              options={[{ id: "", label: "跟随模型" }, ...effortOptions]}
              onSelect={effortPreference.setVisible} />
          </View>
          <ChoiceList options={effortOptions} selected={intensity} onChange={(id) => { if (id !== intensity) { onEdit?.(); setEffort(id); } }} />
          {!!preferredEffort && !efforts.includes(preferredEffort) && !efforts.includes(effort ?? "") &&
            <Text style={style.hint}>当前模型不支持默认强度 {effortChoice(providerId, preferredEffort).label}，本次使用模型默认值。</Text>}
          {providerId === "codex" && intensity === "persistent" && <Text style={style.hint}>Codex 将持续处理长任务，可随时停止。</Text>}
        </>}
        {settings?.fast && <View style={style.row}>
          <Text style={style.choiceLabel}>Fast</Text>
          <Switch accessibilityLabel="Fast" value={fast} onValueChange={(value) => { onEdit?.(); setFast(value); }} />
        </View>}
      </>}
  </>;
  return { execution, fields, reset };
}

export function BoardForm({ kind, fleet, machine: requested, project, task: input, launch = false, close }: {
  kind: FormName; fleet: Fleet; machine?: Machine; project?: Project; task?: Task; launch?: boolean; close(): void;
}) {
  const [draft] = useState(input);
  const online = boardMachines(fleet.machines, fleet.account.directory?.preferredHostId);
  const [key, setKey] = useState((draft || requested?.status === "online" ? requested : online[0])?.key ?? "");
  const firstOnline = online[0]?.key;
  useEffect(() => {
    if (!draft && !key && firstOnline) setKey(firstOnline);
  }, [draft, key, firstOnline]);
  const machine = online.find((item) => item.key === key);
  const [projectId, setProjectId] = useState(draft?.projectId ?? project?.id ?? "");
  const navigate = useContext(TeamNavigation);
  const [mode, setMode] = useState<Mode>("agent");
  const {width,height} = useWindowDimensions();
  const [editingTeam, editTeam] = useState<string>();
  const supportsCanvas=machine?.snapshot?.capabilities?.teamCanvas;
  const [choice, chooseMode] = useState("");
  const todo = draft && { id: draft.id, updatedAt: draft.updatedAt };
  const availableTeams = (!draft || (machine?.snapshot?.capabilities?.todoExecution && !draft.roleLabel && !draft.teamId && !draft.source)) && kind==="task" && canManageTeams(machine) && !!navigate;
  const custom = mode!=="agent";
  const libraryClient = availableTeams && custom ? fleet.connectedClient(key) : undefined;
  const [library, setLibrary] = useState<{ client: typeof libraryClient; loading: boolean; error?: string }>();
  const catalog = cachedLibrary(libraryClient);
  const roster = mode==="team" ? catalog?.rosters.find(r=>r.id===choice) : undefined;
  const libraryError = library?.client === libraryClient ? library?.error : undefined;
  const refreshing = library?.client === libraryClient && library?.loading;
  const request = useRef(0);
  function readLibrary(refresh: boolean) {
    const client = libraryClient;
    if (!client) return;
    const id = ++request.current;
    setLibrary({ client, loading: true });
    void loadLibrary(client, refresh).then(
      () => { if (id === request.current) setLibrary({ client, loading: false }); },
      error => { if (id === request.current) setLibrary({ client, loading: false, error: String(error) }); },
    );
  }
  useEffect(() => {
    readLibrary(false);
    return () => { request.current++; };
  }, [libraryClient]);
  const [picking, setPicking] = useState(false);
  const projects = machine?.snapshot?.projects ?? [];
  const supportsWorkspace = machine?.snapshot?.capabilities?.taskWorkspace;
  const selectedProject = projectId ? projects.find((item) => item.id === projectId) : supportsWorkspace ? undefined : projects[0];
  const unassigned = supportsWorkspace && (!projectId || projectId === internalTaskProjectId);
  const [title, setTitle] = useState(draft?.title ?? "");
  const [body, setBody] = useState(draft?.description ?? "");
  const [path, setPath] = useState(draft && selectedProject && draft.cwd !== selectedProject.path ? draft.cwd : "");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState<"save" | "start">();
  const busy = pending !== undefined;
  const [expanded, setExpanded] = useState(launch);
  const { recent, remember } = useRecentProjects(expanded ? machine?.snapshot : undefined);
  const [configured, setConfigured] = useState(launch);
  const [edited, setEdited] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  const markEdited = () => setEdited(true);
  const role = mode === "role" ? catalog?.roles.find(r => r.id === choice) : undefined;
  const { fields, execution, reset, roleOverride } = useTaskExecution(fleet, configured ? machine : undefined, draft, markEdited, role);
  const files = useTaskAttachments(fleet.connectedClient(key), draft);
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState<string>();
  // 未编辑附件时，主机沿用已保存的附件，无需等待预览。
  const attachmentCount = files.changes?.length ?? draft?.draftAttachmentCount ?? 0;
  const unsupported = attachmentCount > 0 && machine && !machine.snapshot?.capabilities?.taskAttachments;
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
    if (kind === "task" && edited) setConfirmExit(true);
    else close();
  }

  const canSave = !busy && !reading && !unsupported && !!machine && (!!selectedProject || unassigned) &&
    (!!body.trim() || attachmentCount > 0);
  const labels = { task: draft ? "编辑任务" : "新建任务", project: "添加项目" };

  async function run(action: () => Promise<unknown> | unknown, operation: "save" | "start" = "save") {
    setPending(operation);
    setError(undefined);
    try { await action(); close(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setPending(undefined); }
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

  function submitTask(start: boolean) {
    void run(() => save(start), start ? "start" : "save");
  }

  async function save(start: boolean) {
    if (!machine || !canSave || (start && !execution && !custom)) return;
    if (draft && input?.updatedAt !== draft.updatedAt) throw new Error("待办已变化，请重新打开");
    if (custom && draft?.draftAttachmentCount) throw new Error("请先移除附件并保存待办，再使用角色或团队");
    if (custom && !availableTeams) throw new Error("团队管理权限已关闭，请重新选择执行方式");
    if (custom && (!selectedProject || path.trim() || files.items.length)) throw new Error("角色和团队任务请选择主机上的项目，使用项目目录和纯文本描述");
    if (custom && (!catalog || (mode==="role" ? !role : !roster)))
      throw new Error("配置不可用，请重新选择");
    if (mode==="team" && roster && catalog) {
      if(!supportsCanvas && (!start || roster.canvas)) throw Error("请先更新主机以使用团队画布和待办");
      const team=await fleet.clientFor(key).call("team.start",{
        queued:!start||undefined,todo, projectId:selectedProject!.id,goal:body.trim(),taskTitle:title.trim()||undefined,
        mode:roster.mode, rosterId:roster.id, name:roster.name, executionPrompt:roster.executionPrompt,
        captain:roster.captain, members:resolveMembers(catalog,roster),maxParallel:roster.maxParallel,
        maxRepairs:roster.maxRepairs, workflow:roster.workflow, orgVersions:organizationVersions(catalog),
      });
      if(start)navigate?.({machineKey:key,projectId:selectedProject!.id,id:team.id});
      return;
    }
    const client = fleet.clientFor(key);
    const supported = machine.snapshot?.capabilities?.taskSettings;
    const description = body.trim() || "请查看附件";
    const task = custom ? await client.call("team.roleTask", {
      todo, projectId: selectedProject!.id, roleId: choice, title, description,
      execution: roleOverride, orgVersions: organizationVersions(catalog),
    })
      : draft ? await client.call("task.update", {
      taskId: draft.id, title, description, attachments: files.changes, projectId: selectedProject?.id ?? null,
      cwd: path.trim() || null, execution: configured ? execution : undefined,
    }) : await client.call("task.create", {
      projectId: selectedProject?.id, title: title.trim() || (supported ? undefined : Array.from(description).slice(0, 70).join("")),
      description, attachments: files.changes, cwd: path.trim() || undefined, execution: supported ? execution : undefined,
    });
    if (start && (execution || custom)) {
      try {
        await client.call("task.start", { taskId: task.id, ...(custom ? {} : execution) });
      } catch (failure) {
        setEdited(false);
        if (!draft) { setBody(""); files.setChanges([]); }
        throw new Error(`任务已加入待办，请在看板查看。启动失败：${failure instanceof Error ? failure.message : failure}`);
      }
    }
  }

  useEffect(() => {
    if (Platform.OS !== "web" || kind !== "task" || picking || confirmExit || editingTeam!==undefined) return;
    // React Native Web closes modals on keyup. The IME may have ended composition
    // by then, or consumed the keydown entirely. Require a matching plain Escape.
    let composing = false;
    let escapePressed = false;
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    const inComposition = (event: KeyboardEvent) => composing || event.isComposing || event.keyCode === 229;
    window.addEventListener("compositionstart", () => { composing = true; escapePressed = false; }, options);
    window.addEventListener("compositionend", () => { composing = false; }, options);
    window.addEventListener("keydown", (event) => {
      if (!event.repeat) escapePressed = event.key === "Escape" && !inComposition(event);
    }, options);
    window.addEventListener("keyup", (event) => {
      if (event.key !== "Escape") return;
      if (!escapePressed || inComposition(event)) event.stopPropagation();
      escapePressed = false;
    }, options);
    return () => controller.abort();
  }, [kind, picking, confirmExit, editingTeam]);

  useEffect(() => {
    if (Platform.OS !== "web" || kind !== "task" || picking || confirmExit || editingTeam!==undefined) return;
    const submit = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.repeat || event.isComposing || event.defaultPrevented) return;
      if (document.querySelectorAll('[role="dialog"]').length !== 1 || document.querySelector('[role="menu"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!canSave || (custom && !choice) || (expanded && !custom && !execution)) return;
      submitTask(expanded);
    };
    window.addEventListener("keydown", submit, true);
    return () => window.removeEventListener("keydown", submit, true);
  });

  function chooseProject(next: Project) {
    if (selectedProject?.id !== next.id) { markEdited(); setPath(""); }
    remember(next.id);
    setProjectId(next.id);
    setPicking(false);
  }

  if (picking && machine) return <ProjectPicker machine={machine} client={fleet.connectedClient(key)}
    recent={recent} selected={selectedProject?.id} close={() => setPicking(false)} choose={chooseProject} />;

  const previewing=kind==="task" && expanded && availableTeams;
  const split=previewing && mode!=="team" && width>=940;
  const preview=previewing && mode!=="team" && <TaskPreview db={catalog} mode={mode} value={choice} roleFields={role && fields}
    agent={[execution?.providerId??"自动",execution?.options?.model||"默认模型",execution?.options?.effort].filter(Boolean).join(" · ")}
    project={path||selectedProject?.path||""}/>;
  const invalidChoice = custom && (!catalog || (mode==="role" ? !role : !roster || !selectedProject || !body.trim() || files.items.length>0));
  if(editingTeam!==undefined && catalog && libraryClient)return <CanvasEditor client={libraryClient} db={catalog} roster={catalog.rosters.find(r=>r.id===editingTeam)}
    goal={body} useAfter close={()=>editTeam(undefined)} saved={(_,id)=>{chooseMode(id);markEdited();setError(undefined);editTeam(undefined);}}/>;
  return <Dialog title={previewing?"执行设置":labels[kind]} close={requestClose}
    keyboardClose={kind === "task" && !draft ? () => { if (!busy && !reading) setConfirmExit(true); } : undefined}
    maxWidth={split ? 1100 : kind === "task" ? expanded ? 720 : 600 : undefined}>
    <View style={{flexDirection:"row",gap:18,flexShrink:1,minHeight:0}}>
    <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: previewing ? Math.max(180,height-208) : 470, flexGrow: 1, flexShrink: 1, width:split?"52%":"100%" }} contentContainerStyle={{ gap: 12 }}>
      {kind === "project" && machines}
      {kind === "task" && <>
        <View style={style.section}>
          {!expanded && <Text style={style.heading}>记录想法</Text>}
          {mode==="team"&&!files.items.length?<Field label={draft?"任务描述":"任务详情"} value={body} onChange={value=>{markEdited();setBody(value)}} multiline placeholder="想做什么？希望得到什么结果？"/>:<><TaskInput add={addFiles} disabled={busy || reading || files.pending} remaining={3 - attachmentCount}
            error={unsupported ? "请更新主机 Daemon 后再保存带附件的任务" : fileError}>
            <Field label={draft ? "任务描述" : "任务详情"} value={body} onChange={(value) => { markEdited(); setBody(value); }} multiline autoFocus={!expanded} placeholder="想做什么？希望得到什么结果？" />
          </TaskInput>
          <TaskAttachments files={files} edit={editFiles} disabled={busy || reading} /></>}
          <Field label="任务标题（可选）" value={title} onChange={(value) => { markEdited(); setTitle(value); }} placeholder="留空将在执行时根据详情生成" />
        </View>
        <View style={style.section}>
          <Pressable accessibilityRole="button" accessibilityLabel="执行设置" accessibilityState={{ expanded }}
            style={style.row} onPress={() => { setConfigured(true); setExpanded(!expanded); }}>
            <Text style={style.heading}>{expanded?"项目与执行方式":"执行设置"}</Text>
            <Text numberOfLines={1} style={[style.hint, { flexShrink: 1 }]}>{expanded ? "收起 ⌃" : `${selectedProject?.name ?? "选择项目"}  ﹀`}</Text>
          </Pressable>
          {expanded && <>
            <Text style={style.choiceLabel}>机器</Text>
            {draft ? <Text style={style.hint}>{machine?.name}</Text> : machines}
            <Text style={style.choiceLabel}>项目</Text>
            {machine && <ProjectRow label="选择项目" project={selectedProject} onPress={() => setPicking(true)} />}
            {recent.length > 0 && <View style={[style.choices, { alignItems: "center" }]}>
              <Text style={style.hint}>最近项目</Text>
              {recent.map(item => {
                const active = item.id === selectedProject?.id;
                const duplicate = projects.some(other => other.id !== item.id && other.name === item.name);
                return <Pressable key={item.id} accessibilityRole="button" accessibilityState={{ selected: active }}
                  accessibilityLabel={`最近项目：${item.name} · ${item.path}`} onPress={() => chooseProject(item)}
                  style={[style.choice, { maxWidth: "100%" }, active && style.selected]}>
                  <Text numberOfLines={1} ellipsizeMode="middle" style={{ color: active ? palette.accent : palette.ink, fontSize: 13 }}>
                    {duplicate ? `${item.name} · ${item.path}` : item.name}
                  </Text>
                </Pressable>;
              })}
            </View>}
            {supportsWorkspace && selectedProject && <Button onPress={() => { markEdited(); setProjectId(""); setPath(""); }}>取消关联项目</Button>}
            {custom && !!draft?.draftAttachmentCount && <Text style={style.hint}>请先切回直接执行，移除附件并保存修改，再使用角色或团队。</Text>}
            {custom && !availableTeams && <Button onPress={()=>{setMode("agent");chooseMode("");}}>团队权限已关闭，切回单个 Agent</Button>}
            {availableTeams && <>
              <View style={style.row}>
                <Text style={style.choiceLabel}>执行方式</Text>
                {custom && (!!catalog || !!libraryError) &&
                  <Button kind="ghost" disabled={refreshing} onPress={()=>readLibrary(true)}>
                    {refreshing ? "刷新中…" : catalog ? "刷新能力库" : "重新加载能力库"}
                  </Button>}
              </View>
              <ModeTabs mode={mode} change={id=>{
                if (id===mode) return;
                setMode(id); chooseMode(""); setError(undefined); markEdited();
              }}/>
              {custom && !!libraryError && <ErrorText error={libraryError}/>}
              {custom && !catalog && !libraryError && <Text style={style.hint}>正在读取能力库…</Text>}
              {mode==="team"&&catalog&&<View style={style.row}>
                {supportsCanvas?<><Button onPress={()=>editTeam("")}>＋ 创建团队</Button>
                  {!!roster?.canvas&&<Button onPress={()=>editTeam(roster.id)}>{catalog.references?.[roster.id]?"查看团队":"编辑团队"}</Button>}</>:<Text style={style.hint}>更新主机后可以创建画布团队。</Text>}
              </View>}
              {custom && catalog && <Definitions key={mode} db={catalog} mode={mode} value={choice}
                choose={id=>{chooseMode(id);setError(undefined);markEdited();}}/>}
            </>}
            {machine && !custom && fields}
            {selectedProject && (!custom || !!path) && <Field label="已有 Git worktree（可选）" value={path} onChange={(value) => { markEdited(); setPath(value); }} placeholder="默认使用项目目录" />}
          </>}
        </View>
        {!selectedProject && <Text style={style.hint}>{custom ? "角色和团队任务需要关联项目。" : unassigned ? "未关联项目，启动后使用主机的默认任务目录。" : "请在执行设置中选择或新建项目。"}</Text>}
      </>}
      {kind === "project" && machine && <>
        <Field label="项目目录" value={path} onChange={setPath} placeholder="输入所选机器上的目录路径" />
        {key === "local" && desktopBridge && <Button onPress={() => void browse()}>浏览目录</Button>}
        <Field label="显示名称（可选）" value={title} onChange={setTitle} />
        <Button kind="primary" disabled={busy || !path.trim()} onPress={() => void run(() =>
          fleet.clientFor(key).call("project.add", { path, name: title.trim() || undefined }))}>添加项目</Button>
      </>}
      {!split && preview}
    </ScrollView>
    {split && <ScrollView key={mode+choice} style={{width:"46%",maxHeight:Math.max(180,height-208),backgroundColor:palette.canvas,borderRadius:12}}>
      {preview}
    </ScrollView>}
    </View>
    <ErrorText error={error} />
    {kind === "task" && <View style={style.actions}>
      <Button kind={expanded ? "secondary" : "primary"} disabled={!canSave || invalidChoice || (mode==="team"&&!supportsCanvas)} onPress={() => submitTask(false)}>{mode==="team" ? "加入待办" : draft ? "保存修改" : "加入待办"}</Button>
      {expanded && (mode!=="team" || roster) && <Button kind="primary" loading={pending === "start"} disabled={!canSave || invalidChoice || (!custom && !execution)}
        onPress={() => submitTask(true)}>{roster?"开始执行":"启动任务"}</Button>}
    </View>}
    {confirmExit && <Dialog confirmation title={draft ? "放弃本次修改？" : "关闭新建任务窗口？"} close={() => setConfirmExit(false)}>
      <Text style={style.confirmText}>{draft ? "未保存的修改将丢失，原待办仍会保留。" : "退出后，已填写的任务内容和执行设置将丢失。"}</Text>
      <View style={style.actions}>
        <Button kind="primary" onPress={() => setConfirmExit(false)}>继续编辑</Button>
        <Button onPress={close}>放弃并关闭</Button>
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
