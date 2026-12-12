import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { internalTaskProjectId, type AgentOption, type Project, type Task, type TaskOptions } from "@agentboard2/protocol";
import { ChoiceList } from "./forms";
import { Button, Dialog, ErrorText, Field, palette } from "./ui";
import type { Machine, useFleet } from "./useFleet";

type Fleet = ReturnType<typeof useFleet>;
type OptionsResult = { query: string; data?: TaskOptions; error?: string };

function ExecutionChoice({ label, option, value, change }: {
  label: string; option?: AgentOption; value?: string | null; change(value: string | null): void;
}) {
  return <View style={styles.section}>
    <Text style={styles.label}>{label}</Text>
    <ChoiceList options={option?.choices ?? [{ id: "", label: `使用默认${label}` }]}
      selected={value === null ? "" : value ?? "__unselected__"} onChange={(id) => change(id || null)} />
  </View>;
}

function validChoice(option: AgentOption | undefined, value: string | null | undefined) {
  return option ? option.choices.some(({ id }) => id === value) : value === null;
}

export function TaskEditor({ fleet, machine: requested, project, task, close, openConversation }: {
  fleet: Fleet; machine?: Machine; project?: Project; task?: Task; close(): void;
  openConversation(machine: string, task: Task): void;
}) {
  const online = fleet.machines.filter(({ status }) => status === "online");
  const [machineKey, setMachineKey] = useState((task ? requested : requested?.status === "online" ? requested : online[0])?.key ?? "");
  const machine = fleet.machines.find(({ key }) => key === machineKey) ?? (!machineKey ? online[0] : undefined);
  const key = machine?.key;
  const connected = machine?.status === "online";
  const supported = machine?.snapshot?.capabilities?.taskEditing === true;
  const optionalTitle = machine?.snapshot?.capabilities?.optionalTaskTitle === true;
  const projects = machine?.snapshot?.projects ?? [];
  const initialProject = task?.projectId ?? (machineKey === requested?.key ? project?.id : undefined);
  const [projectId, setProjectId] = useState(initialProject === internalTaskProjectId ? "" : initialProject ?? "");
  const [cwd, setCwd] = useState(task && project && task.cwd !== project.path ? task.cwd : "");
  const [title, setTitle] = useState(task?.title ?? "");
  const [description, setDescription] = useState(task?.description ?? "");
  const [providerId, setProviderId] = useState(task?.execution?.providerId ?? "");
  const [model, setModel] = useState(task?.execution?.model);
  const [effort, setEffort] = useState(task?.execution?.effort);
  const [expanded, setExpanded] = useState(Boolean(task?.execution));
  const [saved, setSaved] = useState(task);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string>();
  const [options, setOptions] = useState<OptionsResult>();
  const [modelOptions, setModelOptions] = useState<OptionsResult>();
  const [refresh, setRefresh] = useState(0);
  const access = useRef(fleet);
  access.current = fleet;
  const current = machine?.snapshot?.tasks.find(({ id }) => id === saved?.id) ?? saved;
  const todo = !current || current.stage === "todo";
  const showExecution = expanded || (todo && connected && !supported);
  const locked = Boolean(current?.active || current?.terminal?.active);
  const canEdit = supported && !locked;
  const providers = machine?.snapshot?.providers.filter(({ enabled }) => enabled) ?? [];
  const legacyProject = projectId || projects[0]?.id;
  const legacyProvider = providerId || providers.find(({ default: primary }) => primary)?.id || providers[0]?.id;
  const workingPath = projectId ? cwd.trim() || undefined : undefined;
  const providerAvailable = providers.some(({ id }) => id === providerId);
  const query = JSON.stringify([key, projectId, workingPath, providerId, refresh]);
  const catalog = options?.query === query ? options : undefined;
  const validModel = !!catalog?.data && validChoice(catalog.data.model, model);
  const knownEfforts = catalog?.data?.modelEfforts?.find((entry) => entry.model === model);
  const requestedModel = validModel && !knownEfforts && model && model !== catalog?.data?.model?.current ? model : undefined;
  const modelQuery = JSON.stringify([query, requestedModel]);
  const selectedOptions = modelOptions?.query === modelQuery ? modelOptions : undefined;
  const effortOption = requestedModel ? selectedOptions?.data?.effort : knownEfforts ? knownEfforts.effort : catalog?.data?.effort;
  const effortReady = validModel && (!requestedModel || !!selectedOptions?.data);
  const request = !catalog ? query : requestedModel && !selectedOptions ? modelQuery : undefined;

  useEffect(() => {
    if (!expanded || !todo || !supported || !connected || !key || !providerAvailable || !request) return;
    const setResult = request === query ? setOptions : setModelOptions;
    let active = true;
    const timer = setTimeout(() => {
      void access.current.clientFor(key).call("task.options", {
        projectId: projectId || undefined, cwd: workingPath, providerId, model: requestedModel,
      }).then((data) => { if (active) setResult({ query: request, data }); })
        .catch((failure: unknown) => {
          if (active) setResult({ query: request, error: failure instanceof Error ? failure.message : String(failure) });
        });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [expanded, todo, supported, connected, key, providerAvailable, projectId, workingPath, providerId, query, request, requestedModel]);

  const canSave = Boolean(connected && !busy && !locked && description.trim() &&
    (supported || (!current && legacyProject && (optionalTitle || title.trim()))));
  const canStart = supported
    ? canSave && providerAvailable && effortReady && validChoice(effortOption, effort)
    : connected && !busy && Boolean(current && legacyProvider);

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try { await action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  }

  async function save(start: boolean) {
    if (!key) return;
    const client = fleet.clientFor(key);
    if (start && !supported && current) {
      openConversation(key, await client.call("task.start", { taskId: current.id, providerId: legacyProvider }));
      return;
    }
    const details = { title: title.trim() || undefined, description };
    const workspace = supported ? {
      projectId: projectId || undefined, cwd: workingPath, execution: providerId ? { providerId, model, effort } : null,
    } : { projectId: legacyProject, cwd: cwd.trim() || undefined };
    const updated = current
      ? await client.call("task.update", {
        taskId: current.id, ...details,
        ...(todo && { ...workspace, projectId: projectId || null, cwd: workingPath ?? null }),
      })
      : await client.call("task.create", { ...details, ...workspace });
    setSaved(updated);
    if (start) openConversation(key, await client.call("task.start", { taskId: updated.id }));
    else close();
  }

  return <Dialog title={current ? "任务详情" : "新建任务"} close={() => { if (!busy) close(); }}>
    <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 510, flexShrink: 1 }} contentContainerStyle={styles.body}>
      <Text style={styles.heading}>关键信息</Text>
      <Field label="任务描述" value={description} onChange={setDescription} multiline
        readOnly={busy || (!!current && !canEdit)} placeholder="记录任务内容" />
      {!connected && <Text style={styles.hint}>连接任务主机后可保存和执行。</Text>}
      {connected && !supported && <Text style={styles.hint}>更新任务主机后可使用快速记录和执行设置。</Text>}
      <Button onPress={() => setExpanded(!expanded)} label={showExecution ? "收起执行设置" : "展开执行设置"}
        disabled={todo && connected && !supported}>
        {showExecution ? "▾ 执行设置" : "▸ 执行设置"}
      </Button>
      {showExecution && <Field label={supported || optionalTitle ? "任务标题（可选）" : "任务标题"} value={title} onChange={setTitle}
        readOnly={busy || (!!current && !canEdit)} placeholder="简要概括任务" />}
      {todo && showExecution && <>
        {!current && (online.length > 1 || (!connected && online.length > 0)) && <View style={styles.section}>
          <Text style={styles.label}>执行机器</Text>
          <ChoiceList options={online.map(({ key, name }) => ({ id: key, label: name }))} selected={key ?? ""}
            onChange={(next) => {
              if (busy || next === key) return;
              setMachineKey(next); setProjectId(""); setCwd(""); setProviderId(""); setModel(undefined); setEffort(undefined);
            }} />
        </View>}
        {(!current || supported) && <View style={styles.section}>
          <Text style={styles.label}>{supported ? "项目（可选）" : "项目"}</Text>
          <ChoiceList selected={supported ? projectId : legacyProject ?? ""} onChange={(id) => {
            if (!busy && projectId !== id) { setProjectId(id); setCwd(""); }
          }} options={[
            ...(supported ? [{ id: "", label: "不选择项目" }] : []),
            ...projects.map(({ id, name }) => ({ id, label: name })),
          ]} />
        </View>}
        {(supported ? projectId : legacyProject && !current) &&
          <Field label="已有 Git worktree（可选）" value={cwd} onChange={setCwd} readOnly={busy} placeholder="默认使用项目目录" />}
        {(supported || current) && <View style={styles.section}>
          <Text style={styles.label}>Provider</Text>
          <ChoiceList selected={supported ? providerId : legacyProvider ?? ""} onChange={(id) => {
            if (!busy && id !== providerId) { setProviderId(id); setModel(undefined); setEffort(undefined); }
          }} options={providers.map(({ id, name }) => ({ id, label: name }))} />
          {!providers.length && <Text style={styles.hint}>请先在设置中启用 Provider。</Text>}
        </View>}
        {supported && connected && providerAvailable && (catalog?.data ? <>
          <ExecutionChoice label="模型" option={catalog.data.model} value={model}
            change={(value) => { if (!busy && value !== model) { setModel(value); setEffort(undefined); } }} />
          {effortReady && <ExecutionChoice label="推理强度" option={effortOption}
            value={effort} change={(value) => { if (!busy) setEffort(value); }} />}
          {requestedModel && !selectedOptions && <Text style={styles.hint}>正在加载推理强度…</Text>}
          {selectedOptions?.error && <>
            <ErrorText error={selectedOptions.error} />
            <Button onPress={() => setModelOptions(undefined)}>重新加载推理强度</Button>
          </>}
        </> : catalog?.error ? <>
          <ErrorText error={catalog.error} />
          <Button onPress={() => { setModel(undefined); setEffort(undefined); setRefresh((value) => value + 1); }}>重新加载选项</Button>
        </> : <Text style={styles.hint}>正在加载模型和推理选项…</Text>)}
      </>}
    </ScrollView>
    <ErrorText error={error} />
    {confirmDelete && <Text style={styles.hint}>删除此任务及其在看板中的对话记录？</Text>}
      <View style={styles.actions}>
        {canEdit && current && <Button disabled={busy || !connected} onPress={() => {
          if (!confirmDelete) { setConfirmDelete(true); return; }
          if (key) void act(async () => {
            await fleet.clientFor(key).call("task.delete", { taskId: current.id });
            close();
          });
        }}>{confirmDelete ? "确认删除" : "删除任务"}</Button>}
        {confirmDelete && <Button disabled={busy} onPress={() => setConfirmDelete(false)}>取消删除</Button>}
        {!confirmDelete && <>
          {(!current || supported) && <Button kind="primary" disabled={!canSave} onPress={() => void act(() => save(false))}>
            {current ? "保存修改" : "加入待办"}
          </Button>}
          {todo && (expanded || !supported) && (supported || current) &&
            <Button disabled={!canStart} onPress={() => void act(() => save(true))}>启动任务</Button>}
          {!todo && current && key && <Button disabled={busy} onPress={() => openConversation(key, current)}>打开执行对话</Button>}
        </>}
      </View>
  </Dialog>;
}

const styles = StyleSheet.create({
  body: { gap: 12, paddingBottom: 2 },
  section: { gap: 6 },
  heading: { fontSize: 15, fontWeight: "700", color: palette.ink },
  label: { fontSize: 13, fontWeight: "600", color: palette.ink },
  hint: { fontSize: 13, color: palette.secondary },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
