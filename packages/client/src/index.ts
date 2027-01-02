import {
  isMediaRequest, legacyRpcVersions, negotiateRpc, protocolUpgradeMessage, relayUrl, rpcV2Methods, rpcVersionRange, rpcVersions,
  type RpcVersionRange, type UpgradeSide,
  type BoardCollectionDelta, type BoardDelta,
  type Connection,
  type DiagnosticEvent,
  type Conversation, type ConversationPage,
  type Method,
  type Params,
  type Results,
  type ServerFrame,
  type Snapshot,
} from "@agentboard2/protocol";
import {
  RpcMux, openClientSecureChannel,
  type Transport,
} from "@agentboard2/relay-wire/e2ee";

export type { Connection, Conversation, Snapshot } from "@agentboard2/protocol";

export interface ClientEvents {
  mediaTicket?(hostId: string): Promise<string>;
  diagnostic?(event: DiagnosticEvent): void;
  board?(snapshot: Snapshot): void;
  conversation?(conversation: Conversation): void;
  chatPage?(page: ConversationPage): void;
  disconnected?(): void;
}

interface PendingRequest {
  finish(outcome: DiagnosticEvent["outcome"], daemonMs?: number, result?: unknown): void;
  resolve(value: unknown): void;
  reject(error: Error): void;
  refresh(): void;
  timer: ReturnType<typeof setTimeout>;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

export class ProtocolUpgradeError extends Error {
  constructor(readonly side: UpgradeSide) {
    super(protocolUpgradeMessage(side));
    this.name = "ProtocolUpgradeError";
  }
}

export class DaemonResponseError extends Error {}

function mergeBoardCollection<T extends { id: string }>(current: T[], delta?: BoardCollectionDelta<T>): T[] {
  if (!delta) return current;
  const rows = new Map(current.map((row) => [row.id, row]));
  for (const row of delta.upserts ?? []) rows.set(row.id, row);
  if (!delta.order) return [...rows.values()];
  return delta.order.flatMap((id) => {
    const row = rows.get(id);
    return row ? [row] : [];
  });
}

function mergeBoard(snapshot: Snapshot, delta: BoardDelta): Snapshot {
  const { metadata } = delta;
  return {
    ...(metadata ?? snapshot),
    rpc: snapshot.rpc,
    capabilities: metadata && snapshot.capabilities?.personalWorkspaces
      ? { ...metadata.capabilities, personalWorkspaces: true }
      : (metadata ?? snapshot).capabilities,
    projects: mergeBoardCollection(snapshot.projects, delta.projects),
    tasks: mergeBoardCollection(snapshot.tasks, delta.tasks),
    chats: delta.chats ? mergeBoardCollection(snapshot.chats ?? [], delta.chats) : snapshot.chats,
    providers: mergeBoardCollection(snapshot.providers, delta.providers),
  };
}

export class BoardClient {
  private socket?: WebSocket;
  private mux?: RpcMux;
  private activateMux?: () => void;
  private media?: { client: BoardClient; ready: Promise<Snapshot> };
  private sequence = 0;
  private protocol?: number;
  private board?: Snapshot;
  private pending = new Map<number, PendingRequest>();
  private send?: (data: string) => void | Promise<void>;

  constructor(
    private readonly connection: Connection,
    private readonly events: ClientEvents = {},
    private readonly createSocket: (url: string) => WebSocket = (url) => new WebSocket(url),
    private readonly versions: RpcVersionRange = rpcVersions,
    private readonly scope?: "preview" | "media",
  ) {}

  private diagnostic(event: Omit<DiagnosticEvent, "at">) {
    try {
      this.events.diagnostic?.({ at: Date.now(), route: this.connection.kind, channel: this.scope ?? "main", ...event });
    } catch { /* Diagnostics must never interrupt RPC delivery. */ }
  }

  async connect(): Promise<Snapshot> {
    if (this.socket) throw new Error("Client already connected");
    const config = this.connection;
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    this.diagnostic({ kind: "connect" });
    const url = config.kind === "direct" ? config.url : relayUrl(config.url, config.serverId, "client");
    const socket = this.createSocket(url);
    this.socket = socket;
    socket.binaryType = "arraybuffer";
    const opening = deferred<Snapshot>();
    const timer = setTimeout(() => {
      this.diagnostic({ kind: "connectTimeout", ms: elapsed() });
      opening.reject(new Error("Daemon connection timed out"));
      this.close();
    }, 15_000);
    const transport: Transport = {
      send: (data) => socket.send(data),
      close: (code, reason) => socket.close(code, reason),
      onmessage: null,
      onclose: null,
      onerror: null,
    };
    socket.onclose = (event) => {
      this.diagnostic({ kind: "disconnect", code: event.code, pending: this.pending.size, ms: elapsed() });
      const error = new Error(event.reason || "Daemon connection closed");
      transport.onclose?.(event.code, event.reason);
      opening.reject(error);
      this.closeChannels();
      this.send = undefined;
      this.protocol = undefined;
      this.board = undefined;
      for (const request of this.pending.values()) {
        request.finish("disconnected");
        clearTimeout(request.timer);
        request.reject(error);
      }
      this.pending.clear();
      this.events.disconnected?.();
    };
    socket.onerror = () => {
      this.diagnostic({ kind: "socketError" });
      const error = new Error("Cannot connect to daemon");
      transport.onerror?.(error);
      opening.reject(error);
      this.close();
    };
    socket.onmessage = (event: MessageEvent<unknown>) => {
      if (config.kind === "direct" && typeof event.data === "string") {
        this.handle(event.data);
      } else if (typeof event.data === "string" || event.data instanceof ArrayBuffer) {
        transport.onmessage?.({ data: event.data, isBinary: typeof event.data !== "string" });
      }
    };
    socket.onopen = () => void (async () => {
      this.diagnostic({ kind: "open", ms: elapsed() });
      try {
        if (config.kind !== "direct") {
          const handshake = performance.now();
          const channel = await openClientSecureChannel(transport, {
            daemonPublicKeyB64: config.publicKey,
            minimumMode: "protected",
            events: { onmessage: (data) => {
              if (typeof data === "string" && !this.mux) this.handle(data);
              else if (typeof data !== "string" && this.mux) this.mux.receive(data);
              else this.close();
            } },
          });
          this.diagnostic({ kind: "secure", ms: Math.round(performance.now() - handshake) });
          if (this.scope !== "preview") this.activateMux = () => {
            this.mux = new RpcMux((packet) => channel.send(packet), (text) => this.handle(text),
              () => this.close(), (id) => this.pending.get(id)?.refresh());
          };
          this.send = (data) => channel.send(data);
        } else {
          this.send = transport.send;
        }
        const auth = config.kind === "relayGroup"
          ? { groupId: config.groupId, ticket: this.scope === "media" && this.events.mediaTicket
              ? await this.events.mediaTicket(config.serverId) : config.ticket } : { token: config.token };
        const snapshot = await this.request("auth", { ...auth, rpc: this.versions, boardDelta: true,
          ...(this.activateMux && { relayMux: 1 }),
          ...(this.scope && { scope: this.scope }) }) as Snapshot;
        const supported = snapshot.rpc ? rpcVersionRange.parse(snapshot.rpc.supported) : legacyRpcVersions;
        const version = negotiateRpc(this.versions, supported);
        if (typeof version !== "number") throw new ProtocolUpgradeError(version);
        if (snapshot.rpc && snapshot.rpc.version !== version) throw new Error("业务协议协商失败");
        this.protocol = version;
        this.diagnostic({ kind: "online", ms: elapsed() });
        opening.resolve(this.board ?? snapshot);
      } catch (error) {
        opening.reject(error);
        this.close();
      }
    })();
    return opening.promise.finally(() => clearTimeout(timer));
  }

  call<M extends Method>(method: M, params: Params<M>): Promise<Results[M]> {
    if (this.protocol === undefined) return Promise.reject(new Error("Daemon is disconnected"));
    if (this.protocol < 2 && rpcV2Methods.has(method)) return Promise.reject(new ProtocolUpgradeError("daemon"));
    // Account tickets are single-use. Without a ticket issuer, reuse the authenticated mux.
    const singleUse = this.connection.kind === "relayGroup" && this.connection.groupId === "account-v1";
    if (this.mux && !this.scope && (!singleUse || this.events.mediaTicket) && isMediaRequest(method)) return this.mediaCall(method, params);
    return this.request(method, params) as Promise<Results[M]>;
  }

  private async mediaCall<M extends Method>(method: M, params: Params<M>): Promise<Results[M]> {
    if (!this.media) {
      const client = new BoardClient(this.connection, {
        diagnostic: this.events.diagnostic,
        mediaTicket: this.events.mediaTicket,
        disconnected: () => { if (this.media?.client === client) this.media = undefined; },
      }, this.createSocket, this.versions, "media");
      this.media = { client, ready: client.connect() };
    }
    const link = this.media;
    try {
      const snapshot = await link.ready;
      if (snapshot.host.id !== this.board?.host.id || snapshot.rpc?.relayMux !== 1) {
        throw new Error("Unexpected media endpoint");
      }
    } catch (error) {
      if (this.media === link) this.media = undefined;
      link.client.close();
      throw error;
    }
    return link.client.call(method, params);
  }

  private closeChannels() {
    this.media?.client.close();
    this.media = undefined;
    this.mux?.close();
    this.activateMux = undefined;
  }

  close(): void {
    this.send = undefined;
    this.protocol = undefined;
    this.closeChannels();
    if (this.socket && this.socket.readyState < 2) this.socket.close();
  }

  private async request(method: string, params: unknown): Promise<unknown> {
    const send = this.send;
    if (!send) throw new Error("Daemon is disconnected");
    const id = this.sequence++;
    const started = performance.now();
    let trace: string | undefined;
    if (this.events.diagnostic && method !== "auth" && this.board?.capabilities?.diagnostics) {
      try {
        trace = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
      } catch { /* Continue with local timing only. */ }
    }
    const promise = deferred<unknown>();
    const expire = () => {
      if (!this.pending.delete(id)) return;
      pending.finish("timeout");
      promise.reject(new Error("Daemon request timed out"));
    };
    const timeout = method === "quick.ask" || method === "speech.record.finish" || method === "chat.workspace.push" ? 180_000 :
      this.connection.kind !== "direct" && (method === "chat.workspace.download" || method === "chat.image") ? 40_000 :
      method === "chat.browser" ? 30_000 :
      method === "chat.resume.history" || method === "plugin.refresh" || method === "plugin.start" ? 135_000 :
      method === "chat.adopt" || method === "chat.history" || method === "chat.resume.workspaces" || method === "chat.resume.nativeSearch" ? 90_000 :
      method.startsWith("chat.resume.handoff") ? 45_000 :
      method === "chat.workspace.commit" || method === "chat.workspace.stage" || method === "chat.workspace.switchBranch" ? 90_000 :
      method === "integration.create" || method === "provider.usage" || method === "provider.detect" || method === "provider.models" || method === "task.options" || method === "task.start" || method === "chat.switchProvider" || method === "chat.history" ||
        method.startsWith("chat.workspace.pr.") ? 60_000 : 20_000;
    const pending: PendingRequest = {
      finish: (outcome, daemonMs, result) => this.diagnostic({ kind: "rpc", method, trace, outcome, daemonMs,
        relayMs: method === "diagnostics.ping" ? (result as Results["diagnostics.ping"] | undefined)?.relayMs : undefined,
        ms: Math.round(performance.now() - started), pending: this.pending.size }),
      resolve: (value) => {
        if (method === "auth") {
          this.board = value as Snapshot;
          if (this.board.rpc?.relayMux === 1) this.activateMux?.();
        }
        promise.resolve(value);
      },
      reject: promise.reject,
      timer: setTimeout(expire, timeout),
      refresh() {
        clearTimeout(this.timer);
        this.timer = setTimeout(expire, timeout);
      },
    };
    this.pending.set(id, pending);
    const reject = (error: unknown) => {
      clearTimeout(pending.timer);
      if (!this.pending.delete(id)) return;
      pending.finish("sendError");
      promise.reject(error);
    };
    try {
      const text = JSON.stringify({ id, method, params, trace });
      if (this.mux) this.mux.send(text, id, method);
      else void Promise.resolve(send(text)).catch(reject);
    } catch (error) {
      reject(error);
    }
    return promise.promise;
  }

  private handle(text: string): void {
    let frame: ServerFrame;
    try { frame = JSON.parse(text) as ServerFrame; } catch { return; }
    if (!frame || typeof frame !== "object") return;
    if ("event" in frame) {
      if (frame.event === "board") this.events.board?.(frame.data);
      if (frame.event === "board.delta" && this.board) {
        this.board = mergeBoard(this.board, frame.data);
        this.events.board?.(this.board);
      }
      if (frame.event === "conversation") this.events.conversation?.(frame.data);
      if (frame.event === "chat.page") this.events.chatPage?.(frame.data);
      return;
    }
    const request = this.pending.get(frame.id);
    if (!request) return;
    this.pending.delete(frame.id);
    clearTimeout(request.timer);
    request.finish("error" in frame ? "error" : "ok", frame.daemonMs, "result" in frame ? frame.result : undefined);
    if ("error" in frame) request.reject(frame.upgrade ? new ProtocolUpgradeError(frame.upgrade) : new DaemonResponseError(frame.error));
    else request.resolve(frame.result);
  }
}
