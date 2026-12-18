import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, vi } from "vitest";
import { BoardClient } from "@agentboard2/client";
import { startDaemon } from "@agentboard2/daemon";
import { createRelayGroupLink, requestRelayGroup } from "@agentboard2/protocol";
import { exportPublicKey, generateKeyPair } from "@agentboard2/relay-wire/e2ee";
import { WebSocket } from "ws";

test("pairs two clients with the deployed Elixir relay, authenticates the endpoint and reconnects", async () => {
  const relay = process.env.AGENTBOARD2_TEST_RELAY!;
  const home = mkdtempSync(join(tmpdir(), "agentboard2-relay-test-"));
  const project = join(home, "project");
  mkdirSync(project);
  const daemon = await startDaemon({ home, port: 0, relay, name: "Relay test machine" });
  const pairing = daemon.connection.pairing!;
  const makeSocket = (url: string) => new WebSocket(url) as unknown as globalThis.WebSocket;
  const first = new BoardClient(pairing.connection, {}, makeSocket);
  const second = new BoardClient(pairing.connection, {}, makeSocket);
  const wrongKey = new BoardClient({
    ...pairing.connection, publicKey: exportPublicKey(generateKeyPair().publicKey),
  }, {}, makeSocket);
  const received: string[] = [];
  const observer = new BoardClient(pairing.connection, {
    board: (snapshot) => received.push(...snapshot.tasks.map(({ title }) => title)),
  }, makeSocket);
  try {
    const initial = await first.connect();
    expect(initial.host.name).toBe("Relay test machine");
    await expect(wrongKey.connect()).rejects.toThrow();
    await second.connect();
    await observer.connect();
    const { id } = await first.call("project.add", { name: "Remote checkout", path: project });
    await second.call("task.create", { projectId: id, title: "Remote card", description: "From a second session" });
    await expect.poll(() => received).toContain("Remote card");
    const pairPath = join(home, "pair.json");
    writeFileSync(pairPath, JSON.stringify(pairing));
    const { stdout } = await promisify(execFile)(process.execPath, [
      resolve("packages/cli/dist/index.js"), "--pair", pairPath, "board",
    ]);
    expect(JSON.parse(stdout).tasks[0].title).toBe("Remote card");
    first.close();
    expect((await observer.call("board.get", {})).projects[0].id).toBe(id);
    const db = new DatabaseSync(join(home, "board.db"), { readOnly: true });
    try { expect(db.prepare("SELECT data FROM board").get()?.data).toContain("Remote card"); }
    finally { db.close(); }
  } finally {
    for (const client of [first, second, wrongKey, observer]) client.close();
    await daemon.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}, 30_000);

test.skipIf(!process.env.AGENTBOARD2_TEST_RELAY_GROUPS)(
  "one group invite discovers multiple hosts and revoking membership closes authenticated sessions",
  async () => {
    const endpoint = process.env.AGENTBOARD2_TEST_RELAY!;
    const home = mkdtempSync(join(tmpdir(), "agentboard2-groups-test-"));
    const options = { relay: endpoint, port: 0 };
    const makeClient = (config: ConstructorParameters<typeof BoardClient>[0]) =>
      new BoardClient(config, {}, (url) => new WebSocket(url) as unknown as globalThis.WebSocket);
    const daemons: Awaited<ReturnType<typeof startDaemon>>[] = [];
    const clients: BoardClient[] = [];
    const createHost = async (name: string) => {
      const daemon = await startDaemon({ ...options, home: join(home, name), name });
      daemons.push(daemon);
      const client = makeClient(daemon.connection.direct);
      clients.push(client);
      await client.connect();
      return client;
    };
    try {
      const first = await createHost("Alpha");
      const second = await createHost("Bravo");
      const creationKey = process.env.AGENTBOARD2_RELAY_GROUPS_CREATE_KEY!;
      await expect(first.call("relay.group.create", { name: "Denied", creationKey: "invalid-creation-key" })).rejects.toThrow();
      const group = await first.call("relay.group.create", { name: "Test group", creationKey });
      const admin = { groupId: group.groupId, token: group.token };
      const hostInvite = await requestRelayGroup(endpoint, "invite", { ...admin, role: "host", ttlSeconds: 60 });
      const viewerInvite = await requestRelayGroup(endpoint, "invite", { ...admin, role: "viewer", ttlSeconds: 60 });
      const viewer = await requestRelayGroup(endpoint, "join", {
        groupId: group.groupId, invite: viewerInvite.invite, memberName: "Mobile", expectedRole: "viewer",
      });
      const access = { groupId: viewer.groupId, token: viewer.token };
      const hostNames = async () =>
        (await requestRelayGroup(endpoint, "list", access)).members.filter(({ host }) => host?.online).map(({ name }) => name).sort();
      await expect.poll(hostNames, { timeout: 15_000 }).toEqual(["Alpha"]);
      await second.call("relay.group.join", { link: createRelayGroupLink({
        endpoint, groupId: group.groupId, invite: hostInvite.invite, role: hostInvite.role,
      }) });
      await expect.poll(hostNames, { timeout: 15_000 }).toEqual(["Alpha", "Bravo"]);
      const directory = await requestRelayGroup(endpoint, "list", access);
      expect(directory.invites).toEqual([]);
      const alpha = directory.members.find(({ name }) => name === "Alpha")!.host!;
      const bravo = directory.members.find(({ name }) => name === "Bravo")!.host!;
      const connectTo = (host: typeof alpha, ticket: string) => {
        const client = makeClient({
          kind: "relayGroup", url: endpoint, serverId: host.serverId, publicKey: host.publicKey,
          groupId: group.groupId, ticket,
        });
        clients.push(client);
        return client;
      };
      const { ticket: alphaTicket } = await requestRelayGroup(endpoint, "ticket", { ...access, serverId: alpha.serverId });
      await expect(connectTo(bravo, alphaTicket).connect()).rejects.toThrow(/认证失败/u);
      const alphaRemote = connectTo(alpha, alphaTicket);
      expect((await alphaRemote.connect()).host.name).toBe("Alpha");
      const { ticket: bravoTicket } = await requestRelayGroup(endpoint, "ticket", { ...access, serverId: bravo.serverId });
      let disconnected = false;
      const bravoRemote = new BoardClient({
        kind: "relayGroup", url: endpoint, serverId: bravo.serverId, publicKey: bravo.publicKey,
        groupId: group.groupId, ticket: bravoTicket,
      }, { disconnected: () => { disconnected = true; } }, (url) => new WebSocket(url) as unknown as globalThis.WebSocket);
      clients.push(bravoRemote);
      expect((await bravoRemote.connect()).host.name).toBe("Bravo");
      await expect(bravoRemote.call("relay.groups", {})).rejects.toThrow();
      await daemons[0].close();
      expect((await bravoRemote.call("board.get", {})).host.name).toBe("Bravo");
      expect(await hostNames()).toContain("Bravo");
      const unused = await requestRelayGroup(endpoint, "invite", { ...admin, role: "viewer", ttlSeconds: 60 });
      await requestRelayGroup(endpoint, "revokeInvite", { ...admin, inviteId: unused.inviteId });
      await expect(requestRelayGroup(endpoint, "join", {
        groupId: group.groupId, invite: unused.invite, memberName: "Late", expectedRole: "viewer",
      })).rejects.toThrow();
      await requestRelayGroup(endpoint, "removeMember", { ...admin, memberId: viewer.memberId });
      await expect(requestRelayGroup(endpoint, "join", {
        groupId: group.groupId, invite: viewerInvite.invite, memberName: "Mobile again", expectedRole: "viewer",
      })).rejects.toThrow();
      await expect(requestRelayGroup(endpoint, "ticket", { ...access, serverId: bravo.serverId })).rejects.toMatchObject({ status: 401 });
      await expect.poll(() => disconnected, { timeout: 16_000 }).toBe(true);
      await requestRelayGroup(endpoint, "delete", admin);
      const restarted = await createHost("Alpha");
      const originalFetch = globalThis.fetch;
      const proxy = vi.spyOn(globalThis, "fetch").mockImplementation((url, options) => {
        if (typeof options?.body === "string" && JSON.parse(options.body).name === "Blocked by proxy") {
          return Promise.resolve(new Response("Forbidden", { status: 403 }));
        }
        return originalFetch(url, options);
      });
      try {
        await expect(restarted.call("relay.group.create", { name: "Blocked by proxy" })).rejects.toThrow();
      } finally {
        proxy.mockRestore();
      }
      const next = await restarted.call("relay.group.create", { name: "Another group" });
      expect(JSON.parse(readFileSync(join(home, "Alpha", "relay-groups.json"), "utf8"))).toBeInstanceOf(Array);
      const nextAdmin = { groupId: next.groupId, token: next.token };
      const invite = await requestRelayGroup(endpoint, "invite", { ...nextAdmin, role: "viewer", ttlSeconds: 60 });
      expect(invite.role).toBe("viewer");
      await restarted.call("relay.group.leave", { groupId: next.groupId });
    } finally {
      for (const client of clients) client.close();
      await Promise.all(daemons.map((daemon) => daemon.close()));
      rmSync(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
    }
  }, 60_000,
);

test("multiplexes large encrypted pages and isolates concurrent media reads", async () => {
  const root = mkdtempSync(join(tmpdir(), "agentboard2-mux-"));
  const home = join(root, "daemon");
  const path = join(root, "project");
  mkdirSync(path);
  writeFileSync(join(path, "sample.txt"), "sample");
  const makeSocket = (url: string) => new WebSocket(url) as unknown as globalThis.WebSocket;
  let daemon = await startDaemon({ home, port: 0 });
  let client = new BoardClient(daemon.connection.direct, {}, makeSocket);
  let media: BoardClient | undefined;
  try {
    expect((await client.connect()).rpc?.relayMux).toBeUndefined();
    const project = await client.call("project.add", { name: "Mux", path });
    const card = await client.call("task.create", { projectId: project.id, description: "before" });
    const { id: taskId } = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
    client.close();
    await daemon.close();
    const report = join(root, "测试 report.html").replaceAll("\\", "/");
    const contents = Buffer.alloc(987654, "abcdefg");
    writeFileSync(report, contents);
    const db = new DatabaseSync(join(home, "board.db"));
    try {
      const insert = db.prepare("INSERT OR REPLACE INTO messages (task_id, sequence, data) VALUES (?, ?, ?)");
      for (let i = 0; i < 80; i++) {
        insert.run(taskId, i, JSON.stringify({ id: String(i), role: "assistant", at: new Date().toISOString(),
          text: "a".repeat(i < 40 ? 22250 : 8650) + (i === 0 ? "\n\n[报告](<" + report + ">)" : "") }));
      }
    } finally { db.close(); }
    daemon = await startDaemon({ home, port: 0, relay: process.env.AGENTBOARD2_TEST_RELAY! });
    const connection = daemon.connection.pairing!.connection;
    let sockets = 0;
    const changes: string[] = [];
    client = new BoardClient(connection, {
      board: (snapshot) => {
        const value = snapshot.tasks.find((task) => task.id === card.id)?.description ?? "deleted";
        if (value !== changes.at(-1)) changes.push(value);
      },
    }, (url) => { sockets++; return makeSocket(url); });
    expect((await client.connect()).rpc?.relayMux).toBe(1);
    const start = Date.now();
    const order: string[] = [];
    const pages = [40, 80].map(async (before) => {
      // Keep the bulk load comparable while exercising the bounded page cursor.
      let size = 0;
      const stop = before - 40;
      for (let end = before; end > stop;) {
        const page = await client.call("chat.page", { taskId, before: end });
        const bytes = Buffer.byteLength(JSON.stringify(page));
        expect(bytes).toBeLessThanOrEqual(100 * 1024);
        expect(page.start).toBeLessThan(end);
        expect(page.start + page.messages.length).toBe(end);
        size += bytes;
        end = page.start;
      }
      console.log("page", before, Date.now() - start);
      order.push("page");
      return size;
    });
    const workers = async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const sent = Date.now();
      await client.call("chat.workers", { taskId });
      console.log("workers", Date.now() - sent);
      order.push("workers");
      return Date.now() - sent;
    };
    const editAndDelete = async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const sent = Date.now();
      await client.call("task.update", { taskId: card.id, description: "after" });
      const edited = Date.now();
      await client.call("task.delete", { taskId: card.id });
      await expect.poll(() => changes.at(-1)).toBe("deleted");
      console.log({ editMs: edited - sent, deleteAndRefreshMs: Date.now() - edited });
      expect(changes.slice(-2)).toEqual(["after", "deleted"]);
      expect(order).not.toContain("page");
    };
    const [sizes, latency] = await Promise.all([Promise.all(pages), workers(), editAndDelete()]);
    console.log({ sizes, latency, elapsed: Date.now() - start });
    expect(order[0]).toBe("workers");
    expect(Math.min(...sizes)).toBeGreaterThan(100000);
    const download = () => client.call("chat.workspace.download", { taskId, path: "sample.txt", offset: 0 });
    for (const file of await Promise.all([download(), download()])) {
      expect(Buffer.from(file.data, "base64").toString()).toBe("sample");
    }
    const blocks: Buffer[] = [];
    let revision: string | undefined;
    for (let offset = 0; offset < contents.length;) {
      const chunk = await client.call("chat.workspace.download", { taskId, path: report, offset, revision });
      expect(chunk.offset).toBe(offset);
      expect(chunk.bytes).toBeGreaterThan(0);
      blocks.push(Buffer.from(chunk.data, "base64"));
      offset += chunk.bytes;
      revision = chunk.revision;
    }
    expect(blocks.length).toBeGreaterThan(1);
    expect(Buffer.concat(blocks).equals(contents)).toBe(true);
    await expect(client.call("chat.workspace.download", { taskId, path: join(home, "board.db"), offset: 0 }))
      .rejects.toThrow("Agent");
    await expect(client.call("chat.workspace.nativePath", { taskId, path: report })).rejects.toThrow("本机");
    expect(sockets).toBe(2);
    media = new BoardClient(connection, {}, makeSocket, undefined, "media");
    await media.connect();
    await expect(media.call("board.get", {})).rejects.toThrow("媒体连接");
  } finally {
    client.close();
    media?.close();
    await daemon.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}, 120_000);
