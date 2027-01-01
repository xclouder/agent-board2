import { Slot, useEntries } from "./client/Slot";
import { resolveEntries, type TaskView } from "./client/slots";
import { useLayout } from "./client/LayoutContext";
import { themes } from "./client/layout";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { Project, Task } from "@agentboard2/protocol";
import { shortTokens } from "./tokenUsage";
import { chatDraftKey, readDraft } from "./chatDrafts";
import { ComposerIcon } from "./ComposerIcons";
import type { WorkspaceScope as Scope } from "./workspaceHistory";
import { useTaskExecution } from "./forms";
import { TaskAttachments, useTaskAttachments } from "./TaskAttachments";
import { canManageTeams, TeamNavigation, visibleBoardTasks } from "./teamNavigation";
import { Button, canFinishTask, Dialog, ErrorText, Field, palette, stageStyle, taskDisplayStage, type TaskDisplayStage } from "./ui";
import { useFleet, type Machine } from "./useFleet";
import { preference } from "./preference";
import { ContextMenuButton, styles } from "./WorkbenchUI";

export type Selection = { machine: string; task: string };
export type Card = { task: Task; machine: Machine; project?: Project };
type Fleet = ReturnType<typeof useFleet>;
const date = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const localKeyTasks = preference<ReadonlySet<string>>("agentboard2:key-tasks", new Set(), new Set(), raw => {
  const entries: unknown = JSON.parse(raw);
  return new Set(Array.isArray(entries) ? entries.filter(key => typeof key === "string") : []);
}, keys => JSON.stringify([...keys]));
const boardColumns = ["todo", "running", "waiting", "review", "done"] as const satisfies readonly TaskDisplayStage[];

export function useBoard(fleet: Fleet, scope?: Scope) {
  const [column, setColumn] = useState<TaskDisplayStage>("todo");
  const [filter, setFilter] = useState("");
  const [keyOnly, setKeyOnly] = useState(false);
  const marked = localKeyTasks.useVisible();
  const [markError, setMarkError] = useState<string>();
  async function finishTask({ machine, task }: Card) {
    setMarkError(undefined);
    try {
      if (await readDraft(chatDraftKey(machine.key, task.id))) {
        setMarkError("请先打开任务并处理未发送的草稿");
        return;
      }
      await fleet.clientFor(machine.key).call("task.finish", { taskId: task.id, fromWaiting: task.stage === "running" });
    } catch (failure) {
      setMarkError(failure instanceof Error ? failure.message : String(failure));
    }
  }
  async function toggleKeyTask({ machine, task, key, active }: Card & { key: string; active: boolean }) {
    setMarkError(undefined);
    if (!machine.snapshot?.capabilities?.keyTasks) {
      const next = new Set(marked);
      if (!next.delete(key)) next.add(key);
      localKeyTasks.setVisible(next);
      return;
    }
    try {
      await fleet.clientFor(machine.key).call("task.setKey", { taskId: task.id, keyTask: !active });
    } catch {
      setMarkError("关键标记同步失败，请检查连接后重试");
    }
  }
  const taskIndex = useMemo(() => fleet.machines.map(machine => {
    const visible = visibleBoardTasks(machine);
    const counts = new Map<string, number>();
    for (const task of visible) counts.set(task.projectId, (counts.get(task.projectId) ?? 0) + 1);
    return { machine, visible, counts };
  }), [fleet.machines]);
  const imported = useRef(new WeakMap<object, Set<string>>());
  useEffect(() => {
    if (!marked.size) return;
    for (const { machine, visible } of taskIndex) {
      if (machine.status !== "online" || !machine.snapshot?.capabilities?.keyTasks) continue;
      const client = fleet.connectedClient(machine.key);
      if (!client) continue;
      const attempted = imported.current.get(client) ?? new Set<string>();
      imported.current.set(client, attempted);
      for (const task of visible) {
        if (task.keyTask !== undefined || attempted.has(task.id) ||
            !marked.has(JSON.stringify([machine.snapshot.host.id, task.id]))) continue;
        attempted.add(task.id);
        void client.call("task.setKey", { taskId: task.id, keyTask: true, ifUnset: true })
          .catch(() => setMarkError("旧关键标记同步失败，请重新连接看板"));
      }
    }
  }, [taskIndex, marked]);
  const cards = useMemo(() => taskIndex.flatMap(({machine, visible}) => {
    if (scope && scope.machine !== machine.key) return [];
    return visible.flatMap((task) => {
      if (scope?.project && scope.project !== task.projectId) return [];
      const key = JSON.stringify([machine.snapshot?.host.id ?? machine.key, task.id]);
      const active = task.keyTask ?? marked.has(key);
      if (keyOnly && !active) return [];
      const project = machine.snapshot?.projects.find((item) => item.id === task.projectId);
      const searchable = [task.title, task.description, task.source?.label, task.source?.pluginId, task.source?.status, task.source?.priority, task.teamMain?.label, task.roleLabel, task.teamNode?.name, task.teamNode?.goal, project?.name, machine.name]
        .filter(Boolean).join(" ").toLowerCase();
      return searchable.includes(filter.trim().toLowerCase()) ? [{ task, machine, project, key, active }] : [];
    });
  }).sort((a, b) => b.task.updatedAt.localeCompare(a.task.updatedAt)), [taskIndex, scope, filter, keyOnly, marked]);
  const cardsByColumn = useMemo(() => {
    const columns: Record<TaskDisplayStage, typeof cards> = { todo: [], running: [], waiting: [], review: [], done: [] };
    for (const card of cards) columns[taskDisplayStage(card.task)].push(card);
    return columns;
  }, [cards]);
  return { filter, setFilter, column, setColumn, keyOnly, setKeyOnly, markError, cards, cardsByColumn,
    finishTask, toggleKeyTask, taskIndex };
}

export function TaskBoard({ model, compact, denseBoard, title, noMachines, openAccount, create, act, open }: {
  model: ReturnType<typeof useBoard>;
  compact: boolean; denseBoard: boolean; title: string; noMachines: boolean;
  openAccount(): void; create(): void; act(kind: "edit" | "delete", item: Card): void; open(item: Card): void;
}) {
  const { filter, setFilter, column, setColumn, keyOnly, setKeyOnly, markError, cards, cardsByColumn,
    finishTask, toggleKeyTask } = model;
  const { config } = useLayout();
  const keyFilter = <Pressable accessibilityRole="checkbox" accessibilityLabel="只看关键任务" accessibilityState={{ checked: keyOnly }}
    onPress={() => setKeyOnly(value => !value)}
    style={[styles.keyFilter, keyOnly && { backgroundColor: palette.accentSoft, borderColor: palette.accent }]}>
    <Text style={[styles.searchLabel, keyOnly && { color: palette.accent }]}>{keyOnly ? "★" : "☆"} 只看关键任务</Text>
  </Pressable>;

  const taskSearch = <View style={[styles.searchBox, compact && { flex: 1, minWidth: 0 }]}>
    <TextInput accessibilityLabel="筛选任务" value={filter} onChangeText={setFilter} placeholder="标题或项目"
      autoCapitalize="none" autoCorrect={false} returnKeyType="search" placeholderTextColor={palette.muted}
      style={[styles.searchInput, compact && { width: "100%", fontSize: 16 }, compact && !!filter && { paddingRight: 38 }]} />
    <View pointerEvents="none" style={styles.searchIcon}>
      <ComposerIcon name="search" color={palette.muted} size={17} />
    </View>
    {compact && !!filter && <Pressable accessibilityRole="button" accessibilityLabel="清除任务搜索"
      onPress={() => setFilter("")} style={styles.clearSearch}>
      <ComposerIcon name="close" color={palette.muted} size={17} />
    </Pressable>}
  </View>;
  return <>
    <View style={[styles.boardHeader, compact && styles.compactBoardHeader]}>
      <View style={{ flex: 1 }}>
        <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, compact && styles.compactTitle]}>
          {title}
        </Text>
        <Text style={styles.summary}>{cards.length} 项任务</Text>
      </View>
      <Slot name="board.toolbar" value={{ compact, filter, setFilter, create }} />
      {!compact && keyFilter}
      {compact ? (
        noMachines
          ? <Button kind="primary" onPress={openAccount}>多设备互联</Button>
          : <Button kind="primary" label="新建任务" onPress={create}>＋ 新建任务</Button>
      ) : <View style={styles.searchRow}>
        {!denseBoard && <Text style={styles.searchLabel}>筛选任务</Text>}
        {taskSearch}
      </View>}
    </View>
    {compact && <View style={styles.compactFilters}>{taskSearch}{keyFilter}</View>}
    <ErrorText error={markError} />
    {compact && <View style={styles.tabs}>
      {boardColumns.map((stage) => <Pressable key={stage} accessibilityRole="button" accessibilityLabel={stageStyle[stage].title}
        accessibilityState={{ selected: stage === column }} onPress={() => setColumn(stage)}
        style={[styles.tab, stage === column && { backgroundColor: stageStyle[stage].soft }]}>
        <Text style={[styles.tabLabel, stage === column && { color: stageStyle[stage].color }]}>
          {stageStyle[stage].title}
        </Text>
        <Text style={[styles.tabCount, stage === column && { color: stageStyle[stage].color }]}>{cardsByColumn[stage].length}</Text>
      </Pressable>)}
    </View>}
    <View style={[styles.columns, { gap: config.spacing }, denseBoard && styles.denseColumns, compact && styles.compactColumns]} accessibilityLabel="全局任务看板">
      {(compact ? [column] : boardColumns).map((stage) => {
        const theme = stageStyle[stage];
        const items = cardsByColumn[stage];
        return <Slot key={stage} name="board.column" value={{ stage, items }}>
          <View style={styles.column} testID={`task-column-${stage}`}>
          <View style={[styles.columnHeader, denseBoard && styles.denseColumnHeader]}>
            <View style={[styles.dot, { backgroundColor: theme.color }]} />
            <Text accessibilityRole="header" style={[styles.columnTitle, denseBoard && { fontSize: 13 }]}>{theme.title}</Text>
            <View style={[styles.count, { backgroundColor: theme.soft }]}>
              <Text style={[styles.countText, { color: theme.color }]}>{items.length}</Text>
            </View>
          </View>
          <ScrollView nativeID={`board-task-list-${stage}`} style={{ flex: 1 }}
            contentContainerStyle={[styles.columnBody, denseBoard && { paddingHorizontal: 4 }]}>
            {items.length ? items.map((item) => {
              const value: TaskView = {
                task: item.task, machine: item.machine, project: item.project, active: item.active,
                dense: denseBoard, finish: () => void finishTask(item),
                act: kind => act(kind, item), open: () => open(item), toggleKey: () => void toggleKeyTask(item),
              };
              return <View key={item.key}>
                <Slot name="board.card" value={value}><TaskCard {...value} /></Slot>
                <Slot name="task.actions" value={value} />
              </View>;
            }) : <View style={styles.empty}><Text style={styles.emptyText}>{keyOnly || filter.trim() ? "无匹配项" : theme.empty}</Text></View>}
          </ScrollView>
          </View>
        </Slot>;
      })}
    </View>
  </>;
}

export function TaskActionDialog({ action, fleet, close }: {
  action: { kind: "edit" | "delete"; item: Card }; fleet: Fleet; close(): void;
}) {
  const { kind, item: { machine, task } } = action;
  const editing = kind === "edit";
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function submit() {
    setBusy(true);
    setError(undefined);
    try {
      const client = fleet.clientFor(machine.key);
      if (editing) await client.call("task.update", { taskId: task.id, title, description });
      else await client.call("task.delete", { taskId: task.id });
      close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { setBusy(false); }
  }
  return <Dialog title={editing ? "编辑任务" : "删除任务"} close={() => { if (!busy) close(); }} confirmation={!editing}>
    {editing ? <>
      <Field label="任务描述" value={description} onChange={setDescription} multiline />
      <Field label={task.stage === "todo" ? "任务标题（可选）" : "任务标题"} value={title} onChange={setTitle} />
    </> : <>
      <Text style={styles.cardTitle}>{task.title || "未标记任务"}</Text>
      <Text style={styles.cardDescription}>将删除此任务及其在看板中的对话记录。</Text>
    </>}
    <ErrorText error={error} />
    <View style={styles.removeActions}>
      <Button disabled={busy} onPress={close}>取消</Button>
      <Button kind="primary" disabled={busy || (editing && ((task.stage !== "todo" && !title.trim()) || !description.trim()))}
        onPress={() => void submit()}>{editing ? "保存修改" : "确认删除"}</Button>
    </View>
  </Dialog>;
}

export function KeyAction({ active, toggleKey, task, machine, dense }: TaskView) {
  return <Pressable accessibilityRole="button"
    accessibilityLabel={`${active ? "取消关键标记" : "标为关键任务"} · ${task.title || task.description}`}
    disabled={machine.status !== "online" && !!machine.snapshot?.capabilities?.keyTasks}
    onPress={toggleKey} style={[styles.star, dense && { width: 28, height: 28 }]}>
    <Text style={{ fontSize: 19, color: active ? "#b46b00" : palette.muted }}>{active ? "★" : "☆"}</Text>
  </Pressable>;
}

export function CompactCard(props: TaskView) {
  return <TaskCard {...props} dense condensed />;
}

export function TaskCard(props: TaskView & { condensed?: boolean }) {
  const { task, machine, project, dense, open, condensed } = props;
  const { config } = useLayout();
  const badges = useEntries("task.badges");
  const menu = useEntries("task.contextMenu");
  const provider = machine.snapshot?.providers.find((value) => value.id === task.providerId);
  const navigateTeam = useContext(TeamNavigation);
  if (task.teamMain) {
    const { label, done, total, issue } = task.teamMain;
    return <Pressable accessibilityRole="button" accessibilityLabel={"团队任务 · " + task.title}
      onPress={()=>navigateTeam?.({machineKey:machine.key,id:task.teamId})} style={({pressed})=>[styles.card,dense&&{padding:7},pressed&&{backgroundColor:palette.accentSoft}]}>
      <Text style={styles.cardOrigin} numberOfLines={1}>{[machine.name,project?.name].filter(Boolean).join(" / ")}</Text>
      <Text style={styles.cardTitle} numberOfLines={2}>{task.title}</Text>
      <View style={styles.teamLine}><ComposerIcon name="fork" size={16} color={palette.accent}/>
        <Text style={styles.teamGoal} numberOfLines={1}>{label}</Text></View>
      <View style={{height:5,borderRadius:4,backgroundColor:palette.edge,overflow:"hidden"}}>
        <View style={{height:5,width:`${100*done/Math.max(1,total)}%`,backgroundColor:done===total?"#168259":palette.accent}}/>
      </View>
      <View style={styles.cardFooter}><Text style={styles.cardScope}>{done}/{total} 已交付{task.tokens && " · " + shortTokens(task.tokens.total) + " Tokens"}</Text>
        <Text style={styles.providerTag}>查看团队 ›</Text></View>
      {!!issue && <Text style={styles.cardAttention}>{issue}</Text>}
    </Pressable>;
  }
  const node = task.teamNode;
  const title = (node ? task.title.replace(/^团队 · /u, "") : task.title) || "未标记任务";
  const goal = node?.goal.replace(/\s+/gu, " ").trim();
  const badge = node && `${node.historical ? "历史" : ""}${node.summary ? "团队汇总" : "团队子任务"} T${node.number}`;
  const prefix = node && `团队目标：${node.goal}\n\n你的职责：`;
  const description = prefix && task.description.startsWith(prefix)
    ? task.description.slice(prefix.length).split("\n\n")[0].replace(/^[^\n]*? · /u, "") : task.description;
  const reviewActions = (machine.protocolVersion ?? 1) >= 2 && machine.snapshot?.capabilities?.taskReviewActions;
  const team = node && task.teamId && navigateTeam && canManageTeams(machine)
    ? () => navigateTeam({ machineKey: machine.key, id: task.teamId }) : undefined;
  const actions = { ...props, team, canFinish: canFinishTask(task, reviewActions) };
  const count = machine.status === "online" && machine.snapshot?.capabilities?.taskEditing
    ? resolveEntries("task.contextMenu", "list", menu, config, { ...actions, close() {} }).length : 0;
  return <ContextMenuButton extraCount={count}
    extra={close => <Slot name="task.contextMenu" value={{ ...actions, close }} />}
    accessibilityLabel={node ? `${badge} · ${goal} · ${title}` : task.title || task.description} onPress={open}
    style={({ pressed }) => [styles.card, { backgroundColor: themes[config.theme].paper, padding: config.spacing }, dense && { padding: 7 }, pressed && { backgroundColor: palette.accentSoft }]}>
    <Text style={styles.cardOrigin} numberOfLines={1}>{[machine.name, project?.name].filter(Boolean).join(" / ")}</Text>
    {node && <View style={styles.teamLine}>
      <Text style={styles.teamBadge}>{badge}</Text>
      <Text style={styles.teamGoal} numberOfLines={2}>{goal}</Text>
    </View>}
    <Text style={[styles.cardTitle, { fontSize: config.font + 1, lineHeight: config.font + 6 }]} numberOfLines={2}>{title}</Text>
    {!!task.roleLabel && <Text style={styles.teamGoal}>角色 · {task.roleLabel}</Text>}
    {task.source && (machine.key !== "local" || !badges.some(e => e.id === task.source?.pluginId)) &&
      <Text numberOfLines={1} style={styles.providerTag}>{task.source.label} · {task.source.status}</Text>}
    <Slot name="task.badges" value={{ task, machine, project }} />
    {!condensed && <Text style={styles.cardDescription} numberOfLines={2}>{description}</Text>}
    {!!task.draftAttachmentCount && <Text style={styles.cardScope}>{task.draftAttachmentCount} 个附件</Text>}
    <View style={styles.cardFooter}>
      {provider ? <Text style={styles.providerTag}>{provider.name}{task.tokens && " · " + shortTokens(task.tokens.total) + " Tokens"}</Text> : <View />}
      <Text style={styles.cardDate}>{date.format(new Date(task.updatedAt))}</Text>
    </View>
    {(task.permission || task.error) && <Text style={styles.cardAttention}>{task.permission ? "等待权限" : "执行遇到问题"}</Text>}
  </ContextMenuButton>;
}

export function TodoDetail({ selection, close, fleet, edit }: {
  selection: Selection; close(): void; fleet: Fleet; edit(item: Card): void;
}) {
  const machine = fleet.machines.find(({ key }) => key === selection.machine);
  const task = machine?.snapshot?.tasks.find(({ id }) => id === selection.task);
  const { fields, execution } = useTaskExecution(fleet, machine, task);
  const files = useTaskAttachments(fleet.connectedClient(selection.machine), task);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (!task || !machine) return null;
  const project = machine.snapshot?.projects.find((item) => item.id === task.projectId);
  async function start() {
    if (!task || !machine || !execution) return;
    setBusy(true);
    setError(undefined);
    try {
      const client = fleet.clientFor(machine.key);
      await client.call("task.start", { taskId: task.id, ...execution, options: execution.options ?? null });
      close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }
  return <Dialog title={task.title || "启动待办"} close={close}>
    <ScrollView style={{ flexShrink: 1, maxHeight: 470 }} contentContainerStyle={{ gap: 10 }}>
      <Text style={styles.cardScope}>{[machine.name, project?.name].filter(Boolean).join(" / ")}</Text>
      <Text selectable style={styles.cardDescription}>{task.description}</Text>
      <TaskAttachments files={files} />
      <Text selectable style={styles.cardScope}>{task.cwd}</Text>
      {fields}
    </ScrollView>
    <ErrorText error={error} />
    {machine.snapshot?.capabilities?.taskEditing && <Button disabled={busy || machine.status !== "online"}
      onPress={() => edit({ machine, task, project })}>编辑任务</Button>}
    <Button kind="primary" loading={busy} disabled={machine.status !== "online" || !execution}
      onPress={() => void start()}>启动任务</Button>
  </Dialog>;
}
