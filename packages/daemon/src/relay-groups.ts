import {
  parseRelayGroupLink, RelayGroupError, relayGroupSessionSchema, requestRelayGroup, type RelayGroupSession,
} from "@agentboard2/protocol";
import { z } from "zod";
import { readJson, writeJson } from "./store.js";

const storedGroups = z.array(relayGroupSessionSchema.extend({ internalEndpoint: z.string() }));
type StoredGroup = z.infer<typeof storedGroups>[number];
const accessEnded = (error: unknown) => error instanceof RelayGroupError && error.status === 401;

export class RelayGroupHosts {
  private groups: StoredGroup[];
  private pending: Promise<unknown> = Promise.resolve();
  private readonly abort = new AbortController();
  private readonly heartbeat: ReturnType<typeof setInterval>;
  private refreshing = false;

  constructor(
    private readonly file: string,
    private readonly endpoint: string,
    private readonly publicEndpoint: string,
    private readonly host: { id: string; name: string; publicKey: string },
    private readonly connected: () => boolean,
  ) {
    this.groups = storedGroups.parse(readJson<unknown>(file, () => []));
    this.heartbeat = setInterval(() => void this.refresh(), 10_000);
    void this.refresh();
  }

  list(): RelayGroupSession[] {
    return this.groups.filter((group) => group.internalEndpoint === this.endpoint)
      .map(({ internalEndpoint: _, ...group }) => group);
  }

  create(name: string, creationKey: string): Promise<RelayGroupSession> {
    return this.mutate(async () => this.add(await requestRelayGroup(this.endpoint, "create", {
      name, creationKey, memberName: this.memberName,
    }, this.abort.signal)));
  }

  join(link: string): Promise<RelayGroupSession> {
    return this.mutate(async () => {
      const invite = parseRelayGroupLink(link);
      if (invite.role !== "host") throw new Error("请使用主机加入邀请");
      if (invite.endpoint !== this.publicEndpoint) throw new Error("请先在 Relay 设置中连接邀请中的 Relay");
      const existing = this.list().find(({ groupId }) => groupId === invite.groupId);
      if (existing) {
        try {
          await this.register(existing);
          return existing;
        } catch (error) {
          if (!accessEnded(error)) throw error;
        }
      }
      return this.add(await requestRelayGroup(this.endpoint, "join", {
        groupId: invite.groupId, invite: invite.invite, memberName: this.memberName, expectedRole: "host",
      }, this.abort.signal));
    });
  }

  leave(groupId: string): Promise<boolean> {
    return this.mutate(async () => {
      const group = this.list().find((item) => item.groupId === groupId);
      if (!group) return true;
      try {
        await requestRelayGroup(this.endpoint, group.role === "owner" ? "delete" : "leave", groupAuth(group), this.abort.signal);
      } catch (error) {
        if (!accessEnded(error)) throw error;
      }
      this.forget(group);
      return true;
    });
  }

  async authorize(groupId: string, ticket: string, signal: AbortSignal) {
    const target = this.target(groupId);
    const { memberId } = await requestRelayGroup(this.endpoint, "authorize", { ...target, ticket }, signal);
    return () => requestRelayGroup(this.endpoint, "session", { ...this.target(groupId), memberId }, signal);
  }

  stop() {
    clearInterval(this.heartbeat);
    this.abort.abort();
    return this.pending.catch(() => undefined);
  }

  private get memberName() { return this.host.name.trim().slice(0, 80) || "AgentBoard2"; }

  private target(groupId: string) {
    const group = this.groups.find((item) => item.groupId === groupId && item.internalEndpoint === this.endpoint);
    if (!group) throw new Error("本机未加入此设备组");
    return { ...groupAuth(group), serverId: this.host.id };
  }

  private async register(group: RelayGroupSession) {
    await requestRelayGroup(this.endpoint, "register", {
      ...groupAuth(group), serverId: this.host.id, publicKey: this.host.publicKey, online: this.connected(),
    }, this.abort.signal);
  }

  private async add(credentials: Omit<RelayGroupSession, "endpoint">) {
    const group = { ...credentials, endpoint: this.publicEndpoint };
    try {
      await this.register(group);
      this.save([...this.groups.filter((item) => item.internalEndpoint !== this.endpoint || item.groupId !== group.groupId),
        { ...group, internalEndpoint: this.endpoint }]);
      return group;
    } catch (error) {
      await requestRelayGroup(this.endpoint, group.role === "owner" ? "delete" : "leave", groupAuth(group)).catch(() => undefined);
      throw error;
    }
  }

  private async refresh() {
    if (this.refreshing || this.abort.signal.aborted) return;
    this.refreshing = true;
    try {
      await Promise.allSettled(this.list().map((group) => this.register(group)));
    } finally {
      this.refreshing = false;
    }
  }

  private mutate<T>(operation: () => T | Promise<T>): Promise<T> {
    const next = this.pending.then(() => {
      if (this.abort.signal.aborted) throw new Error("Daemon 正在关闭");
      return operation();
    });
    this.pending = next.catch(() => undefined);
    return next;
  }

  private forget({ token }: RelayGroupSession) {
    this.save(this.groups.filter((group) => group.token !== token));
  }

  private save(groups: StoredGroup[]) {
    writeJson(this.file, groups);
    this.groups = groups;
  }
}

function groupAuth({ groupId, token }: RelayGroupSession) {
  return { groupId, token };
}
