import { randomUUID } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import { previewChunkBytes, previewLoopbackHost, type PreviewReply, type PreviewRequest } from "@agentboard2/protocol";

type OpenTarget = Extract<PreviewRequest, { action: "open" | "check" }>;
type Forward = {
  owner: string; socket?: Socket; closed?: ReturnType<typeof setTimeout>;
  reading: boolean; writing: boolean; writeEnded: boolean;
};

const connectionGone = () => new Error("预览连接已关闭");

function waitForRead(socket: Socket) {
  return new Promise<void>((done) => {
    function wake() {
      clearTimeout(timer);
      for (const event of ["readable", "end", "close", "error"]) socket.off(event, wake);
      done();
    }
    const timer = setTimeout(wake, 8000);
    for (const event of ["readable", "end", "close", "error"]) socket.once(event, wake);
    if (socket.readableLength || socket.readableEnded || socket.destroyed) wake();
  });
}

export class PortPreviewHost {
  private readonly forwards = new Map<string, Forward>();

  constructor(
    private readonly checkWorkspace: (taskId: string) => void,
    private readonly reservedPorts: () => ReadonlySet<number>,
  ) {}

  private target(input: OpenTarget) {
    this.checkWorkspace(input.taskId);
    const host = previewLoopbackHost(input.host);
    if (!host || this.reservedPorts().has(input.port)) throw new Error("无法转发此主机端口");
    return host;
  }

  private async open(owner: string, input: Extract<PreviewRequest, { action: "open" }>): Promise<PreviewReply> {
    const host = this.target(input);
    if (this.forwards.size >= 96 || [...this.forwards.values()].filter((record) => record.owner === owner).length >= 16) {
      throw new Error("主机预览连接已满");
    }
    const socketId = randomUUID();
    const forward: Forward = { owner, reading: false, writing: false, writeEnded: false };
    this.forwards.set(socketId, forward);
    try {
      const candidates = host === "localhost" ? ["127.0.0.1", "::1"] : [host];
      for (const candidate of candidates) {
        if (this.forwards.get(socketId) !== forward) throw connectionGone();
        const socket = createConnection({ host: candidate, port: input.port, allowHalfOpen: true });
        forward.socket = socket;
        socket.setNoDelay(true);
        socket.on("error", () => {});
        const connected = await new Promise<boolean>((done) => {
          const timer = setTimeout(() => { socket.destroy(); done(false); }, 5000);
          socket.once("connect", () => { clearTimeout(timer); done(true); });
          socket.once("close", () => { clearTimeout(timer); done(false); });
        });
        if (!connected) { socket.destroy(); continue; }
        if (this.forwards.get(socketId) !== forward || socket.destroyed) throw connectionGone();
        socket.setTimeout(5 * 60_000, () => this.drop(socketId));
        socket.once("close", () => {
          if (this.forwards.get(socketId) !== forward) return;
          forward.closed = setTimeout(() => this.drop(socketId), 20_000);
          forward.closed.unref();
        });
        return { socketId };
      }
      throw new Error("无法连接到远程主机的预览端口");
    } catch (error) { this.drop(socketId); throw error; }
  }

  async request(owner: string, input: PreviewRequest): Promise<PreviewReply> {
    if (input.action === "check") { this.target(input); return {}; }
    if (input.action === "open") return this.open(owner, input);
    const { socketId } = input;
    const forward = this.forwards.get(socketId);
    const socket = forward?.socket;
    if (!forward || forward.owner !== owner || !socket || socket.connecting) {
      if (input.action === "close") return {};
      throw connectionGone();
    }
    if (input.action === "close") { this.drop(socketId); return {}; }
    if (input.action === "read") {
      if (forward.reading) throw new Error("预览连接正在读取");
      forward.reading = true;
      try {
        if (!socket.readableLength && !socket.readableEnded && !socket.destroyed) await waitForRead(socket);
        if (this.forwards.get(socketId) !== forward) throw connectionGone();
        const data = socket.readableLength ? socket.read(Math.min(socket.readableLength, previewChunkBytes)) as Buffer | null : null;
        if (!data && socket.errored) throw connectionGone();
        return { ...(data && { data: data.toString("base64") }), end: !socket.readableLength && (socket.readableEnded || socket.destroyed) };
      } finally { forward.reading = false; }
    }
    if (forward.writing || forward.writeEnded || socket.destroyed) throw connectionGone();
    const data = Buffer.from(input.data, "base64");
    if (data.length > previewChunkBytes || data.toString("base64") !== input.data || (!data.length && !input.end)) {
      throw new Error("预览连接数据无效");
    }
    forward.writing = true;
    forward.writeEnded = input.end === true;
    try {
      await new Promise<void>((done, fail) => {
        const closed = () => fail(connectionGone());
        const written = (error?: Error | null) => {
          socket.off("close", closed);
          if (error) fail(error); else done();
        };
        socket.once("close", closed);
        if (input.end) socket.end(data, written);
        else socket.write(data, written);
      });
      return {};
    } finally { forward.writing = false; }
  }

  private drop(id: string) {
    const forward = this.forwards.get(id);
    if (!forward) return;
    this.forwards.delete(id);
    clearTimeout(forward.closed);
    forward.socket?.destroy();
  }

  disconnect(owner: string) {
    for (const [id, current] of this.forwards) if (current.owner === owner) this.drop(id);
  }

  close() { for (const id of this.forwards.keys()) this.drop(id); }
}
