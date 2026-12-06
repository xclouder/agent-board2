import { useEffect, useRef, useState } from "react";
import { BoardClient } from "@agentboard2/client";
import {
  relayPairingSchema, type Connection, type Conversation, type RelayPairing, type Snapshot,
} from "@agentboard2/protocol";
import { desktopBridge, readStoredPairs, writeStoredPairs } from "./connectionStorage";

export interface Machine {
  key: string;
  name: string;
  status: "connecting" | "online" | "offline";
  snapshot?: Snapshot;
  error?: string;
}

function decodePairs(saved: string | null): RelayPairing[] {
  const values: unknown = JSON.parse(saved ?? "[]");
  if (!Array.isArray(values)) throw new Error("配对记录格式不正确");
  return values.flatMap((value) => {
    const pair = relayPairingSchema.safeParse(value);
    return pair.success ? [pair.data] : [];
  });
}

export function useFleet() {
  const [pairs, setPairs] = useState<RelayPairing[]>([]);
  const [storageReady, setStorageReady] = useState(false);
  const [storageError, setStorageError] = useState<string>();
  const [machines, setMachines] = useState<Machine[]>([]);
  const [conversations, setConversations] = useState<Record<string, Conversation>>({});
  const clients = useRef(new Map<string, BoardClient>());
  const agents = useRef(new Map<string, { signature: string; stop(): void }>());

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
    const sources = [
      ...(desktop ? [{
        key: "local",
        name: "本机",
        signature: "local",
        connection: () => desktop.localConnection(),
      }] : []),
      ...pairs.map(({ name, connection }) => ({
        key: connection.serverId, name, signature: JSON.stringify(connection),
        connection: async () => connection,
      })),
    ];
    const keys = new Set(sources.map((source) => source.key));
    for (const [key, agent] of agents.current) {
      if (keys.has(key)) continue;
      agent.stop();
      agents.current.delete(key);
    }
    setMachines((previous) => sources.map(({ key, name }) =>
      previous.find((machine) => machine.key === key) ?? { key, name, status: "connecting" }));
    for (const source of sources) {
      const current = agents.current.get(source.key);
      if (current?.signature === source.signature) continue;
      current?.stop();
      let stopped = false;
      let attempt = 0;
      let timer: ReturnType<typeof setTimeout>;
      let client: BoardClient | undefined;
      const update = (patch: Partial<Machine>) => {
        if (!stopped) setMachines((previous) => previous.map((machine) =>
          machine.key === source.key ? { ...machine, ...patch } : machine));
      };
      const connect = async () => {
        try {
          const connection = await source.connection();
          if (stopped) return;
          const next = new BoardClient(connection, {
            board: (snapshot) => update({ snapshot, name: snapshot.host.name }),
            conversation: (conversation) => {
              if (!stopped) setConversations((previous) => ({
                ...previous, [`${source.key}/${conversation.task.id}`]: conversation,
              }));
            },
            disconnected: () => retry("连接已断开"),
          });
          client = next;
          const snapshot = await client.connect();
          if (stopped || client !== next) return;
          attempt = 0;
          clients.current.set(source.key, next);
          update({ status: "online", snapshot, name: snapshot.host.name, error: undefined });
        } catch (error) {
          retry(error instanceof Error ? error.message : String(error));
        }
      };
      const retry = (error: string) => {
        if (stopped) return;
        clients.current.delete(source.key);
        client?.close();
        client = undefined;
        update({ status: "offline", error });
        clearTimeout(timer);
        timer = setTimeout(() => void connect(), Math.min(15_000, 1000 * 2 ** attempt++));
      };
      agents.current.set(source.key, {
        signature: source.signature,
        stop() {
          stopped = true;
          clearTimeout(timer);
          client?.close();
          clients.current.delete(source.key);
        },
      });
      update({ status: "connecting", error: undefined });
      void connect();
    }
  }, [pairs]);

  useEffect(() => () => {
    for (const agent of agents.current.values()) agent.stop();
    agents.current.clear();
  }, []);

  async function savePairs(next: RelayPairing[]) {
    if (!storageReady) throw new Error("正在读取配对记录，请稍后重试");
    await writeStoredPairs(next);
    setPairs(next);
    setStorageError(undefined);
  }

  async function addPair(value: string) {
    const pair = relayPairingSchema.parse(JSON.parse(value));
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

  async function openTask(key: string, taskId: string): Promise<void> {
    const conversation = await clientFor(key).call("task.get", { taskId });
    setConversations((previous) => ({ ...previous, [`${key}/${taskId}`]: conversation }));
  }

  const seen = new Set<string>();
  const visible = machines.filter(({ snapshot, key }) => {
    const id = snapshot?.host.id ?? key;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return { machines: visible, conversations, addPair, removePair, storageReady, storageError, clientFor, openTask };
}
