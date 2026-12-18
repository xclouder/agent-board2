import { useCallback, useContext, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { BackHandler, Image, Keyboard, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, StatusBar, StyleSheet, Text, View, useWindowDimensions, type PressableProps } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { internalTaskProjectId, pairingLinkPrefix, relayGroupLinkPrefix, type Project, type Task } from "@agentboard2/protocol";
import { ChatWorkspace } from "./ChatWorkspace";
import { ComposerIcon } from "./ComposerIcons";
import { desktopBridge } from "./connectionStorage";
import { BackgroundDictationStatus } from "./DesktopDictation";
import { BoardForm, useTaskExecution, type FormName } from "./forms";
import { TaskAttachments, useTaskAttachments } from "./TaskAttachments";
import { PluginPanel, usePanelPlugins } from "./PanelPlugins";
import { AccountPanel } from "./AccountPanel";
import { TeamHostBar } from "./TeamSharing";
import { canManageTeams, TeamNavigation, type TeamTarget } from "./teamNavigation";
import { LibraryPanel } from "./LibraryPanel";
import { TeamPanel } from "./TeamPanel";
import { ProjectDrawer } from "./ProjectDrawer";
import { SettingsPanel, useReleaseUpdates } from "./SettingsPanel";
import { useAndroidAsk } from "./QuickAskTriggers";
import { QuickAskDialog, QuickAskSettings } from "./QuickAsk";
import { SidebarAction } from "./SidebarAction";
import { Button, Dialog, ErrorText, Field, palette, stageStyle, taskDisplayStage, type TaskDisplayStage } from "./ui";
import { useFleet, type Machine } from "./useFleet";

type Scope = { machine: string; project?: string };
type ProjectScope = Required<Scope>;
type Selection = { machine: string; task: string };
type Card = { task: Task; machine: Machine; project?: Project };
type Fleet = ReturnType<typeof useFleet>;

const date = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const startupProjectKey = "agentboard2:last-desktop-project";
const boardColumns = ["todo", "running", "waiting", "review", "done"] as const satisfies readonly TaskDisplayStage[];

function conversationProjects(snapshot: Machine["snapshot"]) {
  const projects = snapshot?.projects ?? [];
  const task = snapshot?.tasks.find((item) => item.projectId === internalTaskProjectId) ??
    snapshot?.chats?.find((item) => item.projectId === internalTaskProjectId);
  return task ? [...projects, { id: internalTaskProjectId, name: "未关联项目", path: task.cwd }] : projects;
}

function readStartupProject(): ProjectScope | undefined {
  if (Platform.OS !== "web") return;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(startupProjectKey) ?? "null");
    if (saved && typeof saved === "object" && "machine" in saved && "project" in saved &&
      typeof saved.machine === "string" && saved.machine && typeof saved.project === "string" && saved.project) {
      return { machine: saved.machine, project: saved.project };
    }
  } catch {}
}

function saveStartupProject(scope?: Scope) {
  if (Platform.OS !== "web") return;
  try {
    if (scope?.project) localStorage.setItem(startupProjectKey, JSON.stringify(scope));
    else localStorage.removeItem(startupProjectKey);
  } catch {}
}

export default function App() {
  return <SafeAreaProvider>
    <KeyboardAvoidingView behavior={Platform.OS === "android" ? "padding" : undefined} style={{ flex: 1 }}>
      {desktopBridge && window.location.hash === "#quick-ask" ? <AskWindow /> : <Workspace />}
    </KeyboardAvoidingView>
  </SafeAreaProvider>;
}

function AskWindow() {
  const fleet = useFleet();
  const [configure, setConfigure] = useState(false);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        setConfigure(false);
        desktopBridge?.hideQuickAsk?.();
      }
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, []);
  if (configure) return <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
    <Button onPress={() => setConfigure(false)}>返回快速问答</Button>
    <QuickAskSettings fleet={fleet} />
  </ScrollView>;
  return <QuickAskDialog standalone fleet={fleet} close={() => desktopBridge?.hideQuickAsk?.()} configure={() => setConfigure(true)} />;
}

function Workspace() {
  const fleet = useFleet();
  const plugins = usePanelPlugins(fleet);
  const [showAccount,setShowAccount]=useState(false);
  const [teamTarget, setTeamTarget] = useState<TeamTarget>();
  const [panelKey, setPanelKey] = useState<string>();
  const selectedPanel = plugins.panels.find(p => p.key === panelKey);
  const [teamKey, setTeamKey] = useState("local");
  const teamHost = fleet.machines.find(m => m.key === teamKey);
  const teamClient = teamHost?.status === "online" && canManageTeams(teamHost) ? fleet.connectedClient(teamKey) : undefined;
  const library = ["library","roles","rosters"].includes(panelKey ?? "");
  const showTeams = panelKey === "teams";
  const teamUI = Platform.OS === "web" && fleet.machines.some(m => m.status === "online");
  const { width } = useWindowDimensions();
  const compact = width < 760;
  const denseBoard = !compact && width < 1240;
  const [showProjects, setShowProjects] = useState(false);
  const [historyBrowserOpen, setHistoryBrowserOpen] = useState(false);
  const [column, setColumn] = useState<TaskDisplayStage>("todo");
  const [scope, setScope] = useState<Scope>();
  const [startupProject, setStartupProject] = useState(readStartupProject);
  const startupRestoreCancelled = useRef(false);
  const cancelStartupRestore = useCallback(() => {
    startupRestoreCancelled.current = true;
    setStartupProject(undefined);
  }, []);
  const [retainedProjects, setRetainedProjects] = useState<ReadonlySet<string>>(new Set());
  const retainProject = useCallback((machineKey: string, projectId: string, retain: boolean) => {
    const key = `${machineKey}/${projectId}`;
    setRetainedProjects((current) => {
      if (current.has(key) === retain) return current;
      const next = new Set(current);
      if (retain) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const [selection, setSelection] = useState<Selection>();
  const [removeProject, setRemoveProject] = useState<{ machine: string; project: Project }>();
  const [taskAction, setTaskAction] = useState<{ kind: "edit" | "delete"; item: Card }>();
  const [focus, setFocus] = useState<string>();
  const [form, setForm] = useState<FormName>();
  const [pairingLink, setPairingLink] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [settings, setSettings] = useState<"providers" | "updates" | "ask" | "plugins">();
  const [filter, setFilter] = useState("");
  const updates = useReleaseUpdates();
  const openAsk = useCallback(() => {
    setShowProjects(false);
    setAsking(true);
  }, []);
  useAndroidAsk(openAsk);
  useEffect(() => {
    if (!startupProject) return;
    window.addEventListener("pointerdown", cancelStartupRestore, true);
    window.addEventListener("keydown", cancelStartupRestore, true);
    return () => {
      window.removeEventListener("pointerdown", cancelStartupRestore, true);
      window.removeEventListener("keydown", cancelStartupRestore, true);
    };
  }, [startupProject, cancelStartupRestore]);
  useEffect(() => {
    let active = true;
    const receive = (url?: string | null) => {
      if (!active || !url || url.length > 16_384 ||
          ![pairingLinkPrefix, relayGroupLinkPrefix].some((prefix) => url.startsWith(prefix))) return;
      cancelStartupRestore();
      setSettings(undefined);
      setShowProjects(false);
      setPairingLink(url);
      setForm("relay");
    };
    const desktop = desktopBridge;
    const readDesktop = () => void desktop?.takePairingLink().then(receive).catch(() => {});
    const detach = desktop?.onPairingLink(readDesktop);
    const subscription = Platform.OS === "android" ? Linking.addEventListener("url", ({ url }) => receive(url)) : undefined;
    if (desktop) readDesktop();
    else if (subscription) void Linking.getInitialURL().then(receive).catch(() => {});
    return () => { active = false; detach?.(); subscription?.remove(); };
  }, [cancelStartupRestore]);
  useEffect(() => desktopBridge?.onNewTask(() => {
    cancelStartupRestore();
    setSettings(undefined);
    setShowProjects(false);
    setForm("task");
  }), [cancelStartupRestore]);
  useEffect(() => {
    if (Platform.OS !== "android" || !scope || form || settings || showProjects) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (Keyboard.isVisible()) Keyboard.dismiss();
      else if (selection) setSelection(undefined);
      else changeScope();
      return true;
    });
    return () => back.remove();
  }, [scope, selection, form, settings, showProjects]);
  const startupSnapshot = fleet.machines.find(({ key }) => key === startupProject?.machine)?.snapshot;
  useEffect(() => {
    if (!startupProject || !startupSnapshot || startupRestoreCancelled.current) return;
    cancelStartupRestore();
    if (conversationProjects(startupSnapshot).some(({ id }) => id === startupProject.project)) setScope(startupProject);
    else saveStartupProject();
  }, [startupProject, startupSnapshot, cancelStartupRestore]);
  const scopedMachine = fleet.machines.find((machine) => machine.key === scope?.machine);
  const scopedProject = scopedMachine && conversationProjects(scopedMachine.snapshot).find((project) => project.id === scope?.project);
  const projectRemoved = Boolean(scope?.project && scopedMachine?.status === "online" && scopedMachine.snapshot && !scopedProject);
  useEffect(() => {
    if (!projectRemoved || !scope) return;
    saveStartupProject();
    setScope({ machine: scope.machine });
    setFocus(undefined);
    setSelection(undefined);
  }, [projectRemoved, scope]);
  const phoneProject = compact && Platform.OS === "android" && Boolean(scopedProject);
  const desktopProject = Platform.OS === "web" && Boolean(scopedProject);
  const currentProjectKey = scopedMachine && scopedProject ? `${scopedMachine.key}/${scopedProject.id}` : undefined;
  const projectViews = Platform.OS === "web" ? fleet.machines.flatMap((machine) =>
    conversationProjects(machine.snapshot).flatMap((project) => {
      const key = `${machine.key}/${project.id}`;
      return key === currentProjectKey || retainedProjects.has(key) ? [{ key, machine, project }] : [];
    })) : scopedMachine && scopedProject && currentProjectKey ? [{ key: currentProjectKey, machine: scopedMachine, project: scopedProject }] : [];
  const connectedCount = fleet.machines.filter(({ status }) => status === "online").length;
  const cards = useMemo(() => fleet.machines.flatMap((machine) => {
    if (scope && scope.machine !== machine.key) return [];
    const all = machine.snapshot?.tasks ?? [];
    const main = teamUI && canManageTeams(machine) && machine.snapshot?.teamTasks;
    const visible = main ? [...main,...all.filter(t=>!t.teamNode && !main.some(m=>m.teamId===t.teamId))] : all;
    return visible.flatMap((task) => {
      if (scope?.project && scope.project !== task.projectId) return [];
      const project = machine.snapshot?.projects.find((item) => item.id === task.projectId);
      const searchable = [task.title, task.description, task.teamMain?.label, task.roleLabel, task.teamNode?.name, task.teamNode?.goal, project?.name, machine.name]
        .filter(Boolean).join(" ").toLowerCase();
      return searchable.includes(filter.trim().toLowerCase()) ? [{ task, machine, project }] : [];
    });
  }).sort((a, b) => b.task.updatedAt.localeCompare(a.task.updatedAt)), [fleet.machines, scope, filter, teamUI]);
  const cardsByColumn = useMemo(() => {
    const columns: Record<TaskDisplayStage, Card[]> = { todo: [], running: [], waiting: [], review: [], done: [] };
    for (const card of cards) columns[taskDisplayStage(card.task)].push(card);
    return columns;
  }, [cards]);

  function changeScope(next?: Scope, taskId?: string) {
    cancelStartupRestore();
    setPanelKey(undefined);
    saveStartupProject(next);
    setScope(next);
    setFocus(taskId);
    setSelection(undefined);
    setFilter("");
    setShowProjects(false);
  }

  function openProjects() {
    Keyboard.dismiss();
    setShowProjects(true);
  }

  function openForm(next: FormName) {
    setShowProjects(false);
    setPairingLink(undefined);
    setForm(next);
  }

  function openChat(machine: string, task: Pick<Task, "projectId" | "id">) {
    changeScope({ machine, project: task.projectId }, task.id);
  }

  const navigation = <View style={[styles.rail, compact && styles.compactRail]}>
      <View style={[styles.brand, compact && styles.drawerBrand]}>
        <Image source={require("../assets/branding/icon.png")} style={styles.brandIcon} />
        <Text style={styles.brandName}>AgentBoard2</Text>
        {compact && <SidebarAction icon="close" label="关闭侧边栏" onPress={() => setShowProjects(false)} />}
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="账号与主机" style={styles.navItem} onPress={()=>{setShowProjects(false);setShowAccount(true)}}>
        <ComposerIcon name="user" color="#b7b2ff"/><Text numberOfLines={1} style={styles.navText}>{fleet.account.directory?.name ?? "账号模式"} · 账号与主机</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={() => changeScope()}
        style={[styles.navItem, !scope && !selectedPanel && !library && !showTeams && styles.navCurrent]}>
        <ComposerIcon name="board" color="#b7b2ff" /><Text style={styles.navText}>全局看板</Text>
      </Pressable>
      {teamUI && <Pressable accessibilityRole="button" accessibilityState={{ selected: showTeams }}
        style={[styles.navItem, showTeams && styles.navCurrent]}
        onPress={() => { if(scope) setTeamKey(scope.machine); changeScope(); setTeamTarget(undefined); setPanelKey("teams"); }}>
        <ComposerIcon name="board" color="#b7b2ff" /><Text style={styles.navText}>团队协作</Text>
      </Pressable>}
      {teamUI && ([["rosters","团队管理","fork"],["roles","角色管理","user"],["library","能力管理","tool"]] as const).map(([key,label,icon]) =>
        <Pressable key={key} accessibilityRole="button" accessibilityState={{selected:panelKey===key}}
          onPress={()=>{if(scope) setTeamKey(scope.machine);changeScope();setPanelKey(key);}} style={[styles.navItem,panelKey===key&&styles.navCurrent]}>
          <ComposerIcon name={icon} color="#b7b2ff"/><Text style={styles.navText}>{label}</Text>
        </Pressable>)}
      {!!plugins.panels.length && <ScrollView style={{ maxHeight: "25%", flexGrow: 0 }}>
        {plugins.panels.map(panel => <Pressable key={panel.key} accessibilityRole="button"
          accessibilityState={{ selected: selectedPanel?.key === panel.key }}
          style={[styles.navItem, selectedPanel?.key === panel.key && styles.navCurrent]}
          onPress={() => { changeScope(); setPanelKey(panel.key); }}>
          <ComposerIcon name="board" color="#b7b2ff" />
          <Text numberOfLines={1} style={[styles.navText, { flex: 1 }]}>{panel.title}</Text>
        </Pressable>)}
      </ScrollView>}
      <View style={styles.railHeader}>
        <Text style={styles.railLabel}>机器与项目</Text>
        <View style={styles.railActions}>
          <SidebarAction icon="addProject" label="添加项目" onPress={() => openForm("project")} />
          <SidebarAction icon="plus" label="连接远程机器" onPress={() => openForm("relay")} />
        </View>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 6, paddingBottom: 12 }}>
        {fleet.machines.map((machine) => <View key={machine.key}>
          <Pressable accessibilityRole="button" accessibilityLabel={`机器 ${machine.name}`}
            style={[styles.navItem, scope?.machine === machine.key && !scope.project && styles.navCurrent]}
            onPress={() => changeScope({ machine: machine.key })}>
            <View style={[styles.dot, { backgroundColor: machine.status === "online" ? "#6dd9a8" : "#7d879e" }]} />
            <Text numberOfLines={1} style={[styles.navText, { flex: 1 }]}>{machine.name}</Text>
            {machine.status !== "online" && <Text style={styles.offline}>{machine.status === "connecting" ? "连接中" : "离线"}</Text>}
          </Pressable>
          {machine.error && <Text numberOfLines={2} style={styles.machineError}>{machine.error}</Text>}
          {machine.updateRequired === "client" && <Button onPress={() => setSettings("updates")}>检查客户端更新</Button>}
          {machine.snapshot?.chats?.some((chat) => chat.kind === "chat" && chat.projectId === internalTaskProjectId) &&
            <Pressable accessibilityRole="button" style={styles.navItem}
              onPress={() => changeScope({ machine: machine.key, project: internalTaskProjectId })}>
              <Text style={styles.navText}>未关联项目的会话</Text>
            </Pressable>}
          {machine.snapshot?.projects.map((project) => <SidebarProject key={project.id} project={project}
            selected={scope?.machine === machine.key && scope.project === project.id}
            open={() => changeScope({ machine: machine.key, project: project.id })}
            remove={machine.status === "online" && machine.snapshot?.capabilities?.projectRemoval ? () => {
              setShowProjects(false);
              setRemoveProject({ machine: machine.key, project });
            } : undefined} />)}
        </View>)}
      </ScrollView>
      <View style={styles.railFooter}>
        <Pressable accessibilityRole="button" accessibilityLabel="快速问答"
          onPress={() => desktopBridge?.openQuickAsk ? void desktopBridge.openQuickAsk() : openAsk()}
          style={({ pressed }) => [styles.askButton, pressed && { backgroundColor: palette.dark2 }]}>
          <ComposerIcon name="question" size={18} color={palette.onDark} />
          <Text style={styles.navText}>快速问答</Text>
        </Pressable>
        <SidebarAction icon="settings" label="设置" onPress={() => { setShowProjects(false); setSettings("providers"); }} />
      </View>
    </View>;

  return <TeamNavigation.Provider value={teamUI ? target => {
    if (target.machineKey) setTeamKey(target.machineKey);
    changeScope(); setTeamTarget(target); setPanelKey("teams");
  } : undefined}>
    <SafeAreaView style={[styles.shell, phoneProject && { backgroundColor: palette.paper }]}>
    <StatusBar barStyle="dark-content" />
    {!compact && navigation}
    <View style={styles.main}>
      {!phoneProject && !desktopProject && <View style={[styles.topbar, compact && styles.compactTopbar]}>
        {compact && <Pressable accessibilityRole="button" accessibilityLabel="机器与项目" accessibilityState={{ expanded: showProjects }}
          onPress={openProjects} style={({ pressed }) => [styles.drawerToggle, pressed && styles.drawerTogglePressed]}>
          <ComposerIcon name="sidebar" size={21} color={palette.ink} />
        </Pressable>}
        <Text numberOfLines={1} style={styles.breadcrumb}>
          {[compact ? "AgentBoard2" : "工作台", scopedMachine?.name, scopedProject?.name].filter(Boolean).join(" / ")}
        </Text>
        {Platform.OS === "android" && <Pressable accessibilityRole="button" accessibilityLabel="快速问答"
          onPress={openAsk} style={styles.drawerToggle}>
          <ComposerIcon name="question" size={22} color={palette.ink} />
        </Pressable>}
        <View style={styles.connected}>
          <View style={[styles.dot, { backgroundColor: connectedCount ? "#37a477" : "#8891a5" }]} />
          <Text style={styles.connectedText}>{connectedCount} 台在线</Text>
        </View>
        {scopedProject && <Button label="新建任务" onPress={() => openForm("task")}>{compact ? "＋ 任务" : "＋ 新建任务"}</Button>}
      </View>}
      {updates.show && <View style={styles.updateNotice}>
        <Text style={styles.summary}>AgentBoard2 {updates.state.version} 已下载</Text>
        <Button onPress={() => void updates.open()}>{desktopBridge ? "重启并安装" : "安装更新"}</Button>
        <Button kind="ghost" onPress={updates.dismiss}>稍后</Button>
      </View>}
      {Platform.OS === "web" && <BackgroundDictationStatus />}
      {projectViews.map(({ key, machine, project }) => {
        const visible = key === currentProjectKey;
        return <ChatWorkspace key={key} project={project} machine={machine} fleet={fleet} focus={visible ? focus : undefined}
          visible={visible} retainProject={retainProject} compact={compact}
          historyBrowserOpen={visible && historyBrowserOpen} setHistoryBrowserOpen={setHistoryBrowserOpen}
          openProjectChat={(machineKey, projectId, taskId) => openChat(machineKey, { projectId, id: taskId })}
          openProjectWorkspace={(machineKey, projectId) => changeScope({ machine: machineKey, project: projectId })}
          mobileActions={{ back: openProjects, ask: openAsk, createTask: () => openForm("task"),
            openTodo: (task) => setSelection({ machine: machine.key, task: task.id }) }} />;
      })}
      {selectedPanel && plugins.client && plugins.machine && <PluginPanel
        key={JSON.stringify([selectedPanel.key, selectedPanel.plugin.values, selectedPanel.plugin.manifest?.version])}
        client={plugins.client} panel={selectedPanel} machine={plugins.machine}
        configure={() => setSettings("plugins")} open={task => task.stage === "todo"
          ? setSelection({ machine: "local", task: task.id }) : openChat("local", task)} />}
      {(library || showTeams) && <TeamHostBar fleet={fleet} hostKey={teamKey}
        select={key=>{setTeamTarget(undefined);setTeamKey(key);}} />}
      {teamClient && teamHost?.snapshot && library && <LibraryPanel key={teamKey+panelKey} section={panelKey!}
        fleet={fleet} hostKey={teamKey} snapshot={teamHost.snapshot} client={teamClient}/>}
      {teamClient && teamHost?.snapshot && showTeams && <TeamPanel key={JSON.stringify([teamKey,teamTarget])}
        target={teamTarget} client={teamClient} snapshot={teamHost.snapshot}
        open={task => task.stage === "todo" ? setSelection({ machine: teamKey, task: task.id }) : openChat(teamKey, task)} />}
      {!currentProjectKey && !selectedPanel && !library && !showTeams && <>
      <View style={[styles.boardHeader, compact && styles.compactBoardHeader]}>
        <View style={{ flex: 1 }}>
          <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, compact && styles.compactTitle]}>
            {scopedProject?.name ?? scopedMachine?.name ?? "全局看板"}
          </Text>
          <Text style={styles.summary}>{cards.length} 项任务</Text>
        </View>
        {compact ? (
          fleet.machines.length === 0
            ? <Button kind="primary" onPress={() => openForm("relay")}>连接远程机器</Button>
            : <Button kind="primary" label="新建任务" onPress={() => openForm("task")}>＋ 新建任务</Button>
        ) : <Field label="筛选任务" value={filter} onChange={setFilter} placeholder="标题或项目" inputStyle={[styles.search, styles.toolbarControl]}
          trailing={<Button style={styles.toolbarControl} kind="primary" label="新建任务" onPress={() => openForm("task")}>＋ 新建任务</Button>} />}
      </View>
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
      <View style={[styles.columns, denseBoard && styles.denseColumns, compact && styles.compactColumns]} accessibilityLabel="全局任务看板">
        {(compact ? [column] : boardColumns).map((stage) => {
          const theme = stageStyle[stage];
          const items = cardsByColumn[stage];
          return <View style={styles.column} key={stage} testID={`task-column-${stage}`}>
            <View style={[styles.columnHeader, denseBoard && styles.denseColumnHeader]}>
              <View style={[styles.dot, { backgroundColor: theme.color }]} />
              <Text accessibilityRole="header" style={[styles.columnTitle, denseBoard && { fontSize: 13 }]}>{theme.title}</Text>
              <View style={[styles.count, { backgroundColor: theme.soft }]}>
                <Text style={[styles.countText, { color: theme.color }]}>{items.length}</Text>
              </View>
            </View>
            <ScrollView style={{ flex: 1 }} contentContainerStyle={[styles.columnBody, denseBoard && { paddingHorizontal: 4 }]}>
              {items.length ? items.map((item) => <TaskCard dense={denseBoard} key={`${item.machine.key}/${item.task.id}`} item={item}
                act={(kind) => setTaskAction({ kind, item })}
                open={() => item.task.stage === "todo"
                  ? setSelection({ machine: item.machine.key, task: item.task.id })
                  : openChat(item.machine.key, item.task)} />)
                : <View style={styles.empty}><Text style={styles.emptyText}>{theme.empty}</Text></View>}
            </ScrollView>
          </View>;
        })}
      </View>
      </>}
    </View>
    {compact && <ProjectDrawer open={showProjects} width={Math.min(336, width - 48)} close={() => setShowProjects(false)}>
      {navigation}
    </ProjectDrawer>}
    {removeProject && <RemoveProjectDialog project={removeProject.project} close={() => setRemoveProject(undefined)}
      remove={async () => {
        await fleet.clientFor(removeProject.machine).call("project.remove", { projectId: removeProject.project.id });
        retainProject(removeProject.machine, removeProject.project.id, false);
      }} />}
    {taskAction && (taskAction.kind === "edit" && taskAction.item.task.stage === "todo" &&
      taskAction.item.machine.snapshot?.capabilities?.taskWorkspace
      ? <BoardForm kind="task" fleet={fleet} machine={taskAction.item.machine} task={taskAction.item.task}
          project={taskAction.item.project} close={() => setTaskAction(undefined)} openChat={openChat} />
      : <TaskActionDialog action={taskAction} fleet={fleet} close={() => setTaskAction(undefined)} />)}
    {selection && <TodoDetail key={`${selection.machine}/${selection.task}`} selection={selection}
      fleet={fleet} close={() => setSelection(undefined)} edit={(item) => {
        setSelection(undefined);
        setTaskAction({ kind: "edit", item });
      }} openChat={(task) => openChat(selection.machine, task)} />}
    {form && <BoardForm key={`${form}:${pairingLink ?? ""}`} kind={form} openChat={openChat} fleet={fleet} machine={scopedMachine} project={scopedProject}
      pairingLink={pairingLink} close={() => { setForm(undefined); setPairingLink(undefined); }} />}
    {asking && <QuickAskDialog fleet={fleet} close={() => setAsking(false)}
      configure={() => { setAsking(false); setSettings("ask"); }} />}
    {showAccount && <AccountPanel fleet={fleet} close={()=>setShowAccount(false)}/>}
    {settings && <SettingsPanel key={settings} plugins={plugins} pluginId={selectedPanel?.plugin.id} fleet={fleet} close={() => setSettings(undefined)}
      connect={() => { setSettings(undefined); openForm("relay"); }}
      primaryMachine={scopedMachine?.key} project={scopedProject} updates={updates} initial={settings} />}
  </SafeAreaView></TeamNavigation.Provider>;
}

function SidebarProject({ project, selected, open, remove }: {
  project: Project; selected: boolean; open(): void; remove?(): void;
}) {
  return <ContextMenuButton accessibilityLabel={project.name} accessibilityState={{ selected }}
    {...(Platform.OS === "web" && selected ? { "aria-current": "page" } : {})}
    options={remove ? [{ label: "删除项目", run: remove, destructive: true }] : undefined}
    onPress={open} style={[styles.navProject, selected && styles.navCurrent]}>
    <ComposerIcon name="folder" size={15} color="#aea8fb" />
    <Text numberOfLines={1} style={styles.projectText}>{project.name}</Text>
  </ContextMenuButton>;
}

function ContextMenuButton({ options, ...props }: PressableProps & {
  options?: Array<{ label: string; run(): void; destructive?: boolean }>;
}) {
  const [point, setPoint] = useState<{ x: number; y: number }>();
  const { width, height } = useWindowDimensions();
  const close = () => setPoint(undefined);
  const web = Platform.OS === "web" && options ? {
    onContextMenu(event: MouseEvent<HTMLElement>) {
      event.preventDefault();
      event.stopPropagation();
      const { left, bottom } = event.currentTarget.getBoundingClientRect();
      setPoint({ x: event.clientX || left, y: event.clientY || bottom });
    },
  } : {};
  return <>
    <Pressable {...props} {...web} accessibilityRole="button" onLongPress={Platform.OS !== "web" && options
      ? ({ nativeEvent }) => setPoint({ x: nativeEvent.pageX, y: nativeEvent.pageY }) : undefined} />
    {point && options && <Modal transparent animationType="none" onRequestClose={close}>
      <View style={{ flex: 1 }}>
        <Pressable accessibilityLabel="关闭菜单" onPress={close} style={StyleSheet.absoluteFill} />
        <View accessibilityRole="menu" style={[styles.contextMenu, {
          left: Math.max(8, Math.min(point.x, width - 144)),
          top: Math.max(8, Math.min(point.y, height - options.length * 36 - 18)),
        }]}>
          {options.map(({ label, run, destructive }) => <Pressable key={label} accessibilityRole="menuitem"
            onPress={() => { close(); run(); }}
            style={({ pressed }) => [styles.contextMenuItem, pressed && { backgroundColor: destructive ? palette.errorBg : palette.canvas }]}>
            <Text style={[styles.contextMenuLabel, destructive && { color: palette.danger }]}>{label}</Text>
          </Pressable>)}
        </View>
      </View>
    </Modal>}
  </>;
}

function RemoveProjectDialog({ project, close, remove }: { project: Project; close(): void; remove(): Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function confirm() {
    setBusy(true);
    setError(undefined);
    try { await remove(); close(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  }
  return <Dialog title="移除项目" close={() => { if (!busy) close(); }}>
    <Text style={styles.cardTitle}>{project.name}</Text>
    <Text selectable style={styles.cardDescription}>{project.path}</Text>
    <Text style={styles.cardDescription}>文件会保留。重新添加同一目录可恢复任务和会话。</Text>
    <ErrorText error={error} />
    <View style={styles.removeActions}>
      <Button disabled={busy} onPress={close}>取消</Button>
      <Button kind="primary" disabled={busy} onPress={() => void confirm()}>确认移除</Button>
    </View>
  </Dialog>;
}

function TaskActionDialog({ action, fleet, close }: {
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
      <Field label={task.stage === "todo" ? "任务标记（可选）" : "任务标记"} value={title} onChange={setTitle} />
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

function TaskCard({ item: { task, machine, project }, dense, open, act }: {
  dense: boolean;
  item: Card; open(): void; act(kind: "edit" | "delete"): void;
}) {
  const provider = machine.snapshot?.providers.find((value) => value.id === task.providerId);
  const navigateTeam = useContext(TeamNavigation);
  if (task.teamMain) {
    const { label, done, total, issue } = task.teamMain;
    return <Pressable accessibilityRole="button" accessibilityLabel={"团队任务 · " + task.title}
      onPress={()=>navigateTeam?.({machineKey:machine.key,id:task.teamId})} style={({pressed})=>[styles.card,dense&&{padding:7},pressed&&{backgroundColor:palette.accentSoft}]}>
      <Text style={styles.cardScope} numberOfLines={1}>{[machine.name,project?.name].filter(Boolean).join(" / ")}</Text>
      <Text style={styles.cardTitle} numberOfLines={2}>{task.title}</Text>
      <View style={styles.teamLine}><ComposerIcon name="fork" size={16} color={palette.accent}/>
        <Text style={styles.teamGoal} numberOfLines={1}>{label}</Text></View>
      <View style={{height:5,borderRadius:4,backgroundColor:palette.edge,overflow:"hidden"}}>
        <View style={{height:5,width:`${100*done/Math.max(1,total)}%`,backgroundColor:done===total?"#168259":palette.accent}}/>
      </View>
      <View style={styles.cardFooter}><Text style={styles.cardScope}>{done}/{total} 已交付</Text>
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
  const options = machine.status === "online" && machine.snapshot?.capabilities?.taskEditing ? [
    ...(node && task.teamId && navigateTeam && canManageTeams(machine)
      ? [{ label: "查看所属团队", run: () => navigateTeam({ machineKey:machine.key,id: task.teamId }) }] : []),
    { label: "编辑", run: () => act("edit") },
    { label: "删除", run: () => act("delete"), destructive: true },
  ] : undefined;
  return <ContextMenuButton options={options} accessibilityLabel={node ? `${badge} · ${goal} · ${title}` : task.title || task.description} onPress={open}
    style={({ pressed }) => [styles.card, dense && { padding: 7 }, pressed && { backgroundColor: palette.accentSoft }]}>
    <Text style={styles.cardScope} numberOfLines={1}>{[machine.name, project?.name].filter(Boolean).join(" / ")}</Text>
    {node && <View style={styles.teamLine}>
      <Text style={styles.teamBadge}>{badge}</Text>
      <Text style={styles.teamGoal} numberOfLines={2}>{goal}</Text>
    </View>}
    <Text style={styles.cardTitle} numberOfLines={2}>{title}</Text>
    {!!task.roleLabel && <Text style={styles.teamGoal}>角色 · {task.roleLabel}</Text>}
    {task.source && <Text numberOfLines={1} style={styles.providerTag}>{task.source.label} · {task.source.status}</Text>}
    <Text style={styles.cardDescription} numberOfLines={2}>{description}</Text>
    {!!task.draftAttachmentCount && <Text style={styles.cardScope}>{task.draftAttachmentCount} 个附件</Text>}
    <View style={styles.cardFooter}>
      {provider ? <Text style={styles.providerTag}>{provider.name}</Text> : <View />}
      <Text style={styles.cardDate}>{date.format(new Date(task.updatedAt))}</Text>
    </View>
    {(task.permission || task.error) && <Text style={styles.cardAttention}>{task.permission ? "等待权限" : "执行遇到问题"}</Text>}
  </ContextMenuButton>;
}

function TodoDetail({ selection, close, fleet, openChat, edit }: {
  selection: Selection; close(): void; fleet: Fleet; edit(item: Card): void; openChat(task: Task): void;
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
    if (!task || !machine || (!execution && !task.roleLabel)) return;
    setBusy(true);
    setError(undefined);
    try {
      const client = fleet.clientFor(machine.key);
      openChat(await client.call("task.start", { taskId: task.id, ...(!task.roleLabel && execution && { ...execution, options: execution.options ?? null }) }));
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
      {task.roleLabel ? <Text style={styles.providerTag}>角色 · {task.roleLabel} · {task.providerId}</Text> : fields}
    </ScrollView>
    <ErrorText error={error} />
    {machine.snapshot?.capabilities?.taskEditing && <Button disabled={busy || machine.status !== "online"}
      onPress={() => edit({ machine, task, project })}>编辑任务</Button>}
    <Button kind="primary" disabled={machine.status !== "online" || busy || (!task.roleLabel && !execution)}
      onPress={() => void start()}>启动任务</Button>
  </Dialog>;
}

const styles = StyleSheet.create({
  updateNotice: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: palette.accentSoft },
  shell: { flex: 1, flexDirection: "row", backgroundColor: palette.canvas },
  rail: { width: 226, backgroundColor: palette.dark, padding: 14, paddingTop: 19 },
  compactRail: { width: "100%", flex: 1, paddingHorizontal: 16, paddingTop: 14 },
  brand: { flexDirection: "row", alignItems: "center", gap: 10, padding: 5, marginBottom: 25 },
  drawerBrand: { marginBottom: 16 },
  brandIcon: { width: 33, height: 33 },
  brandName: { flex: 1, color: palette.onDark, fontWeight: "700", fontSize: 19, letterSpacing: -0.7 },
  navItem: { flexDirection: "row", minHeight: 38, paddingHorizontal: 10, alignItems: "center", borderRadius: 8, gap: 9 },
  navCurrent: { backgroundColor: "#333757" },
  navText: { color: palette.onDark, fontSize: 14, fontWeight: "600" },
  railHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 10, marginTop: 26, marginBottom: 6 },
  railActions: { flexDirection: "row", alignItems: "center", gap: 4 },
  railLabel: { color: palette.darkMuted, fontWeight: "600", fontSize: 12 },
  dot: { width: 8, height: 8, borderRadius: 4, flexShrink: 0 },
  offline: { color: palette.darkMuted, fontSize: 10 },
  machineError: { color: palette.darkMuted, paddingLeft: 14, fontSize: 11 },
  navProject: { flexDirection: "row", paddingHorizontal: 10, alignItems: "center", marginLeft: 9, borderRadius: 8, minHeight: 34, gap: 8 },
  contextMenu: { position: "absolute", width: 136, padding: 4, borderRadius: 8, backgroundColor: palette.paper,
    borderWidth: 1, borderColor: palette.edge, elevation: 6, shadowColor: "#000", shadowOpacity: 0.15, shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 } },
  contextMenuItem: { borderRadius: 5, paddingHorizontal: 10, paddingVertical: 8 },
  contextMenuLabel: { color: palette.ink, fontSize: 14 },
  removeActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  projectText: { color: "#d6daf0", fontSize: 13, flex: 1 },
  railFooter: { flexDirection: "row", alignItems: "center", paddingTop: 6, borderTopWidth: 1, borderTopColor: "#333a58" },
  askButton: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, padding: 9, borderRadius: 7 },
  main: { flex: 1, minWidth: 0 },
  topbar: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 25, height: 59, borderBottomWidth: 1, borderBottomColor: palette.edge, backgroundColor: palette.paper },
  compactTopbar: { paddingHorizontal: 10, height: 54, gap: 9 },
  drawerToggle: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 10 },
  drawerTogglePressed: { backgroundColor: palette.accentSoft },
  breadcrumb: { color: palette.secondary, fontWeight: "600", fontSize: 13, flex: 1, paddingRight: 12 },
  connected: { flexDirection: "row", alignItems: "center", gap: 7 },
  connectedText: { color: palette.secondary, fontSize: 13 },
  boardHeader: { flexDirection: "row", alignItems: "flex-end", gap: 16, padding: 24, paddingBottom: 20 },
  compactBoardHeader: { padding: 14, paddingTop: 17, paddingBottom: 12, gap: 9 },
  title: { fontSize: 34, color: palette.ink, fontWeight: "700", letterSpacing: -1.2 },
  compactTitle: { fontSize: 26, letterSpacing: -0.5 },
  summary: { fontSize: 13, marginTop: 4, color: palette.secondary },
  search: { width: 190 },
  toolbarControl: { height: 42 },
  columns: { flex: 1, flexDirection: "row", minHeight: 0, gap: 12, paddingHorizontal: 24, paddingBottom: 22 },
  denseColumns: { gap: 6, paddingHorizontal: 12, paddingBottom: 12 },
  compactColumns: { paddingHorizontal: 13, paddingBottom: 13 },
  tabs: { flexDirection: "row", gap: 4, paddingHorizontal: 13, marginBottom: 11 },
  tab: { flex: 1, minHeight: 43, justifyContent: "center", alignItems: "center", backgroundColor: palette.paper, borderRadius: 8 },
  tabLabel: { fontSize: 12, fontWeight: "700", color: palette.secondary },
  tabCount: { fontSize: 11, color: palette.muted },
  column: { backgroundColor: "#eef0f6", flex: 1, minWidth: 0, borderRadius: 12, borderWidth: 1, borderColor: "#e5e8f2" },
  columnHeader: { flexDirection: "row", marginHorizontal: 13, height: 50, alignItems: "center", gap: 8 },
  denseColumnHeader: { marginHorizontal: 6, gap: 4, height: 42 },
  columnTitle: { fontSize: 15, fontWeight: "700", color: palette.ink, flex: 1 },
  count: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 3, minWidth: 21, alignItems: "center" },
  countText: { fontSize: 12, fontWeight: "700" },
  columnBody: { gap: 8, paddingHorizontal: 9, paddingBottom: 12 },
  empty: { borderColor: "#d9dfec", borderStyle: "dashed", borderWidth: 1, borderRadius: 9, minHeight: 87, alignItems: "center", justifyContent: "center" },
  emptyText: { fontSize: 12, color: palette.muted },
  card: { backgroundColor: palette.paper, borderWidth: 1, borderColor: "#e0e5ef", borderRadius: 9, padding: 13, gap: 7 },
  cardScope: { color: palette.muted, fontSize: 12 },
  teamLine: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  teamBadge: { backgroundColor: palette.accentSoft, color: palette.accent, fontSize: 11, fontWeight: "700",
    lineHeight: 16, paddingHorizontal: 5, paddingVertical: 2, borderRadius: 5 },
  teamGoal: { flex: 1, color: palette.accent, fontSize: 12, lineHeight: 19, fontWeight: "600" },
  cardTitle: { color: palette.ink, fontWeight: "700", fontSize: 15, lineHeight: 20 },
  cardDescription: { color: palette.secondary, fontSize: 13, lineHeight: 19 },
  cardFooter: { flexDirection: "row", flexWrap: "wrap", gap: 4, alignItems: "center", justifyContent: "space-between", marginTop: 3 },
  providerTag: { maxWidth: "100%", backgroundColor: palette.accentSoft, color: palette.accent, paddingVertical: 4, paddingHorizontal: 7, borderRadius: 5, fontWeight: "600", fontSize: 11 },
  cardDate: { color: palette.muted, fontSize: 11 },
  cardAttention: { color: "#905219", fontSize: 11, fontWeight: "600" },
});
