import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { Project } from "@agentboard2/protocol";
import { ComposerIcon } from "./ComposerIcons";
import { desktopBridge } from "./connectionStorage";
import { preference } from "./preference";
import { defaultRecentCount, readProjectPicks, readRecentCount, recentProjects, rememberProject, type ProjectPick } from "./recentProjects";
import type { Machine } from "./useFleet";
import { Button, Dialog, ErrorText, Field, palette } from "./ui";

type HostProps = { machine: Machine; client?: BoardClient };

export const { useVisible: useRecentCount, setVisible: setRecentCount } = preference(
  "agentboard2:recent-project-count", defaultRecentCount, defaultRecentCount, readRecentCount, String,
);

export function useRecentProjects(board: Machine["snapshot"]) {
  const count = useRecentCount();
  const host = board?.host.id;
  const history = useMemo(() => preference<ProjectPick[]>(
    host && "agentboard2:recent-projects:" + host, [], [], readProjectPicks, JSON.stringify,
  ), [host]);
  const picks = history.useVisible();
  const recent = useMemo(() => board ? recentProjects(board, picks, count) : [], [board, picks, count]);
  function remember(id: string) {
    if (host && count) history.setVisible(rememberProject(picks, id));
  }
  return { recent, remember };
}

export function ProjectParentSettings({ machine, client, done }: HostProps & { done?(): void }) {
  const parent = machine.snapshot?.projectParent;
  const [path, setPath] = useState(parent ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  if (machine.status !== "online" || !client) return <ErrorText error="请先连接主机" />;
  if (!parent) return <ErrorText error="请升级主机后再设置默认项目父目录" />;

  function change(value: string) {
    setPath(value);
    setSaved(false);
    setError(undefined);
  }
  async function browse() {
    try {
      const folder = await desktopBridge?.pickFolder();
      if (folder) change(folder);
    } catch (failure) { setError(String(failure)); }
  }
  async function save() {
    if (!client) return;
    setBusy(true);
    setError(undefined);
    try {
      setPath(await client.call("project.setParent", { path: path.trim() }));
      setSaved(true);
      done?.();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { setBusy(false); }
  }
  return <View style={styles.stack}>
    <Field label="默认项目父目录" value={path} onChange={change} placeholder="主机上的绝对路径" />
    <Text style={styles.hint}>请选择 {machine.name} 上已有的目录。仅影响今后新建的项目。</Text>
    <ErrorText error={error} />
    {saved && <Text style={styles.hint}>已保存到 {machine.name}</Text>}
    <View style={styles.row}>
      {machine.key === "local" && desktopBridge && <Button disabled={busy} onPress={() => void browse()}>浏览目录</Button>}
      <Button kind="primary" disabled={busy || !path.trim() || path.trim() === parent} onPress={() => void save()}>保存目录</Button>
    </View>
  </View>;
}

export function ProjectRow({ project, selected, onPress, label }: {
  project?: Project; selected?: boolean; onPress(): void; label?: string;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label ?? project?.name}
    accessibilityState={{ selected }} onPress={onPress}
    style={({ pressed }) => [styles.project, selected && styles.selected, pressed && styles.pressed]}>
    <ComposerIcon name={selected ? "check" : "folder"} size={19} color={selected ? palette.accent : palette.muted} />
    <View style={{ flex: 1, gap: 3 }}>
      <Text numberOfLines={1} style={styles.name}>{project?.name ?? "选择项目"}</Text>
      {project && <Text numberOfLines={1} ellipsizeMode="middle" style={styles.hint}>{project.path}</Text>}
    </View>
    {label && <Text style={styles.hint}>更换 ›</Text>}
  </Pressable>;
}

export function ProjectPicker({ machine, client, selected, recent, choose, close }: HostProps & {
  selected?: string; recent: Project[]; choose(project: Project): void; close(): void;
}) {
  const [create, setCreate] = useState(false);
  const [search, setSearch] = useState("");
  const [name, setName] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const parent = machine.snapshot?.projectParent;
  const query = search.trim().toLowerCase();
  const projects = machine.snapshot?.projects ?? [];
  const matches = query ? projects.filter(item =>
    item.name.toLowerCase().includes(query) || item.path.toLowerCase().includes(query))
    : projects.filter(item => !recent.some(project => project.id === item.id));
  const row = (project: Project) => <ProjectRow key={project.id} project={project}
    selected={selected === project.id} onPress={() => choose(project)} />;

  async function submit() {
    if (!client || !parent || busy) return;
    setBusy(true);
    setError(undefined);
    try { choose(await client.call("project.create", { name: name.trim(), parent })); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  }
  return <Dialog title="选择项目" subtitle={machine.name} maxWidth={650} close={() => { if (!busy) close(); }}>
    <View style={styles.row}>
      {["已有项目", "新建项目"].map((tab, index) => {
        const active = create === (index === 1);
        return <Pressable key={tab} accessibilityRole="tab" accessibilityState={{ selected: active }} disabled={busy}
          style={[styles.tab, active && styles.selected]} onPress={() => setCreate(index === 1)}>
          <Text style={[styles.name, active && { color: palette.accent }]}>{tab}</Text>
        </Pressable>;
      })}
    </View>
    {!create && <View style={styles.search}>
      <ComposerIcon name="search" size={18} />
      <TextInput accessibilityLabel="搜索项目" placeholder="按项目名称或路径搜索…" placeholderTextColor={palette.muted}
        autoCapitalize="none" value={search} onChangeText={setSearch} style={styles.input} />
    </View>}
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flexShrink: 1, maxHeight: 490 }} contentContainerStyle={styles.stack}>
      {!create ? <>
        {!query && recent.length > 0 && <>
          <Text style={styles.hint}>最近项目</Text>
          {recent.map(row)}
          {matches.length > 0 && <Text style={styles.hint}>其他项目</Text>}
        </>}
        {matches.map(row)}
        {!matches.length && (query || !recent.length) &&
          <Text style={styles.hint}>{query ? "没有匹配的项目" : "暂无项目，切换到「新建项目」即可创建。"}</Text>}
      </>
        : !parent ? <ErrorText error="请升级主机后再新建项目" /> : <>
          <Field label="项目名称" value={name} onChange={(value) => { setName(value); setError(undefined); }}
            autoFocus placeholder="输入项目名" />
          <View style={styles.row}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.name}>默认项目父目录</Text>
              <Text selectable style={styles.hint}>{parent}</Text>
            </View>
            <Button disabled={busy} onPress={() => setEditing(!editing)}>{editing ? "取消修改" : "修改目录"}</Button>
          </View>
          {editing && <ProjectParentSettings machine={machine} client={client} done={() => setEditing(false)} />}
          <ErrorText error={error} />
          <Button kind="primary" disabled={!client || !name.trim() || busy || editing}
            onPress={() => void submit()}>{busy ? "正在创建…" : "创建并选择"}</Button>
        </>}
    </ScrollView>
  </Dialog>;
}

const styles = StyleSheet.create({
  stack: { gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" },
  project: { flexDirection: "row", alignItems: "center", gap: 12, padding: 13, borderRadius: 10,
    borderWidth: 1, borderColor: palette.edge },
  tab: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 8, borderWidth: 1, borderColor: palette.edge },
  selected: { backgroundColor: palette.accentSoft, borderColor: palette.accent },
  pressed: { opacity: 0.7 },
  name: { color: palette.ink, fontWeight: "600", fontSize: 14 },
  hint: { color: palette.muted, fontSize: 13, lineHeight: 18 },
  search: { flexDirection: "row", gap: 8, alignItems: "center", borderWidth: 1, borderColor: palette.edge,
    borderRadius: 9, paddingHorizontal: 12 },
  input: { flex: 1, minWidth: 0, paddingVertical: 11, color: palette.ink, fontSize: 14 },
});
