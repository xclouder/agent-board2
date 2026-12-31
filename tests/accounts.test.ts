import { gitConfig } from "./fixtures/git-config.mjs";
import { test, expect, vi } from "vitest";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { WebSocket } from "ws";
import { BoardClient } from "@agentboard2/client";
import { startDaemon, restoreHost } from "@agentboard2/daemon";
import {
  accountRequest,
  type AccountDirectory,
  type AccountLogin,
  type AccountInfo,
  type Connection,
} from "@agentboard2/protocol";
import { accountServer } from "../packages/daemon/src/account-server.js";
import { teamRelay } from "./fixtures/team-relay.mjs";

test("self-hosted account, password login, explicit enrollment, encrypted access, revocation and rollback", async () => {
  const root = mkdtempSync(join(tmpdir(), "ab2-accounts-"));
  const relay = await teamRelay();
  const bootstrap = randomUUID();
  const service = accountServer({
    registration: "invite",
    file: join(root, "accounts.db"),
    bootstrap,
    relay: relay.url,
  });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  const address = service.address();
  if (!address || typeof address === "string") throw Error();
  const server = "http://127.0.0.1:" + address.port;
  const call = <T = unknown>(op: string, body: unknown = {}, token?: string) =>
    accountRequest<T>(server, op, body, token);
  const clients: BoardClient[] = [];
  const daemons: Awaited<ReturnType<typeof startDaemon>>[] = [];
  const connect = async (connection: Connection, mediaTicket?: () => Promise<string>) => {
    const c = new BoardClient(
      connection,
      { mediaTicket },
      (url) => new WebSocket(url) as unknown as globalThis.WebSocket,
    );
    clients.push(c);
    await c.connect();
    return c;
  };
  const home = join(root, "host");
  async function start(path = home) {
    const daemon = await startDaemon({ home: path, port: 0 });
    daemons.push(daemon);
    return daemon;
  }
  try {
    const info = await call<AccountInfo>("info");
    expect(info).toMatchObject({ registration: "bootstrap", relay: relay.url });
    const credentials = { email: "first@example.com", device: "desktop", name: "owner", password: randomUUID() };
    await expect(call("register", credentials)).rejects.toThrow("初始化");
    const owner = await call<AccountLogin>("register", { ...credentials, proof: bootstrap });
    expect(owner).not.toHaveProperty("recovery");
    await expect(call("login", { ...credentials, password: randomUUID() })).rejects.toThrow("密码");
    await expect(call("login-code", {}, owner.token)).rejects.toThrow();
    const second = await call<AccountLogin>("login", credentials);
    const invite = await call<{ code: string }>("invite", {}, owner.token);
    const email = "other@example.com";
    const other = await call<AccountLogin>("register", { ...credentials, email, proof: invite.code });
    const daemon = await start(join(root, "desktop"));
    const local = await connect(daemon.connection.direct);
    const directory = (token: string) => call<AccountDirectory>("directory", {}, token);
    const first = await directory(owner.token),
      next = await directory(other.token);
    const open = (token: string, workspaceId: string) => local.call("workspace.open", { server, token, workspaceId });
    await expect(open(other.token, first.workspace.id)).rejects.toThrow("无权");
    const ticketA = await open(owner.token, first.workspace.id);
    const a = await connect(ticketA);
    await expect(connect(ticketA)).rejects.toThrow();
    const b = await connect(await open(other.token, next.workspace.id));
    const personal = await a.call("project.add", { path: root, name: "desktop" });
    await a.call("task.create", { projectId: personal.id, title: "shared task", description: "A task" });
    const ownRole = {
      name: "my-role",
      skills: [],
      servers: [],
      providerId: "codex",
      persona: "private",
      manual: false,
      mode: "inherit" as const,
    };
    await a.call("team.manage", { revision: 0, change: { op: "role", role: ownRole } });
    await expect(a.call("account.host", { op: "begin", server, name: "wrong", email, sync: false })).rejects.toThrow(
      "个人空间",
    );
    for (const client of [b, local]) {
      expect((await client.call("team.library", {})).roles).toEqual([]);
      expect((await client.call("board.get", {})).tasks[0].title).toBe("shared task");
    }
    const again = await connect(await open(second.token, first.workspace.id));
    expect((await again.call("team.library", {})).roles[0].name).toBe("my-role");
    expect((await again.call("board.get", {})).tasks[0].title).toBe("shared task");
    // A second physical data directory, logged into the same account without any host enrollment.
    const peerRoot = await connect((await start(join(root, "peer"))).connection.direct);
    const peer = await connect(
      await peerRoot.call("workspace.open", { server, token: second.token, workspaceId: first.workspace.id }),
    );
    const copy = await peer.call("team.library", {});
    expect(copy.roles[0].persona).toBe("private");
    expect((await peer.call("board.get", {})).tasks).toEqual([]);
    expect((await directory(owner.token)).hosts).toHaveLength(0);
    const updated = await peer.call("team.manage", {
      revision: copy.revision,
      change: { op: "role", role: { ...copy.roles[0], persona: "edited" } },
    });
    await expect(a.call("team.manage", { revision: 1, change: { op: "role", role: copy.roles[0] } })).rejects.toThrow(
      "刷新",
    );
    expect((await a.call("team.library", {})).roles[0].persona).toBe("edited");
    const reverted = await peer.call("team.manage", {
      revision: updated.revision,
      change: { op: "role", role: copy.roles[0] },
    });
    const team = await peer.call("team.manage", {
      revision: reverted.revision,
      change: {
        op: "roster",
        roster: {
          name: "synced",
          captain: { providerId: "codex" },
          maxParallel: 1,
          maxRepairs: 1,
          members: [
            {
              roleId: copy.roles[0].id,
              providerId: "codex",
              title: "client",
              instruction: "build",
              needs: [],
              write: false,
            },
          ],
        },
      },
    });
    const synced = await a.call("team.library", {});
    expect(synced.rosters[0].name).toBe("synced");
    await a.call("team.manage", { revision: synced.revision, change: { op: "deleteRoster", id: team.rosters[0].id } });
    expect((await peer.call("team.library", {})).rosters).toHaveLength(0);
    const org = await call<{ id: string }>("org-create", { name: "Research" }, owner.token);
    const orgCode = await call<{ code: string }>("org-invite", org, owner.token);
    await call("org-join", orgCode, other.token);
    await expect(call("org-join", orgCode, other.token)).rejects.toThrow();
    await expect(open(owner.token, org.id)).rejects.toThrow();
    const { source, role: orgRole, team: orgRoster, commit, env } = gitConfig(root);
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value as string);
    const addPersonal = async (client: BoardClient) =>
      client.call("team.manage", {
        revision: (await client.call("team.library", {})).revision,
        change: { op: "sync", source: { ...source, kind: "git" } },
      });
    const firstGit = await addPersonal(a);
    const subscription = { ...source, id: firstGit.sources[0].id };
    const personalDirectory = await directory(second.token);
    expect(personalDirectory.catalog.gitSources).toEqual([subscription]);
    expect(personalDirectory.catalog.roles.map((r) => r.name)).toEqual(["my-role"]);
    expect((await directory(other.token)).catalog.gitSources).toBeUndefined();
    expect((await peer.call("team.library", {})).sources).toHaveLength(0);
    const secondGit = await addPersonal(peer);
    expect(secondGit.sources[0].id).toBe(subscription.id);
    expect(secondGit.rosters[0].id).toBe(firstGit.rosters[0].id);
    const oldClient = { roles: personalDirectory.catalog.roles, rosters: [] };
    await expect(
      call(
        "publish",
        {
          revision: personalDirectory.revision,
          catalog: { ...oldClient, gitSources: [{ ...subscription, location: root }] },
        },
        owner.token,
      ),
    ).rejects.toThrow("无效配置");
    await call("publish", { revision: personalDirectory.revision, catalog: oldClient }, owner.token);
    expect((await directory(owner.token)).catalog.gitSources).toEqual([subscription]);
    const forget = { op: "forget" as const, id: subscription.id };
    await peer.call("team.manage", { revision: secondGit.revision, change: forget });
    expect((await directory(owner.token)).catalog.gitSources).toEqual([]);
    const kept = await a.call("team.manage", {
      revision: firstGit.revision,
      change: { op: "sync", source: firstGit.sources[0] },
    });
    expect(kept.sources).toHaveLength(1);
    expect((await directory(owner.token)).catalog.gitSources).toEqual([]);
    await a.call("team.manage", { revision: kept.revision, change: forget });
    const subscribe = async (client: BoardClient) =>
      client.call("team.manage", {
        revision: (await client.call("team.library", {})).revision,
        change: { op: "sync", source: { ...source, kind: "git", organizationId: org.id } },
      });
    const push = (token: string, item: unknown) => call("org-source", { id: org.id, source: item, revision: 0 }, token);
    await expect(push(other.token, source)).rejects.toThrow();
    await expect(push(owner.token, { ...source, location: "https://secret@example.com/a.git" })).rejects.toThrow();
    await expect(push(owner.token, { ...source, roles: [ownRole] })).rejects.toThrow();
    await push(owner.token, source);
    await expect(push(owner.token, source)).rejects.toThrow("刷新");
    const member = await directory(other.token);
    expect(member.organizations[0].sources).toEqual([source]);
    expect(member.catalog.roles).toEqual([]);
    expect(member.hosts).toEqual([]);
    const saveOrg = (change: unknown, revision: number, token = owner.token) =>
      call("org-config", { id: org.id, change, revision }, token);
    const createRole = { op: "role", role: { ...ownRole, persona: "org policy" } };
    await expect(saveOrg(createRole, 1, other.token)).rejects.toThrow("所有者");
    await expect(saveOrg(createRole, 1)).rejects.toThrow("Git");
    expect(member.organizations[0]).not.toHaveProperty("catalog");
    expect((await b.call("team.library", {})).roles).toEqual([]);
    const refs = await subscribe(b);
    expect(refs.gitIssues).toEqual({});
    expect((await directory(other.token)).catalog.gitSources).toBeUndefined();
    expect((await subscribe(a)).roles.map((r) => r.persona)).toEqual(["private", "org policy"]);
    const reference = "org:" + org.id + ":" + orgRole.id;
    expect(refs.revision).toBe(1);
    expect(refs.roles[0].id).toBe(reference);
    expect(refs.rosters[0].members[0].roleId).toBe(reference);
    expect(refs.organizationSources?.[0].scope).toBeUndefined();
    expect(refs.sources[0]).toMatchObject({ scope: "team", scopeOrigin: "manifest" });
    expect(refs.references![reference].scope).toBe("team");
    expect((await a.call("team.library", {})).roles).toHaveLength(2);
    expect((await b.call("team.shared", {})).roles).toHaveLength(0);
    await expect(
      b.call("team.manage", {
        revision: refs.revision,
        change: { op: "importShared", host: "org:" + org.id, name: "Research", config: { roles: [orgRole] } },
      }),
    ).rejects.toThrow("直接引用");
    const ownRoster = await b.call("team.manage", {
      revision: refs.revision,
      change: { op: "roster", roster: { ...refs.rosters[0], id: undefined, name: "personal" } },
    });
    expect(ownRoster.rosters).toHaveLength(2);
    const localProject = personal;
    await b.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: ["--version"] } });
    const roleTask = {
      roleId: reference,
      orgVersions: { [org.id]: refs.references![reference].revision },
      projectId: localProject.id,
      title: "use role",
      description: "test",
    };
    const locked = await b.call("team.roleTask", roleTask);
    const run = await b.call("team.start", {
      ...refs.rosters[0],
      rosterId: refs.rosters[0].id,
      orgVersions: roleTask.orgVersions,
      projectId: localProject.id,
      goal: "reference test",
      members: [{ ...refs.rosters[0].members[0], instruction: "tampered", write: true }],
    });
    expect(run.organizationVersions).toEqual(roleTask.orgVersions);
    expect(run.members[0]).toMatchObject({ instruction: "build", write: false });
    expect(locked.roleLabel).toContain("Research");
    orgRole.persona = "revised";
    commit();
    await expect(
      b.call("team.start", {
        ...refs.rosters[0],
        rosterId: refs.rosters[0].id,
        orgVersions: roleTask.orgVersions,
        projectId: localProject.id,
        goal: "stale",
      }),
    ).rejects.toThrow("重新选择");
    expect((await b.call("team.library", {})).roles[0].persona).toBe("revised");
    await expect(b.call("team.roleTask", roleTask)).rejects.toThrow("重新选择");
    await expect(b.call("task.start", { taskId: locked.id })).rejects.toThrow("重新选择");
    expect((await b.call("board.get", {})).tasks.find((t) => t.id === locked.id)?.roleLabel).toBe(locked.roleLabel);
    expect((await b.call("team.list", {})).find((t) => t.id === run.id)?.organizationVersions).toEqual(
      roleTask.orgVersions,
    );
    expect((await directory(other.token)).catalog.roles).toEqual([]);
    orgRoster.members[0].roleId = randomUUID();
    commit();
    expect(Object.values((await b.call("team.library", {})).gitIssues!)[0]).toContain("无效角色");
    await call("org-drop", { id: org.id, source, revision: 1 }, owner.token);
    const remaining = await b.call("team.library", {});
    expect(remaining.roles).toHaveLength(0);
    expect(remaining.rosters).toHaveLength(1);
    await expect(
      b.call("team.start", {
        ...remaining.rosters[0],
        rosterId: remaining.rosters[0].id,
        projectId: localProject.id,
        goal: "no",
      }),
    ).rejects.toThrow("无权访问");
    orgRoster.members[0].roleId = orgRole.id;
    orgRole.persona = "org policy";
    commit();
    await call("org-source", { id: org.id, source, revision: 2 }, owner.token);
    const c = await connect((await start()).connection.direct);
    const project = await c.call("project.add", { path: root, name: "existing" });
    const task = await c.call("task.create", { projectId: project.id, title: "keep", description: "safe" });
    const role = {
      id: randomUUID(),
      name: "tester",
      skills: [],
      servers: [],
      providerId: "codex",
      persona: "",
      manual: false,
      mode: "inherit",
    };
    const catalog = { roles: [role], rosters: [] };
    const revision = (await directory(owner.token)).revision;
    await call("publish", { revision, catalog }, owner.token);
    await expect(call("publish", { revision: 0, catalog }, owner.token)).rejects.toThrow("刷新");
    const pending = await c.call("account.host", {
      op: "begin",
      email: credentials.email,
      name: "machine",
      server,
      sync: true,
    });
    expect(pending.bound).toBe(false);
    const code = pending.code;
    await expect(call("inspect", { code }, other.token)).rejects.toThrow("授权码");
    const { id, fingerprint } = await call<{ id: string; fingerprint: string }>("inspect", { code }, owner.token);
    expect(fingerprint).toBe(pending.fingerprint);
    await call("approve", { id, code }, owner.token);
    await expect(call("approve", { id, code }, owner.token)).rejects.toThrow("授权码");
    expect(await c.call("account.host", { op: "finish" })).toMatchObject({ bound: true, synced: revision + 1 });
    expect((await c.call("team.library", {})).roles[0].name).toBe(role.name);
    expect((await c.call("account.host", { op: "sync", enabled: false })).sync).toBe(false);
    expect((await c.call("account.host", { op: "sync", enabled: true })).sync).toBe(true);
    const hosts = async (token: string) => (await call<AccountDirectory>("directory", {}, token)).hosts;
    expect(await hosts(other.token)).toHaveLength(0);
    await expect(call("ticket", { id }, other.token)).rejects.toThrow();
    const host = (await hosts(second.token))[0];
    expect((await directory(owner.token)).preferredHostId).toBeNull();
    await expect(call("preferred-host", { id }, other.token)).rejects.toThrow();
    await call("preferred-host", { id }, owner.token);
    expect((await directory(second.token)).preferredHostId).toBe(id);
    expect((await directory(other.token)).preferredHostId).toBeNull();
    await call("preferred-host", { id: null }, second.token);
    expect((await directory(owner.token)).preferredHostId).toBeNull();
    await call("preferred-host", { id }, owner.token);
    const getTicket = async (token: string) => (await call<{ ticket: string }>("ticket", { id }, token)).ticket;
    const connection: Connection = {
      kind: "relayGroup",
      serverId: id,
      groupId: "account-v1",
      publicKey: host.publicKey,
      url: relay.url,
      ticket: await getTicket(second.token),
    };
    const remote = await connect(connection, () => getTicket(second.token));
    writeFileSync(join(root, "sample.txt"), "sample");
    const file = await remote.call("chat.workspace.download", { taskId: task.id, path: "sample.txt", offset: 0 });
    expect(Buffer.from(file.data, "base64").toString()).toBe("sample");
    expect((await remote.call("board.get", {})).tasks[0].id).toBe(task.id);
    await expect(connect(connection)).rejects.toThrow();
    await expect(remote.call("account.host", { op: "unlink" })).rejects.toThrow("仅本机");
    await expect(call("grant", { id, email }, owner.token)).rejects.toThrow();
    await expect(call("ticket", { id }, other.token)).rejects.toThrow();
    await expect(
      remote.call("workspace.open", { server, token: other.token, workspaceId: randomUUID() }),
    ).rejects.toThrow("仅本机");
    expect((await directory(other.token)).hosts).toEqual([]);
    const fromHost = await subscribe(remote);
    const remoteRole = fromHost.roles.find((r) => r.id.startsWith("org:"))!;
    expect(remoteRole.persona).toBe("org policy");
    await call("org-remove", { id: org.id, member: next.workspace.id }, owner.token);
    expect((await b.call("team.library", {})).roles).toEqual([]);
    await expect(
      b.call("team.roleTask", { ...roleTask, roleId: remoteRole.id, orgVersions: { [org.id]: 7 } }),
    ).rejects.toThrow("无权访问");
    expect((await directory(other.token)).organizations).toEqual([]);
    await call("logout", {}, second.token);
    await expect(getTicket(second.token)).rejects.toThrow();
    await expect
      .poll(
        () =>
          remote.call("board.get", {}).then(
            () => false,
            () => true,
          ),
        { timeout: 16000, interval: 500 },
      )
      .toBe(true);
    expect((await c.call("account.host", { op: "status" })).bound).toBe(true);
    await call("disable", { id }, owner.token);
    await expect(getTicket(owner.token)).rejects.toThrow();
    await call("enable", { id }, owner.token);
    await c.call("account.host", { op: "unlink" });
    expect((await directory(owner.token)).preferredHostId).toBeNull();
    expect(await hosts(owner.token)).toEqual([]);
    await expect(c.call("account.host", { op: "begin", server, name: "wrong", email, sync: false })).rejects.toThrow(
      "另一个个人空间",
    );
    await expect(
      c.call("account.host", {
        op: "begin",
        server: "http://example.com",
        name: "untrusted",
        email: credentials.email,
        sync: false,
      }),
    ).rejects.toThrow();
    expect((await c.call("board.get", {})).tasks[0].id).toBe(task.id);
    const backup = pending.backup!;
    expect(existsSync(join(backup, "daemon.guard"))).toBe(false);
    expect(existsSync(join(backup, "daemon.guard-journal"))).toBe(false);
    expect(existsSync(join(backup, "daemon.lock"))).toBe(false);
    expect(() => restoreHost(backup, home)).toThrow();
    const restored = restoreHost(backup, join(root, "restore"));
    const original = await connect((await start(restored)).connection.direct);
    expect((await original.call("board.get", {})).tasks[0].id).toBe(task.id);
    expect((await original.call("team.library", {})).roles).toHaveLength(0);
    expect(readFileSync(join(restored, "identity.json"), "utf8")).toBe(
      readFileSync(join(home, "identity.json"), "utf8"),
    );
    writeFileSync(join(backup, "identity.json"), "bad");
    expect(() => restoreHost(backup, join(root, "invalid"))).toThrow("校验失败");
  } finally {
    vi.unstubAllEnvs();
    for (const c of clients) c.close();
    for (const d of daemons) await d.close();
    relay.close();
    service.closeAllConnections();
    service.close();
    await once(service, "close");
    rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  }
}, 140000);
