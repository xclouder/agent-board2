import AsyncStorage from "@react-native-async-storage/async-storage";
import { copyChatText } from "./chatWorkspaceClipboard";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AppState, Keyboard, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { internalTaskProjectId, type NativeConversation, type Project, type Task } from "@agentboard2/protocol";
import { reconcileChats, syncDesktopTabs, syncPhoneTabs, type ChatReceipts, type PhoneTabs as Tabs } from "./chatTabSync";
import { ChatPane } from "./ChatPane";
import { ChatSplitLanding } from "./ChatSplitLanding";
import { DesktopChatGroups } from "./DesktopChatGroups";
import { DesktopChatBrowser, chatBrowserUrl, type ChatBrowserTab } from "./DesktopChatBrowser";
import { DesktopChatToast } from "./DesktopChatToast";
import { desktopBridge } from "./connectionStorage";
import { DesktopChatFiles, type ChatSourceRequest } from "./DesktopChatSource";
import type { ChatFileTarget } from "./desktopChatFileLink";
import { forgetDesktopChatView } from "./desktopChatViewMemory";
import { chatTabAppearance, closeChatGroup, closeChatTab, emptyChatLayout, findChatGroup, findSiblingChatGroup, focusChatGroup, getChatGroup, measureChatLayout,
  openChatTab, placeSideChatTab, replaceChatTab, resizeChatSplit, restoreChatLayout, splitChatGroup, splitDropKeepsPosition, updateChatTabAppearance,
  type ChatGroup, type PaneDirection, type PaneEdge } from "./chatPaneLayout";
import { ChatResumeHistory, type ResumeDestination, type ResumeHistoryRequest } from "./ChatResumeHistory";
import { HistoryLog, type HistoryLogTab } from "./ChatHistoryLog";
import { AndroidChatSheet } from "./AndroidChatSheet";
import { AndroidWorkspacePanel, type WorkspacePanelKind } from "./AndroidWorkspacePanel";
import { ComposerIcon, ComposerIconButton, ProviderIcon } from "./ComposerIcons";
import { ProjectLocations } from "./ProjectLocations";
import type { QueueEditorSnapshot } from "./useQueuedChatEditor";
import { canChat, ChoiceList, preferredProvider } from "./forms";
import { Button, Dialog, ErrorText, Field, Pending, palette } from "./ui";
import type { Machine, useFleet } from "./useFleet";

type Fleet = ReturnType<typeof useFleet>;
type WorkspaceTab = ({ kind: "log" } & HistoryLogTab | { kind: "browser" } & ChatBrowserTab) & { group: string };

function newTab(tabs: Tabs, id: string): Tabs {
  return { ids: tabs.ids.includes(id) ? tabs.ids : [...tabs.ids, id], selected: id };
}

export function ChatWorkspace({ machine, project, fleet, focus, compact, openProjectChat, openProjectWorkspace, mobileActions,
  historyBrowserOpen, setHistoryBrowserOpen, visible, retainProject }: {
  machine: Machine;
  project: Project;
  fleet: Fleet;
  focus?: string;
  compact: boolean;
  visible: boolean;
  retainProject(machineKey: string, projectId: string, retain: boolean): void;
  historyBrowserOpen: boolean;
  setHistoryBrowserOpen(open: boolean): void;
  openProjectChat(machineKey: string, projectId: string, taskId: string): void;
  openProjectWorkspace(machineKey: string, projectId: string): void;
  mobileActions: { back(): void; createTask(): void; openTodo(task: Task): void };
}) {
  const key = `agentboard2:tabs:${machine.key}:${project.id}`;
  const layoutKey = `agentboard2:chat-layout:${machine.key}:${project.id}`;
  const desktopLayout = Platform.OS === "web";
  const workspaceBodyId = "agentboard2-chat-workspace-" + useId();
  const [source, setSource] = useState<ChatSourceRequest>();
  const [hasOpenFiles, setHasOpenFiles] = useState(false);
  const [tabs, setTabs] = useState<Tabs>({ ids: [] });
  const [layout, setLayout] = useState(emptyChatLayout);
  const [receipts, setReceipts] = useState<ChatReceipts>();
  const [queueEditors, setQueueEditors] = useState<ReadonlySet<string>>(new Set());
  const movedQueueEditors = useRef(new Map<string, { groupId: string; snapshot: QueueEditorSnapshot }>());
  const retainQueueEditor = useCallback((id: string, retain: boolean) => {
    setQueueEditors((current) => {
      if (current.has(id) === retain) return current;
      const next = new Set(current);
      if (retain) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const [workspaceTabs, setWorkspaceTabs] = useState<WorkspaceTab[]>([]);
  const workspaceTabsRef = useRef(workspaceTabs);
  workspaceTabsRef.current = workspaceTabs;
  const [selectedWorkspaceTabs, setSelectedWorkspaceTabs] = useState<Record<string, string | undefined>>({});
  const selectedWorkspaceTabsRef = useRef(selectedWorkspaceTabs);
  selectedWorkspaceTabsRef.current = selectedWorkspaceTabs;
  const [workspaceTabNames, setWorkspaceTabNames] = useState<Record<string, string>>({});
  const nameWorkspaceTab = useCallback((key: string, name: string) => {
    setWorkspaceTabNames((current) => current[key] === name ? current : { ...current, [key]: name });
  }, []);
  const codeWrapChoices = useRef(new Set<string>());
  const [ready, setReady] = useState(false);
  const [creating, setCreating] = useState(false);
  const [creatingIn, setCreatingIn] = useState<ChatGroup>();
  const [composerFocus, setComposerFocus] = useState<{ taskId: string; complete(): void }>();
  const todo = machine.snapshot?.tasks.filter((task) => task.projectId === project.id && task.stage === "todo") ?? [];
  const [showTodo, setShowTodo] = useState(false);
  const todoButton = todo.length > 0 && <Button onPress={() => { setPhoneProjectActions(false); setShowTodo(true); }}>
    待办 {todo.length}
  </Button>;
  const [historyOpen, setHistoryOpen] = useState(false);
  const [locationsOpen, setLocationsOpen] = useState(false);
  const [resumeHistory, setResumeHistory] = useState<ResumeHistoryRequest & { groupId?: string }>();
  const [phoneTabsOpen, setPhoneTabsOpen] = useState(false);
  const [phoneProjectActions, setPhoneProjectActions] = useState(false);
  const [workspacePanel, setWorkspacePanel] = useState<WorkspacePanelKind>();
  const { width } = useWindowDimensions();
  const [cliHistory, setCliHistory] = useState<{ task?: Task; groupId?: string }>();
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [provider, setProvider] = useState("");
  const [error, setError] = useState<string>();
  const [tabNotice, setTabNotice] = useState<string>();
  const [previewNotice, setPreviewNotice] = useState<{ title: string; detail: string }>();
  const [pinnedClose, setPinnedClose] = useState<{ kind: "chat" | "group"; id: string }>();
  const [bulkClose, setBulkClose] = useState<{ groupId: string; keep: string; chats: string[]; logs: string[] }>();
  const [busy, setBusy] = useState(false);
  const chats = useMemo(() => (machine.snapshot?.chats ?? machine.snapshot?.tasks?.filter((task) => task.stage !== "todo") ?? [])
    .filter((task) => task.projectId === project.id), [machine.snapshot, project.id]);
  const usable = machine.snapshot?.providers.filter((item) => item.enabled) ?? [];
  const client = () => fleet.clientFor(machine.key);
  const hasQueueEditor = desktopLayout && chats.some(({ id }) => queueEditors.has(id));
  const hasBrowserTab = workspaceTabs.some(({ kind }) => kind === "browser");
  const remoteBrowser = desktopLayout && machine.key !== "local" && machine.status === "online" &&
    machine.snapshot?.capabilities?.remoteChatBrowser === true;
  const remotePortPreview = desktopLayout && machine.key !== "local" && !machine.group &&
    machine.snapshot?.capabilities?.remotePortPreview === true && !!desktopBridge?.openPortPreview;
  const embeddedBrowser = remoteBrowser || (!!desktopBridge?.chatBrowserPartition && !!desktopBridge?.prepareChatBrowser &&
    desktopLayout && machine.key === "local");

  useLayoutEffect(() => {
    retainProject(machine.key, project.id, hasQueueEditor || hasOpenFiles || hasBrowserTab);
  }, [retainProject, machine.key, project.id, hasQueueEditor, hasOpenFiles, hasBrowserTab]);
  useLayoutEffect(() => () => retainProject(machine.key, project.id, false), [retainProject, machine.key, project.id]);

  useEffect(() => {
    setQueueEditors((current) => {
      const remaining = [...current].filter((id) => findChatGroup(layout.root, (group) => group.ids.includes(id)));
      return remaining.length === current.size ? current : new Set(remaining);
    });
  }, [layout.root]);

  useEffect(() => {
    if (!tabNotice) return;
    const timeout = setTimeout(() => setTabNotice(undefined), 2000);
    return () => clearTimeout(timeout);
  }, [tabNotice]);

  useEffect(() => {
    if (!previewNotice) return;
    const timeout = setTimeout(() => setPreviewNotice(undefined), 4500);
    return () => clearTimeout(timeout);
  }, [previewNotice]);

  const selectWorkspaceTab = useCallback((groupId: string, id?: string) => {
    setSelectedWorkspaceTabs((current) => current[groupId] === id ? current : { ...current, [groupId]: id });
  }, []);
  const focusComposer = useCallback((taskId: string) => {
    const request = { taskId, complete: () => setComposerFocus((current) => current === request ? undefined : current) };
    setComposerFocus(request);
  }, []);
  const openChat = useCallback((id: string, groupId?: string, before?: string | null, navigate = false) => {
    if (!desktopLayout) { setTabs((current) => newTab(current, id)); return; }
    const owner = (layout: typeof layoutRef.current) => findChatGroup(layout.root, (group) => group.ids.includes(id));
    const target = (layout: typeof layoutRef.current) => before === undefined ? owner(layout)?.id ?? groupId : groupId;
    const displayed = getChatGroup(layoutRef.current, target(layoutRef.current)) ?? getChatGroup(layoutRef.current);
    if (displayed) selectWorkspaceTab(displayed.id);
    if (navigate) focusComposer(id);
    const occupiedGroups = workspaceTabsRef.current.map(({ group }) => group);
    setLayout((current) => {
      const source = before !== undefined && owner(current);
      const next = openChatTab(current, id, target(current), before);
      return source && source.id !== next.active && source.ids.length === 1 && !occupiedGroups.includes(source.id)
        ? closeChatGroup(next, source.id) : next;
    });
  }, [desktopLayout, focusComposer, selectWorkspaceTab]);

  useEffect(() => {
    let live = true;
    function parse(value: string | null) {
      try { return value ? JSON.parse(value) : undefined; } catch { return undefined; }
    }
    const read = (key: string) => AsyncStorage.getItem(key).catch(() => null);
    Promise.all([read(key), desktopLayout ? read(layoutKey) : null]).then(([value, paneValue]) => {
      if (!live) return;
      const saved = parse(value);
      const legacy: Tabs | undefined = Array.isArray(saved?.ids) && saved.ids.every((id: unknown) => typeof id === "string") ? saved : undefined;
      const persisted = desktopLayout ? parse(paneValue) : saved;
      const seen = persisted?.receipts;
      if (seen && typeof seen === "object" && !Array.isArray(seen) &&
          Object.values(seen).every((id) => id === null || typeof id === "string")) setReceipts(seen);
      if (desktopLayout) setLayout(restoreChatLayout(persisted, legacy));
      else if (legacy) setTabs(legacy);
      setReady(true);
    });
    return () => { live = false; };
  }, [key, layoutKey, desktopLayout]);
  useEffect(() => {
    if (ready && focus) openChat(focus, undefined, undefined, true);
  }, [focus, ready, openChat]);
  const activeGroup = desktopLayout ? getChatGroup(layout) : undefined;
  const selected = chats.find((task) => task.id === (desktopLayout ? activeGroup?.selected : tabs.selected));
  const [foreground, setForeground] = useState(AppState.currentState === "active");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => setForeground(state === "active"));
    return () => subscription.remove();
  }, []);
  const viewing = visible && foreground && !(activeGroup && selectedWorkspaceTabs[activeGroup.id]) ? selected?.id : undefined;
  const baseline = machine.initialChatIds;
  const canSync = ready && machine.status === "online" && !!machine.snapshot?.chats;
  const sync = useMemo(() => canSync && baseline ? reconcileChats(chats, receipts, baseline, viewing) : undefined,
    [canSync, chats, receipts, baseline, viewing]);
  const unread = sync?.unread ?? new Set<string>();
  useLayoutEffect(() => {
    if (!sync || sync.receipts === receipts) return;
    setReceipts(sync.receipts);
    if (!sync.added.length && !sync.archived.length) return;
    if (desktopLayout) setLayout((current) => syncDesktopTabs(current, sync));
    else setTabs((current) => syncPhoneTabs(current, sync));
  }, [desktopLayout, receipts, sync]);
  useEffect(() => {
    if (!ready || (sync && sync.receipts !== receipts)) return;
    const state = desktopLayout ? layout : tabs;
    void AsyncStorage.setItem(desktopLayout ? layoutKey : key, JSON.stringify({ ...state, receipts })).catch(() => {});
  }, [key, layoutKey, tabs, layout, ready, desktopLayout, receipts, sync?.receipts]);
  const phoneLayout = Platform.OS === "android" && compact;
  const inlineHistory = Platform.OS === "web" && width >= 980;
  const openTabs = tabs.ids.flatMap((id) => chats.find((task) => task.id === id) ?? []);
  const canInspect = Boolean(selected && machine.snapshot?.capabilities?.chatWorkspace);
  const drawerWidth = Math.min(width * 0.78, 420);
  function openPhoneTabs() { Keyboard.dismiss(); setPhoneTabsOpen(true); }
  function openWorkspacePanel(kind: WorkspacePanelKind) {
    setPhoneTabsOpen(false);
    setWorkspacePanel(kind);
  }
  function switchPhoneTab(direction: -1 | 1) {
    const index = openTabs.findIndex(({ id }) => id === selected?.id);
    const next = index < 0 ? undefined : openTabs[index + direction];
    if (!next) return;
    Keyboard.dismiss();
    setTabs((current) => newTab(current, next.id));
  }
  const launchable = usable.filter(canChat);
  const canManageLocations = project.id !== internalTaskProjectId && fleet.machines.some(({ snapshot }) => snapshot?.capabilities?.projectAssociations);
  const activeProviderId = (launchable.find(({ id }) => id === provider) ?? preferredProvider(machine))?.id;

  function workspaceOpener(path: string, groupId: string) {
    const windows = /^(?:[a-z]:[/\\]|\\\\|\/\/)/iu.test(path);
    const normalize = (value: string) => windows ? value.replace(/\\/gu, "/").replace(/\/+$/u, "").toLowerCase() : value.replace(/\/+$/u, "");
    const key = normalize(path);
    const available = machine.snapshot?.chats ?? [];
    const currentProject = available.find((task) => !task.archived && task.projectId === project.id && normalize(task.cwd) === key);
    if (currentProject) return () => openChat(currentProject.id, groupId, undefined, true);
    const otherProject = machine.snapshot?.projects.find((project) => normalize(project.path) === key);
    if (otherProject) return () => {
      const task = available.find((task) => !task.archived && task.projectId === otherProject.id && normalize(task.cwd) === key);
      if (task) openProjectChat(machine.key, otherProject.id, task.id);
      else openProjectWorkspace(machine.key, otherProject.id);
    };
  }
  function closeTab(id: string) {
    if (desktopLayout) {
      forgetDesktopChatView(`${machine.key}/${id}`);
      setLayout((current) => {
        const group = findChatGroup(current.root, (group) => group.ids.includes(id));
        const next = closeChatTab(current, id);
        return group?.ids.length === 1 && !workspaceTabs.some((tab) => tab.group === group.id) ? closeChatGroup(next, group.id) : next;
      });
      return;
    }
    setTabs((current) => {
      const index = current.ids.indexOf(id);
      const ids = current.ids.filter((value) => value !== id);
      return { ids, selected: current.selected === id ? ids[index] ?? ids.at(-1) : current.selected };
    });
  }

  function closeDesktopTab(id: string) {
    if (chatTabAppearance(layout, id)?.pinned) setPinnedClose({ kind: "chat", id });
    else closeTab(id);
  }

  function closeOtherTabs(groupId: string, keep: string) {
    const chats = getChatGroup(layout, groupId)?.ids.filter((id) => id !== keep && !chatTabAppearance(layout, id)?.pinned) ?? [];
    const logs = workspaceTabs.filter(({ group }) => group === groupId).map(({ key }) => key);
    if (chats.length || logs.length) setBulkClose({ groupId, keep, chats, logs });
  }

  function confirmCloseOtherTabs() {
    if (!bulkClose) return;
    const { groupId, keep, chats, logs } = bulkClose;
    setBulkClose(undefined);
    const groupIds = getChatGroup(layout, groupId)?.ids;
    if (!groupIds?.includes(keep)) return;
    for (const id of chats) if (groupIds.includes(id)) forgetDesktopChatView(`${machine.key}/${id}`);
    setLayout((current) => {
      const group = getChatGroup(current, groupId);
      if (!group?.ids.includes(keep)) return current;
      return chats.reduce((next, id) => group.ids.includes(id) && !chatTabAppearance(current, id)?.pinned
        ? closeChatTab(next, id) : next, current);
    });
    const closingLogs = new Set(workspaceTabs.filter(({ group, key }) => group === groupId && logs.includes(key)).map(({ key }) => key));
    if (closingLogs.size) {
      setWorkspaceTabs((current) => current.filter(({ group, key }) => group !== groupId || !closingLogs.has(key)));
      setWorkspaceTabNames((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !closingLogs.has(key))));
      const selectedLog = selectedWorkspaceTabs[groupId];
      if (selectedLog && closingLogs.has(selectedLog)) selectWorkspaceTab(groupId);
    }
  }

  async function renameDesktopTab(id: string, title: string) {
    setError(undefined);
    try { await client().call("chat.rename", { taskId: id, title }); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  }

  async function copyDesktopTab(id: string) {
    setError(undefined);
    try {
      if (await copyChatText(id)) setTabNotice("已复制标签页 ID");
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  }

  function openChatGroup(groupId: string, direction: PaneDirection, cwd?: string) {
    const id = globalThis.crypto.randomUUID();
    setLayout((current) => splitChatGroup(current, groupId, id, direction, cwd));
  }

  function openSideChat(group: ChatGroup, source: Task, taskId: string) {
    const id = globalThis.crypto.randomUUID();
    const current = layoutRef.current;
    if (current.active === group.id && getChatGroup(current, group.id)?.selected === source.id) {
      const sibling = findSiblingChatGroup(current.root, group.id);
      if (sibling) selectWorkspaceTab(sibling.id);
      focusComposer(taskId);
    }
    setLayout((current) => placeSideChatTab(current, group.id, source.id, taskId, id, source.cwd ?? group.cwd));
  }

  function splitWithChat(groupId: string, taskId: string, edge: PaneEdge) {
    const id = globalThis.crypto.randomUUID();
    const cwd = chats.find(({ id }) => id === taskId)?.cwd;
    setLayout((current) => {
      const source = findChatGroup(current.root, (group) => group.ids.includes(taskId));
      if (!source || !getChatGroup(current, groupId)) return current;
      const retireSource = source.ids.length === 1 && !workspaceTabs.some((tab) => tab.group === source.id);
      if (retireSource && splitDropKeepsPosition(current.root, source.id, groupId, edge)) return current;
      const next = openChatTab(splitChatGroup(current, groupId, id, edge, cwd), taskId, id);
      return retireSource ? closeChatGroup(next, source.id) : next;
    });
  }

  function closeGroup(groupId: string) {
    for (const id of getChatGroup(layoutRef.current, groupId)?.ids ?? []) forgetDesktopChatView(`${machine.key}/${id}`);
    setLayout((current) => closeChatGroup(current, groupId));
    setWorkspaceTabs((current) => current.filter(({ group }) => group !== groupId));
    setSelectedWorkspaceTabs(({ [groupId]: _closed, ...rest }) => rest);
  }

  function closeDesktopGroup(groupId: string) {
    if (getChatGroup(layout, groupId)?.ids.some((id) => chatTabAppearance(layout, id)?.pinned)) {
      setPinnedClose({ kind: "group", id: groupId });
    } else closeGroup(groupId);
  }

  function openResumedChat({ taskId: id, projectId, machineKey, replace }: ResumeDestination) {
    if (!resumeHistory) return;
    setResumeHistory(undefined);
    if (machineKey !== machine.key || projectId !== project.id) {
      openProjectChat(machineKey, projectId, id);
      return;
    }
    if (!replace) {
      openChat(id, resumeHistory.groupId, undefined, true);
      return;
    }
    const { task, groupId } = resumeHistory;
    if (groupId) {
      if (id !== task.id) forgetDesktopChatView(`${machine.key}/${task.id}`);
      selectWorkspaceTab(groupId);
      setLayout((current) => replaceChatTab(current, task.id, id, groupId));
      focusComposer(id);
    } else {
      setTabs((current) => {
        if (task.id === id) return newTab(current, id);
        if (!current.ids.includes(task.id)) return newTab(current, id);
        const ids = current.ids.includes(id) ? current.ids.filter((tab) => tab !== task.id)
          : current.ids.map((tab) => tab === task.id ? id : tab);
        return { ids, selected: id };
      });
    }
  }

  async function create(providerId = activeProviderId, group?: ChatGroup) {
    if (!providerId || busy || machine.status !== "online") return;
    setError(undefined);
    setBusy(true);
    try {
      const cwd = chats.find(({ id }) => id === group?.selected)?.cwd ?? group?.cwd;
      const task = await client().call("chat.create", { projectId: project.id, providerId, cwd });
      openChat(task.id, group?.id, group ? null : undefined, true);
      setCreating(false);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }

  async function archive(task: Task) {
    try {
      await client().call("chat.archive", { taskId: task.id, archived: !task.archived });
      if (!task.archived) closeTab(task.id);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  }

  function openFromHistoryBrowser({ taskId, projectId, machineKey }: ResumeDestination) {
    if (!inlineHistory) setHistoryBrowserOpen(false);
    if (machineKey !== machine.key || projectId !== project.id) openProjectChat(machineKey, projectId, taskId);
    else openChat(taskId, undefined, undefined, !inlineHistory);
  }

  function openHistoryLog(tab: HistoryLogTab) {
    if (!inlineHistory) setHistoryBrowserOpen(false);
    const group = workspaceTabs.find(({ key }) => key === tab.key)?.group ?? layout.active;
    const entry: WorkspaceTab = { ...tab, kind: "log", group };
    setWorkspaceTabs((current) => current.some(({ key }) => key === tab.key)
      ? current.map((item) => item.key === tab.key ? entry : item) : [...current, entry]);
    setLayout((current) => focusChatGroup(current, group));
    selectWorkspaceTab(group, tab.key);
  }

  function closeWorkspaceTab(group: string, key: string) {
    const remaining = workspaceTabs.filter((tab) => tab.group === group && tab.key !== key);
    setWorkspaceTabs((current) => current.filter((tab) => tab.key !== key));
    setWorkspaceTabNames(({ [key]: _closed, ...names }) => names);
    if (selectedWorkspaceTabs[group] === key) {
      selectWorkspaceTab(group, getChatGroup(layout, group)?.selected ? undefined : remaining.at(-1)?.key);
    }
    if (!remaining.length) {
      setLayout((current) => getChatGroup(current, group)?.ids.length === 0 ? closeChatGroup(current, group) : current);
    }
  }

  function openBrowserPage(groupId: string, url: string, placement: "adjacent" | "source", taskId?: string) {
    if (!embeddedBrowser || !visibleRef.current) return;
    if (machine.key !== "local" && !taskId) return;
    const address = chatBrowserUrl(url);
    const current = layoutRef.current;
    const source = getChatGroup(current, groupId);
    if (!address || !source) return;
    const tabId = crypto.randomUUID();
    let target = groupId;
    if (placement === "adjacent") {
      const { groups } = measureChatLayout(current.root);
      const origin = groups.find(({ group }) => group.id === groupId)?.bounds;
      const right = origin && groups.find(({ group, bounds }) => group.id !== groupId &&
        Math.abs(bounds.left - origin.left - origin.width) < 0.001 &&
        Math.min(bounds.top + bounds.height, origin.top + origin.height) > Math.max(bounds.top, origin.top));
      const adjacent = right?.group ?? findSiblingChatGroup(current.root, groupId);
      if (adjacent) target = adjacent.id;
      else {
        target = crypto.randomUUID();
        const newGroup = target;
        setLayout((value) => ({ ...splitChatGroup(value, groupId, newGroup, "right", source.cwd), active: value.active }));
      }
    } else setLayout((value) => focusChatGroup(value, groupId));
    setWorkspaceTabs((tabs) => [...tabs, { kind: "browser", key: tabId, title: address.hostname, url: address.href, group: target,
      sourceTaskId: machine.key === "local" ? undefined : taskId }]);
    selectWorkspaceTab(target, tabId);
  }

  function openPortPreview(taskId: string, url: string) {
    void fleet.openPortPreview(machine.key, taskId, url).then((result) => {
      if (result.created && visibleRef.current) {
        setPreviewNotice({ title: `已从 ${machine.name} 转发端口 ${result.remotePort}`,
          detail: `已在系统浏览器中打开 ${new URL(result.url).host}` });
      }
    }).catch((error: unknown) => {
      if (visibleRef.current) setTabNotice((error instanceof Error ? error.message : String(error))
        .replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, ""));
    });
  }

  function openSource(task: Task, target: ChatFileTarget) {
    const active = document.activeElement;
    setSource({ taskId: task.id, cwd: task.cwd, target, trigger: active instanceof HTMLElement ? active : undefined });
  }

  function restoreSourceFocus(trigger?: HTMLElement) {
    if (!visibleRef.current) return;
    if (trigger?.getClientRects().length) { trigger.focus({ preventScroll: true }); return; }
    const workspace = document.getElementById(workspaceBodyId);
    const fallback = Array.from(workspace?.querySelectorAll<HTMLElement>('[data-testid="chat-transcript-region"]') ?? [])
      .find((region) => region.getClientRects().length);
    fallback?.focus({ preventScroll: true });
  }

  const historyBrowser = historyBrowserOpen && <ChatResumeHistory sidebar={inlineHistory}
    request={{ project, cwd: selected?.cwd ?? project.path, query: "" }} machine={machine}
    machines={fleet.machines} clientFor={fleet.clientFor} connectedClient={fleet.connectedClient} open={openFromHistoryBrowser}
    openLog={Platform.OS === "web" ? openHistoryLog : undefined} close={() => setHistoryBrowserOpen(false)} />;
  const historyIcon = <Pressable accessibilityRole="button" accessibilityLabel="代理会话历史"
    accessibilityState={{ expanded: historyBrowserOpen }}
    style={[styles.activityButton, historyBrowserOpen && styles.activitySelected]}
    onPress={() => setHistoryBrowserOpen(!historyBrowserOpen)}>
    <ComposerIcon name="history" size={16} color={historyBrowserOpen ? palette.accent : undefined} />
  </Pressable>;

  const history = chats.filter((task) => Boolean(task.archived) === showArchived &&
    `${task.title} ${task.providerId ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return <View style={[styles.workspace, !visible && { display: "none" }]}>
    <View style={styles.workspaceBody} nativeID={desktopLayout ? workspaceBodyId : undefined}>
    <View style={styles.chatSurface}>
    <ErrorText error={error} />
    {desktopLayout ? ready && <DesktopChatGroups
      visible={visible} layout={layout} chats={chats} providers={usable}
      workspaceTabsFor={(id) => workspaceTabs.filter(({ group }) => group === id)
        .map((tab) => ({ ...tab, name: workspaceTabNames[tab.key] ?? (tab.kind === "log" ? tab.title + " · 日志" : tab.title) }))}
      activeWorkspaceTab={(id) => selectedWorkspaceTabs[id]}
      quickCommands={{
        host: machine.status === "online" && machine.snapshot?.capabilities?.chatQuickCommands ? fleet.connectedClient(machine.key) : undefined,
        toolbar: !!machine.snapshot?.capabilities?.chatQuickCommandToolbar, id: project.id, label: project.name,
        defaultProvider: activeProviderId, reportError: setError,
        canOpenEditor: (groupId, sourceId, sourceLog) => {
          const current = layoutRef.current;
          return visibleRef.current && current.active === groupId && selectedWorkspaceTabsRef.current[groupId] === sourceLog &&
            getChatGroup(current, groupId)?.selected === sourceId;
        },
        open: (groupId, sourceId, sourceLog, id) => {
          const current = layoutRef.current;
          const owner = getChatGroup(current, groupId);
          if (visibleRef.current && owner?.id === current.active && selectedWorkspaceTabsRef.current[groupId] === sourceLog && owner.selected === sourceId) {
            openChat(id, groupId, undefined, true);
          } else {
            setLayout((latest) => openChatTab(latest, id, groupId, undefined, false));
          }
        },
      }}
      events={{
        unread,
        focus: (id) => setLayout((current) => focusChatGroup(current, id)),
        openChat: (groupId, id, before, navigate) => openChat(id, groupId, before, navigate),
        splitWithChat, closeOthers: closeOtherTabs,
        renameChat: (id, title) => void renameDesktopTab(id, title), copyChat: (id) => void copyDesktopTab(id),
        appearance: (id, patch) => setLayout((current) => updateChatTabAppearance(current, id, patch)),
        closeChat: closeDesktopTab, openWorkspaceTab: selectWorkspaceTab, closeWorkspaceTab, closeGroup: closeDesktopGroup,
        create: (group) => { setCreatingIn(group); setCreating(true); },
      }}
      resize={(id, ratio) => setLayout((current) => resizeChatSplit(current, id, ratio))}
      leading={compact && <ComposerIconButton compact icon="sidebar" label="机器与项目" onPress={mobileActions.back} />}
      actions={<>
        {todoButton}
        {canManageLocations && <ComposerIconButton compact icon="computer" label="项目位置" onPress={() => setLocationsOpen(true)} />}
        <ComposerIconButton compact icon="history" label="会话历史" onPress={() => setHistoryOpen(true)} />
        {(!inlineHistory || !historyBrowserOpen) && historyIcon}
        <ComposerIconButton compact icon="taskAdd" label="新建任务" onPress={mobileActions.createTask} />
      </>}
      render={(group, focused, quickCommandAction) => {
        const chat = chats.find(({ id }) => id === group.selected);
        const selectedTab = selectedWorkspaceTabs[group.id];
        return <>
          {workspaceTabs.filter((tab) => tab.group === group.id).map((tab) => tab.kind === "log"
            ? <HistoryLog key={`${tab.key}/${tab.session.resumeKey}`} active={visible && tab.key === selectedTab}
              client={fleet.connectedClient("local")} tab={tab} nameChanged={nameWorkspaceTab} />
            : <DesktopChatBrowser key={tab.key} active={visible && tab.key === selectedTab} tab={tab} titleChanged={nameWorkspaceTab}
              remoteClient={remoteBrowser ? fleet.connectedClient(machine.key) : undefined} remoteHostName={machine.name}
              openPortPreview={remotePortPreview && tab.sourceTaskId ? (url) => openPortPreview(tab.sourceTaskId!, url) : undefined}
              openPopup={(url) => {
                if (workspaceTabsRef.current.filter(({ kind }) => kind === "browser").length < 32) openBrowserPage(group.id, url, "source", tab.sourceTaskId);
              }} close={() => closeWorkspaceTab(group.id, tab.key)} />)}
          {group.ids.filter((id) => id === group.selected || queueEditors.has(id)).flatMap((id) => {
            const chat = chats.find((task) => task.id === id);
            if (!chat) return [];
            const shown = visible && id === group.selected && !selectedTab;
            return <View key={id} style={[styles.chatSurface, !shown && { display: "none" }]}>
            <ChatPane machine={machine} fleet={fleet} task={chat} desktopGroupActive={focused && shown} visible={shown}
              openSource={(target) => openSource(chat, target)}
              openBrowser={embeddedBrowser ? (url, placement) => openBrowserPage(group.id, url, placement, id) : undefined}
              openPortPreview={remotePortPreview ? (url) => openPortPreview(id, url) : undefined}
              retainQueueEditor={retainQueueEditor}
              queueEditorMove={{
                depart: (snapshot) => {
                  const destination = findChatGroup(layoutRef.current.root, (group) => group.ids.includes(id));
                  if (!destination || destination.id === group.id) return false;
                  movedQueueEditors.current.set(id, { groupId: destination.id, snapshot });
                  return true;
                },
                arrive: () => {
                  const move = movedQueueEditors.current.get(id);
                  if (move?.groupId === group.id) return move.snapshot;
                },
                arrived: () => { movedQueueEditors.current.delete(id); },
              }}
              quickCommandAction={quickCommandAction}
              closeSession={{ label: layout.root.kind === "split" && group.ids.length === 1 && !workspaceTabs.some((tab) => tab.group === group.id)
                ? "关闭窗格" : "关闭标签页", run: () => closeDesktopTab(chat.id) }}
              desktopWorkspace={{ open: (path) => workspaceOpener(path, group.id) }}
              focusRequest={composerFocus?.taskId === chat.id ? composerFocus : undefined}
              chooseCliHistory={(task) => setCliHistory({ task, groupId: group.id })} open={(id) => openChat(id, group.id, undefined, true)}
              resumeHistory={(request) => setResumeHistory({ ...request, groupId: group.id })}
              split={(direction) => openChatGroup(group.id, direction, chat.cwd ?? group.cwd)}
              openSideChat={(id) => openSideChat(group, chat, id)} />
            </View>;
          })}
          {!chat && !selectedTab && (layout.root.kind === "split" ? <ChatSplitLanding
            providers={launchable} preferred={activeProviderId} online={machine.status === "online"} busy={busy}
            chats={chats.filter((row) => !row.archived)}
            autofocus={focused} close={() => closeGroup(group.id)} launch={(id) => void create(id, group)}
            open={(id) => openChat(id, group.id, null, true)} /> : <View style={styles.empty}>
            <Text accessibilityRole="header" numberOfLines={1} style={styles.label}>{project.name}</Text>
            <Text style={styles.emptyTitle}>打开一条对话</Text>
            <Text style={styles.hint}>选择 Agent 开始新的会话，或从此项目的会话历史继续。</Text>
          </View>)}
        </>;
      }}
    /> : <>
      {phoneLayout && !selected && <View style={styles.phoneHeader}>
        <ComposerIconButton icon="sidebar" phone label="机器与项目" onPress={mobileActions.back} />
        <Text accessibilityRole="header" numberOfLines={1} style={styles.phoneTitle}>{project.name}</Text>
        <ComposerIconButton icon="more" phone label="会话与任务" onPress={() => setPhoneProjectActions(true)} />
        <ComposerIconButton icon="plus" phone label="新建对话" onPress={() => setCreating(true)} />
      </View>}
      {!phoneLayout && <>
        <View style={styles.projectHeader}>
          <View style={{ flex: 1, minWidth: 70 }}>
            <Text accessibilityRole="header" numberOfLines={1} style={styles.projectTitle}>{project.name}</Text>
            {!compact && <Text numberOfLines={1} style={styles.hint}>{project.path}</Text>}
          </View>
          {canManageLocations && <ComposerIconButton icon="computer" label="项目位置" onPress={() => setLocationsOpen(true)} />}
          {(!inlineHistory || !historyBrowserOpen) && historyIcon}
          {todoButton}
          <Button onPress={() => setHistoryOpen(true)}>会话历史</Button>
          <Button kind="primary" onPress={() => setCreating(true)}>＋ 对话</Button>
        </View>
        <View style={styles.tabs}>
          <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 5, padding: 6 }}>
            {openTabs.map((chat) => <View key={chat.id} style={[styles.tab, selected?.id === chat.id && styles.tabSelected]}>
              <Pressable accessibilityRole="button" accessibilityLabel={chat.title}
                accessibilityState={{ selected: selected?.id === chat.id }}
                onPress={() => openChat(chat.id)} style={styles.tabHit}>
                {unread.has(chat.id) && <View accessibilityLabel="未读消息" style={styles.unreadDot} />}
                {chat.forkedFrom && <ComposerIcon name="branch" size={13} />}
                <Text numberOfLines={1} style={[styles.label, styles.tabLabel]}>{chat.active && "● "}{chat.title}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={`关闭页签 ${chat.title}`}
                onPress={() => closeTab(chat.id)} hitSlop={3} style={styles.tabClose}><Text style={styles.hint}>×</Text></Pressable>
            </View>)}
          </ScrollView>
        </View>
      </>}
      {selected ? <View style={[styles.chatSurface, phoneLayout && phoneTabsOpen && [styles.drawerPreview,
        { transform: [{ translateX: -(drawerWidth - width * 0.025) }, { scale: 0.91 }] }]]}>
        <ChatPane key={selected.id} machine={machine} fleet={fleet} task={selected}
          phoneNavigation={phoneLayout ? { workspace: project.name, tabs: openTabs.length, unread: openTabs.some(({ id }) => unread.has(id)), codeWrapChoices: codeWrapChoices.current,
            back: mobileActions.back, openTabs: openPhoneTabs, switchTab: switchPhoneTab } : undefined}
          chooseCliHistory={(task) => setCliHistory({ task })} open={openChat} resumeHistory={setResumeHistory} />
      </View> : <View style={styles.empty}>
        <Text style={styles.emptyTitle}>打开一条对话</Text>
        <Text style={styles.hint}>选择 Agent 开始新的会话，或从此项目的会话历史继续。</Text>
      </View>}
    </>}
    </View>
    {desktopLayout && <DesktopChatFiles request={source} visible={visible} online={machine.status === "online"} connectionEpoch={machine.connectionEpoch}
      documents={Boolean(machine.snapshot?.capabilities?.workspaceDocuments)} writable={Boolean(machine.snapshot?.capabilities?.chatWorkspaceWrite)}
      client={client} retain={setHasOpenFiles} restoreFocus={restoreSourceFocus} />}
    {inlineHistory && historyBrowserOpen && <View style={[styles.historySide, { width: Math.min(400, Math.max(320, width * 0.29)) }]}>
      <View style={styles.historyActivityBar}>{historyIcon}</View>
      {historyBrowser}
    </View>}
    </View>
    {phoneTabsOpen && <Modal transparent animationType="fade" statusBarTranslucent navigationBarTranslucent
      onRequestClose={() => setPhoneTabsOpen(false)}>
      <View style={styles.phoneTabsBackdrop}>
      <Pressable accessibilityRole="button" accessibilityLabel="返回当前对话" style={{ flex: 1 }} onPress={() => setPhoneTabsOpen(false)} />
      <SafeAreaView accessibilityViewIsModal style={[styles.phoneTabsPanel, { width: drawerWidth }]}>
        <View style={styles.phoneTitleActions}>
          <View style={styles.phoneTabsTitle}>
            <Text accessibilityRole="header" numberOfLines={1} style={styles.phoneDrawerTitle}>{project.name}</Text>
            <Text numberOfLines={1} style={styles.hint}>{machine.name}</Text>
          </View>
          <ComposerIconButton icon="more" phone label="项目操作" onPress={() => { setPhoneTabsOpen(false); setPhoneProjectActions(true); }} />
        </View>
      <Pressable accessibilityRole="button" disabled={!canInspect} onPress={() => openWorkspacePanel("git")} style={styles.phoneDrawerRow}>
        <ComposerIcon name="branch" size={19} />
        <Text style={[styles.phoneDrawerText, !canInspect && styles.phoneDisabled]}>源代码管理</Text>
        <View style={styles.phoneForward}><ComposerIcon name="chevron" size={16} /></View>
      </Pressable>
      <Pressable accessibilityRole="button" disabled={!canInspect} onPress={() => openWorkspacePanel("files")} style={styles.phoneDrawerRow}>
        <ComposerIcon name="folder" size={19} />
        <Text style={[styles.phoneDrawerText, !canInspect && styles.phoneDisabled]}>文件</Text>
        <View style={styles.phoneForward}><ComposerIcon name="chevron" size={16} /></View>
      </Pressable>
      <ScrollView style={styles.phoneTabList} keyboardShouldPersistTaps="handled">
        {openTabs.map((task) => {
          const active = task.id === selected?.id;
          const provider = usable.find(({ id }) => id === task.providerId);
          return <View key={task.id} style={[styles.phoneTab, active && styles.phoneTabActive]}>
            <Pressable accessibilityRole="tab" accessibilityState={{ selected: active }} style={styles.phoneTabHit}
              onPress={() => { setTabs((current) => newTab(current, task.id)); setPhoneTabsOpen(false); }}>
              {unread.has(task.id) && <View accessibilityLabel="未读消息" style={styles.unreadDot} />}
              {provider && <ProviderIcon id={provider.id} label={provider.name} size={16} />}
              <Text numberOfLines={1} style={[styles.label, { flex: 1 }]}>{task.title}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`关闭页签 ${task.title}`} style={styles.tabClose}
              onPress={() => closeTab(task.id)}><Text style={styles.hint}>×</Text></Pressable>
          </View>;
        })}
      </ScrollView>
      <View style={styles.phoneTabActions}>
        <Pressable accessibilityRole="button" onPress={() => { setPhoneTabsOpen(false); setCreating(true); }} style={styles.phoneNewTab}>
          <ComposerIcon name="plus" size={20} color="#fff" />
          <Text style={styles.phoneNewTabLabel}>新建对话</Text>
        </Pressable>
      </View>
      </SafeAreaView>
      </View>
    </Modal>}
    {showTodo && <Dialog title="项目待办" close={() => setShowTodo(false)}>
      <ScrollView style={{ maxHeight: 330 }}>
        {todo.map((task) => <Pressable accessibilityRole="button" key={task.id} style={styles.historyRow}
          onPress={() => { setShowTodo(false); mobileActions.openTodo(task); }}>
          <Text style={styles.label} numberOfLines={2}>{task.title || task.description}</Text>
        </Pressable>)}
      </ScrollView>
    </Dialog>}
    {phoneProjectActions && <AndroidChatSheet title="项目操作" close={() => setPhoneProjectActions(false)}>
      {todoButton}
      <Button kind="ghost" onPress={() => { setPhoneProjectActions(false); setHistoryBrowserOpen(true); }}>代理会话历史</Button>
      <Button kind="ghost" onPress={() => { setPhoneProjectActions(false); setHistoryOpen(true); }}>会话历史</Button>
      {canManageLocations && <Button kind="ghost" onPress={() => { setPhoneProjectActions(false); setLocationsOpen(true); }}>项目位置</Button>}
      <Button kind="ghost" onPress={() => { setPhoneProjectActions(false); mobileActions.createTask(); }}>新建任务</Button>
    </AndroidChatSheet>}
    {workspacePanel && selected && <AndroidWorkspacePanel key={selected.id} kind={workspacePanel} machineKey={machine.key}
      projectId={project.id} projectName={project.name} taskId={selected.id} cwd={selected.cwd}
      client={fleet.connectedClient(machine.key)} writable={Boolean(machine.snapshot?.capabilities?.chatWorkspaceWrite)}
      documents={Boolean(machine.snapshot?.capabilities?.workspaceDocuments)}
      gitWorkflow={Boolean(machine.snapshot?.capabilities?.workspaceGitActions)}
      branchCompare={Boolean(machine.snapshot?.capabilities?.workspaceBranchCompare)}
      branchSwitch={Boolean(machine.snapshot?.capabilities?.workspaceBranchSwitch)}
      pullRequests={Boolean(machine.snapshot?.capabilities?.workspacePullRequest)}
      pullRequestDiscussions={Boolean(machine.snapshot?.capabilities?.workspacePullRequestDiscussion)}
      pullRequestFiles={Boolean(machine.snapshot?.capabilities?.workspacePullRequestFiles)}
      pullRequestLines={Boolean(machine.snapshot?.capabilities?.workspacePullRequestLines)}
      reviewEnabled={Boolean(machine.snapshot?.capabilities?.workspaceReview)}
      openChat={(id) => { setWorkspacePanel(undefined); setTabs((current) => newTab(current, id)); }}
      close={() => { setWorkspacePanel(undefined); setPhoneTabsOpen(true); }} />}
    {tabNotice && <View accessibilityRole="alert" pointerEvents="none" style={styles.tabNotice}><Text style={styles.label}>{tabNotice}</Text></View>}
    {visible && previewNotice && <DesktopChatToast icon="check" title={previewNotice.title}
      detail={previewNotice.detail} closeLabel="关闭转发提示" close={() => setPreviewNotice(undefined)} />}
    {visible && <>
    {pinnedClose && <Dialog title="关闭固定标签" close={() => setPinnedClose(undefined)} maxWidth={410}>
      <Text style={styles.hint}>{pinnedClose.kind === "group" ? "这个分屏包含固定标签。要关闭整个分屏吗？" : "这个标签已固定。要关闭它吗？"}</Text>
      <View style={styles.actions}>
        <Button onPress={() => setPinnedClose(undefined)}>取消</Button>
        <Button kind="primary" onPress={() => {
          if (pinnedClose.kind === "group") closeGroup(pinnedClose.id);
          else closeTab(pinnedClose.id);
          setPinnedClose(undefined);
        }}>关闭</Button>
      </View>
    </Dialog>}
    {bulkClose && <Dialog title="关闭其他标签页？" close={() => setBulkClose(undefined)} maxWidth={405}>
      <Text style={styles.hint}>将关闭当前窗格内其他未固定的标签页。</Text>
      <View style={styles.actions}>
        <Button onPress={() => setBulkClose(undefined)}>取消</Button>
        <Button kind="primary" onPress={confirmCloseOtherTabs}>关闭标签页</Button>
      </View>
    </Dialog>}
    {creating && <Dialog title="新建对话" close={() => setCreating(false)}>
      <ChoiceList options={launchable.map(({ id, name }) => ({ id, label: name }))}
        selected={activeProviderId ?? ""} onChange={setProvider} />
      {!launchable.length && <Text style={styles.hint}>请先在设置里启用支持 Chat 的 Provider。</Text>}
      <ErrorText error={error} />
      <Button kind="primary" disabled={!activeProviderId || busy || machine.status !== "online"}
        onPress={() => void create(activeProviderId, creatingIn)}>打开会话</Button>
    </Dialog>}
    {historyOpen && <Dialog title="会话历史" close={() => setHistoryOpen(false)}>
      <Field label="搜索会话" value={search} onChange={setSearch} placeholder="标题或 Provider" />
      <ChoiceList options={[{ id: "open", label: "会话" }, { id: "archived", label: "已归档" }]}
        selected={showArchived ? "archived" : "open"} onChange={(value) => setShowArchived(value === "archived")} />
      {usable.some((item) => item.nativeHistory) && <Button disabled={machine.status !== "online"}
        onPress={() => { setHistoryOpen(false); setCliHistory({}); }}>导入 CLI 会话</Button>}
      <ScrollView style={{ maxHeight: 330 }} keyboardShouldPersistTaps="handled">
        {history.map((task) => <View key={task.id} style={[styles.historyRow, { flexDirection: "row", alignItems: "center" }]}>
          <Pressable accessibilityRole="button" style={{ flex: 1 }}
            onPress={() => { openChat(task.id, undefined, undefined, true); setHistoryOpen(false); }}>
            <Text style={styles.label}>{task.title}</Text>
            <Text style={styles.hint}>{task.providerId} · {new Date(task.updatedAt).toLocaleString()}</Text>
          </Pressable>
          {task.kind === "chat" && <Button disabled={task.active || machine.status !== "online"} onPress={() => void archive(task)}>
            {task.archived ? "恢复" : "归档"}
          </Button>}
        </View>)}
        {!history.length && <Text style={styles.hint}>暂无符合条件的会话</Text>}
      </ScrollView>
      <ErrorText error={error} />
    </Dialog>}
    {cliHistory && <CliHistoryDialog machine={machine} project={project} task={cliHistory.task} client={client}
      close={() => setCliHistory(undefined)} open={(id) => {
        openChat(id, cliHistory.groupId, undefined, true);
        setCliHistory(undefined);
      }} />}
    {resumeHistory && <ChatResumeHistory request={resumeHistory} machine={machine} machines={fleet.machines} clientFor={fleet.clientFor}
      close={() => setResumeHistory(undefined)} open={openResumedChat} />}
    {!inlineHistory && historyBrowser}
    {locationsOpen && <ProjectLocations project={project} machine={machine} fleet={fleet} close={() => setLocationsOpen(false)} />}
    </>}
  </View>;
}

function CliHistoryDialog({ machine, project, task, client, close, open }: {
  machine: Machine; project: Project; task?: Task;
  client(): ReturnType<Fleet["clientFor"]>; close(): void; open(id: string): void;
}) {
  const providers = machine.snapshot?.providers.filter((item) => item.enabled && item.nativeHistory) ?? [];
  const [provider, setProvider] = useState(task?.providerId ?? providers.find((item) => item.default)?.id ?? providers[0]?.id ?? "");
  const [rows, setRows] = useState<NativeConversation[]>([]);
  const [search, setSearch] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [working, setWorking] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string>();
  const access = useRef(client);
  access.current = client;
  const projectId = project.id;
  const taskId = task?.id;
  const online = machine.status === "online";
  useEffect(() => {
    if (!provider || !online) return;
    let live = true;
    setRows([]);
    setWorking(true);
    setError(undefined);
    void access.current().call("chat.history", { projectId, providerId: provider, taskId }).then((items) => {
      if (live) setRows(items);
    }).catch((err: unknown) => {
      if (live) setError(err instanceof Error ? err.message : String(err));
    }).finally(() => { if (live) setWorking(false); });
    return () => { live = false; };
  }, [online, projectId, taskId, provider, refresh]);

  async function adopt(work: () => Promise<Task>) {
    setImporting(true);
    setError(undefined);
    try { open((await work()).id); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setImporting(false); }
  }

  const canCopy = (machine.protocolVersion ?? 1) >= 2 && provider === "codex";
  const filtered = rows.filter(({ id, title }) => (title + " " + id).toLowerCase().includes(search.trim().toLowerCase()));
  return <Dialog title={task ? "继续 CLI 会话" : "导入 CLI 会话"} close={importing ? () => {} : close}>
    <Text style={styles.hint}>{task?.cwd ?? project.path}</Text>
    {!task && <ChoiceList options={providers.map(({ id, name }) => ({ id, label: name }))}
      selected={provider} onChange={(id) => { if (!importing) setProvider(id); }} />}
    <Field label="搜索 CLI 会话" value={search} onChange={setSearch} placeholder="标题或会话 ID" />
    <ScrollView style={{ maxHeight: 360 }} keyboardShouldPersistTaps="handled">
      {working && <Pending />}
      {!working && !filtered.length && !error && <Text style={styles.hint}>此工作区暂无可接续的 CLI 会话。</Text>}
      {filtered.map((row) => <Pressable key={row.id} style={styles.historyRow} accessibilityRole="button" disabled={importing || !online}
        onPress={() => void adopt(() => client().call("chat.adopt", {
          projectId, providerId: provider, taskId, sessionId: row.id, ...(canCopy && { copy: true }),
        }))}>
        <Text style={styles.label}>{row.title}</Text>
        <Text style={styles.hint}>{row.updatedAt ? new Date(row.updatedAt).toLocaleString() : row.id}</Text>
      </Pressable>)}
    </ScrollView>
    {importing && <Pending />}
    <ErrorText error={error} />
    <View style={styles.actions}>
      <Button disabled={importing || working || !provider || !online} onPress={() => setRefresh((value) => value + 1)}>刷新 CLI 会话</Button>
      {taskId && <Button disabled={importing || !online}
        onPress={() => void adopt(() => client().call("chat.terminal.newChat", { taskId }))}>开始新的 Chat</Button>}
    </View>
  </Dialog>;
}

const styles = StyleSheet.create({
  unreadDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: palette.accent },
  workspace: { flex: 1, minHeight: 0, backgroundColor: palette.paper },
  workspaceBody: { flex: 1, minWidth: 0, minHeight: 0, flexDirection: "row" },
  historyActivityBar: { flexDirection: "row", alignItems: "center", minHeight: 38, paddingHorizontal: 8, borderBottomWidth: 1,
    borderColor: palette.edge, backgroundColor: palette.canvas },
  activityButton: { width: 30, height: 30, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  activitySelected: { backgroundColor: palette.accentSoft },
  historySide: { minHeight: 0, borderLeftWidth: 1, borderColor: palette.edge },
  phoneHeader: { height: 52, paddingHorizontal: 9, flexDirection: "row", alignItems: "center", gap: 5 },
  phoneTitle: { flex: 1, color: palette.ink, fontSize: 17, fontWeight: "600" },
  chatSurface: { flex: 1, minWidth: 0, minHeight: 0 },
  drawerPreview: { borderRadius: 30, overflow: "hidden", backgroundColor: palette.paper, elevation: 6 },
  phoneTabsBackdrop: { flex: 1, flexDirection: "row", backgroundColor: "rgba(0,0,0,0.11)" },
  phoneTabsPanel: { backgroundColor: "#f5f5f5" },
  phoneTitleActions: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12 },
  phoneTabsTitle: { flex: 1, paddingVertical: 14, minWidth: 0, gap: 3 },
  phoneDrawerTitle: { fontSize: 20, color: palette.ink, fontWeight: "700" },
  phoneDrawerRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 15, gap: 10, minHeight: 44 },
  phoneDrawerText: { flex: 1, fontSize: 16, color: palette.ink },
  phoneDisabled: { opacity: 0.4 },
  phoneForward: { transform: [{ rotate: "-90deg" }] },
  phoneTabList: { flex: 1, marginHorizontal: 8, marginTop: 12 },
  phoneTab: { flexDirection: "row", alignItems: "center", borderRadius: 12 },
  phoneTabActive: { backgroundColor: "#e2e2e2" },
  phoneTabHit: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 12, paddingHorizontal: 10 },
  phoneTabActions: { padding: 14, alignItems: "flex-end" },
  phoneNewTab: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 17, minHeight: 46,
    borderRadius: 23, backgroundColor: "#171717" },
  phoneNewTabLabel: { color: "#fff", fontSize: 15, fontWeight: "600" },
  projectHeader: { flexDirection: "row", alignItems: "center", gap: 8, padding: 13, borderBottomWidth: 1, borderColor: palette.edge },
  projectTitle: { color: palette.ink, fontSize: 22, fontWeight: "700" },
  empty: { flex: 1, padding: 20, alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: palette.canvas },
  emptyTitle: { fontSize: 19, fontWeight: "700", color: palette.ink },
  tabs: { backgroundColor: palette.canvas, borderBottomWidth: 1, borderColor: palette.edge },
  tab: { flexDirection: "row", borderRadius: 8, alignItems: "center", borderWidth: 1, borderColor: "transparent" },
  tabSelected: { backgroundColor: palette.paper, borderColor: palette.edge },
  tabHit: { flexDirection: "row", alignItems: "center", gap: 5, paddingLeft: 9, paddingVertical: 8, maxWidth: 182 },
  tabLabel: { minWidth: 0, flexShrink: 1 },
  tabClose: { padding: 8 },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 },
  historyRow: { borderTopWidth: 1, borderColor: palette.edge, paddingVertical: 10, gap: 3 },
  tabNotice: { position: "absolute", right: 18, bottom: 17, paddingVertical: 10, paddingHorizontal: 14, zIndex: 15,
    backgroundColor: palette.paper, borderColor: palette.edge, borderWidth: 1, borderRadius: 8 },
  hint: { color: palette.secondary, fontSize: 12 },
  label: { fontSize: 13, fontWeight: "600", color: palette.ink },
});
