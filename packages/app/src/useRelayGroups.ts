import { useEffect, useRef, useState } from "react";
import type { BoardClient } from "@agentboard2/client";
import {
  createRelayGroupLink, RelayGroupError, relayGroupSessionSchema, requestRelayGroup,
  type RelayGroupDirectory, type RelayGroupInvite, type RelayGroupRole, type RelayGroupSession,
} from "@agentboard2/protocol";
import { desktopBridge, readStoredGroups, writeStoredGroups } from "./connectionStorage";

const groupKey = ({ endpoint, groupId }: Pick<RelayGroupSession, "groupId" | "endpoint">) => JSON.stringify([endpoint, groupId]);
const auth = ({ groupId, token }: RelayGroupSession) => ({ groupId, token });
const accessEnded = (err: unknown) => err instanceof RelayGroupError && err.status === 401;

export interface GroupView {
  key: string;
  session: RelayGroupSession;
  directory?: RelayGroupDirectory;
  error?: string;
  revoked?: boolean;
}

export function useRelayGroups(local: BoardClient | undefined) {
  const [viewers, setViewers] = useState<RelayGroupSession[]>([]);
  const [groups, setGroups] = useState<GroupView[]>([]);
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const stored = useRef<RelayGroupSession[]>([]);
  const saving = useRef(Promise.resolve());
  const refresh = () => setRevision((value) => value + 1);

  useEffect(() => {
    let active = true;
    void readStoredGroups().then((saved) => {
      const raw: unknown = JSON.parse(saved ?? "[]");
      const sessions = relayGroupSessionSchema.array().parse(raw);
      if (active) {
        stored.current = sessions;
        setViewers(sessions);
      }
    }).catch(() => {
      if (active) setStorageError("无法读取已保存的设备组");
    }).finally(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!ready) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const hosted = local ? await local.call("relay.groups", {}).catch(() => undefined) : undefined;
      if (abort.signal.aborted) return;
      const sessions = new Map(viewers.map((session) => [groupKey(session), session]));
      for (const session of hosted ?? []) sessions.set(groupKey(session), session);
      const current = await Promise.all(Array.from(sessions, async ([key, session]): Promise<GroupView> => {
        try {
          return { key, session, directory: await requestRelayGroup(session.endpoint, "list", auth(session), abort.signal) };
        } catch (error) {
          return { key, session, revoked: accessEnded(error), error: error instanceof Error ? error.message : String(error) };
        }
      }));
      if (abort.signal.aborted) return;
      setGroups((previous) => {
        const next = current.map((group) => {
          if (!group.error || group.revoked) return group;
          const last = previous.find(({ session }) => session.token === group.session.token);
          return { ...group, directory: last?.directory };
        });
        return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
      });
      timer = setTimeout(() => void poll(), 5000);
    };
    void poll();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [local, ready, revision, viewers]);

  function saveViewers(update: (current: RelayGroupSession[]) => RelayGroupSession[]) {
    const next = saving.current.then(async () => {
      const value = update(stored.current);
      await writeStoredGroups(value);
      stored.current = value;
      setViewers(value);
      setStorageError(undefined);
    });
    saving.current = next.catch(() => undefined);
    return next;
  }

  async function join(link: string, invite: RelayGroupInvite, memberName: string) {
    if (!ready) throw new Error("正在读取设备组，请稍后重试");
    if (invite.role === "host") {
      if (!desktopBridge || !local) throw new Error("请在配置了 Relay 的主机上打开此邀请");
      await local.call("relay.group.join", { link });
      refresh();
      return;
    }
    const existing = stored.current.find((session) => groupKey(session) === groupKey(invite));
    if (existing) {
      try {
        await requestRelayGroup(existing.endpoint, "list", auth(existing));
        refresh();
        return;
      } catch (error) {
        if (!accessEnded(error)) throw error;
      }
    }
    const credentials = await requestRelayGroup(invite.endpoint, "join", {
      groupId: invite.groupId, invite: invite.invite, memberName, expectedRole: "viewer",
    });
    const session = { ...credentials, endpoint: invite.endpoint };
    try {
      await saveViewers((current) => [...current.filter((item) => groupKey(item) !== groupKey(invite)), session]);
    } catch (error) {
      await requestRelayGroup(invite.endpoint, "leave", auth(session)).catch(() => undefined);
      throw error;
    }
  }

  async function create(name: string, creationKey?: string) {
    if (!local) throw new Error("本机 daemon 尚未连接");
    await local.call("relay.group.create", { name, creationKey });
    refresh();
  }

  async function leave(group: GroupView) {
    const { session } = group;
    if (session.role !== "viewer") {
      if (!local) throw new Error("本机 daemon 尚未连接");
      await local.call("relay.group.leave", { groupId: session.groupId });
      refresh();
    } else {
      try {
        await requestRelayGroup(session.endpoint, "leave", auth(session));
      } catch (error) {
        if (!accessEnded(error)) throw error;
      }
      await saveViewers((current) => current.filter((item) => item.token !== session.token));
    }
    setGroups((current) => current.filter(({ session: item }) => item.token !== session.token));
  }

  async function invite(group: GroupView, role: RelayGroupRole, ttlSeconds: number) {
    const { endpoint, groupId } = group.session;
    const result = await requestRelayGroup(endpoint, "invite", { ...auth(group.session), role, ttlSeconds });
    refresh();
    return {
      ...result, link: createRelayGroupLink({ endpoint, groupId, invite: result.invite, role }),
    };
  }

  async function revokeInvite(group: GroupView, inviteId: string) {
    await requestRelayGroup(group.session.endpoint, "revokeInvite", { ...auth(group.session), inviteId });
    refresh();
  }

  async function removeMember(group: GroupView, memberId: string) {
    await requestRelayGroup(group.session.endpoint, "removeMember", { ...auth(group.session), memberId });
    refresh();
  }

  return { groups, ready, storageError, create, join, leave, invite, revokeInvite, removeMember };
}
