import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { Project } from "@agentboard2/protocol";
import type { Machine } from "./useFleet";
import { desktopBridge } from "./connectionStorage";
import { Button, Dialog, ErrorText, Field, palette } from "./ui";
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

function ProjectSelector({ projects, id, setId }: { projects: Project[]; id: string; setId(id: string): void }) {
  return <ChoiceList selected={id} onChange={setId} options={projects.map(({ id, name }) => ({ id, label: name }))} />;
}

export function BoardForm({ kind, fleet, machine: requested, project, close, pairingLink }: {
  kind: FormName; fleet: Fleet; machine?: Machine; project?: Project; close(): void; pairingLink?: string;
}) {
  const online = fleet.machines.filter((machine) => machine.status === "online");
  const [key, setKey] = useState((requested?.status === "online" ? requested : online[0])?.key ?? "");
  const machine = online.find((item) => item.key === key);
  const [projectId, setProjectId] = useState(project?.id ?? "");
  const projects = machine?.snapshot?.projects ?? [];
  const selectedProject = projects.find((item) => item.id === projectId) ?? projects[0];
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [path, setPath] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const labels = { task: "新建任务", project: "添加项目", relay: "连接远程机器" };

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

  return <Dialog title={labels[kind]} close={close}>
    <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 470, flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ gap: 12 }}>
      {kind !== "relay" && (
        online.length ? <ChoiceList selected={key} onChange={setKey}
          options={online.map(({ key, name }) => ({ id: key, label: name }))} />
        : <Text style={style.hint}>连接机器后可以在这里配置项目、任务和 Provider。</Text>
      )}
      {kind === "task" && machine && <>
        <ProjectSelector projects={projects} id={selectedProject?.id ?? ""} setId={setProjectId} />
        {!selectedProject && <Text style={style.hint}>先在这台机器添加一个项目。</Text>}
        <Field label="任务标题" value={title} onChange={setTitle} placeholder="例如：修复导出报表的日期格式" />
        <Field label="任务描述" value={body} onChange={setBody} multiline placeholder="描述目标与验收条件" />
        <Field label="已有 Git worktree（可选）" value={path} onChange={setPath} placeholder="默认使用项目目录" />
        <Button kind="primary" disabled={busy || !selectedProject || !title.trim() || !body.trim()} onPress={() => {
          if (!selectedProject) return;
          void run(() => fleet.clientFor(key).call("task.create", {
            projectId: selectedProject.id, title, description: body, cwd: path.trim() || undefined,
          }));
        }}>加入待办</Button>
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
  </Dialog>;
}

const style = StyleSheet.create({
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  choice: { borderRadius: 7, borderWidth: 1, borderColor: palette.edge, paddingHorizontal: 9, paddingVertical: 7 },
  selected: { backgroundColor: palette.accentSoft, borderColor: "#c8c5ff" },
  choiceLabel: { color: palette.ink, fontWeight: "600", fontSize: 14 },
  hint: { color: palette.muted, fontSize: 13 },
  machine: { flexDirection: "row", alignItems: "center", gap: 10, borderTopColor: palette.edge, borderTopWidth: 1, paddingTop: 10 },
});
