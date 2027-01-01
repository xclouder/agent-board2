import { expect, test } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, readdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { BoardClient } from "@agentboard2/client";
import { startDaemon } from "@agentboard2/daemon";
import { accountRequest, type AccountLogin, type AccountDirectory, type Connection } from "@agentboard2/protocol";
import { accountServer } from "../packages/daemon/src/account-server.js";
import { teamRelay } from "./fixtures/team-relay.mjs";
import { daemonRequest } from "../packages/desktop/src/daemon-request.mjs";

test("desktop file RPC verifies the host without fetching the board", async () => {
  const root = mkdtempSync(join(tmpdir(), "ab2-file-rpc-"));
  const daemon = await startDaemon({ home: join(root, "home"), desktopBoard: true, port: 0 });
  const direct = daemon.connection.direct;
  try {
    const info = await daemonRequest(direct);
    expect(info.host.id).toBeTruthy();
    expect(info.capabilities).toMatchObject({ workspaceNativePaths: true, singleHostBoard: true });
    expect(info).not.toHaveProperty("tasks");
    expect(info).not.toHaveProperty("chats");
    const project = await daemonRequest(direct, "project.add", { path: root });
    const task = await daemonRequest(direct, "task.create", { projectId: project.id, description: "report" });
    const input = { taskId: task.id, path: "report.html" };
    writeFileSync(join(root, input.path), "<h1>Report</h1>");
    await expect(daemonRequest(direct, "chat.workspace.nativePath", input, "wrong-host")).rejects.toThrow("当前个人空间");
    await expect(daemonRequest(direct, "chat.workspace.nativePath", input, info.host.id))
      .resolves.toMatchObject({ path: join(root, input.path) });
  } finally {
    await daemon.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("desktop login shares a single board, scopes libraries and requires explicit host transfer", async () => {
  const root = mkdtempSync(join(tmpdir(), "ab2-desktop-account-"));
  const home = join(root, "home");
  const relay = await teamRelay();
  const bootstrap = randomUUID();
  const service = accountServer({ registration: "invite", file: join(root, "accounts.db"), bootstrap, relay: relay.url });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  const addr = service.address();
  if (!addr || typeof addr === "string") throw Error();
  const server = "http://127.0.0.1:" + addr.port;
  const daemon = await startDaemon({ home, desktopBoard: true, port: 0 });
  const clients: BoardClient[] = [];
  async function connect(connection: Connection) {
    const client = new BoardClient(connection, {}, url => new WebSocket(url) as unknown as globalThis.WebSocket);
    clients.push(client);
    await client.connect();
    return client;
  }
  const register = (email: string, proof: string) => accountRequest<AccountLogin>(server, "register",
    { name: "Tester", email, device: "desktop", password: randomUUID(), proof });
  try {
    const local = await connect(daemon.connection.direct);
    const project = await local.call("project.add", { path: root });
    const task = await local.call("task.create", { projectId: project.id, description: "before login" });
    const first = await register("one@example.com", bootstrap);
    const invite = await accountRequest<{ code: string }>(server, "invite", {}, first.token);
    const second = await register("two@example.com", invite.code);
    const directory = (token: string) => accountRequest<AccountDirectory>(server, "directory", {}, token);
    async function login(token: string) {
      const { workspace } = await directory(token);
      const ticket = await local.call("workspace.open", { server, token, workspaceId: workspace.id });
      expect(ticket.url).toBe(daemon.connection.direct.url);
      const client = await connect(ticket);
      await expect(connect(ticket)).rejects.toThrow();
      return client;
    }
    const a = await login(first.token);
    const b = await login(second.token);
    await expect(a.call("plugin.reload", {})).rejects.toThrow("仅本机主空间");
    await expect(b.call("plugin.call", { name: "demo", input: {} })).rejects.toThrow("仅本机主空间");
    await a.call("task.update", { taskId: task.id, description: "after login" });
    for (const c of [local, a, b]) {
      const snapshot = await c.call("board.get", {});
      expect(snapshot.projects.map(p => p.id)).toEqual([project.id]);
      expect(snapshot.tasks.map(t => t.description)).toEqual(["after login"]);
    }
    await a.call("team.manage", { revision: 0, change: { op: "role", role: {
      name: "only A", skills: [], servers: [], providerId: "codex", persona: "private", manual: false, mode: "inherit",
    } } });
    expect((await a.call("team.library", {})).roles[0].name).toBe("only A");
    for (const c of [local, b]) expect((await c.call("team.library", {})).roles).toEqual([]);
    for (const dir of readdirSync(home + ".workspaces"))
      expect(existsSync(join(home + ".workspaces", dir, "board.db"))).toBe(false);

    const begin = (c: BoardClient, email: string, replaceId?: string) =>
      c.call("account.host", { op: "begin", email, name: "test PC", server, sync: false, replaceId });
    async function finish(c: BoardClient, token: string, code?: string) {
      const { id } = await accountRequest<{ id: string }>(server, "inspect", { code }, token);
      await accountRequest(server, "approve", { code, id }, token);
      await c.call("account.host", { op: "finish" });
      return id;
    }
    await expect(begin(local, "one@example.com")).rejects.toThrow();
    await expect(begin(b, "one@example.com")).rejects.toThrow();
    const pending = await begin(a, "one@example.com");
    await expect(b.call("account.host", { op: "finish" })).rejects.toThrow();
    const original = await finish(a, first.token, pending.code);
    expect(await b.call("account.host", { op: "status" })).toMatchObject({ differentOwner: true, id: original });
    await expect(begin(b, "two@example.com")).rejects.toThrow();
    await expect(begin(b, "two@example.com", randomUUID())).rejects.toThrow();
    expect((await directory(first.token)).hosts).toHaveLength(1);
    // An old profile contributes only its reusable library, never its board.
    const oldInvite = await accountRequest<{ code: string }>(server, "invite", {}, first.token);
    const legacy = await register("legacy@example.com", oldInvite.code);
    const legacyId = (await directory(legacy.token)).workspace.id;
    const path = join(home + ".workspaces", createHash("sha256").update(JSON.stringify([server, legacyId])).digest("hex"));
    mkdirSync(path);
    const file = join(path, "board.db");
    const db = new DatabaseSync(file);
    const prior = { id: randomUUID(), name: "legacy role", shared: true, skills: [], servers: [], providerId: "codex",
      persona: "prior", manual: false, mode: "inherit" };
    db.exec("CREATE TABLE board (id INTEGER PRIMARY KEY, data TEXT)");
    db.prepare("INSERT INTO board VALUES (1,?)").run(JSON.stringify({
      library: { roles: [prior], rosters: [], bindings: [], sources: [], releases: [], history: [], revision: 1 }, tasks: [{ id: "legacy" }],
    }));
    db.close();
    const before = readFileSync(file);
    const upgraded = await login(legacy.token);
    expect((await upgraded.call("account.host", {op: "status"})).legacyBoard).toBe(true);
    expect((await upgraded.call("team.shared", {})).roles[0].name).toBe("legacy role");
    expect((await upgraded.call("board.get", {})).tasks.map(t => t.id)).toEqual([task.id]);
    expect(readFileSync(file)).toEqual(before);
    const { ticket } = await accountRequest<{ ticket: string }>(server, "ticket", { id: original }, first.token);
    const remote = await connect({ kind: "relayGroup", serverId: original, groupId: "account-v1",
      publicKey: pending.publicKey!, url: relay.url, ticket });
    expect((await remote.call("board.get", {})).tasks[0].id).toBe(task.id);
    expect((await remote.call("team.library", {})).roles[0].name).toBe("only A");
    await expect(remote.call("account.host", { op: "unlink" })).rejects.toThrow("仅本机");
    await expect(remote.call("plugin.runtime", {})).rejects.toThrow("仅本机");
    await expect(remote.call("plugin.reload", {})).rejects.toThrow("仅本机");
    await expect(remote.call("plugin.call", { name: "demo", input: {} })).rejects.toThrow("仅本机");
    const transfer = await begin(b, "two@example.com", original);
    await expect(remote.call("board.get", {})).rejects.toThrow();
    expect((await directory(first.token)).hosts).toHaveLength(0);
    await expect(accountRequest(server, "ticket", { id: original }, first.token)).rejects.toThrow();
    const next = await finish(b, second.token, transfer.code);
    expect((await directory(second.token)).hosts.map(h => h.id)).toEqual([next]);
    expect((await b.call("board.get", {})).tasks[0].id).toBe(task.id);
  } finally {
    for (const client of clients) client.close();
    await daemon.close();
    relay.close();
    service.closeAllConnections();
    service.close();
    await once(service, "close");
    rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  }
}, 60000);
