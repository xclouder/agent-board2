import { enroll } from "./fixtures/account-host.mjs";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { BoardClient } from "@agentboard2/client";
import { startDaemon } from "@agentboard2/daemon";
import { exportPublicKey, generateKeyPair } from "@agentboard2/relay-wire/e2ee";
import { WebSocket } from "ws";

test("connects multiple account clients through the relay and authenticates the endpoint", async () => {
  const relay = process.env.AGENTBOARD2_TEST_RELAY!;
  const home = mkdtempSync(join(tmpdir(), "agentboard2-relay-test-"));
  const project = join(home, "project");
  mkdirSync(project);
  const daemon = await startDaemon({ home, port: 0, name: "Relay test machine" });
  const account = await enroll(daemon, relay);
  const makeSocket = (url: string) => new WebSocket(url) as unknown as globalThis.WebSocket;
  const first = new BoardClient(await account.connection(), {}, makeSocket);
  const second = new BoardClient(await account.connection(), {}, makeSocket);
  const wrongKey = new BoardClient({
    ...await account.connection(), publicKey: exportPublicKey(generateKeyPair().publicKey),
  }, {}, makeSocket);
  const received: string[] = [];
  const observer = new BoardClient(await account.connection(), {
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
    first.close();
    expect((await observer.call("board.get", {})).projects[0].id).toBe(id);
    const db = new DatabaseSync(join(home, "board.db"), { readOnly: true });
    try { expect(db.prepare("SELECT data FROM board").get()?.data).toContain("Remote card"); }
    finally { db.close(); }
  } finally {
    for (const client of [first, second, wrongKey, observer]) client.close();
    await daemon.close();
    account.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}, 30_000);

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
  let account: Awaited<ReturnType<typeof enroll>> | undefined;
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
    daemon = await startDaemon({ home, port: 0 });
    account = await enroll(daemon,process.env.AGENTBOARD2_TEST_RELAY!);
    const connection = await account.connection();
    let sockets = 0;
    const changes: string[] = [];
    client = new BoardClient(connection, {
      mediaTicket: account.mediaTicket,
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
      const sent = Date.now();
      await client.call("chat.workers", { taskId });
      console.log("workers", Date.now() - sent);
      order.push("workers");
      return Date.now() - sent;
    };
    const editAndDelete = async () => {
      const sent = Date.now();
      await client.call("task.update", { taskId: card.id, description: "after" });
      const edited = Date.now();
      await client.call("task.delete", { taskId: card.id });
      await expect.poll(() => changes.at(-1),{interval:1}).toBe("deleted");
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
    media = new BoardClient(await account.connection(), {}, makeSocket, undefined, "media");
    await media.connect();
    await expect(media.call("board.get", {})).rejects.toThrow("媒体连接");
  } finally {
    client.close();
    media?.close();
    await daemon.close();
    account?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}, 120_000);
