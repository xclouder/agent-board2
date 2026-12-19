import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useRef, useState } from "react";
import { BoardClient, ProtocolUpgradeError } from "@agentboard2/client";
import {
  type Connection,
  type ConversationPage,
  type Params,
  type Snapshot,
  type UpgradeSide,
} from "@agentboard2/protocol";
import { desktopBridge } from "./connectionStorage";
import { useAccount } from "./useAccount";

import { diagnosticRecorder } from "./diagnostics";
import { mergeConversationPage, prependPage, prependPages, type HistoryStep, type LoadedConversation } from "./chatPages";

export interface Machine {
  key: string;
  name: string;
  status: "connecting" | "online" | "offline";
  snapshot?: Snapshot;
  initialChatIds?: ReadonlySet<string>;
  error?: string;
  protocolVersion?: number;
  connectionEpoch?: number;
  updateRequired?: UpgradeSide;
  group?: boolean;
  relayEndpoint?: string;
}

// Seed all projects at first connection, even when the user is looking at the board.
async function initialChats(snapshot: Snapshot) {
  const key = "agentboard2:initial-chats:" + snapshot.host.id;
  const ids = (snapshot.chats ?? []).map(({ id }) => id);
  try {
    const value = await AsyncStorage.getItem(key);
    const saved = value && JSON.parse(value);
    if (Array.isArray(saved) && saved.every((id) => typeof id === "string")) return new Set<string>(saved);
    await AsyncStorage.setItem(key, JSON.stringify(ids));
  } catch {
    /* Keep the session baseline when local storage is unavailable. */
  }
  return new Set(ids);
}

export function useFleet() {
  const [machines, setMachines] = useState<Machine[]>([]);
  const [conversations, setConversations] = useState<Record<string, LoadedConversation>>({});
  const clients = useRef(new Map<string, BoardClient>());
  const pushedRevisions = useRef(new Map<string, number>());
  const connectionEpoch = useRef(0);
  const baselines = useRef(new Map<string, Promise<ReadonlySet<string>>>());
  const agents = useRef(new Map<string, { signature: string; stop(): void }>());
  const account = useAccount();
  const sessionInfo = account.session,
    directory = account.directory;
  const workspaceKey = !account.ready
    ? "initial"
    : sessionInfo
      ? JSON.stringify([sessionInfo.server, directory?.workspace?.id ?? "pending"])
      : "local";
  const [activeKey, activate] = useState("");
  const current = activeKey === workspaceKey;
  const [localIdentity, setLocalIdentity] = useState<{ workspace: string; key?: string; id?: string }>();
  const localHost =
    current && localIdentity?.workspace === workspaceKey
      ? directory?.hosts.find((h) => h.publicKey === localIdentity.key || h.id === localIdentity.id)
      : undefined;
  const localClient = current ? clients.current.get("local") : undefined;
  const [syncIssue, setSyncIssue] = useState("");
  const pulled = useRef<{ client: BoardClient; revision: number } | undefined>(undefined);
  useEffect(() => {
    if (!localClient || !sessionInfo || !directory) {
      pulled.current = undefined;
      setSyncIssue("");
      return;
    }
    if (pulled.current?.client === localClient && pulled.current.revision === directory.revision) return;
    let live = true;
    // Retry failed pulls on directory refresh, without reloading unchanged libraries.
    void localClient
      .call("team.library", {})
      .then((result) => {
        if (!live) return;
        if (!result.syncIssue) pulled.current = { client: localClient, revision: directory.revision };
        setSyncIssue(result.syncIssue ?? "");
      })
      .catch((e) => {
        if (live) setSyncIssue(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
  }, [localClient, workspaceKey, directory, sessionInfo]);
  useEffect(() => {
    for (const agent of agents.current.values()) agent.stop();
    agents.current.clear();
    clients.current.clear();
    baselines.current.clear();
    pushedRevisions.current.clear();
    setMachines([]);
    setConversations({});
    activate(workspaceKey);
  }, [workspaceKey]);
  useEffect(() => {
    if (!current || !account.ready || (sessionInfo && !directory?.workspace)) return;
    const desktop = desktopBridge;
    const sources: {
      key: string;
      name: string;
      signature: string;
      offline?: boolean;
      group?: boolean;
      relayEndpoint?: string;
      connection: (signal: AbortSignal) => Promise<Connection>;
    }[] = [
      ...(desktop
        ? [
            {
              key: "local",
              name: "本机",
              signature: workspaceKey,
              connection: () =>
                desktop.localConnection(
                  sessionInfo && directory
                    ? { server: sessionInfo.server, token: sessionInfo.token, workspaceId: directory.workspace.id }
                    : undefined,
                ),
            },
          ]
        : []),
    ];
    if (sessionInfo && directory)
      for (const host of directory.hosts) {
        if (!host.owner || host.id === localHost?.id) continue;
        const { relay } = sessionInfo;
        sources.push({
          key: "owner:" + host.id,
          name: host.name,
          offline: !host.enabled || !host.online,
          signature: JSON.stringify([workspaceKey, host.publicKey, relay]),
          relayEndpoint: relay,
          connection: async () => {
            const { ticket } = await account.request<{ ticket: string }>("ticket", { id: host.id });
            return {
              kind: "relayGroup",
              groupId: "account-v1",
              url: relay,
              serverId: host.id,
              publicKey: host.publicKey,
              ticket,
            };
          },
        });
      }
    const keys = new Set(sources.map((source) => source.key));
    for (const [key, agent] of agents.current) {
      if (keys.has(key)) continue;
      agent.stop();
      agents.current.delete(key);
    }
    setMachines((previous) =>
      sources.map(
        ({ key, name, group }) =>
          previous.find((machine) => machine.key === key) ?? { key, name, group, status: "connecting" },
      ),
    );
    for (const source of sources) {
      const current = agents.current.get(source.key);
      if (source.offline) {
        current?.stop();
        agents.current.delete(source.key);
        setMachines((previous) =>
          previous.map((machine) =>
            machine.key === source.key
              ? {
                  key: source.key,
                  name: source.name,
                  group: source.group,
                  relayEndpoint: source.relayEndpoint,
                  status: "offline",
                }
              : machine,
          ),
        );
        continue;
      }
      if (current?.signature === source.signature) continue;
      current?.stop();
      let stopped = false;
      const abort = new AbortController();
      let attempt = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let client: BoardClient | undefined;
      const update = (patch: Partial<Machine>) => {
        if (!stopped)
          setMachines((previous) =>
            previous.map((machine) => (machine.key === source.key ? { ...machine, ...patch } : machine)),
          );
      };
      const diagnostic = diagnosticRecorder(source.key);
      const connect = async () => {
        timer = undefined;
        try {
          const connection = await source.connection(abort.signal);
          if (stopped) return;
          const recordPush = (taskId: string) => {
            const key = `${source.key}/${taskId}`;
            pushedRevisions.current.set(key, (pushedRevisions.current.get(key) ?? 0) + 1);
            return key;
          };
          const next = new BoardClient(connection, {
            mediaTicket: async (id) => (await account.request<{ ticket: string }>("ticket", { id })).ticket,
            diagnostic,
            board: (snapshot) =>
              update({
                snapshot,
                name:
                  source.key.startsWith("owner:") || source.key.startsWith("member:")
                    ? source.name
                    : snapshot.host.name,
              }),
            conversation: (conversation) => {
              if (stopped || client !== next) return;
              const key = recordPush(conversation.task.id);
              setConversations((previous) => ({ ...previous, [key]: conversation }));
            },
            chatPage: (page) => {
              if (stopped || client !== next) return;
              const key = recordPush(page.task.id);
              setConversations((previous) => {
                return { ...previous, [key]: mergeConversationPage(previous[key], page) };
              });
            },
            disconnected: () => {
              if (client === next) retry("连接已断开");
            },
          });
          client = next;
          const snapshot = await client.connect();
          if (stopped || client !== next) return;
          attempt = 0;
          if (source.key === "local" && sessionInfo) {
            const status = await next.call("account.host", { op: "status" }).catch(() => undefined);
            if (stopped || client !== next) return;
            setLocalIdentity({ workspace: workspaceKey, key: status?.publicKey, id: status?.id });
          }
          clients.current.set(source.key, next);
          const baseline = baselines.current.get(snapshot.host.id) ?? initialChats(snapshot);
          baselines.current.set(snapshot.host.id, baseline);
          void baseline.then((initialChatIds) => {
            if (client === next) update({ initialChatIds });
          });
          update({
            status: "online",
            snapshot,
            name:
              source.key.startsWith("owner:") || source.key.startsWith("member:") ? source.name : snapshot.host.name,
            error: undefined,
            protocolVersion: snapshot.rpc?.version ?? 1,
            updateRequired: undefined,
            connectionEpoch: ++connectionEpoch.current,
          });
        } catch (error) {
          retry(
            error instanceof Error ? error.message : String(error),
            error instanceof ProtocolUpgradeError ? error.side : undefined,
          );
        }
      };
      const retry = (error: string, updateRequired?: UpgradeSide) => {
        // Opening can both reject and emit a socket close for the same attempt.
        if (stopped || timer !== undefined) return;
        clients.current.delete(source.key);
        const disconnected = client;
        client = undefined;
        disconnected?.close();
        update({ status: "offline", error, ...(updateRequired && { updateRequired }) });
        const delay = Math.min(15_000, 1000 * 2 ** attempt++);
        diagnostic?.({
          at: Date.now(),
          kind: "retry",
          attempt,
          ms: delay,
          route: source.group ? "relayGroup" : source.relayEndpoint ? "relay" : "direct",
        });
        timer = setTimeout(() => void connect(), delay);
      };
      agents.current.set(source.key, {
        signature: source.signature,
        stop() {
          if (source.key.startsWith("owner:"))
            void desktopBridge?.revokePortPreviews?.(source.key.slice(6)).catch(() => {});
          stopped = true;
          abort.abort();
          clearTimeout(timer);
          client?.close();
          clients.current.delete(source.key);
        },
      });
      update({
        status: "connecting",
        relayEndpoint: source.relayEndpoint,
        error: undefined,
        ...(current && { snapshot: undefined }),
      });
      void connect();
    }
  }, [current, workspaceKey, account.ready, sessionInfo, directory, localHost?.id]);

  useEffect(
    () => () => {
      for (const agent of agents.current.values()) agent.stop();
      agents.current.clear();
    },
    [],
  );

  function clientFor(key: string) {
    const client = clients.current.get(key);
    if (!client) throw new Error("该机器尚未连接");
    return client;
  }

  async function openPortPreview(key: string, taskId: string, url: string) {
    const host = directory?.hosts.find((h) => h.owner && "owner:" + h.id === key);
    if (!host || !sessionInfo || !desktopBridge?.openPortPreview) throw Error("该主机不支持预览转发");
    const { ticket } = await account.request<{ ticket: string }>("ticket", { id: host.id });
    return desktopBridge.openPortPreview({
      connection: {
        kind: "relayGroup",
        groupId: "account-v1",
        url: sessionInfo.relay,
        serverId: host.id,
        publicKey: host.publicKey,
        ticket,
      },
      taskId,
      url,
    });
  }

  async function openTask(key: string, taskId: string): Promise<void> {
    const client = clientFor(key);
    const conversationKey = `${key}/${taskId}`;
    const initialRevision = pushedRevisions.current.get(conversationKey);
    const receivedPush = () => pushedRevisions.current.get(conversationKey) !== initialRevision;
    try {
      if ((visible.find((machine) => machine.key === key)?.protocolVersion ?? 1) >= 2) {
        const page = await client.call("chat.page", { taskId });
        const newerPush = receivedPush();
        setConversations((previous) => {
          if (clients.current.get(key) !== client) return previous;
          // A delayed opening page may fill earlier history, but the pushed page owns the live turn.
          const merged = newerPush ? mergeConversationPage(previous[conversationKey], page, true) : page;
          return previous[conversationKey] === merged ? previous : { ...previous, [conversationKey]: merged };
        });
      } else {
        const conversation = await client.call("task.get", { taskId });
        if (!receivedPush())
          setConversations((previous) =>
            clients.current.get(key) === client ? { ...previous, [conversationKey]: conversation } : previous,
          );
      }
    } catch (error) {
      if (clients.current.get(key) === client && !receivedPush()) throw error;
    }
  }

  function applyHistory(
    key: string,
    taskId: string,
    steps: readonly HistoryStep[],
    expectedClient: BoardClient,
    beforePrepend?: () => boolean | void,
  ) {
    if (!steps.length || clients.current.get(key) !== expectedClient || beforePrepend?.() === false) return;
    setConversations((previous) => {
      const conversationKey = `${key}/${taskId}`;
      const existing = previous[conversationKey];
      return clients.current.get(key) === expectedClient && existing
        ? { ...previous, [conversationKey]: prependPages(existing, steps) }
        : previous;
    });
  }

  async function loadHistory(
    key: string,
    taskId: string,
    cursor: Pick<Params<"chat.page">, "before" | "beforeText">,
    beforePrepend?: (page: ConversationPage) => boolean | void,
  ): Promise<ConversationPage> {
    const client = clientFor(key);
    const page = await client.call("chat.page", { taskId, ...cursor });
    if (clients.current.get(key) !== client || beforePrepend?.(page) === false) return page;
    setConversations((previous) => {
      const conversationKey = `${key}/${taskId}`;
      return clients.current.get(key) === client
        ? { ...previous, [conversationKey]: prependPage(previous[conversationKey], page, cursor) }
        : previous;
    });
    return page;
  }

  const seen = new Set<string>();
  const visible = machines.filter(({ snapshot, key, group }) => {
    const id = group ? key : (snapshot?.host.id ?? key);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return {
    account,
    localHost,
    syncIssue,
    workspaceKey,
    machines: current ? visible : [],
    conversations: current ? conversations : ({} as typeof conversations),
    clientFor,
    connectedClient: (key: string) => (current ? clients.current.get(key) : undefined),
    openTask,
    loadHistory,
    applyHistory,
    openPortPreview,
  };
}
