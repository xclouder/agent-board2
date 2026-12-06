import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { BoardClient } from "@agentboard2/client";
import { startDaemon } from "@agentboard2/daemon";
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
