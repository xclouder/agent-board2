import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { WebSocketServer } from "ws";

const home = process.argv[2];
let busy = true;
process.on("message", (state) => { busy = state !== "idle"; });
const server = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/ws" });
server.once("listening", () => {
  writeFileSync(join(home, "connection.json"), JSON.stringify({
    pid: process.pid, managedByDesktop: true,
    direct: { kind: "direct", url: `ws://127.0.0.1:${server.address().port}/ws`, token: "legacy-fixture" },
  }));
  process.send("ready");
});
server.on("connection", (socket) => {
  socket.on("message", (data) => {
    const { id, method, params } = JSON.parse(data.toString());
    if (method === "auth" && params.token === "legacy-fixture") {
      socket.send(JSON.stringify({ id, result: {
        host: { id: "legacy", name: "Legacy fixture" }, projects: [], tasks: [], providers: [],
      } }));
    } else if (method === "daemon.shutdown") {
      if (busy) {
        socket.send(JSON.stringify({ id, error: "仍有任务执行中" }));
        return;
      }
      socket.send(JSON.stringify({ id, result: true }), () => {
        for (const peer of server.clients) peer.terminate();
        server.close(() => process.disconnect());
      });
    }
  });
});
