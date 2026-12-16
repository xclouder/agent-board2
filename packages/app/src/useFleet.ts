import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useRef, useState } from "react";
import { BoardClient, ProtocolUpgradeError } from "@agentboard2/client";
import {
  relayPairingSchema, requestRelayGroup, type Connection, type Conversation, type ConversationPage, type RelayPairing, type Snapshot, type UpgradeSide,
} from "@agentboard2/protocol";
import { desktopBridge, readStoredPairs, writeStoredPairs } from "./connectionStorage";
import { useRelayGroups } from "./useRelayGroups";
import { diagnosticRecorder } from "./diagnostics";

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
  } catch { /* Keep the session baseline when local storage is unavailable. */ }
  return new Set(ids);
}

const hostIdentity = (serverId: string, publicKey: string) => JSON.stringify([serverId, publicKey]);
function decodePairs(saved: string | null): RelayPairing[] {
  const values: unknown = JSON.parse(saved ?? "[]");
  if (!Array.isArray(values)) throw new Error("配对记录格式不正确");
  return values.flatMap((value) => {
    const pair = relayPairingSchema.safeParse(value);
    return pair.success ? [pair.data] : [];
  });
}

type LoadedConversation = Conversation & Partial<Pick<ConversationPage, "start" | "total" | "epoch" | "precedingPlans">>;

export function mergeConversationPage(existing: LoadedConversation | undefined, page: ConversationPage, older = false): LoadedConversation {
  if (!existing || existing.epoch !== page.epoch || existing.start === undefined || existing.total === undefined) {
    return older ? existing ?? page : page;
  }
  const settled = existing.messages.slice(0, existing.total - existing.start);
  if (older) {
    const end = page.start + page.messages.length;
    if (page.start >= existing.start || end < existing.start) return existing;
    return { ...existing, start: page.start, precedingPlans: page.precedingPlans, messages: [...page.messages.slice(0, existing.start - page.start), ...existing.messages] };
  }
  if (page.start < existing.start || page.start > existing.total) return page;
  return { ...page, start: existing.start, precedingPlans: page.start === existing.start ? page.precedingPlans : existing.precedingPlans, messages: [...settled.slice(0, page.start - existing.start), ...page.messages] };
}

export function useFleet() {
  const [pairs, setPairs] = useState<RelayPairing[]>([]);
  const [storageReady, setStorageReady] = useState(false);
  const [storageError, setStorageError] = useState<string>();
  const [machines, setMachines] = useState<Machine[]>([]);
  const [conversations, setConversations] = useState<Record<string, LoadedConversation>>({});
  const clients = useRef(new Map<string, BoardClient>());
  const pushedRevisions = useRef(new Map<string, number>());
  const connectionEpoch = useRef(0);
  const baselines = useRef(new Map<string, Promise<ReadonlySet<string>>>());
  const agents = useRef(new Map<string, { signature: string; stop(): void }>());
  const relayGroups = useRelayGroups(clients.current.get("local"));
  const groups = relayGroups.groups;

  useEffect(() => {
    let active = true;
    void readStoredPairs().then(decodePairs).then((saved) => {
      if (active) setPairs(saved);
    }).catch(() => {
      if (active) setStorageError("无法读取已保存的远程连接");
    }).finally(() => {
      if (active) setStorageReady(true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const desktop = desktopBridge;
    const sources: {
      key: string; name: string; signature: string; offline?: boolean; group?: boolean;
      relayEndpoint?: string;
      connection: (signal: AbortSignal) => Promise<Connection>;
    }[] = [
      ...(desktop ? [{
        key: "local",
        name: "本机",
        signature: "local",
        connection: () => desktop.localConnection(),
      }] : []),
      ...pairs.map(({ name, connection }) => ({
        key: connection.serverId, name, signature: JSON.stringify(connection),
        relayEndpoint: connection.url,
        connection: async () => connection,
      })),
    ];
    const known = new Set(pairs.map(({ connection }) => hostIdentity(connection.serverId, connection.publicKey)));
    for (const { session, directory } of groups) {
      if (session.role === "viewer") continue;
      const ownHost = directory?.members.find(({ memberId }) => memberId === session.memberId)?.host;
      if (ownHost) known.add(hostIdentity(ownHost.serverId, ownHost.publicKey));
    }
    const grouped = groups.flatMap(({ session, directory }) =>
      (directory?.members ?? []).flatMap(({ host, name }) => host ? [{ session, host, name }] : []))
      .sort((a, b) => Number(b.host.online) - Number(a.host.online));
    for (const { session, host, name } of grouped) {
      const { endpoint, groupId, token } = session;
      const { serverId, publicKey, online } = host;
      const identity = hostIdentity(serverId, publicKey);
      if (known.has(identity)) continue;
      known.add(identity);
      sources.push({
        key: "group:" + encodeURIComponent(identity), name, group: true,
        relayEndpoint: endpoint,
        offline: !online, signature: JSON.stringify([endpoint, groupId, token, publicKey]),
        connection: async (signal) => {
          const { ticket } = await requestRelayGroup(endpoint, "ticket", { groupId, token, serverId }, signal);
          return { kind: "relayGroup", url: endpoint, serverId, publicKey, groupId, ticket };
        },
      });
    }
    const keys = new Set(sources.map((source) => source.key));
    for (const [key, agent] of agents.current) {
      if (keys.has(key)) continue;
      agent.stop();
      agents.current.delete(key);
    }
    setMachines((previous) => sources.map(({ key, name, group }) =>
      previous.find((machine) => machine.key === key) ?? { key, name, group, status: "connecting" }));
    for (const source of sources) {
      const current = agents.current.get(source.key);
      if (source.offline) {
        current?.stop();
        agents.current.delete(source.key);
        setMachines((previous) => previous.map((machine) => machine.key === source.key
          ? { key: source.key, name: source.name, group: source.group, relayEndpoint: source.relayEndpoint, status: "offline" } : machine));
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
        if (!stopped) setMachines((previous) => previous.map((machine) =>
          machine.key === source.key ? { ...machine, ...patch } : machine));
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
            diagnostic,
            board: (snapshot) => update({ snapshot, name: snapshot.host.name }),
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
            disconnected: () => { if (client === next) retry("连接已断开"); },
          });
          client = next;
          const snapshot = await client.connect();
          if (stopped || client !== next) return;
          attempt = 0;
          clients.current.set(source.key, next);
          const baseline = baselines.current.get(snapshot.host.id) ?? initialChats(snapshot);
          baselines.current.set(snapshot.host.id, baseline);
          void baseline.then((initialChatIds) => {
            if (client === next) update({ initialChatIds });
          });
          update({ status: "online", snapshot, name: snapshot.host.name, error: undefined,
            protocolVersion: snapshot.rpc?.version ?? 1, updateRequired: undefined, connectionEpoch: ++connectionEpoch.current });
        } catch (error) {
          retry(error instanceof Error ? error.message : String(error), error instanceof ProtocolUpgradeError ? error.side : undefined);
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
        diagnostic?.({ at: Date.now(), kind: "retry", attempt, ms: delay,
          route: source.group ? "relayGroup" : source.relayEndpoint ? "relay" : "direct" });
        timer = setTimeout(() => void connect(), delay);
      };
      agents.current.set(source.key, {
        signature: source.signature,
        stop() {
          stopped = true;
          abort.abort();
          clearTimeout(timer);
          client?.close();
          clients.current.delete(source.key);
        },
      });
      update({ status: "connecting", relayEndpoint: source.relayEndpoint, error: undefined, ...(current && { snapshot: undefined }) });
      void connect();
    }
  }, [groups, pairs]);

  useEffect(() => () => {
    for (const agent of agents.current.values()) agent.stop();
    agents.current.clear();
  }, []);

  async function savePairs(next: RelayPairing[]) {
    if (!storageReady) throw new Error("正在读取配对记录，请稍后重试");
    await writeStoredPairs(next);
    setPairs(next);
    setStorageError(undefined);
    for (const { connection } of pairs) {
      const replacement = next.find((pair) => pair.connection.serverId === connection.serverId);
      if (!replacement || JSON.stringify(replacement.connection) !== JSON.stringify(connection)) {
        void desktopBridge?.revokePortPreviews?.(connection.serverId).catch(() => {});
      }
    }
  }

  async function addPair(pair: RelayPairing) {
    await savePairs([...pairs.filter((item) => item.connection.serverId !== pair.connection.serverId), pair]);
  }

  async function removePair(key: string) {
    await savePairs(pairs.filter((pair) => pair.connection.serverId !== key));
  }

  function clientFor(key: string) {
    const client = clients.current.get(key);
    if (!client) throw new Error("该机器尚未连接");
    return client;
  }

  async function openPortPreview(key: string, taskId: string, url: string) {
    const match = pairs.find((pair) => pair.connection.serverId === key);
    if (!match || !desktopBridge?.openPortPreview) throw new Error("该主机不支持系统浏览器预览转发");
    return desktopBridge.openPortPreview({ connection: match.connection, taskId, url });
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
          const merged = mergeConversationPage(previous[conversationKey], page, newerPush);
          return previous[conversationKey] === merged ? previous : { ...previous, [conversationKey]: merged };
        });
      } else {
        const conversation = await client.call("task.get", { taskId });
        if (!receivedPush()) setConversations((previous) => clients.current.get(key) === client
          ? { ...previous, [conversationKey]: conversation } : previous);
      }
    } catch (error) {
      if (clients.current.get(key) === client && !receivedPush()) throw error;
    }
  }

  async function loadHistory(key: string, taskId: string, before: number, beforePrepend?: (page: ConversationPage) => boolean | void): Promise<ConversationPage> {
    const client = clientFor(key);
    const page = await client.call("chat.page", { taskId, before });
    if (clients.current.get(key) !== client || beforePrepend?.(page) === false) return page;
    setConversations((previous) => {
      const conversationKey = `${key}/${taskId}`;
      return clients.current.get(key) === client
        ? { ...previous, [conversationKey]: mergeConversationPage(previous[conversationKey], page, true) } : previous;
    });
    return page;
  }

  const seen = new Set<string>();
  const visible = machines.filter(({ snapshot, key, group }) => {
    const id = group ? key : snapshot?.host.id ?? key;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return { machines: visible, conversations, addPair, removePair, relayGroups, pairs, storageReady, storageError, clientFor,
    connectedClient: (key: string) => clients.current.get(key), openTask, loadHistory, openPortPreview };
}
