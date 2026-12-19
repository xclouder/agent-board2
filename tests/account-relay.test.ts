import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import pino from "pino";
import { WebSocketServer } from "ws";
import { expect, test } from "vitest";
import { startRelayTransport } from "../packages/daemon/src/relay-transport.js";

test("reports a non-Relay port and clears its error after a successful handshake", async () => {
  const server = createServer();
  const ws = new WebSocketServer({ noServer: true });
  let ready = false;
  server.on("upgrade", (req, socket, head) => {
    if (!ready) return socket.destroy();
    ws.handleUpgrade(req, socket, head, (peer) => peer.send(JSON.stringify({ type: "sync", connectionIds: [] })));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error();
  const relay = startRelayTransport({
    relayEndpoint: "ws://127.0.0.1:" + addr.port,
    serverId: randomUUID(),
    attachSocket: async () => {},
    logger: pino({ level: "silent" }),
  });
  try {
    await expect.poll(() => relay.issue?.(), { timeout: 5000 }).toContain("握手失败");
    expect(relay.connected()).toBe(false);
    ready = true;
    await expect.poll(relay.connected, { timeout: 10000 }).toBe(true);
    expect(relay.issue?.()).toBeUndefined();
  } finally {
    await relay.stop();
    for (const peer of ws.clients) peer.terminate();
    ws.close();
    server.close();
  }
}, 20000);
