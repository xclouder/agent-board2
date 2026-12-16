import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { expect, test, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { BoardClient } from "@agentboard2/client";
import { startDaemon } from "@agentboard2/daemon";
import { diagnosticReport, type DiagnosticEvent } from "@agentboard2/protocol";
import { diagnosticLifetime, forHost, hostIndex, jsFailure, parseLocalEvent, recentEvents } from "../packages/app/src/diagnosticLog.js";

test("only recent events for the selected machine and app-wide failures are exported", () => {
  const now = Date.now();
  const error = new TypeError("private text");
  error.stack = "TypeError: private text\n    at f (https://private.example/chat.js:1:289)\n    at /private/native.js:18:90";
  const failure = jsFailure("jsFatal", error);
  expect(failure.frames).toEqual(["1:289", "18:90"]);
  const rows = [
    { event: { kind: "launch", at: now - diagnosticLifetime } },
    { host: hostIndex("a"), event: { kind: "retry", at: now, token: "private" } },
    { host: hostIndex("b"), event: { kind: "disconnect", at: now } },
    { event: failure },
    { event: { kind: "rpc", method: "private", at: now } },
    { event: { kind: "rpc", frames: ["private"], at: now } },
  ].flatMap(parseLocalEvent);
  const recent = recentEvents(rows, now + 100);
  expect(forHost(recent, "a").map(event => event.kind)).toEqual(["retry", "jsFatal"]);
  expect(forHost(recent)).toEqual([failure]);
  expect(JSON.stringify(recent)).not.toContain("private");
  const many = Array.from({ length: 1510 }, (_, i) => ({ event: { ...failure, at: now - i } }));
  expect(recentEvents(many, now)).toHaveLength(1500);
  expect(recentEvents(many, now)[0].event.at).toBe(now - 1499);
  expect(diagnosticReport.safeParse({ version: "1.2.3", androidApi: 32, events: many.map(row => row.event) }).success).toBe(false);
});

test("legacy hosts receive unchanged requests while the phone still measures latency", async () => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  if (typeof address === "string" || !address) throw new Error("Missing fixture port");
  const received: string[][] = [];
  server.on("connection", socket => socket.on("message", data => {
    const request = JSON.parse(data.toString());
    received.push(Object.keys(request).sort());
    const result = { host: { id: "old", name: "old" }, tasks: [], projects: [], providers: [] };
    socket.send(JSON.stringify({ id: request.id, result }));
  }));
  const events: DiagnosticEvent[] = [];
  const client = new BoardClient({ kind: "direct", url: "ws://127.0.0.1:" + address.port, token: "fixture" },
    { diagnostic: event => events.push(event) }, url => new WebSocket(url) as unknown as globalThis.WebSocket);
  try {
    await client.connect();
    await client.call("board.get", {});
    expect(received).toEqual([["id", "method", "params"], ["id", "method", "params"]]);
    expect(events).toContainEqual(expect.objectContaining({ method: "board.get", ms: expect.any(Number), outcome: "ok" }));
  } finally {
    client.close();
    server.close();
  }
});

test("a lost reply can be correlated to a completed operation without sending private data", async () => {
  const home = mkdtempSync(join(tmpdir(), "ab-diagnostics-"));
  const daemon = await startDaemon({ home, port: 0, name: "private-host" });
  const events: DiagnosticEvent[] = [];
  let socket!: WebSocket;
  const client = new BoardClient(daemon.connection.direct, { diagnostic: event => events.push(event) },
    url => (socket = new WebSocket(url)) as unknown as globalThis.WebSocket);
  try {
    expect((await client.connect()).capabilities?.diagnostics).toBe(true);
    await client.call("diagnostics.ping", {});
    const receive = socket.onmessage;
    socket.onmessage = null;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const reply = once(socket, "message");
    const lost = expect(client.call("board.get", {})).rejects.toThrow("Daemon request timed out");
    await reply;
    vi.advanceTimersByTime(20_001);
    await lost;
    vi.useRealTimers();
    socket.onmessage = receive;
    await client.call("task.create", { title: "private-title", description: "private-text" });
    await expect(client.call("task.get", { taskId: "private-missing" })).rejects.toThrow();
    expect(events).toContainEqual(expect.objectContaining({ method: "task.create", outcome: "ok", daemonMs: expect.any(Number) }));
    expect(events).toContainEqual(expect.objectContaining({ method: "task.get", outcome: "error", daemonMs: expect.any(Number) }));
    expect(JSON.stringify(events)).not.toContain("private");
    const report = { version: "1.2.3", androidApi: 35, events: events.map(event => ({ ...event, text: "private-text" })), token: "private-token" };
    const { file } = await client.call("diagnostics.upload", report);
    const text = readFileSync(join(home, "diagnostics", file), "utf8");
    expect(text).not.toContain("private");
    expect(text).not.toContain(daemon.connection.direct.token);
    expect(JSON.parse(text).events).toContainEqual(expect.objectContaining({
      method: "board.get", outcome: "timeout", trace: expect.stringMatching(/^[0-9a-f]{32}$/),
      host: expect.objectContaining({ outcome: "ok", daemonMs: expect.any(Number) }),
    }));
    await expect(client.call("diagnostics.upload", report)).rejects.toThrow("稍后");
  } finally {
    vi.useRealTimers();
    client.close();
    await daemon.close();
    rmSync(home, { recursive: true, force: true });
  }
});
