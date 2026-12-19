import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { WebSocketServer } from "ws";

// Loopback-only development relay. The real daemon and client negotiate encryption and RPC multiplexing.
export async function teamRelay(port = 0) {
  const server = new WebSocketServer({ host: "127.0.0.1", port, path: "/ws", maxPayload: 16 * 1024 * 1024 });
  await once(server, "listening");
  const clients = new Map();
  const controls = new Map();
  server.on("connection", (socket, request) => {
    const params = new URL(request.url, "http://localhost").searchParams;
    const serverId = params.get("serverId");
    if (!serverId || (request.headers.origin && params.get("role") !== "client")) return socket.close(1008);
    const id = params.get("connectionId");
    socket.on("error", () => socket.terminate());
    if (params.get("role") === "client") {
      const connectionId = randomUUID();
      const peer = { socket, queue: [], serverId, bytes: 0 };
      clients.set(connectionId, peer);
      socket.on("message", (data, binary) => {
        if (peer.host) return peer.host.send(data, { binary });
        peer.bytes += data.length;
        if (peer.bytes > 1024 * 1024 || peer.queue.length >= 128) return socket.terminate();
        peer.queue.push([data, binary]);
      });
      socket.on("close", () => {
        clients.delete(connectionId);
        peer.host?.close();
      });
      controls.get(serverId)?.send(JSON.stringify({ type: "connected", connectionId }));
    } else if (id) {
      const peer = clients.get(id);
      if (!peer || peer.serverId !== serverId || peer.host) return socket.close();
      peer.host = socket;
      socket.on("message", (data, binary) => peer.socket.send(data, { binary }));
      socket.on("close", () => peer.socket.close());
      for (const [data, binary] of peer.queue) socket.send(data, { binary });
      peer.queue = [];
    } else {
      controls.get(serverId)?.terminate();
      controls.set(serverId, socket);
      socket.on("close", () => {
        if (controls.get(serverId) === socket) controls.delete(serverId);
      });
      const connectionIds = [...clients].filter(([, p]) => p.serverId === serverId && !p.host).map(([id]) => id);
      socket.send(JSON.stringify({ type: "sync", connectionIds }));
      socket.on("message", (data) => {
        try {
          if (JSON.parse(String(data)).type === "ping") socket.send(JSON.stringify({ type: "pong" }));
        } catch {
          socket.close(1008);
        }
      });
    }
  });
  return {
    url: "ws://127.0.0.1:" + server.address().port,
    close() {
      for (const client of server.clients) client.terminate();
      server.close();
    },
  };
}
