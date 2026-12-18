import { createHash, randomInt } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { BoardClient } from "./index.js";
import { connectionSchema, parsePreviewUrl, previewChunkBytes, type Connection } from "@agentboard2/protocol";

type RelayConnection = Extract<Connection, { kind: "relay"|"relayGroup" }>;
type Destination = { host: string; port: number; taskId: string };
type Channel = { client: BoardClient; ready: Promise<BoardClient> };
type Entry = {
  key: string; address: string; connection: RelayConnection; target: Destination; server?: Server; sockets: Set<Socket>;
  listener: Promise<number>; closed: boolean; idle?: ReturnType<typeof setTimeout>; channel?: Channel;
};

const previewIdleMs = 30 * 60_000;
const usedAddresses = new Set<string>();

function privatePreviewAddress() {
  // A separate loopback host keeps cookies from the system browser's localhost services out of the preview.
  let host: string;
  do { host = `127.${randomInt(2, 255)}.${randomInt(2, 255)}.${randomInt(2, 255)}`; } while (usedAddresses.has(host));
  usedAddresses.add(host);
  return host;
}

function listen(server: Server, host: string): Promise<number> {
  return new Promise((accept, reject) => {
    const failure = (error: Error) => {
      server.off("listening", ready);
      server.off("close", gone);
      reject(error);
    };
    const gone = () => failure(new Error("本机预览端口已关闭"));
    const ready = () => {
      server.off("error", failure);
      server.off("close", gone);
      const address = server.address();
      if (address && typeof address === "object") accept(address.port);
      else reject(new Error("无法绑定本机预览端口"));
    };
    server.once("error", failure);
    server.once("listening", ready);
    server.once("close", gone);
    server.listen({ port: 0, host, exclusive: true });
  });
}

export class DesktopPortPreviews {
  private readonly entries = new Map<string, Entry>();

  private channel(entry: Entry) {
    if (entry.closed) return Promise.reject(new Error("预览端口已关闭"));
    if (entry.channel) return entry.channel.ready;
    const client = new BoardClient(entry.connection, { disconnected: () => {
      if (entry.channel?.client === client) {
        entry.channel = undefined;
        for (const socket of entry.sockets) socket.destroy();
      }
    } }, undefined, undefined, "preview");
    const ready = client.connect().then((snapshot) => {
      if (entry.closed || snapshot.host.id !== entry.connection.serverId || !snapshot.capabilities?.remotePortPreview) {
        throw new Error("该主机不支持系统浏览器预览转发");
      }
      return client;
    }).catch((error) => {
      if (entry.channel?.client === client) entry.channel = undefined;
      client.close();
      throw error;
    });
    entry.channel = { client, ready };
    return ready;
  }

  private async bridge(entry: Entry, local: Socket) {
    if (entry.closed || entry.sockets.size >= 12) { local.destroy(); return; }
    clearTimeout(entry.idle);
    local.setNoDelay(true);
    local.setTimeout(5 * 60_000, () => local.destroy());
    local.on("error", () => {});
    entry.sockets.add(local);
    local.once("close", () => {
      entry.sockets.delete(local);
      this.scheduleIdle(entry);
    });
    let client: BoardClient | undefined;
    let socketId: string | undefined;
    const closeRemote = () => {
      if (!client || !socketId) return;
      const id = socketId;
      socketId = undefined;
      void client.call("chat.preview", { action: "close", socketId: id }).catch(() => {});
    };
    try {
      client = await this.channel(entry);
      if (local.destroyed) return;
      const opened = await client.call("chat.preview", { action: "open", ...entry.target });
      socketId = opened.socketId;
      if (!socketId || local.destroyed) return;
      const target = socketId;
      const peer = client;
      local.once("close", closeRemote);
      const upstream = async () => {
        for await (const data of local.iterator({ destroyOnReturn: false })) {
          for (let offset = 0; offset < data.length; offset += previewChunkBytes) {
            await peer.call("chat.preview", { action: "write", socketId: target,
              data: data.subarray(offset, offset + previewChunkBytes).toString("base64") });
          }
        }
        if (!local.destroyed) await peer.call("chat.preview", { action: "write", socketId: target, data: "", end: true });
      };
      const downstream = async () => {
        while (!local.destroyed) {
          const next = await peer.call("chat.preview", { action: "read", socketId: target });
          if (next.data && !local.destroyed) {
            if (next.data.length > Math.ceil(previewChunkBytes / 3) * 4) throw new Error("远程预览数据无效");
            await new Promise<void>((done, fail) => {
              local.write(Buffer.from(next.data!, "base64"), (error) => { if (error) fail(error); else done(); });
            });
          }
          if (next.end) { local.end(); return; }
        }
      };
      await Promise.all([upstream(), downstream()]);
    } catch {
      // A TCP client can retry the next request through a fresh authenticated channel.
    } finally {
      local.destroy();
      closeRemote();
    }
  }

  private async start(entry: Entry) {
    const client = await this.channel(entry);
    await client.call("chat.preview", { action: "check", ...entry.target });
    if (entry.closed) throw new Error("预览端口已关闭");
    const server = entry.server = createServer({ pauseOnConnect: true, allowHalfOpen: true, highWaterMark: previewChunkBytes },
      (local) => void this.bridge(entry, local));
    server.on("error", () => {});
    const port = await listen(server, entry.address);
    if (entry.closed) throw new Error("预览端口已关闭");
    return port;
  }

  async prepare({ connection: raw, taskId, url: rawUrl }: { connection: unknown; taskId: string; url: string }) {
    const connection = connectionSchema.parse(raw);
    const address = typeof rawUrl === "string" && parsePreviewUrl(rawUrl);
    if ((connection.kind !== "relay" && !(connection.kind==="relayGroup" && connection.groupId==="account-v1")) || !address || typeof taskId !== "string" || !taskId || taskId.length > 256) {
      throw new Error("预览转发需要已授权的主机网址");
    }
    const { url, host, port } = address;
    const signature = createHash("sha256").update(JSON.stringify(connection)).digest("hex");
    const key = JSON.stringify([signature, host, port]);
    let entry = this.entries.get(key);
    const created = !entry;
    if (!entry) {
      if (this.entries.size >= 24) throw new Error("本机预览端口已满，请先断开不再使用的主机");
      const listener = Promise.withResolvers<number>();
      const next: Entry = { key, address: privatePreviewAddress(), connection, target: { host, port, taskId },
        sockets: new Set<Socket>(), listener: listener.promise, closed: false };
      this.entries.set(key, next);
      void this.start(next).then(listener.resolve, (error) => {
        this.drop(next);
        listener.reject(error);
      });
      entry = next;
    }
    const localPort = await entry.listener;
    if (entry.closed) throw new Error("预览端口已关闭");
    if (!created) {
      const client = await this.channel(entry);
      await client.call("chat.preview", { action: "check", taskId, host, port });
      entry.target.taskId = taskId;
    }
    if (entry.closed) throw new Error("预览端口已关闭");
    this.scheduleIdle(entry);
    url.hostname = entry.address;
    url.port = String(localPort);
    return { url: url.href, remotePort: port, localPort, created };
  }

  revoke(serverId: string) {
    for (const entry of this.entries.values()) if (entry.connection.serverId === serverId) this.drop(entry);
  }

  close() { for (const entry of this.entries.values()) this.drop(entry); }

  private scheduleIdle(entry: Entry) {
    clearTimeout(entry.idle);
    if (entry.closed || entry.sockets.size) return;
    entry.idle = setTimeout(() => this.drop(entry), previewIdleMs);
    entry.idle.unref();
  }

  private drop(entry: Entry) {
    if (entry.closed) return;
    entry.closed = true;
    clearTimeout(entry.idle);
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    for (const socket of entry.sockets) socket.destroy();
    entry.server?.close();
    entry.channel?.client.close();
  }
}
