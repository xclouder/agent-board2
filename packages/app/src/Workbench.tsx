import { LayoutContext, useLayoutState } from "./client/LayoutContext";
import { themes } from "./client/layout";
import { Slot } from "./client/Slot";
import { PanelExtensions } from "./client/PanelExtensions";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { BackHandler, Keyboard, Platform, Pressable, ScrollView, StatusBar, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { internalTaskProjectId, type Project, type Task } from "@agentboard2/protocol";
import { useClient, useFeature } from "./client/context";
import type { Actions, Fleet } from "./client/runtime";
import { ComposerIcon } from "./ComposerIcons";
import { desktopBridge } from "./connectionStorage";
import { useDesktopBack } from "./desktopBack";
import { WorkspaceHistory, type TabTarget, type WorkspaceScope as Scope } from "./workspaceHistory";
import type { FormName } from "./forms";
import type { SettingsPage } from "./SettingsPanel";
import type { Card, Selection } from "./TaskBoard";
import { canManageTeams, TeamNavigation, type TeamTarget } from "./teamNavigation";
import { Button, palette } from "./ui";
import type { Machine } from "./useFleet";
import { styles } from "./WorkbenchUI";

type ProjectScope = Required<Scope>;
const startupProjectKey = "agentboard2:last-desktop-project";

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

export function AskWindow() {
  const { useFleet } = useFeature("fleet");
  const { QuickAskDialog, QuickAskSettings } = useFeature("quick-ask");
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

export function Workspace(){
  const { useFleet } = useFeature("fleet");
  const fleet = useFleet();
  // Keep the account page open across the workspace remount on login/logout.
  const [accountServer, setAccountServer] = useState<string>();
  return <WorkspaceBoard key={fleet.workspaceKey} fleet={fleet}
    accountServer={accountServer} setAccountServer={setAccountServer}/>;
}
function WorkspaceBoard({fleet,accountServer,setAccountServer}:{
  fleet:Fleet; accountServer?:string; setAccountServer(server?:string):void;
}){
  const { ui } = useClient();
  const { PluginPanel, usePanelPlugins } = useFeature("panels");
  const { TeamPanel, TeamHostBar } = useFeature("teams");
  const { TaskBoard, useBoard } = useFeature("board");
  const { BoardForm, TaskActionDialog, TodoDetail } = useFeature("tasks");
  const { ProjectNavigation, ProjectDrawer, RemoveProjectDialog } = useFeature("projects");
  const { useReleaseUpdates } = useFeature("updates");
  const { SettingsPanel } = useFeature("settings");
  const { QuickAskDialog, useAndroidAsk } = useFeature("quick-ask");
  const { BackgroundDictationStatus } = useFeature("dictation");
  const { ChatWorkspace } = useFeature("chat");
  const plugins=usePanelPlugins(fleet);
  const [teamTarget, setTeamTarget] = useState<TeamTarget>();
  const [panelKey, setPanelKey] = useState<string>();
  const selectedPanel = plugins.panels.find(p => p.key === panelKey);
  const [teamKey, setTeamKey] = useState("local");
  const teamHost = fleet.machines.find(m => m.key === teamKey)
    ?? fleet.machines.find(m => m.status === "online" && canManageTeams(m))
    ?? fleet.machines.find(m => canManageTeams(m));
  const resolvedTeamKey = teamHost?.key ?? teamKey;
  const teamClient = teamHost?.status === "online" && canManageTeams(teamHost) ? fleet.connectedClient(resolvedTeamKey) : undefined;
  const page = panelKey ? ui.pages.get(panelKey) : undefined;
  const showTeams = panelKey === "teams";
  const teamUI = fleet.machines.some(m => m.status === "online" && canManageTeams(m));
  const { width } = useWindowDimensions();
  const compact = width < 760;
  const denseBoard = !compact && width < 1240;
  const [showProjects, setShowProjects] = useState(false);
  const [historyBrowserOpen, setHistoryBrowserOpen] = useState(false);
  const [scope, setScope] = useState<Scope>();
  const [startupProject, setStartupProject] = useState(() => accountServer !== undefined ? undefined : readStartupProject());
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
  const [focus, setFocus] = useState<TabTarget>();
  const [history] = useState(() => new WorkspaceHistory());
  const [form, setForm] = useState<FormName>();

  const [asking, setAsking] = useState(false);
  const [settings, setSettings] = useState<SettingsPage | "index" | undefined>(accountServer !== undefined ? "devices" : undefined);
  function closeSettings() {
    setSettings(undefined);
    setAccountServer(undefined);
  }
  const board = useBoard(fleet, scope);
  const { filter, setFilter, taskIndex } = board;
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
  useEffect(() => desktopBridge?.onOpenBoard?.(() => changeScope()), [cancelStartupRestore]);
  useEffect(() => desktopBridge?.onNewTask(() => {
    cancelStartupRestore();
    setShowProjects(false);
    setForm("task");
  }), [cancelStartupRestore]);
  useEffect(() => {
    if (Platform.OS !== "android" || settings || (!scope && !panelKey) || form || showProjects) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (Keyboard.isVisible()) Keyboard.dismiss();
      else if (selection) setSelection(undefined);
      else if (panelKey) setPanelKey(undefined);
      else changeScope();
      return true;
    });
    return () => back.remove();
  }, [scope, selection, form, settings, showProjects, panelKey]);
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
  useLayoutEffect(() => {
    // The project records its own visit once the saved tab layout has loaded.
    if (Platform.OS === "web" && !scope?.project) history.visit({ scope, panelKey, filter });
  }, [history, scope, panelKey, filter]);
  useDesktopBack(() => {
    if (settings) return closeSettings();
    if (showProjects) return setShowProjects(false);
    if (currentProjectKey && historyBrowserOpen) return setHistoryBrowserOpen(false);
    const previous = history.back(({ scope, panelKey, tab }) => {
      if (panelKey) return panelKey === "teams" ? teamUI : ui.pages.has(panelKey) || plugins.panels.some(panel => panel.key === panelKey);
      if (!scope) return true;
      const machine = fleet.machines.find(item => item.key === scope.machine);
      if (!machine || !scope.project) return !!machine;
      const snapshot = machine.snapshot;
      if (!snapshot || !conversationProjects(snapshot).some(project => project.id === scope.project)) return false;
      return !tab || !("task" in tab) || (snapshot.chats ?? snapshot.tasks).some(task =>
        task.projectId === scope.project && task.id === tab.task && !task.archived);
    });
    if (!previous && !scope && !panelKey) return;
    changeScope(previous?.scope, previous?.tab);
    setPanelKey(previous?.panelKey);
    setFilter(previous?.filter ?? "");
  });

  function changeScope(next?: Scope, target?: TabTarget) {
    cancelStartupRestore();
    closeSettings();
    setPanelKey(undefined);
    saveStartupProject(next);
    setScope(next);
    setFocus(target);
    setSelection(undefined);
    setFilter("");
    setShowProjects(false);
  }

  function openAccount() {
    setAccountServer(fleet.account.session?.server ?? "");
    setSettings("devices");
    setShowProjects(false);
  }

  function openProjects() {
    Keyboard.dismiss();
    setShowProjects(true);
  }

  function openForm(next: FormName) {
    setShowProjects(false);

    setForm(next);
  }

  function openChat(machine: string, task: Pick<Task, "projectId" | "id">) {
    changeScope({ machine, project: task.projectId }, { task: task.id });
  }

  const actions: Actions = {
    board: () => changeScope(),
    page: id => { changeScope(); setPanelKey(id); },
    settings: () => { setShowProjects(false); setSettings("index"); },
    task: () => openForm("task"), project: () => openForm("project"), devices: openAccount,
    ask: () => desktopBridge?.openQuickAsk ? void desktopBridge.openQuickAsk() : openAsk(),
  };
  const preferences = useLayoutState(fleet.workspaceKey, currentProjectKey, scopedProject?.name);
  const { config } = preferences;
  const frame = { actions, fleet, compact, machine: scopedMachine, project: scopedProject };
  const navigation = <ProjectNavigation compact={compact} actions={actions} scope={scope} page={panelKey}
    taskIndex={taskIndex} changeScope={changeScope} close={() => setShowProjects(false)}
    updates={() => setSettings("updates")} remove={setRemoveProject} />;

  const todoMachine = selection && fleet.machines.find(m => m.key === selection.machine);
  const todo = todoMachine?.snapshot?.tasks.find(t => t.id === selection?.task);
  return <LayoutContext.Provider value={preferences}><PanelExtensions manager={plugins} />
  <TeamNavigation.Provider value={teamUI ? target => {
    if (target.machineKey) setTeamKey(target.machineKey);
    changeScope(); setTeamTarget(target); setPanelKey("teams");
  } : undefined}>
    <SafeAreaView style={[styles.shell, { backgroundColor: themes[config.theme].canvas }, phoneProject && { backgroundColor: palette.paper }]}>
    <StatusBar barStyle="dark-content" />
    {Platform.OS === "web" && <style>{`
      @media (forced-colors: none) {
        #project-list { --thumb: ${palette.darkMuted}80; --thumb-hover: ${palette.darkMuted}b3; --thumb-active: ${palette.darkMuted}; }
        [id^="board-task-list-"] { --thumb: ${palette.muted}66; --thumb-hover: ${palette.muted}99; --thumb-active: ${palette.muted}; }
        :is(#project-list, [id^="board-task-list-"]):is(:hover, :focus-within) { --thumb: var(--thumb-hover); }
        :is(#project-list, [id^="board-task-list-"])::-webkit-scrollbar { width: 10px; background: transparent; }
        :is(#project-list, [id^="board-task-list-"])::-webkit-scrollbar-thumb {
          background: var(--thumb) content-box;
          border: 2px solid transparent;
          border-radius: 10px;
        }
        :is(#project-list, [id^="board-task-list-"])::-webkit-scrollbar-thumb:hover { background-color: var(--thumb-active); }
        @supports not selector(::-webkit-scrollbar) {
          :is(#project-list, [id^="board-task-list-"]) { scrollbar-width: thin; scrollbar-color: var(--thumb) transparent; }
        }
      }
    `}</style>}
    {!settings && !compact && config.sidebar === "left" && navigation}
    {!settings && <Slot name="layout.left" value={frame} />}
    <View style={[styles.main, { backgroundColor: themes[config.theme].canvas }, !!settings && {display:"none"}]}>
      <Slot name="layout.main" value={frame} entryKey={currentProjectKey ? "chat" : panelKey ?? "board"}>
      {!phoneProject && !desktopProject && <View style={[styles.topbar, compact && styles.compactTopbar]}>
        {compact && <Pressable accessibilityRole="button" accessibilityLabel="机器与项目" accessibilityState={{ expanded: showProjects }}
          onPress={openProjects} style={({ pressed }) => [styles.drawerToggle, pressed && styles.drawerTogglePressed]}>
          <ComposerIcon name="sidebar" size={21} color={palette.ink} />
        </Pressable>}
        <Text numberOfLines={1} style={styles.breadcrumb}>
          {[compact ? "AgentBoard2" : "工作台", page?.label ?? selectedPanel?.title ?? (showTeams ? "团队协作" : scopedMachine?.name), showTeams ? undefined : scopedProject?.name].filter(Boolean).join(" / ")}
        </Text>
        {compact && (showTeams || page) && <Button kind="ghost" onPress={() => setPanelKey(undefined)}>返回看板</Button>}
        {Platform.OS === "android" && <Pressable accessibilityRole="button" accessibilityLabel="快速问答"
          onPress={openAsk} style={styles.drawerToggle}>
          <ComposerIcon name="question" size={22} color={palette.ink} />
        </Pressable>}
        {(!compact || scopedProject || selectedPanel || showTeams) &&
          <Button kind="primary" label="新建任务" onPress={() => openForm("task")}>＋ 新建任务</Button>}
      </View>}
      {updates.show && <View style={styles.updateNotice}>
        <Text style={styles.summary}>AgentBoard2 {updates.state.version} 已下载</Text>
        <Button onPress={() => void updates.open()}>{desktopBridge ? "重启并安装" : "安装更新"}</Button>
        <Button kind="ghost" onPress={updates.dismiss}>稍后</Button>
      </View>}
      {Platform.OS === "web" && <BackgroundDictationStatus />}
      {projectViews.map(({ key, machine, project }) => {
        const visible = !settings && key === currentProjectKey;
        return <ChatWorkspace key={key} project={project} machine={machine} fleet={fleet} focus={visible ? focus : undefined}
          visible={visible} retainProject={retainProject} compact={compact} history={history} clearFocus={setFocus}
          historyBrowserOpen={visible && historyBrowserOpen} setHistoryBrowserOpen={setHistoryBrowserOpen}
          openProjectChat={(machineKey, projectId, taskId) => openChat(machineKey, { projectId, id: taskId })}
          openProjectWorkspace={(machineKey, projectId) => changeScope({ machine: machineKey, project: projectId })}
          mobileActions={{ back: openProjects, ask: openAsk, createTask: () => openForm("task"),
            openTodo: (task) => setSelection({ machine: machine.key, task: task.id }) }} />;
      })}
      {selectedPanel && plugins.client && plugins.machine && <PluginPanel
        key={JSON.stringify([selectedPanel.key, selectedPanel.plugin.values, !!selectedPanel.plugin.clientRevisions?.[selectedPanel.id] || selectedPanel.plugin.manifest?.version])}
        client={plugins.client} panel={selectedPanel} machine={plugins.machine}
        configure={() => setSettings("plugins")} open={task => task.stage === "todo"
          ? setSelection({ machine: "local", task: task.id }) : openChat("local", task)} />}
      {showTeams && <TeamHostBar fleet={fleet} hostKey={resolvedTeamKey}
        select={key=>{setTeamTarget(undefined);setTeamKey(key);}} />}
      {teamClient && teamHost?.snapshot && showTeams && <TeamPanel key={JSON.stringify([resolvedTeamKey,teamTarget])}
        generation={JSON.stringify(fleet.account.directory?.organizations.map(o=>[o.id,o.revision]))} target={teamTarget} client={teamClient} snapshot={teamHost.snapshot}
        open={task => task.stage === "todo" ? setSelection({ machine: resolvedTeamKey, task: task.id }) : openChat(resolvedTeamKey, task)} />}
      {page && !settings && <page.View fleet={fleet} compact={compact} openChat={openChat} />}
      {!currentProjectKey && !selectedPanel && !showTeams && !page &&
        <TaskBoard model={board} compact={compact} denseBoard={denseBoard}
          title={scopedProject?.name ?? scopedMachine?.name ?? "全局看板"} noMachines={!fleet.machines.length}
          openAccount={openAccount} create={actions.task} act={(kind, item) => setTaskAction({ kind, item })}
          open={item => item.task.stage === "todo" ? setSelection({ machine: item.machine.key, task: item.task.id })
            : openChat(item.machine.key, item.task)} />}
      </Slot>
      <Slot name="layout.bottom" value={frame} />
    </View>
    {!settings && <Slot name="layout.right" value={frame} />}
    {!settings && !compact && config.sidebar === "right" && navigation}
    <Slot name="layout.overlay" value={frame} />
    {compact && !settings && <ProjectDrawer open={showProjects} width={Math.min(336, width - 48)} close={() => setShowProjects(false)}>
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
          project={taskAction.item.project} close={() => setTaskAction(undefined)} />
      : <TaskActionDialog action={taskAction} fleet={fleet} close={() => setTaskAction(undefined)} />)}
    {selection && (todo && todo.stage === "todo" && !todo.roleLabel && !todo.teamId &&
      todoMachine?.status === "online" && todoMachine.snapshot?.capabilities?.taskWorkspace
      ? <BoardForm key={todo.id} kind="task" fleet={fleet} machine={todoMachine} task={todo} launch
          project={todoMachine.snapshot.projects.find(p => p.id === todo.projectId)}
          close={() => setSelection(undefined)} />
      : <TodoDetail key={`${selection.machine}/${selection.task}`} selection={selection}
      fleet={fleet} close={() => setSelection(undefined)} edit={(item) => {
        setSelection(undefined);
        setTaskAction({ kind: "edit", item });
      }} />)}
    {form && <BoardForm key={form} kind={form} fleet={fleet} machine={scopedMachine} project={scopedProject}
      close={() => setForm(undefined)} />}
    {asking && <QuickAskDialog fleet={fleet} close={() => setAsking(false)}
      configure={() => { setAsking(false); setSettings("ask"); }} />}
    {settings && <SettingsPanel key={settings} server={accountServer} address={setAccountServer} newTask={()=>openForm("task")} plugins={plugins} pluginId={selectedPanel?.plugin.id} fleet={fleet} close={closeSettings}
      primaryMachine={scopedMachine?.key} project={scopedProject} updates={updates} initial={settings === "index" ? undefined : settings} />}
  </SafeAreaView></TeamNavigation.Provider></LayoutContext.Provider>;
}
