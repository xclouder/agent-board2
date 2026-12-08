import { useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { logicalProjectId, type Project } from "@agentboard2/protocol";
import { ComposerIcon } from "./ComposerIcons";
import { desktopBridge } from "./connectionStorage";
import { ChoiceList } from "./forms";
import { Button, Dialog, ErrorText, Field, palette } from "./ui";
import type { Machine, useFleet } from "./useFleet";

type Fleet = ReturnType<typeof useFleet>;

function locationKey(project: Project, host: Machine) {
  return logicalProjectId(project, host.snapshot?.host.id ?? host.key);
}

export function ProjectLocations({ project, machine, fleet, close }: { project: Project; machine: Machine; fleet: Fleet; close(): void }) {
  const logicalId = locationKey(project, machine);
  const [targetKey, setTargetKey] = useState<string>();
  const [mode, setMode] = useState<"existing" | "folder">("existing");
  const [existing, setExisting] = useState<string>();
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const pending = useRef(false);
  const target = fleet.machines.find(({ key }) => key === targetKey);
  const available = target?.snapshot?.projects.filter((item) => locationKey(item, target) !== logicalId) ?? [];
  const selected = available.find(({ id }) => id === existing);
  const groups = new Map<string, { name: string; locations: number }>();
  for (const host of fleet.machines) {
    for (const candidate of host.snapshot?.projects ?? []) {
      const key = locationKey(candidate, host);
      const group = groups.get(key) ?? { name: candidate.name, locations: 0 };
      if (!candidate.logicalId) group.name = candidate.name;
      group.locations++;
      groups.set(key, group);
    }
  }
  function priorGroup(item: Project, host: Machine) {
    const group = groups.get(locationKey(item, host));
    return item.logicalId || (group?.locations ?? 0) > 1 ? group?.name : undefined;
  }

  function selectHost(key: string, hasProjects: boolean) {
    setTargetKey(key);
    setMode(hasProjects ? "existing" : "folder");
    setExisting(undefined);
    setPath("");
    setError(undefined);
  }

  async function save(action: () => Promise<unknown>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await action();
      setTargetKey(undefined);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function pickFolder() {
    try {
      const result = await desktopBridge?.pickFolder();
      if (result) setPath(result);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }

  return <Dialog title="项目位置" subtitle={project.name} maxWidth={550} close={() => { if (!busy) close(); }}>
    <ScrollView keyboardShouldPersistTaps="handled" style={styles.scroll} contentContainerStyle={styles.locations}>
      {fleet.machines.map((host) => {
        const matches = host.snapshot?.projects.filter((item) => locationKey(item, host) === logicalId) ?? [];
        const editable = host.status === "online" && host.snapshot?.capabilities?.projectAssociations === true;
        return <View key={host.key} style={styles.host}>
          <View style={styles.hostTitle}>
            <ComposerIcon name="computer" size={15} />
            <Text style={styles.heading}>{host.name}</Text>
            {host.status !== "online" && <Text style={styles.hint}>{host.status === "connecting" ? "连接中" : "离线"}</Text>}
          </View>
          {matches.map((item) => <View key={item.id} style={styles.location}>
            <View style={styles.details}>
              <Text style={styles.name}>{item.name}</Text>
              <Text selectable style={styles.hint}>{item.path}</Text>
            </View>
            {item.logicalId && <Button kind="ghost" label={`解除关联 ${item.name}`} disabled={busy || !editable}
              onPress={() => void save(() => fleet.clientFor(host.key).call("project.associate", {
                projectId: item.id, logicalId: null, expectedLogicalId: logicalId,
              }))}>
              解除关联
            </Button>}
          </View>)}
          {!matches.length && <Text style={styles.hint}>{host.snapshot ? "尚未设置项目位置" : "项目位置暂不可用"}</Text>}
          {editable && targetKey !== host.key && <View style={styles.action}>
            <Button label={`在 ${host.name} 添加位置`} disabled={busy}
              onPress={() => selectHost(host.key, Boolean(host.snapshot?.projects.some((item) => locationKey(item, host) !== logicalId)))}>
              添加位置
            </Button>
          </View>}
        </View>;
      })}
      {target && <View style={styles.editor}>
        <Text style={styles.heading}>{target.name}</Text>
        <ChoiceList selected={mode} onChange={(id) => setMode(id === "folder" ? "folder" : "existing")}
          options={[{ id: "existing", label: "已有项目" }, { id: "folder", label: "已有目录" }]} />
        {mode === "existing" ? available.length > 0 ? <ChoiceList selected={selected?.id ?? ""} onChange={setExisting}
          options={available.map((item) => {
            const current = priorGroup(item, target);
            return { id: item.id, label: `${item.name} · ${item.path}${current ? ` · 项目 ${current}` : ""}` };
          })} /> :
          <Text style={styles.hint}>这台主机没有可选的已登记项目。</Text> : <>
          <Field label="项目目录" value={path} onChange={setPath} placeholder="输入这台主机上的目录路径" />
          {target.key === "local" && desktopBridge && <View style={styles.action}>
            <Button disabled={busy} onPress={() => void pickFolder()}>浏览目录</Button>
          </View>}
        </>}
        <View style={styles.action}>
          <Button kind="primary" disabled={busy || target.status !== "online" || (mode === "existing" ? !selected : !path.trim())}
            onPress={() => void save(async () => {
              const client = fleet.clientFor(target.key);
              if (mode === "existing" && selected) {
                await client.call("project.associate", { projectId: selected.id, logicalId, expectedLogicalId: locationKey(selected, target) });
              } else if (mode === "folder") {
                await client.call("project.add", { path, logicalId, name: project.name });
              }
            })}>{mode === "existing" && selected && priorGroup(selected, target) ? "移动此位置" : "关联到此项目"}</Button>
          <Button kind="ghost" disabled={busy} onPress={() => setTargetKey(undefined)}>取消</Button>
        </View>
      </View>}
      <ErrorText error={error} />
    </ScrollView>
  </Dialog>;
}

const styles = StyleSheet.create({
  scroll: { maxHeight: 430, flexGrow: 0 },
  locations: { gap: 10 },
  host: { borderWidth: 1, borderColor: palette.edge, borderRadius: 8, gap: 8, padding: 10 },
  hostTitle: { flexDirection: "row", alignItems: "center", gap: 7 },
  heading: { fontSize: 14, color: palette.ink, fontWeight: "600" },
  location: { flexDirection: "row", alignItems: "center", gap: 8 },
  details: { minWidth: 0, flex: 1, gap: 3 },
  name: { fontSize: 13, color: palette.ink },
  hint: { fontSize: 12, color: palette.muted },
  action: { flexDirection: "row", gap: 8 },
  editor: { backgroundColor: palette.canvas, borderRadius: 8, padding: 10, gap: 9 },
});
