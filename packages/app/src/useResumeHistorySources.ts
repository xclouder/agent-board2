import { useEffect, useRef, useState } from "react";
import type { BoardClient } from "@agentboard2/client";
import { nativeResumeSearchBatchSize, type NativeConversation, type Params, type Results, type ResumeHistoryDepth,
  type ResumeSearchExcerpt } from "@agentboard2/protocol";
import type { ResumeScanProgress, ResumeScope } from "./ResumeHistoryControls";
import type { Machine } from "./useFleet";

export type ResumeWorkspace = Results["chat.resume.workspaces"][number] & { machineKey: string };
export type ResumeOrigin = { projectId: string; cwd: string; taskId?: string };
export type ResumeSourceHost = Machine & { linkedProjectIds: string[] };
type NativeRow = NativeConversation & ResumeWorkspace & { providerId: string };
type ScanPlan = {
  machineKey: string; name: string; epoch?: number; providers: string[]; previews: boolean; paged: boolean; indexed: boolean;
  workspaces: Params<"chat.resume.workspaces"> | ResumeWorkspace[];
  fallback?: ResumeWorkspace[];
  linkedProjectIds: string[];
  registry: [string, string][];
  chatRegistry: [string, string, string, string | undefined, boolean | undefined][];
};
type NativeCatalogue = {
  key: string; family: string; depth: ResumeHistoryDepth; rows: NativeRow[]; issues: string[]; done: boolean; more: boolean;
  workspaces: ResumeWorkspace[];
  progress: ReadonlyMap<string, ResumeScanProgress>; finishedHosts: ReadonlySet<string>; finishedAt?: number;
};
type SearchState = { key: string; hits: ReadonlyMap<string, ResumeSearchExcerpt>; done: boolean; issues: string[] };
type SavedPlan = { machineKey: string; epoch?: number; taskId?: string; projectIds?: string[]; logicalId?: string;
  indexed: boolean; revision: [string, string][] };
type NativeSearchGroup = Omit<Params<"chat.resume.nativeSearch">, "query"> & { machineKey: string };
type NativeSearchPlan = { key: string; machineKey: string; query: string; groups: Omit<NativeSearchGroup, "machineKey">[] };
let nextNativeSearch = 0;
let nextHistoryScan = 0;

export function savedHistoryKey(machineKey: string, taskId: string) {
  return JSON.stringify(["task", machineKey, taskId]);
}

export function nativeHistoryKey(machineKey: string, resumeKey: string) {
  return JSON.stringify([machineKey, resumeKey]);
}

export function historyTarget(row: ResumeWorkspace, originKey: string, origin: ResumeOrigin) {
  return origin.taskId && row.machineKey === originKey && row.projectId === origin.projectId && row.cwd === origin.cwd
    ? { projectId: row.projectId, scopeTaskId: origin.taskId }
    : { projectId: row.projectId, cwd: row.cwd };
}

export function historyPreviewsAllowed(host?: Machine) {
  return host?.status === "online" && (host.key === "local" || host.snapshot?.resumeSearch?.enabled === true);
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function readNativeSearch(client: BoardClient, plan: NativeSearchPlan, publish: (result: SearchState) => void) {
  const { key, groups, query } = plan;
  const requestId = `resume-${Date.now()}-${++nextNativeSearch}`;
  const hits = new Map<string, ResumeSearchExcerpt>();
  const issues = new Set<string>();
  let live = true;
  let started = false;
  let finished = false;
  const timer = setTimeout(() => void (async () => {
    started = true;
    for (let start = 0; live && start < groups.length; start += 2) {
      await Promise.all(groups.slice(start, start + 2).map(async ({ sessions: candidates, ...group }) => {
        try {
          for (let offset = 0; live && offset < candidates.length; offset += nativeResumeSearchBatchSize) {
            const sessions = candidates.slice(offset, offset + nativeResumeSearchBatchSize);
            const result = await client.call("chat.resume.nativeSearch", { ...group, sessions, query, requestId });
            if (result.partial) issues.add("部分 CLI 记录未能读完，当前显示已找到的结果");
            const keys = new Map(sessions.map(({ id, resumeKey }) => [id, resumeKey]));
            for (const { id, ...excerpt } of result.matches) {
              const resumeKey = keys.get(id);
              if (resumeKey) hits.set(nativeHistoryKey(plan.machineKey, resumeKey), excerpt);
            }
            if (live) publish({ key, hits: new Map(hits), done: false, issues: [...issues] });
          }
        } catch (error) { issues.add(errorText(error)); }
      }));
    }
    finished = true;
    if (live) publish({ key, hits, done: true, issues: [...issues] });
  })(), 350);
  return () => {
    live = false;
    clearTimeout(timer);
    if (started && !finished) void client.call("chat.resume.nativeSearch.cancel", { requestId }).catch(() => {});
  };
}

function useNativeHistoryContent(plans: NativeSearchPlan[], access: { current(machineKey: string): BoardClient }) {
  const [states, setStates] = useState<ReadonlyMap<string, SearchState>>(() => new Map());
  const requests = useRef(new Map<string, () => void>());
  const planKey = JSON.stringify(plans);
  useEffect(() => {
    const active = requests.current;
    return () => { for (const stop of active.values()) stop(); active.clear(); };
  }, []);
  useEffect(() => {
    const next: NativeSearchPlan[] = JSON.parse(planKey);
    const keys = new Set(next.map(({ key }) => key));
    for (const [key, stop] of requests.current) {
      if (keys.has(key)) continue;
      stop();
      requests.current.delete(key);
    }
    setStates((current) => [...current.keys()].every((key) => keys.has(key)) ? current
      : new Map([...current].filter(([key]) => keys.has(key))));
    function publish(state: SearchState) {
      setStates((current) => new Map(current).set(state.key, state));
    }
    for (const plan of next) {
      if (requests.current.has(plan.key)) continue;
      try { requests.current.set(plan.key, readNativeSearch(access.current(plan.machineKey), plan, publish)); }
      catch (error) { publish({ key: plan.key, hits: new Map(), done: true, issues: [errorText(error)] }); }
    }
  }, [access, planKey]);
  const current = plans.map(({ key }) => states.get(key));
  return {
    native: { hits: new Map(current.flatMap((state) => state ? [...state.hits] : [])),
      issues: current.flatMap((state) => state?.issues ?? []) },
    searchingNative: current.some((state) => !state?.done),
  };
}

export function useResumeHistorySources({ hosts, originKey, originProject, origin, clientFor, scope, agents, query, indexedQuery, refresh, depth, sourceFilter }: {
  hosts: readonly ResumeSourceHost[]; originKey: string; originProject: string; origin: ResumeOrigin; clientFor(machineKey: string): BoardClient;
  sourceFilter?: "saved" | "cli";
  scope: ResumeScope; agents: ReadonlySet<string> | undefined; query: string; indexedQuery: boolean; refresh: number; depth: ResumeHistoryDepth;
}) {
  const access = useRef(clientFor);
  access.current = clientFor;
  const inFlight = useRef(new Map<string, Promise<NativeConversation[]>>());
  const [catalogue, setCatalogue] = useState<NativeCatalogue>();
  const [completed, setCompleted] = useState<NativeCatalogue>();
  const [saved, setSaved] = useState<SearchState>();

  const allows = (id?: string) => !agents || (id !== undefined && agents.has(id));
  const scopedTasks = hosts.flatMap((host) => (host.snapshot?.chats ?? [])
    .filter((row) => allows(row.providerId) && (scope === "all" || (scope === "project" ? host.linkedProjectIds.includes(row.projectId)
      : row.projectId === origin.projectId && row.cwd === origin.cwd)))
    .map((row) => ({ ...row, machineKey: host.key })));
  const scans: ScanPlan[] = [];
  const searches: SavedPlan[] = [];
  const limitedHosts: Machine[] = [];
  for (const host of hosts) {
    if (host.status !== "online") continue;
    const capabilities = host.snapshot?.capabilities;
    const source = host.key === originKey;
    const previews = historyPreviewsAllowed(host);
    const projectIds = scope === "project" && capabilities?.projectAssociations ? host.linkedProjectIds : undefined;
    if (sourceFilter !== "saved" && capabilities?.chatResumeHistory) {
      const providers = (host.snapshot?.providers ?? []).filter(({ id, enabled, nativeHistory }) =>
        enabled && nativeHistory && allows(id)).map(({ id }) => id);
      if (providers.length || (scope !== "workspace" && scopedTasks.some(({ machineKey }) => machineKey === host.key))) {
        const hostTaskId = (source && origin.taskId) || host.snapshot?.chats?.[0]?.id;
        const foreignScope = capabilities.chatResumeHostWide ? { scope: "all" as const }
          : capabilities.chatResumeScopes && hostTaskId ? { scope: "all" as const, taskId: hostTaskId } : undefined;
        const roots = (host.snapshot?.projects ?? []).filter(({ id }) => scope !== "project" || host.linkedProjectIds.includes(id))
          .map(({ id, path }) => ({ machineKey: host.key, projectId: id, cwd: path }));
        const projectTaskId = origin.taskId ?? host.snapshot?.chats?.find(({ projectId }) => projectId === origin.projectId)?.id;
        const workspaces = scope === "workspace" ? [{ machineKey: host.key, projectId: origin.projectId, cwd: origin.cwd }]
          : scope === "all" ? foreignScope ?? roots
          : projectIds ? { scope, projectIds, logicalId: originProject }
          : source && capabilities.chatResumeScopes && projectTaskId ? { scope, taskId: projectTaskId } : roots;
        if (providers.length && !source && Array.isArray(workspaces)) limitedHosts.push(host);
        scans.push({ machineKey: host.key, name: host.name, epoch: host.connectionEpoch, providers, previews, workspaces,
          indexed: host.snapshot?.resumeSearch?.enabled === true,
          paged: capabilities.chatResumeDepth === true, linkedProjectIds: host.linkedProjectIds,
          registry: (host.snapshot?.projects ?? []).map(({ id, path }) => [id, path]),
          chatRegistry: scopedTasks.filter(({ machineKey }) => machineKey === host.key)
            .map(({ id, projectId, cwd, providerId, nativeConversationPending }) => [id, projectId, cwd, providerId, nativeConversationPending]),
          ...(scope === "all" && foreignScope?.taskId && { fallback: roots }) });
      }
    }
    const policy = host.snapshot?.resumeSearch;
    if (sourceFilter === "cli" || !query || !policy || !previews) continue;
    const rows = scopedTasks.filter(({ machineKey }) => machineKey === host.key);
    if (!rows.length) continue;
    const taskId = projectIds ? undefined : source && origin.taskId ? origin.taskId :
      scope === "all" && capabilities?.chatResumeHostWide ? undefined : rows[0].id;
    searches.push({ machineKey: host.key, epoch: host.connectionEpoch, taskId,
      ...(projectIds && { projectIds, logicalId: originProject }), indexed: policy.enabled,
      revision: rows.map(({ id, updatedAt }) => [id, updatedAt]) });
  }
  const family = scans.length ? JSON.stringify([scans, refresh, scope, origin]) : "";
  const loadKey = family ? JSON.stringify([family, depth, indexedQuery]) : "";
  const providers = [...new Set(scans.flatMap((scan) => scan.providers))];
  const currentCatalogue = catalogue?.key === loadKey ? catalogue : undefined;
  const visibleCatalogue = currentCatalogue?.done ? currentCatalogue :
    completed?.family === family && (!indexedQuery || !currentCatalogue?.rows.length) ? completed : currentCatalogue;
  const savedKey = searches.length ? JSON.stringify([searches, scope, query, agents ? [...agents].sort() : null, refresh]) : "";
  const currentSaved = saved?.key === savedKey ? saved : undefined;

  const nativeGroups = new Map<string, NativeSearchGroup>();
  if (query && currentCatalogue) {
    const policies = new Map(hosts.map(({ key, snapshot }) => [key, snapshot?.resumeSearch]));
    for (const row of currentCatalogue.rows) {
      const policy = policies.get(row.machineKey);
      if (!currentCatalogue.finishedHosts.has(row.machineKey) ||
          !policy?.enabled || !row.resumeKey || !policy.nativeProviders?.includes(row.providerId)) continue;
      const key = JSON.stringify([row.machineKey, row.projectId, row.cwd, row.providerId]);
      let group = nativeGroups.get(key);
      if (!group) {
        group = { machineKey: row.machineKey, ...historyTarget(row, originKey, origin), providerId: row.providerId, sessions: [] };
        nativeGroups.set(key, group);
      }
      group.sessions.push({ id: row.id, resumeKey: row.resumeKey });
    }
  }
  const plansByHost = new Map<string, NativeSearchPlan["groups"]>();
  for (const { machineKey, ...group } of nativeGroups.values()) {
    const groups = plansByHost.get(machineKey);
    if (groups) groups.push(group);
    else plansByHost.set(machineKey, [group]);
  }
  const nativePlans = [...plansByHost].map(([machineKey, groups]) => ({
    machineKey, groups, query,
    key: JSON.stringify([machineKey, hosts.find(({ key }) => key === machineKey)?.connectionEpoch, scope, query, refresh, groups]),
  }));
  const { native, searchingNative } = useNativeHistoryContent(nativePlans, access);

  useEffect(() => {
    if (!loadKey) return;
    const [family, requestedDepth, indexedQuery]: [string, ResumeHistoryDepth, boolean] = JSON.parse(loadKey);
    const [plans, revision, scanScope, scanOrigin]: [ScanPlan[], number, ResumeScope, ResumeOrigin] = JSON.parse(family);
    let live = true;
    const rows = new Map<string, NativeRow>();
    const inspectedWorkspaces: ResumeWorkspace[] = [];
    const issues = new Set<string>();
    const finishedHosts = new Set<string>();
    const inProgress = new Map<string, BoardClient>();
    let more = false;
    const progress = new Map(plans.flatMap((plan) => plan.providers).map((id) => [id, { checked: 0, failed: 0, total: 0 }]));
    const report = (done: boolean) => {
      if (!live) return;
      const data = {
        key: loadKey, family, depth: indexedQuery ? "unlimited" as const : requestedDepth, rows: [...rows.values()], issues: [...issues],
        workspaces: [...inspectedWorkspaces],
        progress: new Map(progress), finishedHosts: new Set(finishedHosts), done, more,
        ...(done && { finishedAt: Date.now() }),
      };
      setCatalogue(data);
      if (done) setCompleted(data);
    };
    async function scanHost({ machineKey, name, epoch, providers, previews, paged, indexed, workspaces, fallback, linkedProjectIds, registry,
      chatRegistry }: ScanPlan) {
      try {
        const client = access.current(machineKey);
        const listed = Array.isArray(workspaces) ? workspaces : await client.call("chat.resume.workspaces", workspaces)
          .then((rows) => rows.map((row) => ({ ...row, machineKey })), (error: unknown) => {
            if (!fallback) throw error;
            issues.add(`${name} 当前只能读取项目根目录中的 CLI 会话`);
            return fallback;
          });
        if (!live) return;
        const folders = scanScope === "project" ? listed.filter(({ projectId }) => linkedProjectIds.includes(projectId)) : listed;
        inspectedWorkspaces.push(...folders);
        const pending = folders.flatMap((row) => providers.map((providerId) => ({ row, providerId })));
        for (const providerId of providers) {
          const current = progress.get(providerId)!;
          progress.set(providerId, { ...current, total: current.total + folders.length });
        }
        report(false);
        for (let offset = 0; live && offset < pending.length; offset += 2) {
          await Promise.all(pending.slice(offset, offset + 2).map(async ({ row, providerId }) => {
            const context = { ...historyTarget(row, originKey, scanOrigin), providerId };
            function add(sessions: NativeConversation[]) {
              if (!live) return;
              for (const session of sessions) {
                const key = JSON.stringify([row.machineKey, row.projectId, row.cwd, providerId, session.id]);
                rows.set(key, { ...session, ...row, providerId });
              }
            }
            let failed = false;
            let scanId: string | undefined;
            try {
              if (paged) {
                // A scoped scan recovers rows beyond the main recency window.
                const scoped = scanScope !== "all" || linkedProjectIds.includes(row.projectId);
                const hostDepth = indexedQuery && indexed ? "unlimited" : requestedDepth;
                const depth = hostDepth === "unlimited" || !scoped ? hostDepth : hostDepth * 2;
                scanId = `history-${Date.now()}-${++nextHistoryScan}`;
                inProgress.set(scanId, client);
                let page = await client.call("chat.resume.history", { action: "start", scanId, ...context, depth });
                add(page.rows);
                more ||= page.more === true;
                if (page.partial) issues.add(`${name} 未能读取全部 CLI 会话，已显示找到的记录`);
                while (live && page.offset !== undefined) {
                  report(false);
                  page = await client.call("chat.resume.history", { action: "next", scanId, offset: page.offset });
                  add(page.rows);
                }
                if (page.offset === undefined) inProgress.delete(scanId);
              } else {
                const scanKey = JSON.stringify([machineKey, epoch, context, previews, revision, registry, chatRegistry]);
                let scan = inFlight.current.get(scanKey);
                if (!scan) {
                  scan = client.call("chat.history", { ...context, unopenedOnly: true })
                    .finally(() => inFlight.current.delete(scanKey));
                  inFlight.current.set(scanKey, scan);
                }
                add(await scan);
              }
            } catch (error) {
              failed = true;
              if (live) issues.add(`${name} · ${errorText(error)}`);
            } finally {
              if (scanId && inProgress.delete(scanId)) {
                void client.call("chat.resume.history", { action: "cancel", scanId }).catch(() => {});
              }
            }
            const current = progress.get(providerId)!;
            progress.set(providerId, { ...current, checked: current.checked + 1, failed: current.failed + Number(failed) });
            report(false);
          }));
        }
      } catch (error) {
        issues.add(`${name} · ${errorText(error)}`);
      } finally {
        finishedHosts.add(machineKey);
        report(false);
      }
    }
    void (async () => {
      for (let offset = 0; live && offset < plans.length; offset += 3) {
        await Promise.all(plans.slice(offset, offset + 3).map(scanHost));
      }
      report(true);
    })();
    return () => {
      live = false;
      for (const [scanId, client] of inProgress) void client.call("chat.resume.history", { action: "cancel", scanId }).catch(() => {});
      inProgress.clear();
    };
  }, [loadKey, originKey]);

  useEffect(() => {
    if (!savedKey) return;
    const [plans, within, search, ids]: [SavedPlan[], ResumeScope, string, string[] | null] = JSON.parse(savedKey);
    let live = true;
    const timer = setTimeout(() => void (async () => {
      const hits = new Map<string, ResumeSearchExcerpt>();
      const issues: string[] = [];
      for (let offset = 0; live && offset < plans.length; offset += 4) {
        await Promise.all(plans.slice(offset, offset + 4).map(async ({ machineKey, taskId, projectIds, logicalId }) => {
          try {
            const results = await access.current(machineKey).call("chat.resume.search", {
              taskId, projectIds, logicalId, scope: within, providerId: ids?.length === 1 ? ids[0] : undefined,
              providerIds: ids && ids.length > 1 && ids.length <= 64 ? ids : undefined, query: search,
            });
            for (const { taskId, ...match } of results) hits.set(savedHistoryKey(machineKey, taskId), match);
            if (live) setSaved({ key: savedKey, hits: new Map(hits), issues: [...issues], done: false });
          } catch (error) { issues.push(errorText(error)); }
        }));
      }
      if (live) setSaved({ key: savedKey, hits, issues, done: true });
    })(), 180);
    return () => { live = false; clearTimeout(timer); };
  }, [savedKey]);


  return {
    catalogue: currentCatalogue, visibleCatalogue, saved: currentSaved, native, providers, scopedTasks, limitedHosts,
    legacyDepthHosts: scans.filter(({ paged }) => !paged).map(({ name }) => name),
    loading: !!loadKey && !currentCatalogue?.done,
    searchingContent: !!savedKey && !currentSaved?.done,
    searchingNative,
  };
}
