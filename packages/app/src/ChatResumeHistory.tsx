import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Clipboard from "expo-clipboard";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { FlatList, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type TextInput, type TextInputProps,
  type ViewToken } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import { logicalProjectId, resumeHistoryStep, resumeSearchQueryLimit } from "@agentboard2/protocol";
import type { Params, Project, ResumeConversationPreview, ResumeHistoryDepth, Task } from "@agentboard2/protocol";
import { ComposerIcon, ComposerIconButton, ProviderIcon } from "./ComposerIcons";
import { ComposerPopover } from "./ComposerPopover";
import { HistoryHandoff } from "./ChatHistoryActions";
import type { HistoryLogTab } from "./ChatHistoryLog";
import {
  ResumeHeaderActions, ResumeMenu, ResumeMenuRow, ResumeScanStatus, ResumeScopeBar, ResumeSearchField,
  type ResumeGroup, type HistoryScope, type ResumeScope,
} from "./ResumeHistoryControls";
import { Button, Dialog, ErrorText, Pending, palette } from "./ui";
import type { Machine } from "./useFleet";
import {
  historyPreviewsAllowed, historyTarget, nativeHistoryKey, savedHistoryKey, useResumeHistorySources, type ResumeOrigin, type ResumeWorkspace,
} from "./useResumeHistorySources";
import { useResumeSessionSummaries } from "./useResumeSessionSummaries";

export type ResumeHistoryRequest = { task: Task; query: string };
type ProjectHistoryRequest = { project: Project; cwd: string; query: string };
export type ResumeDestination = { taskId: string; projectId: string; machineKey: string; replace: boolean };
type Result = ResumeWorkspace & {
  key: string;
  title: string;
  createdAt?: string;
  updatedAt?: string;
  providerId?: string;
  archived?: boolean;
  preview?: string;
  messageCount?: number;
} & ({ taskId: string } | { sessionId: string; providerId: string; resumeKey?: string });
type ResumeApproval = { result: Result; turnId: string; targetId?: string };
type HistoryGroup = { key: string; label: string; rows: Result[] };
type HistoryItem = { kind: "session"; key: string; row: Result } | { kind: "group"; key: string; group: HistoryGroup };
const groupHeight = 32;
const detailBottom = 9;
const sortsKey = "agentboard2:resume-history-sorts";
const groupKey = "agentboard2:resume-history-group";
const depthKey = "agentboard2:resume-history-depth";
const searchSorts = [{ id: "relevance", label: "最相关" }, { id: "newest", label: "最新" }] as const;
const browseSorts = [{ id: "updated", label: "最近更新" }, { id: "created", label: "创建时间" }] as const;
type HistorySorts = { browse: typeof browseSorts[number]["id"]; search: typeof searchSorts[number]["id"] };
type SortId = HistorySorts[keyof HistorySorts];

function relativeTime(date: string, now: number) {
  const minutes = Math.floor((now - Date.parse(date)) / 60_000);
  if (!Number.isFinite(minutes)) return "时间未知";
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  return months < 12 ? `${months} 个月前` : `${Math.floor(months / 12)} 年前`;
}

function HighlightedExcerpt({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return text;
  const pattern = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|");
  return text.split(new RegExp(`(${pattern})`, "giu")).map((part, index) => index % 2
    ? <Text key={index} style={styles.highlight}>{part}</Text> : part);
}

function PreviewHeading({ icon, children }: { icon: Parameters<typeof ComposerIcon>[0]["name"]; children: string }) {
  return <View style={styles.previewHeading}>
    <ComposerIcon name={icon} size={13} />
    <Text style={styles.detailHeading}>{children}</Text>
  </View>;
}

function ConversationDetails({ input, machineKey, client, location, terms, reportHeight, actions, allowCopy }: {
  input?: Params<"chat.resume.preview">;
  machineKey: string;
  client: RefObject<(machineKey: string) => BoardClient>;
  location?: { name: string; cwd: string; branch: boolean; current: boolean };
  terms: string[];
  reportHeight(height: number, ready: boolean): void;
  actions?: ReactNode;
  allowCopy: boolean;
}) {
  const key = input && JSON.stringify(input);
  const [state, setState] = useState<{ key: string; preview?: ResumeConversationPreview; error?: string }>();
  const [copyStatus, setCopyStatus] = useState<"copied" | "error">();
  useEffect(() => {
    if (!key) return;
    let live = true;
    void Promise.resolve().then(() => client.current(machineKey).call("chat.resume.preview", {
      ...JSON.parse(key), fullPrompt: true,
    })).then((preview) => {
      if (live) setState({ key, preview });
    }, (error: unknown) => {
      if (live) setState({ key, error: error instanceof Error ? error.message : String(error) });
    });
    return () => { live = false; };
  }, [client, key, machineKey]);
  const current = state?.key === key ? state : undefined;
  const preview = current?.preview;
  const firstPrompt = preview?.firstPrompt ?? preview?.recent.find(({ role }) => role === "user")?.excerpt;
  return <View style={styles.details} accessibilityLabel="会话预览"
    onLayout={({ nativeEvent }) => reportHeight(nativeEvent.layout.height, !key || Boolean(current))}>
    {actions && <View style={styles.previewActions}>{actions}</View>}
    {key && !current && <Pending label="正在读取预览" />}
    <ErrorText error={current?.error} />
    {current && <>
      <View style={styles.previewSection}>
        <PreviewHeading icon="selectText">{firstPrompt && !preview?.firstPrompt ? "提示预览" : "首次提示"}</PreviewHeading>
        <View style={styles.previewCard}>
          <View style={styles.promptAuthor}>
            <Text style={styles.role}>你</Text>
            {allowCopy && firstPrompt && <Pressable accessibilityRole="button"
              accessibilityLabel={preview?.firstPrompt ? "复制首次提示" : "复制提示预览"} style={styles.copyPrompt}
              onPress={() => void Clipboard.setStringAsync(firstPrompt).then((copied) => setCopyStatus(copied ? "copied" : "error"),
                () => setCopyStatus("error"))}>
              <ComposerIcon name={copyStatus === "copied" ? "check" : "copy"} size={13} />
              <Text style={styles.detail}>{copyStatus === "copied" ? "已复制" : "复制"}</Text>
            </Pressable>}
          </View>
          {copyStatus === "error" && <ErrorText error="无法写入剪贴板" />}
          {firstPrompt ? <ScrollView testID="resume-first-prompt-scroll" nestedScrollEnabled
            style={styles.firstPromptScroll}>
            <Text testID="resume-first-prompt" selectable style={styles.previewText}>{firstPrompt}</Text>
          </ScrollView> : <Text style={styles.detail}>没有可用的首次提示</Text>}
        </View>
      </View>
      <View style={styles.previewSection}>
        <PreviewHeading icon="comment">最近轮次</PreviewHeading>
        {preview?.recent.length ? preview.recent.map(({ role, excerpt }, index) =>
          <View key={index} style={[styles.previewCard, role === "assistant" && styles.agentPreview]}>
            <Text style={styles.role}>{role === "user" ? "你" : "Agent"}</Text>
            <Text selectable numberOfLines={6} style={styles.previewText}><HighlightedExcerpt text={excerpt} terms={terms} /></Text>
          </View>) : <Text style={styles.emptyPreview}>没有可用的对话预览</Text>}
      </View>
      {location && <View style={styles.previewSection}>
        <PreviewHeading icon={location.branch ? "branch" : "folder"}>{location.branch ? "工作树" : "工作区"}</PreviewHeading>
        <Text selectable style={styles.previewText}>
          {location.current ? (location.branch ? "当前工作树 · " : "当前工作区 · ") : ""}{location.name}
        </Text>
        {location.cwd !== location.name && <Text selectable style={styles.detail}>{location.cwd}</Text>}
      </View>}
      <View style={styles.previewSection}>
        <PreviewHeading icon="user">账户</PreviewHeading>
        <Text selectable style={preview?.accountLabel ? styles.previewText : styles.detail}>{preview?.accountLabel ?? "未知"}</Text>
      </View>
    </>}
  </View>;
}

function SortMenu({ options, selected, onSelect }: {
  options: readonly { id: SortId; label: string }[];
  selected: SortId;
  onSelect(id: SortId): void;
}) {
  return <ResumeMenu focusSelected>
    {options.map(({ id, label }) => <ResumeMenuRow key={id} label={label} selected={id === selected} onPress={() => onSelect(id)} />)}
  </ResumeMenu>;
}

export function ChatResumeHistory({ request, machine, machines, clientFor, connectedClient, open, openLog, importCli, close, sidebar = false }: {
  request: ResumeHistoryRequest | ProjectHistoryRequest;
  machine: Machine;
  machines: readonly Machine[];
  clientFor(machineKey: string): BoardClient;
  connectedClient?(machineKey: string): BoardClient | undefined;
  open(destination: ResumeDestination): void;
  openLog?(tab: HistoryLogTab): void;
  close(): void;
  importCli?(): void;
  sidebar?: boolean;
}) {
  const task = "task" in request ? request.task : undefined;
  const browsing = "project" in request;
  const anchor: ResumeOrigin = "project" in request ? { projectId: request.project.id, cwd: request.cwd } :
    { projectId: request.task.projectId, cwd: request.task.cwd, taskId: request.task.id };
  const { height } = useWindowDimensions();
  const [query, setQuery] = useState(() => request.query.slice(0, resumeSearchQueryLimit));
  const [sorts, setSorts] = useState<HistorySorts>({ browse: "updated", search: "relevance" });
  const sortTouched = useRef(new Set<keyof HistorySorts>());
  // An undefined selection follows newly configured agents. An empty set intentionally hides all results.
  const [agents, setAgents] = useState<ReadonlySet<string> | undefined>(() => task?.providerId ? new Set([task.providerId]) : undefined);
  const [group, setGroup] = useState<ResumeGroup>("project");
  const groupTouched = useRef(false);
  const [depth, setDepth] = useState<ResumeHistoryDepth>(resumeHistoryStep);
  const depthTouched = useRef(false);
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [activeKey, setActiveKey] = useState<string>();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const expandedHeights = useRef(new Map<string, number>());
  const pendingReveal = useRef<string | undefined>(undefined);
  const pendingGroupSelection = useRef<string | undefined>(undefined);
  const searchInput = useRef<TextInput>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [approval, setApproval] = useState<ResumeApproval>();
  const [handoff, setHandoff] = useState<{ row: Result; session: NonNullable<ReturnType<typeof previewInput>> }>();
  const [enabling, setEnabling] = useState(false);
  const access = useRef(clientFor);
  access.current = clientFor;
  const mounted = useRef(false);
  const opening = useRef(false);
  const list = useRef<FlatList<HistoryItem>>(null);
  const viewport = useRef({ offset: 0, height: 0 });
  const [filter, setFilter] = useState<HistoryScope>(browsing ? "project" : "workspace");
  const scope: ResumeScope = filter === "cli" || filter === "archived" ? "all" : filter;
  const sourceFilter = !browsing ? undefined : filter === "cli" ? "cli" : "saved";
  const rowHeight = scope === "workspace" ? 71 : 92;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const [visibleKeys, setVisibleKeys] = useState<string[]>([]);
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    const keys = viewableItems.filter(({ item }) => item.kind === "session" && "taskId" in item.row).map(({ key }) => key);
    setVisibleKeys((current) => keys.length === current.length && keys.every((key, index) => key === current[index]) ? current : keys);
  }).current;
  const [chosenHost, setChosenHost] = useState<string | null>(machine.key);
  const hostKey = chosenHost === null || machines.some(({ key }) => key === chosenHost) ? chosenHost : machine.key;
  const selectedHosts = machines.filter(({ key, status }) => hostKey === null ? status === "online" : key === hostKey);
  const origin = machine.snapshot?.projects.find(({ id }) => id === anchor.projectId);
  const originProject = logicalProjectId(origin ?? { id: anchor.projectId }, machine.snapshot?.host.id ?? machine.key);
  const scopedHosts = selectedHosts.map((host) => ({
    ...host, linkedProjectIds: (host.snapshot?.projects ?? []).filter((project) =>
      logicalProjectId(project, host.snapshot?.host.id ?? host.key) === originProject)
      .map(({ id }) => id),
  })).filter((host) => scope === "all" || (scope === "project" ? host.linkedProjectIds.length > 0 : host.key === machine.key));
  const machinesByKey = new Map(machines.map((host) => [host.key, host]));
  const logicalGroups = new Map<string, { name: string; hosts: Set<string> }>();
  for (const host of machines) {
    for (const project of host.snapshot?.projects ?? []) {
      const key = logicalProjectId(project, host.snapshot?.host.id ?? host.key);
      const current = logicalGroups.get(key) ?? { name: project.name, hosts: new Set<string>() };
      if (!project.logicalId) current.name = project.name;
      current.hosts.add(host.key);
      logicalGroups.set(key, current);
    }
  }
  const showHost = hostKey === null && machines.length > 1;
  const hostName = (key: string) => machinesByKey.get(key)?.name ?? key;
  const local = scopedHosts.find((host) => host.key === "local" && host.status === "online");
  const offline = selectedHosts.filter(({ status }) => status !== "online");
  const trimmed = query.trim();
  const indexed = scopedHosts.some(({ status, snapshot }) => status === "online" && snapshot?.resumeSearch?.enabled);
  const indexedQuery = Boolean(trimmed && indexed);
  const sourceOnline = machine.status === "online";
  const capabilities = machine.snapshot?.capabilities;
  const sameWorkspace = (row: ResumeWorkspace) =>
    row.machineKey === machine.key && row.projectId === anchor.projectId && row.cwd === anchor.cwd;
  const canPreview = (row: Result) => {
    const host = machinesByKey.get(row.machineKey);
    return historyPreviewsAllowed(host) && host?.snapshot?.capabilities?.chatResumePreview === true;
  };
  const providers = machines.flatMap((host) => host.snapshot?.providers ?? []);
  const providerIds = [...new Set([
    ...providers.filter(({ enabled, nativeHistory }) => enabled && nativeHistory).map(({ id }) => id),
    ...machines.flatMap((host) => (host.snapshot?.chats ?? []).flatMap(({ providerId }) => providerId ? [providerId] : [])),
  ])];
  const selectedAgents = agents ?? new Set(providerIds);
  const hasAgents = !agents || providerIds.some((id) => agents.has(id));
  const providerName = (id?: string) => providers.find((item) => item.id === id)?.name ?? id ?? "Agent";
  const lookupProject = (row: ResumeWorkspace) =>
    machinesByKey.get(row.machineKey)?.snapshot?.projects.find(({ id }) => id === row.projectId);
  const projectKey = (row: ResumeWorkspace) => {
    const project = lookupProject(row);
    return logicalProjectId(project ?? { id: row.projectId }, machinesByKey.get(row.machineKey)?.snapshot?.host.id ?? row.machineKey);
  };
  const projectName = (row: ResumeWorkspace) => lookupProject(row)?.name ?? row.projectId;
  const hostOptions = [...machines.map(({ key, name, status }) => ({
    key, name: key === "local" ? `本地 · ${name}` : name, status,
  })), { key: null, name: "所有主机" }];
  const hostOption = hostOptions.find(({ key }) => key === hostKey) ?? hostOptions[hostOptions.length - 1];
  const { providers: nativeProviders, scopedTasks, catalogue, visibleCatalogue, saved, native,
    loading, searchingContent, searchingNative, limitedHosts, legacyDepthHosts } = useResumeHistorySources({
    hosts: scopedHosts, originKey: machine.key, originProject, origin: anchor, clientFor, scope, agents, query: trimmed,
    indexedQuery, refresh: refreshVersion, depth, sourceFilter,
  });

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let live = true;
    void AsyncStorage.multiGet([sortsKey + ":browse", sortsKey + ":search", groupKey, depthKey]).then((entries) => {
      if (!live) return;
      const stored = new Map(entries);
      setSorts((current) => ({
        browse: sortTouched.current.has("browse") ? current.browse : stored.get(sortsKey + ":browse") === "created" ? "created" : "updated",
        search: sortTouched.current.has("search") ? current.search : stored.get(sortsKey + ":search") === "newest" ? "newest" : "relevance",
      }));
      const savedGroup = stored.get(groupKey);
      if (!groupTouched.current && (savedGroup === "folder" || savedGroup === "agent")) setGroup(savedGroup);
      const savedDepth = stored.get(depthKey);
      if (!depthTouched.current) {
        const value = Number(savedDepth);
        if (savedDepth === "unlimited") setDepth(savedDepth);
        else if (Number.isSafeInteger(value) && value > 0 && value % resumeHistoryStep === 0) setDepth(value);
      }
    }).catch(() => {});
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (Platform.OS !== "web" || sidebar) return;
    // The search can replace the dialog's contents with a confirmation. Handle Escape on keydown
    // so the modal's delayed keyup cannot clear or close a newer opening.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      if (document.querySelector('[data-testid="resume-menu"]')) return;
      if (!document.querySelector('[data-testid="resume-active"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (busy) return;
      if (approval || !query) close();
      else {
        setQuery("");
        resetResults();
      }
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [approval, busy, close, query, sidebar]);

  async function enableContentSearch() {
    if (enabling || !local) return;
    setEnabling(true);
    setError(undefined);
    try {
      await access.current(local.key).call("chat.resume.search.configure", { enabled: true });
      if (mounted.current) resetResults();
    }
    catch (err) { if (mounted.current) setError(err instanceof Error ? err.message : String(err)); }
    finally { if (mounted.current) setEnabling(false); }
  }

  const terms = query.toLowerCase().trim().split(/\s+/u).filter(Boolean);
  const matches = (text: string) => terms.every((term) => text.toLowerCase().includes(term));
  const searchExcerpt = (row: Result) => "taskId" in row ? saved?.hits.get(row.key)
    : row.resumeKey ? native?.hits.get(nativeHistoryKey(row.machineKey, row.resumeKey)) : undefined;
  const results: Result[] = [
    ...scopedTasks.filter((row) => !browsing || (filter !== "cli" && Boolean(row.archived) === (filter === "archived")))
      .map(({ id, title, createdAt, updatedAt, providerId, archived, cwd, projectId, machineKey }) =>
      ({ key: savedHistoryKey(machineKey, id), taskId: id, title, createdAt, updatedAt, providerId, archived, cwd, projectId, machineKey })),
    ...(visibleCatalogue?.rows.map(({ id, ...row }) =>
      ({ ...row, key: JSON.stringify(["native", row.machineKey, row.projectId, row.cwd, row.providerId, id]), sessionId: id })) ?? []),
  ];
  const onScreen = new Set(visibleKeys);
  const summaries = useResumeSessionSummaries(results.flatMap((row) =>
    "taskId" in row && onScreen.has(row.key) ? [row] : []), machinesByKey, access);
  const workspaceKey = ({ machineKey, projectId, cwd }: ResumeWorkspace) => JSON.stringify([machineKey, projectId, cwd]);
  const workspaceBranches = new Map(visibleCatalogue?.workspaces.map((row) => [workspaceKey(row), row.branch]));
  const sort = indexedQuery ? sorts.search : sorts.browse;
  const options = indexedQuery ? searchSorts : browseSorts;
  const selectedSort = options.find(({ id }) => id === sort)!.label;
  const recentOrder = (a: Result, b: Result) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") ||
    a.title.localeCompare(b.title) || a.key.localeCompare(b.key);
  let browseResults = results;
  if (!indexedQuery && depth !== "unlimited" && results.length > depth) {
    const ranked = results.sort(recentOrder);
    browseResults = scope === "all"
      ? [...ranked.slice(0, depth), ...ranked.slice(depth).filter((row) => projectKey(row) === originProject).slice(0, depth)]
      : ranked.slice(0, depth * 2);
  }
  const loadedDepth = loading && visibleCatalogue?.done ? visibleCatalogue.depth : depth;
  const showMore = !indexedQuery && depth !== "unlimited" && (visibleCatalogue?.more ||
    (loadedDepth !== "unlimited" && results.length >= loadedDepth));
  const phrase = terms.join(" ");
  const matchQuality = (value: string) => {
    const text = value.toLowerCase().replace(/\s+/gu, " ").trim();
    const found = text.indexOf(phrase);
    if (found >= 0) return 0.5 + 0.4 / (found + 1);
    const positions = terms.map((term) => text.indexOf(term));
    return positions.includes(-1) ? 0 : 0.4 / (1 + Math.max(...positions) - Math.min(...positions));
  };
  const relevance = (row: Result) => {
    const id = "taskId" in row ? row.taskId : row.sessionId;
    const title = row.title.toLowerCase().replace(/\s+/gu, " ");
    if (id.toLowerCase() === phrase || title === phrase) return 5;
    if (title.startsWith(phrase)) return 4;
    if (matches(title)) return 3 + matchQuality(title);
    const hit = searchExcerpt(row);
    const excerpt = hit?.excerpt ?? (historyPreviewsAllowed(machinesByKey.get(row.machineKey)) ? row.preview : undefined);
    if (excerpt && (hit || matches(excerpt))) return 2 + matchQuality(excerpt);
    return 1;
  };
  const visible = browseResults.filter((row) => {
    if (searchExcerpt(row)) return true;
    const id = "taskId" in row ? row.taskId : row.sessionId;
    const workspace = `${projectName(row)} ${logicalGroups.get(projectKey(row))?.name ?? ""} ${row.cwd} ${workspaceBranches.get(workspaceKey(row)) ?? ""}`;
    const preview = historyPreviewsAllowed(machinesByKey.get(row.machineKey)) ? row.preview ?? "" : "";
    return matches(`${row.title} ${providerName(row.providerId)} ${id} ${workspace} ${preview}`);
  }).map((row) => ({ row, rank: sort === "relevance" ? relevance(row) : 0 }))
    .sort(({ row: a, rank: left }, { row: b, rank: right }) => right - left ||
      (sort === "created" ? (b.createdAt ?? b.updatedAt ?? "").localeCompare(a.createdAt ?? a.updatedAt ?? "") : 0) ||
      recentOrder(a, b))
    .map(({ row }) => row);
  const items: HistoryItem[] = [];
  if (indexedQuery) {
    for (const row of visible) items.push({ kind: "session", key: row.key, row });
  } else {
    const groups = new Map<string, HistoryGroup>();
    for (const row of visible) {
      const identity = group === "project" ? projectKey(row) : group === "folder" ? row.cwd : row.providerId ?? "";
      const key = JSON.stringify(["group", group, group === "folder" ? row.machineKey : null, identity]);
      let section = groups.get(key);
      if (!section) {
        const logical = group === "project" ? logicalGroups.get(identity) : undefined;
        const label = group === "project" ? logical?.name ?? projectName(row) : group === "folder" ? row.cwd : providerName(row.providerId);
        const suffix = showHost && group !== "agent" && (!logical || logical.hosts.size === 1);
        section = { key, label: suffix ? `${label} · ${hostName(row.machineKey)}` : label, rows: [] };
        groups.set(key, section);
      }
      section.rows.push(row);
    }
    for (const section of groups.values()) {
      items.push({ kind: "group", key: section.key, group: section });
      if (!collapsedGroups.has(section.key)) {
        for (const row of section.rows) items.push({ kind: "session", key: row.key, row });
      }
    }
  }
  const selectable = items.flatMap((item) => item.kind === "session" ? [item.row] : []);
  const selected = selectable.find(({ key }) => key === activeKey) ?? selectable[0];
  const scanning = loading || searchingContent || searchingNative;

  function resetResults() {
    setActiveKey(undefined);
    pendingReveal.current = undefined;
    pendingGroupSelection.current = undefined;
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }

  function setSort(id: SortId) {
    const mode = id === "updated" || id === "created" ? "browse" : "search";
    sortTouched.current.add(mode);
    setSorts((current) => id === "updated" || id === "created" ? { ...current, browse: id } : { ...current, search: id });
    void AsyncStorage.setItem(sortsKey + ":" + mode, id).catch(() => {});
    resetResults();
  }

  function setHistoryGroup(next: ResumeGroup) {
    groupTouched.current = true;
    setGroup(next);
    setCollapsedGroups(new Set());
    void AsyncStorage.setItem(groupKey, next).catch(() => {});
    resetResults();
  }

  function setHistoryDepth(next: ResumeHistoryDepth, keepPosition = false) {
    depthTouched.current = true;
    setDepth(next);
    void AsyncStorage.setItem(depthKey, String(next)).catch(() => {});
    if (!keepPosition) resetResults();
  }

  function applyAgents(selection?: ReadonlySet<string>) {
    setAgents(selection?.size && providerIds.length === selection.size && providerIds.every((id) => selection.has(id))
      ? undefined : selection);
    resetResults();
  }

  function selectAgent(id: string) {
    const next = new Set(selectedAgents);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    applyAgents(next);
  }

  function resetView() {
    const defaults: HistorySorts = { browse: "updated", search: "relevance" };
    sortTouched.current.add("browse").add("search");
    setSorts(defaults);
    void AsyncStorage.multiSet([[sortsKey + ":browse", defaults.browse], [sortsKey + ":search", defaults.search]]).catch(() => {});
    applyAgents();
    setHistoryGroup("project");
    setHistoryDepth(resumeHistoryStep);
  }

  function toggleGroup(section: HistoryGroup) {
    pendingReveal.current = undefined;
    if (selected && !collapsedGroups.has(section.key) && section.rows.some(({ key }) => selected.key === key)) {
      const start = selectable.indexOf(section.rows[0]);
      const next = selectable[start + section.rows.length] ?? selectable[start - 1];
      setActiveKey(next?.key);
      pendingGroupSelection.current = next?.key;
    }
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(section.key)) next.delete(section.key);
      else next.add(section.key);
      return next;
    });
    if (Platform.OS === "web" && !sidebar) searchInput.current?.focus();
  }

  function rowOffset(key: string) {
    let top = 0;
    for (const item of items) {
      if (item.key === key) return top;
      if (item.kind === "group") top += groupHeight;
      else {
        const details = (browsing || canPreview(item.row)) && expanded.has(item.key) ? expandedHeights.current.get(item.key) : undefined;
        top += rowHeight + (details === undefined ? 0 : details + detailBottom);
      }
    }
  }

  function revealRow(key: string, rowSize = rowHeight) {
    const top = rowOffset(key);
    const { offset, height } = viewport.current;
    if (!height || top === undefined) return;
    const target = Math.min(top, top + rowSize - height);
    if (top < offset) list.current?.scrollToOffset({ offset: top, animated: false });
    else if (top + rowSize > offset + height) list.current?.scrollToOffset({ offset: target, animated: false });
  }

  useLayoutEffect(() => {
    const key = pendingGroupSelection.current;
    if (!key) return;
    pendingGroupSelection.current = undefined;
    revealRow(key);
  });

  function toggleDetails(row: Result) {
    const opening = !expanded.has(row.key);
    pendingReveal.current = opening ? row.key : undefined;
    setActiveKey(row.key);
    setExpanded((current) => {
      const next = new Set(current);
      if (opening) next.add(row.key);
      else next.delete(row.key);
      return next;
    });
    if (Platform.OS === "web" && !sidebar) searchInput.current?.focus();
  }

  function previewInput(row: Result): Params<"chat.resume.preview"> | undefined {
    if (!canPreview(row)) return;
    if ("taskId" in row) return { source: "saved", taskId: row.taskId };
    if (row.resumeKey) return { source: "native", ...historyTarget(row, machine.key, anchor), providerId: row.providerId,
      sessionId: row.sessionId, resumeKey: row.resumeKey };
  }

  function askBeforeStopping(current: Task, result: Result, targetId?: string) {
    if (!sourceOnline || capabilities?.chatResumeHistory !== true || !current.activeChatTurn) {
      setError("请先结束当前回复，再恢复其他会话");
      setApproval(undefined);
      return;
    }
    setApproval({ result, turnId: current.activeChatTurn, targetId });
  }

  async function toggleArchive(machineKey: string, chat: Task) {
    setBusy(true);
    setError(undefined);
    try {
      await access.current(machineKey).call("chat.archive", { taskId: chat.id, archived: !chat.archived });
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function choose(result: Result, approved?: ResumeApproval) {
    if (opening.current) return;
    if (task && result.machineKey === machine.key && "taskId" in result && result.taskId === task.id) { close(); return; }
    const replace = Boolean(task && sameWorkspace(result));
    const current = replace ? machine.snapshot?.chats?.find(({ id }) => id === task?.id) : undefined;
    if (current?.active && (!approved || current.activeChatTurn !== approved.turnId)) {
      askBeforeStopping(current, result, approved?.targetId);
      return;
    }
    if (machinesByKey.get(result.machineKey)?.status !== "online") {
      setError("会话所在的主机尚未连接");
      return;
    }
    opening.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const targetClient = access.current(result.machineKey);
      let targetId = approved?.targetId;
      let projectId = result.projectId;
      if ("taskId" in result) targetId = result.taskId;
      else if (!targetId) {
        const adopted = await targetClient.call("chat.adopt", {
          ...historyTarget(result, machine.key, anchor),
          providerId: result.providerId, sessionId: result.sessionId, resumeKey: result.resumeKey,
        });
        targetId = adopted.id;
        projectId = adopted.projectId;
      }
      if (!mounted.current) return;
      if (task && result.machineKey === machine.key && targetId === task.id) { close(); return; }
      if (replace && task) {
        const latest = (await targetClient.call("board.get", {})).chats?.find(({ id }) => id === task.id);
        if (!mounted.current) return;
        if (latest?.active) {
          if (!approved || latest.activeChatTurn !== approved.turnId) {
            askBeforeStopping(latest, result, targetId);
            return;
          }
          const stopped = await targetClient.call("task.cancel", { taskId: task.id, expectedTurn: approved.turnId });
          if (!mounted.current) return;
          if (stopped.active && stopped.activeChatTurn !== approved.turnId) {
            askBeforeStopping(stopped, result, targetId);
            return;
          }
        }
      }
      open({ taskId: targetId, projectId, machineKey: result.machineKey, replace });
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      opening.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const keys: TextInputProps["onKeyPress"] = (event) => {
    const { key, isComposing, keyCode, altKey, ctrlKey, metaKey, shiftKey, repeat } = event.nativeEvent as KeyboardEvent;
    if (busy || isComposing || keyCode === 229 || altKey || ctrlKey || metaKey || shiftKey) return;
    if (sidebar && key === "Escape" && query) {
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      resetResults();
    } else if (key === "ArrowUp" || key === "ArrowDown") {
      if (!selected) return;
      event.preventDefault();
      const index = Math.max(0, Math.min(selectable.length - 1, selectable.indexOf(selected) + (key === "ArrowUp" ? -1 : 1)));
      const next = selectable[index].key;
      setActiveKey(next);
      pendingReveal.current = undefined;
      revealRow(next);
    } else if (key === "Enter" && selected) {
      event.preventDefault();
      event.stopPropagation();
      if (!repeat) void choose(selected);
    }
  };

  function renderExcerpt(row: Result) {
    if (!historyPreviewsAllowed(machinesByKey.get(row.machineKey))) return null;
    const message = searchExcerpt(row) ?? summaries.get(row.key)?.latest;
    const preview = message?.excerpt ?? row.preview;
    if (!preview || preview === row.title) return null;
    const label = message?.role === "assistant" ? "Agent · " : message?.role === "user" ? "用户 · " : "";
    return <Text numberOfLines={1} style={styles.detail}>
      {label}<HighlightedExcerpt text={preview} terms={terms} />
    </Text>;
  }

  // Windows handles Escape on keydown. Android uses the dialog's system Back behavior.
  const keyboardClose = Platform.OS === "web" ? () => {} : undefined;
  if (approval) return <Dialog title="替换当前会话？" close={busy ? () => {} : close} keyboardClose={keyboardClose} maxWidth={460}>
    <Text style={styles.confirmText}>恢复「{approval.result.title}」会停止当前会话正在执行的回复。</Text>
    <View testID="resume-active" style={styles.confirmActions}>
      <Button disabled={busy} onPress={close}>取消</Button>
      <Button kind="primary" disabled={busy} onPress={() => void choose(approval.result, approval)}>替换</Button>
    </View>
    {busy && <Pending label="正在打开会话" />}
    <ErrorText error={error} />
  </Dialog>;

  const browseEmpty = hostKey === null && selectedHosts.length === 0 ? "暂无已连接的主机" :
    scopedHosts.length === 0 ? (scope === "workspace" ? "当前工作区在另一台主机。请选择「项目」或「全部」查看所选主机的历史。" :
      "所选主机尚未设置此项目的位置。请切换范围查看其他项目。") :
    !hasAgents ? "未选择 Agent" : "暂无符合条件的会话";
  const resultCount = indexedQuery ? `${visible.length} 个结果` : visible.length === browseResults.length
    ? `${visible.length} 个会话` : `${visible.length} / ${browseResults.length} 个会话`;
  const header = <ResumeHeaderActions host={hostOption} hosts={hostOptions} busy={busy} withinDialog={!sidebar}
      selectHost={(key) => { setChosenHost(key); resetResults(); setError(undefined); }}
      canRefresh={scopedHosts.some(({ status }) => status === "online")} refreshing={scanning}
      refresh={() => { setRefreshVersion((version) => version + 1); resetResults(); setError(undefined); }}
      providers={providerIds.map((id) => ({ id, name: providerName(id) }))} selected={selectedAgents}
      selectAgent={selectAgent} selectAll={(all) => applyAgents(all ? undefined : new Set())}
      group={group} setGroup={setHistoryGroup} searching={indexedQuery} reset={resetView} depth={depth} setDepth={setHistoryDepth} />;
  const subtitle = indexedQuery ? "已索引的历史记录" : "恢复过往会话";
  const content = <>
    <View testID="resume-active">
      <ResumeScopeBar browsing={browsing} scope={filter} disabled={busy} select={(id) => {
        if (id === filter) return;
        setFilter(id);
        setExpanded(new Set());
        resetResults();
        setError(undefined);
      }} />
    </View>
    {filter === "cli" && importCli && hostKey === machine.key && !capabilities?.chatResumeHistory &&
      <Button disabled={busy || !sourceOnline} onPress={importCli}>导入 CLI 会话</Button>}
    <ResumeSearchField inputRef={searchInput} query={query} autoFocus={!sidebar}
      onChange={(text) => { setQuery(text.slice(0, resumeSearchQueryLimit)); resetResults(); }} onKeyPress={keys} />
    {!indexedQuery && nativeProviders.length > 0 && <ResumeScanStatus scanning={loading} finishedAt={catalogue?.finishedAt}
      failed={Boolean(catalogue?.issues.length || [...(catalogue?.progress.values() ?? [])].some(({ failed }) => failed > 0))}
      agents={nativeProviders.map((id) => ({ id, name: providerName(id), progress: catalogue?.progress.get(id) }))} />}
    {!!trimmed && local?.snapshot?.resumeSearch && !local.snapshot.resumeSearch.enabled && <View style={styles.searchNotice}>
      <Text style={styles.detail}>搜索会话详情和消息预览。开启全文搜索后，可查找应用会话和本机支持的 CLI 会话正文，本人已连接的设备也可搜索。</Text>
      <View style={styles.noticeAction}>
        <Button disabled={enabling} onPress={() => void enableContentSearch()}>{enabling ? "正在建立索引…" : "启用全文搜索"}</Button>
      </View>
    </View>}
    {(indexedQuery ? visible.length : browseResults.length) > 0 && <View style={styles.resultBar}>
      <Text style={styles.detailHeading}>{resultCount}</Text>
      <ComposerPopover label={`结果排序：${selectedSort}`} width={138} height={82} preferBelow withinDialog={!sidebar} disabled={busy}
        triggerStyle={styles.sortTrigger} trigger={<><Text style={styles.detail}>{selectedSort}</Text><ComposerIcon name="chevron" size={13} /></>}>
        {(closeSort) => <SortMenu options={options} selected={sort} onSelect={(id) => { setSort(id); closeSort(); }} />}
      </ComposerPopover>
    </View>}
    <FlatList ref={list} style={styles.results} data={items} keyExtractor={({ key }) => key}
      onLayout={({ nativeEvent }) => { viewport.current.height = nativeEvent.layout.height; }}
      onScroll={({ nativeEvent }) => { viewport.current.offset = nativeEvent.contentOffset.y; }}
      onViewableItemsChanged={onViewableItemsChanged}
      scrollEventThrottle={16}
      keyboardShouldPersistTaps="handled" extraData={expanded}
      renderItem={({ item }) => {
        if (item.kind === "group") {
          const openGroup = !collapsedGroups.has(item.key);
          return <Pressable accessibilityRole="button" accessibilityLabel={`${openGroup ? "收起" : "展开"}分组 ${item.group.label}`}
            aria-expanded={openGroup} onPress={() => toggleGroup(item.group)} style={styles.groupRow}>
            <Text numberOfLines={1} style={styles.groupLabel}>{item.group.label}</Text>
            <Text style={styles.groupCount}>{item.group.rows.length}</Text>
            <View style={openGroup && styles.flipped}><ComposerIcon name="chevron" size={13} /></View>
          </Pressable>;
        }
        const row = item.row;
        const input = previewInput(row);
        const host = machinesByKey.get(row.machineKey);
        const chat = browsing && "taskId" in row ? host?.snapshot?.chats?.find(({ id }) => id === row.taskId) : undefined;
        const actionsAllowed = browsing && host?.status === "online" && host.snapshot?.capabilities?.chatResumeActions;
        const canHandoff = actionsAllowed && input && host.snapshot?.providers.some(({ enabled, detection }) => enabled && detection?.chat !== false);
        const canOpenLog = actionsAllowed && openLog && row.machineKey === "local" && input?.source === "native";
        const openDetails = expanded.has(row.key);
        const canExpand = browsing || input !== undefined;
        const messageCount = summaries.get(row.key)?.messageCount ?? row.messageCount;
        const branch = workspaceBranches.get(workspaceKey(row));
        const workspace = branch || row.cwd.split(/[/\\]/u).filter(Boolean).at(-1) || row.cwd;
        const highlight = sidebar ? activeKey === row.key || openDetails : selected?.key === row.key;
        return <View style={highlight && styles.selected}>
          <View style={[styles.resultLine, { height: rowHeight }]}>
            <Pressable accessibilityRole="button" accessibilityLabel={row.title} disabled={busy} style={styles.result}
              onHoverIn={() => setActiveKey(row.key)}
              onHoverOut={sidebar ? () => setActiveKey((current) => current === row.key ? undefined : current) : undefined}
              onPress={() => void choose(row)}>
              <Text numberOfLines={1} style={styles.title}>{row.title}</Text>
              {renderExcerpt(row)}
              <View style={styles.resultMeta}>
                <ProviderIcon id={row.providerId ?? ""} label={providerName(row.providerId)} size={14} />
                <Text numberOfLines={1} style={styles.detail}>
                  {[providerName(row.providerId), messageCount !== undefined ? `${messageCount} 条消息` : "",
                    "sessionId" in row ? "CLI" : row.archived ? "已归档" : "", row.updatedAt ? relativeTime(row.updatedAt, now) : ""]
                    .filter(Boolean).join(" · ")}
                </Text>
              </View>
              {(scope !== "workspace" || showHost) && <View style={styles.workspaceLine}>
                {scope !== "workspace" && sameWorkspace(row) &&
                  <Text style={styles.workspaceBadge}>{branch ? "当前工作树" : "当前工作区"}</Text>}
                {showHost && <Text numberOfLines={1} style={styles.hostBadge}>{hostName(row.machineKey)}</Text>}
                {scope !== "workspace" && <Text numberOfLines={1} accessibilityLabel={row.cwd}
                  style={styles.workspaceBadge}>{workspace}</Text>}
              </View>}
            </Pressable>
            {canExpand && <Pressable accessibilityRole="button" accessibilityLabel={`${openDetails ? "收起" : "展开"}会话预览 ${row.title}`}
              accessibilityState={{ expanded: openDetails }} disabled={busy} onPress={() => toggleDetails(row)}
              style={({ pressed }) => [styles.expandButton, pressed && styles.selected]}>
              <View style={openDetails && styles.flipped}><ComposerIcon name="chevron" size={14} /></View>
            </Pressable>}
          </View>
          {openDetails && canExpand && <ConversationDetails key={JSON.stringify([row.updatedAt, refreshVersion])}
            input={input} machineKey={row.machineKey} client={access} terms={terms}
            allowCopy={browsing}
            actions={browsing && <View style={styles.rowActions}>
              <Button kind="primary" disabled={busy || host?.status !== "online"}
                onPress={() => void choose(row)}>{branch ? "在工作树中接续" : "打开对话"}</Button>
              {chat?.kind === "chat" && <Button kind="ghost" disabled={busy || chat.active || host?.status !== "online"}
                onPress={() => void toggleArchive(row.machineKey, chat)}>{chat.archived ? "恢复" : "归档"}</Button>}
              {canHandoff && <Button kind="ghost" disabled={busy} onPress={() => setHandoff({ row, session: input })}>交接给智能体</Button>}
              {canOpenLog && <Button kind="ghost" disabled={busy}
                onPress={() => openLog({ key: row.key, title: row.title, session: input })}>查看日志</Button>}
            </View>}
            location={scope === "workspace" ? undefined : { name: workspace, cwd: row.cwd,
              current: sameWorkspace(row), branch: !!branch }}
            reportHeight={(height, ready) => {
              const rowSize = rowHeight + height + detailBottom;
              expandedHeights.current.set(row.key, height);
              if (pendingReveal.current !== row.key) return;
              if (ready) pendingReveal.current = undefined;
              revealRow(row.key, rowSize);
            }} />}
        </View>;
      }}
      ListEmptyComponent={!scanning ? <Text style={[styles.detail, styles.empty]}>{browseEmpty}</Text> : null} />
    {showMore && <View style={styles.showMore}>
      <Button kind="ghost" disabled={busy || loading} onPress={() => setHistoryDepth(depth + resumeHistoryStep, true)}>
        {loading ? "正在加载更多会话…" : "显示更多会话"}
      </Button>
    </View>}
    {(busy || (!!trimmed && !visible.length && scanning)) &&
      <Pending label={busy ? "正在打开会话" : searchingContent || searchingNative ? "正在搜索会话" : "正在扫描会话"} />}
    {offline.length > 0 && <Text style={styles.detail}>{offline.map(({ name }) => name).join("、")} 尚未连接</Text>}
    {!!catalogue && [...catalogue.progress.values()].some(({ failed }) => failed > 0) &&
      <Text style={styles.detail}>部分 CLI 会话未能读取</Text>}
    <ErrorText error={[...new Set([...(catalogue?.issues ?? []), ...(saved?.issues ?? []), ...(native?.issues ?? [])])].join(" · ")} />
    {sourceFilter !== "saved" && sourceOnline && scopedHosts.some(({ key }) => key === machine.key) && scope !== "workspace" &&
      capabilities?.chatResumeHistory && !capabilities.chatResumeScopes &&
      <Text style={styles.detail}>当前主机版本只能搜索本工作区的 CLI 会话</Text>}
    {limitedHosts.length > 0 && <Text style={styles.detail}>
      {limitedHosts.map(({ name }) => name).join("、")} 当前只能读取项目根目录中的 CLI 会话
    </Text>}
    {legacyDepthHosts.length > 0 && <Text style={styles.detail}>
      {legacyDepthHosts.join("、")} 的 daemon 版本仅支持读取近期 CLI 会话
    </Text>}
    <ErrorText error={error} />
    {Platform.OS === "web" && !browsing && <View style={styles.shortcuts}>
      <Text style={styles.key}>↑</Text><Text style={styles.key}>↓</Text><Text style={styles.detail}>选择</Text>
      <Text style={styles.key}>Enter</Text><Text style={styles.detail}>打开</Text>
    </View>}
  </>;
  const handoffHost = handoff && machinesByKey.get(handoff.row.machineKey);
  const handoffClient = handoff && handoffHost?.status === "online" ? connectedClient?.(handoff.row.machineKey) : undefined;
  const handoffDialog = handoff && <HistoryHandoff client={handoffClient} session={handoff.session}
    title={handoff.row.title} sourceName={providerName(handoff.row.providerId)}
    providers={handoffHost?.snapshot?.providers.filter(({ enabled, detection }) => enabled && detection?.chat !== false) ?? []}
    canListModels={handoffHost?.snapshot?.capabilities?.providerModels}
    close={() => setHandoff(undefined)} open={(target) => {
      setHandoff(undefined);
      open({ taskId: target.id, projectId: target.projectId, machineKey: handoff.row.machineKey, replace: false });
    }} />;
  if (sidebar) return <View testID="agent-history-sidebar" style={styles.sidebar}>
    <View style={styles.sidebarHeader}>
      <View style={styles.sidebarTitle}>
        <Text accessibilityRole="header" style={styles.title}>会话历史</Text>
        <Text numberOfLines={1} style={styles.detail}>{subtitle}</Text>
      </View>
      {header}
      <ComposerIconButton icon="close" label="关闭会话历史" disabled={busy} onPress={close} />
    </View>
    {content}
    {handoffDialog}
  </View>;
  if (handoffDialog) return handoffDialog;
  return <Dialog title="会话历史" subtitle={subtitle} close={busy ? () => {} : close} keyboardClose={keyboardClose} compact
    maxWidth={560} height={Math.min(640, Math.max(0, height - 64))} headerActions={header}>{content}</Dialog>;
}

const styles = StyleSheet.create({
  sidebar: { flex: 1, minHeight: 0, minWidth: 0, gap: 8, padding: 10, backgroundColor: palette.paper },
  sidebarHeader: { flexDirection: "row", alignItems: "center", gap: 3 },
  sidebarTitle: { flex: 1, minWidth: 0 },
  results: { flex: 1, minHeight: 0 },
  resultBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    borderTopWidth: 1, borderTopColor: palette.edge, paddingHorizontal: 9 },
  showMore: { borderTopWidth: 1, borderColor: palette.edge, alignItems: "stretch" },
  sortTrigger: { minHeight: 29, paddingHorizontal: 7 },
  groupRow: { height: groupHeight, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 9,
    backgroundColor: palette.canvas, borderTopWidth: 1, borderBottomWidth: 1, borderColor: palette.edge },
  groupLabel: { flex: 1, minWidth: 0, color: palette.ink, fontWeight: "600", fontSize: 12 },
  groupCount: { color: palette.muted, fontSize: 11, borderRadius: 4, paddingHorizontal: 5, backgroundColor: palette.paper },
  empty: { padding: 9 },
  resultLine: { flexDirection: "row", alignItems: "flex-start", borderBottomWidth: 1, borderBottomColor: palette.edge },
  result: { flex: 1, minWidth: 0, alignSelf: "stretch", justifyContent: "center", gap: 2, paddingHorizontal: 9 },
  resultMeta: { flexDirection: "row", alignItems: "center", gap: 5 },
  workspaceLine: { flexDirection: "row", alignItems: "center", gap: 4 },
  workspaceBadge: { flexShrink: 1, maxWidth: "60%", borderWidth: 1, borderColor: palette.edge, borderRadius: 6,
    paddingHorizontal: 5, color: palette.secondary, fontSize: 11 },
  hostBadge: { flexShrink: 1, maxWidth: "40%", backgroundColor: palette.paper, borderRadius: 6,
    paddingHorizontal: 5, color: palette.secondary, fontSize: 11 },
  expandButton: { alignItems: "center", justifyContent: "center", width: 34, height: 34, borderRadius: 6, marginRight: 5, marginTop: 3 },
  flipped: { transform: [{ rotate: "180deg" }] },
  details: { marginHorizontal: 9, marginBottom: detailBottom, borderWidth: 1, borderColor: palette.edge,
    backgroundColor: palette.paper, borderRadius: 9, padding: 11, gap: 10 },
  previewSection: { gap: 5 },
  previewActions: { alignItems: "flex-start", borderBottomWidth: 1, borderBottomColor: palette.edge, paddingBottom: 8 },
  rowActions: { flexDirection: "row", flexWrap: "wrap", gap: 3 },
  promptAuthor: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  copyPrompt: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 4, minHeight: 22 },
  previewHeading: { flexDirection: "row", alignItems: "center", gap: 5 },
  previewCard: { padding: 8, gap: 3, borderWidth: 1, borderColor: palette.edge, backgroundColor: palette.canvas, borderRadius: 6 },
  agentPreview: { backgroundColor: palette.paper },
  firstPromptScroll: { maxHeight: 192 },
  detailHeading: { color: palette.ink, fontSize: 12, fontWeight: "600" },
  previewText: { color: palette.ink, fontSize: 12, lineHeight: 17 },
  role: { fontSize: 10, fontWeight: "600", color: palette.muted },
  emptyPreview: { color: palette.muted, fontSize: 12, padding: 8, borderWidth: 1, borderStyle: "dashed",
    borderColor: palette.edge, borderRadius: 6 },
  selected: { backgroundColor: palette.accentSoft },
  title: { color: palette.ink, fontSize: 14, fontWeight: "600" },
  detail: { color: palette.muted, fontSize: 12 },
  highlight: { color: palette.ink, backgroundColor: palette.accentSoft, fontWeight: "600" },
  searchNotice: { backgroundColor: palette.canvas, padding: 9, gap: 7, borderRadius: 7 },
  noticeAction: { flexDirection: "row" },
  confirmText: { color: palette.ink, fontSize: 14, lineHeight: 22 },
  confirmActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  shortcuts: { borderTopWidth: 1, borderTopColor: palette.edge, flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 9 },
  key: { color: palette.secondary, backgroundColor: palette.canvas, paddingHorizontal: 5, paddingVertical: 1,
    borderWidth: 1, borderColor: palette.edge, borderRadius: 4, fontSize: 11 },
});
