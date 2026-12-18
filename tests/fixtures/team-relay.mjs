import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { WebSocketServer } from "ws";

// Single-host loopback relay. The real daemon and client negotiate encryption and RPC multiplexing.
export async function teamRelay() {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const clients = new Map();
  let control;
  server.on("connection", (socket, request) => {
    const params = new URL(request.url, "http://localhost").searchParams;
    const id = params.get("connectionId");
    socket.on("error", () => socket.terminate());
    if (params.get("role") === "client") {
      const connectionId = randomUUID();
      const peer = { socket, queue: [] };
      clients.set(connectionId, peer);
      socket.on("message", (data, binary) =>
        peer.host ? peer.host.send(data, { binary }) : peer.queue.push([data, binary]),
      );
      socket.on("close", () => {
        clients.delete(connectionId);
        peer.host?.close();
      });
      control?.send(JSON.stringify({ type: "connected", connectionId }));
    } else if (id) {
      const peer = clients.get(id);
      if (!peer) return socket.close();
      peer.host = socket;
      socket.on("message", (data, binary) => peer.socket.send(data, { binary }));
      socket.on("close", () => peer.socket.close());
      for (const [data, binary] of peer.queue) socket.send(data, { binary });
      peer.queue = [];
    } else {
      control = socket;
      socket.send(JSON.stringify({ type: "sync", connectionIds: [...clients.keys()] }));
      socket.on("message", (data) => {
        if (JSON.parse(String(data)).type === "ping") socket.send(JSON.stringify({ type: "pong" }));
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
