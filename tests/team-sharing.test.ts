import { expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoardClient } from "@agentboard2/client";
import { startDaemon } from "@agentboard2/daemon";
import type { Connection, Params, RoleConfig } from "@agentboard2/protocol";
import { WebSocket } from "ws";
import { teamRelay } from "./fixtures/team-relay.mjs";

test("Relay separates publication from management and imports portable teams atomically", async () => {
  const root = mkdtempSync(join(tmpdir(), "ab2-share-"));
  const relay = await teamRelay();
  const clients: BoardClient[] = [];
  const daemons: Awaited<ReturnType<typeof startDaemon>>[] = [];
  async function connect(connection: Connection) {
    const c = new BoardClient(connection, {}, (url) => new WebSocket(url) as unknown as globalThis.WebSocket);
    clients.push(c);
    await c.connect();
    return c;
  }
  try {
    const source = await startDaemon({ home: join(root, "a"), name: "PC-A", port: 0, relay: relay.url });
    daemons.push(source);
    const dest = await startDaemon({ home: join(root, "b"), name: "PC-B", port: 0 });
    daemons.push(dest);
    const local = await connect(source.connection.direct);
    const remote = await connect(source.connection.pairing!.connection);
    const target = await connect(dest.connection.direct);
    const { host, capabilities } = await remote.call("board.get", {});
    expect(capabilities?.teamAccess).toBe("off");
    await expect(remote.call("team.shared", {})).rejects.toThrow("权限");
    await expect(remote.call("team.access", { access: "manage" })).rejects.toThrow("权限");
    await local.call("team.access", { access: "manage" });
    const role: RoleConfig = {
      name: "开发",
      providerId: "codex",
      skills: [{ name: "@pc/check", range: "latest", optional: false }],
      servers: [],
      mode: "inherit",
      manual: false,
      persona: "",
    };
    const change = (revision: number, change: Params<"team.manage">["change"]) =>
      remote.call("team.manage", { revision, change });
    const first = await change(0, { op: "role", role });
    const member = first.roles[0];
    const roster = {
      name: "开发团队",
      shared: true,
      captain: { providerId: "codex" },
      maxParallel: 1,
      maxRepairs: 0,
      members: [
        { providerId: "codex", roleId: member.id, title: "执行", instruction: "实现", needs: [], write: false },
      ],
    };
    await expect(change(1, { op: "roster", roster })).rejects.toThrow("共享");
    await change(1, { op: "role", role: { ...member, shared: true } });
    await change(2, { op: "roster", roster });
    await change(3, { op: "role", role: { ...role, name: "私有" } });
    await expect(change(4, { op: "role", role: member })).rejects.toThrow("取消");
    await local.call("team.access", { access: "shared" });
    await expect(remote.call("team.access", { access: "off" })).rejects.toThrow("权限");
    await expect(remote.call("team.library", {})).rejects.toThrow("权限");
    await expect(remote.call("team.manage", { revision: 4, change: { op: "role", role } })).rejects.toThrow("权限");
    const shared = await remote.call("team.shared", {});
    expect(Object.keys(shared).sort()).toEqual(["roles", "rosters"]);
    expect(shared.roles.map((r) => r.name)).toEqual(["开发"]);
    const config = { roles: shared.roles, roster: shared.rosters[0] };
    const payload = { op: "importShared" as const, host: host.id, name: host.name, config };
    const pull = (revision: number) => target.call("team.manage", { revision, change: payload });
    await expect(
      target.call("team.manage", { revision: 0, change: { ...payload, config: { ...config, roles: [] } } }),
    ).rejects.toThrow("不完整");
    const imported = await pull(0);
    expect(imported.rosters[0].members[0].roleId).toBe(imported.roles[0].id);
    expect(imported.sources).toEqual([]);
    expect(await target.call("team.shared", {})).toEqual({ roles: [], rosters: [] });
    await expect(target.call("team.previewRole", { role: imported.roles[0] })).rejects.toThrow("@pc/check");
    await expect(pull(0)).rejects.toThrow("刷新");
    payload.config.roles[0].persona = "新版";
    expect((await pull(1)).roles[0].persona).toBe("新版");
    await target.call("team.manage", {
      revision: 2,
      change: { op: "role", role: { ...imported.roles[0], persona: "本机" } },
    });
    await expect(pull(3)).rejects.toThrow("冲突");
    expect((await target.call("team.library", {})).roles[0].persona).toBe("本机");
    const other = { ...config.roles[0], id: crypto.randomUUID(), name: "新增角色" };
    // A name collision on the last write must roll back the earlier role insertion too.
    await expect(
      target.call("team.manage", {
        revision: 3,
        change: {
          ...payload,
          config: {
            roles: [other],
            roster: {
              ...config.roster,
              id: crypto.randomUUID(),
              members: [{ ...config.roster.members[0], roleId: other.id }],
            },
          },
        },
      }),
    ).rejects.toThrow("团队名称已存在");
    expect((await target.call("team.library", {})).roles).toHaveLength(1);
    await local.call("team.access", { access: "off" });
    await expect(remote.call("team.shared", {})).rejects.toThrow("权限");
  } finally {
    for (const c of clients) c.close();
    for (const d of daemons) await d.close();
    relay.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 20000);
