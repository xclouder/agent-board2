import { randomUUID, timingSafeEqual } from "node:crypto";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import pino from "pino";
import {
  legacyRpcVersions, negotiateRpc, protocolUpgradeMessage, rpcV2Methods, rpcVersionRange, rpcVersions,
  connectionSchema, relayEndpointSchema, relaySettingsSchema, requests, requestEnvelope,
  type Connection, type RelayPairing, type RelayStatus, type ServerFrame,
} from "@agentboard2/protocol";
import {
  importPublicKey, importSecretKey, openDaemonSecureChannel, SecureChannelRejectedError,
  type Transport,
} from "@agentboard2/relay-wire/e2ee";
import { builtInProviders, type ProviderPlugin } from "@agentboard2/providers";
import { startRelayTransport, type RelaySocketLike } from "./relay-transport.js";
import { RelayGroupHosts } from "./relay-groups.js";
import { Board } from "./board.js";
import { defaultHome, loadIdentity, lockHome, readJson, Store, writeJson } from "./store.js";

export interface DaemonOptions {
  home?: string;
  port?: number;
  name?: string;
  relay?: string;
  publicRelay?: string;
}

export interface DaemonConnection {
  pid: number;
  managedByDesktop?: true;
  direct: Extract<Connection, { kind: "direct" }>;
  pairing?: RelayPairing;
}

interface Settings {
  plugins?: string[];
  name?: string;
  port?: number;
  relay?: string;
  publicRelay?: string;
}

const log = pino({ level: process.env.AGENTBOARD2_LOG_LEVEL ?? "warn" });

export { defaultHome };

export function readConnection(home = defaultHome()): DaemonConnection {
  return readJson(join(home, "connection.json"), () => { throw new Error("Daemon 尚未启动"); });
}

function sameToken(expected: string, input: unknown): boolean {
  if (typeof input !== "string" || input.length !== expected.length) return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(input);
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}

async function loadProviders(home: string, settings: Settings): Promise<Map<string, ProviderPlugin>> {
  const providers = new Map(builtInProviders.map((provider) => [provider.id, provider]));
  for (const file of settings.plugins ?? []) {
    const module = await import(pathToFileURL(resolve(home, file)).href) as { default?: ProviderPlugin };
    const plugin = module.default;
    if (!plugin || !/^[a-z][a-z0-9-]{0,79}$/u.test(plugin.id) || !plugin.name ||
        !plugin.command || !Array.isArray(plugin.args) || typeof plugin.open !== "function") {
      throw new Error(`无效的 Provider 插件 ${file}`);
    }
    if (providers.has(plugin.id)) throw new Error(`Provider ID 已存在: ${plugin.id}`);
    providers.set(plugin.id, plugin);
  }
  return providers;
}

function validateRelay(url: string, identity: { id: string; token: string; publicKey: string }): Extract<Connection, { kind: "relay" }> {
  return connectionSchema.parse({
    kind: "relay", url: relayEndpointSchema.parse(url), serverId: identity.id, publicKey: identity.publicKey, token: identity.token,
  }) as Extract<Connection, { kind: "relay" }>;
}

export async function startDaemon(options: DaemonOptions = {}): Promise<{
  connection: DaemonConnection;
  closed: Promise<void>;
  close(): Promise<void>;
}> {
  const home = resolve(options.home ?? defaultHome());
  const unlock = lockHome(home);
  let server: WebSocketServer | undefined;
  let relay: ReturnType<typeof startRelayTransport> | undefined;
  let groups: RelayGroupHosts | undefined;
  let store: Store | undefined;
  let closeDaemon: (() => Promise<void>) | undefined;
  const stopped = Promise.withResolvers<void>();
  void stopped.promise.catch(() => undefined);
  let shuttingDown = false;
  const managedByDesktop = process.env.AGENTBOARD2_MANAGED_DAEMON === "1";
  try {
    const settingsFile = join(home, "settings.json");
    const settings = readJson<Settings>(settingsFile, () => ({}));
    const port = options.port ?? settings.port ?? 8765;
    const identity = loadIdentity(home, options.name ?? settings.name);
    const relayEndpoint = options.relay ?? settings.relay;
    const remote = relayEndpoint ? validateRelay(relayEndpoint, identity) : undefined;
    const pairing = remote ? {
      name: identity.name.trim().slice(0, 180) || "AgentBoard2",
      connection: validateRelay(options.publicRelay ?? settings.publicRelay ?? remote.url, identity),
    } : undefined;
    if (remote && pairing) {
      groups = new RelayGroupHosts(join(home, "relay-groups.json"), remote.url, pairing.connection.url,
        identity, () => relay?.connected() ?? false);
    }
    const keys = { publicKey: importPublicKey(identity.publicKey), secretKey: importSecretKey(identity.secretKey) };
    const providers = await loadProviders(home, settings);
    const sockets = new Set<RelaySocketLike>();
    const peers = new Set<(frame: ServerFrame) => void>();
    store = new Store(home);
    const board = new Board(store, { id: identity.id, name: identity.name }, providers, (frame) => {
      for (const peer of peers) peer(frame);
    }, home);

    const methods = {
      "board.get": () => board.snapshot(),
      "project.add": (input: unknown) => board.addProject(requests["project.add"].parse(input)),
      "provider.set": (input: unknown) => board.setProvider(requests["provider.set"].parse(input)),
      "provider.detect": (input: unknown) => board.detect(requests["provider.detect"].parse(input).providerId),
      "provider.models": (input: unknown, _owner: string, signal: AbortSignal) =>
        board.listModels(requests["provider.models"].parse(input).providerId, signal),
      "provider.default": (input: unknown) => board.setDefault(requests["provider.default"].parse(input).providerId),
      "provider.defaults": (input: unknown) => board.setProviderDefaults(requests["provider.defaults"].parse(input)),
      "provider.environment": (input: unknown) => board.setProviderEnvironment(requests["provider.environment"].parse(input)),
      "provider.accounts": (input: unknown) => board.accountStatus(requests["provider.accounts"].parse(input)),
      "provider.account.add": (input: unknown) => board.accountAdd(requests["provider.account.add"].parse(input)),
      "provider.account.select": (input: unknown) => board.accountSelect(requests["provider.account.select"].parse(input)),
      "provider.account.remove": (input: unknown) => board.accountRemove(requests["provider.account.remove"].parse(input)),
      "provider.account.rename": (input: unknown) => board.accountRename(requests["provider.account.rename"].parse(input)),
      "provider.antigravity.auth": (_input: unknown, owner: string) => board.antigravity.status(owner),
      "provider.antigravity.configure": (input: unknown, owner: string) =>
        board.antigravity.configure(owner, requests["provider.antigravity.configure"].parse(input)),
      "provider.antigravity.login": (_input: unknown, owner: string, signal: AbortSignal) => board.startAntigravityLogin(owner, signal),
      "provider.antigravity.answer": (input: unknown, owner: string) => {
        const { flowId, answer } = requests["provider.antigravity.answer"].parse(input);
        return board.antigravity.answer(owner, flowId, answer);
      },
      "provider.antigravity.cancel": (input: unknown, owner: string) => {
        const { flowId } = requests["provider.antigravity.cancel"].parse(input);
        return board.antigravity.cancel(owner, flowId);
      },
      "project.files": (input: unknown) => board.files(requests["project.files"].parse(input)),
      "chat.terminal.history": (input: unknown) => board.readTerminalHistory(requests["chat.terminal.history"].parse(input)),
      "chat.file": (input: unknown) => board.previewFile(requests["chat.file"].parse(input)),
      "chat.approval": (input: unknown) => board.changeApproval(requests["chat.approval"].parse(input)),
      "chat.goal": (input: unknown) => board.chatGoal(requests["chat.goal"].parse(input)),
      "chat.handoff": (input: unknown) => board.handoff(requests["chat.handoff"].parse(input)),
      "chat.switchProvider": (input: unknown) => board.switchProvider(requests["chat.switchProvider"].parse(input)),
      "chat.find": (input: unknown) => board.findMessages(requests["chat.find"].parse(input)),
      "chat.send": (input: unknown) => board.submitChat(requests["chat.send"].parse(input)),
      "chat.queue.edit": (input: unknown) => board.editQueued(requests["chat.queue.edit"].parse(input)),
      "chat.queue.move": (input: unknown) => board.moveQueued(requests["chat.queue.move"].parse(input)),
      "chat.queue.remove": (input: unknown) => board.removeQueued(requests["chat.queue.remove"].parse(input)),
      "chat.queue.send": (input: unknown) => board.sendQueued(requests["chat.queue.send"].parse(input)),
      "chat.queue.resume": (input: unknown) => board.resumeQueue(requests["chat.queue.resume"].parse(input).taskId),
      "chat.question": (input: unknown) => board.answerQuestions(requests["chat.question"].parse(input)),
      "chat.session.info": (input: unknown) => board.sessionInfo(requests["chat.session.info"].parse(input).taskId),
      "chat.fork": (input: unknown) => board.forkChat(requests["chat.fork"].parse(input)),
      "chat.rewind": (input: unknown) => board.rewindChat(requests["chat.rewind"].parse(input)),
      "chat.continue": (input: unknown) => board.continueChat(requests["chat.continue"].parse(input)),
      "chat.create": (input: unknown) => board.createChat(requests["chat.create"].parse(input)),
      "chat.history": (input: unknown) => board.nativeHistory(requests["chat.history"].parse(input)),
      "chat.adopt": (input: unknown) => board.adoptHistory(requests["chat.adopt"].parse(input)),
      "chat.rename": (input: unknown) => board.renameChat(requests["chat.rename"].parse(input)),
      "chat.archive": (input: unknown) => board.archiveChat(requests["chat.archive"].parse(input)),
      "chat.controls": (input: unknown) => board.chatControls(requests["chat.controls"].parse(input).taskId),
      "chat.option": (input: unknown) => board.chatOption(requests["chat.option"].parse(input)),
      "chat.terminal.open": (input: unknown) => board.terminalOpen(requests["chat.terminal.open"].parse(input).taskId),
      "chat.terminal.input": (input: unknown) => board.terminalInput(requests["chat.terminal.input"].parse(input)),
      "chat.terminal.close": (input: unknown) => board.terminalClose(requests["chat.terminal.close"].parse(input).taskId),
      "chat.terminal.newChat": (input: unknown) => board.terminalNewChat(requests["chat.terminal.newChat"].parse(input).taskId),
      "task.create": (input: unknown) => board.create(requests["task.create"].parse(input)),
      "task.get": (input: unknown) => board.conversation(requests["task.get"].parse(input).taskId),
      "task.start": (input: unknown) => board.start(requests["task.start"].parse(input)),
      "task.message": (input: unknown) => board.send(requests["task.message"].parse(input)),
      "task.cancel": (input: unknown) => board.cancel(requests["task.cancel"].parse(input).taskId),
      "task.finish": (input: unknown) => board.finish(requests["task.finish"].parse(input).taskId),
      "task.permission": (input: unknown) => board.decide(requests["task.permission"].parse(input)),
    };

    async function attach(socket: RelaySocketLike, protectedRelay: boolean): Promise<void> {
      sockets.add(socket);
      const owner = randomUUID();
      const peer = new AbortController();
      let version: number | undefined;
      let authenticating = false;
      let sessionTimer: ReturnType<typeof setTimeout> | undefined;
      const authTimer = setTimeout(() => socket.close(1008, "Authentication timed out"), 20_000);
      const transport: Transport = {
        send: (data) => new Promise<void>((accept, reject) => {
          if (socket.readyState !== 1 || (socket.bufferedAmount ?? 0) > 16 * 1024 * 1024) {
            reject(new Error("Socket unavailable"));
            return;
          }
          socket.send(data, (error) => error ? reject(error) : accept());
        }),
        close: (code, reason) => socket.close(code, reason),
        onmessage: null,
        onclose: null,
        onerror: null,
      };
      const sender = Promise.withResolvers<(data: string) => void | Promise<void>>();
      void sender.promise.catch(() => undefined);
      let queue = Promise.resolve();
      let queuedBytes = 0;
      const send = (frame: ServerFrame): void => {
        if (socket.readyState !== 1) return;
        const value = JSON.stringify(frame);
        const bytes = Buffer.byteLength(value);
        if (queuedBytes + bytes > 64 * 1024 * 1024) {
          socket.terminate();
          return;
        }
        queuedBytes += bytes;
        queue = queue.then(async () => (await sender.promise)(value))
          .catch(() => socket.terminate())
          .finally(() => { queuedBytes -= bytes; });
      };
      const viewed = new Map<string, { total: number; epoch: number }>();
      const forward = (frame: ServerFrame) => {
        if (version === 2 && "event" in frame && frame.event === "conversation") {
          const { id } = frame.data.task;
          const previous = viewed.get(id);
          if (!previous) return;
          const page = board.conversationPage({ taskId: id });
          const overlap = page.epoch === previous.epoch && previous.total >= page.start && previous.total <= page.total;
          const start = overlap ? Math.max(page.start, Math.min(previous.total, frame.dirtyIndex ?? previous.total)) : page.start;
          viewed.set(id, { epoch: page.epoch, total: page.total });
          send({ event: "chat.page", data: { ...page, start, messages: page.messages.slice(start - page.start) } });
          return;
        }
        send(frame);
      };
      socket.on("close", (...args) => {
        sockets.delete(socket);
        peers.delete(forward);
        clearTimeout(authTimer);
        clearTimeout(sessionTimer);
        peer.abort(new Error("客户端连接已关闭"));
        board.antigravity.disconnect(owner);
        transport.onclose?.(Number(args[0]), String(args[1] ?? ""));
      });
      socket.on("error", (failure) => {
        transport.onerror?.(failure instanceof Error ? failure : new Error(String(failure)));
        socket.terminate();
      });
      const accept = async (data: string | ArrayBuffer) => {
        if (typeof data !== "string") return;
        let parsed: ReturnType<typeof requestEnvelope.safeParse>;
        try { parsed = requestEnvelope.safeParse(JSON.parse(data)); } catch { return; }
        if (!parsed.success) return;
        const { id, method, params } = parsed.data;
        if (version === undefined) {
          if (authenticating) return;
          authenticating = true;
          const auth = params && typeof params === "object" ? params as Record<string, unknown> : {};
          const { groupId, ticket } = auth;
          let checkSession: (() => Promise<unknown>) | undefined;
          if (method === "auth" && protectedRelay && groups &&
              typeof groupId === "string" && groupId.length <= 128 && typeof ticket === "string" && ticket.length <= 2048) {
            checkSession = await groups.authorize(groupId, ticket, peer.signal).catch(() => undefined);
          }
          if (peer.signal.aborted) return;
          if (method !== "auth" || (!sameToken(identity.token, auth.token) && !checkSession)) {
            send({ id, error: "认证失败" });
            void queue.then(() => socket.close(1008, "Authentication failed"));
            return;
          }
          const range = params && typeof params === "object" && "rpc" in params ? params.rpc : legacyRpcVersions;
          const offered = rpcVersionRange.safeParse(range);
          if (!offered.success) {
            send({ id, error: "业务协议版本范围无效" });
            void queue.then(() => socket.close(1008, "Invalid RPC version range"));
            return;
          }
          const selected = negotiateRpc(offered.data, rpcVersions);
          if (typeof selected !== "number") {
            send({ id, error: protocolUpgradeMessage(selected), upgrade: selected });
            void queue.then(() => socket.close(1008, "RPC version mismatch"));
            return;
          }
          version = selected;
          clearTimeout(authTimer);
          if (checkSession) {
            const check = checkSession;
            const monitor = async () => {
              try {
                await check();
                if (!peer.signal.aborted) sessionTimer = setTimeout(() => void monitor(), 10_000);
              } catch {
                socket.close(1008, "Group access ended");
              }
            };
            sessionTimer = setTimeout(() => void monitor(), 10_000);
          }
          peers.add(forward);
          const snapshot = board.snapshot();
          send({ id, result: {
            ...snapshot,
            capabilities: protectedRelay ? snapshot.capabilities : { ...snapshot.capabilities, relaySettings: true },
            rpc: { version, supported: rpcVersions, localBuild: protectedRelay ? undefined : process.env.AGENTBOARD2_MANAGED_BUILD },
          } });
          return;
        }
        try {
          if (shuttingDown) throw new Error("Daemon 正在关闭");
          if (version < 2 && rpcV2Methods.has(method)) {
            send({ id, error: protocolUpgradeMessage("client"), upgrade: "client" });
            return;
          }
          if (method === "relay.settings" && !protectedRelay) {
            const status: RelayStatus = {
              endpoint: remote?.url,
              publicEndpoint: (options.publicRelay ?? settings.publicRelay) ? pairing?.connection.url : undefined,
              managed: managedByDesktop,
              connected: relay?.connected() ?? false,
              groupCreationAuthorized: groups?.hasCreationAccess,
              pairing,
            };
            send({ id, result: status });
            return;
          }
          if (method === "relay.groups" && !protectedRelay) {
            send({ id, result: groups?.list() ?? [] });
            return;
          }
          if (!protectedRelay && (method === "relay.group.create" || method === "relay.group.join" || method === "relay.group.leave")) {
            if (!groups) throw new Error("请先配置 Relay");
            let result: Promise<unknown>;
            if (method === "relay.group.create") {
              const { name, creationKey } = requests[method].parse(params);
              result = groups.create(name, creationKey);
            } else if (method === "relay.group.join") {
              result = groups.join(requests[method].parse(params).link);
            } else {
              result = groups.leave(requests[method].parse(params).groupId);
            }
            void result.then((value) => send({ id, result: value }),
              (error: unknown) => send({ id, error: error instanceof Error ? error.message : String(error) }));
            return;
          }
          if ((method === "daemon.shutdown" || method === "relay.configure") && !protectedRelay && managedByDesktop) {
            if (board.busy) throw new Error("请先结束正在运行的 Agent 与终端，再重启 daemon");
            if (method === "relay.configure") {
              const { endpoint, publicEndpoint } = relaySettingsSchema.parse(params);
              writeJson(settingsFile, {
                ...readJson<Settings>(settingsFile, () => ({})), relay: endpoint, publicRelay: publicEndpoint,
              });
            }
            shuttingDown = true;
            send({ id, result: true });
            void queue.then(() => closeDaemon?.()).catch((error) => log.error({ err: error }, "Daemon shutdown error"));
            return;
          }
          if (method === "chat.page") {
            const input = requests["chat.page"].parse(params);
            const page = board.conversationPage(input);
            if (input.before === undefined) viewed.set(input.taskId, { epoch: page.epoch, total: page.total });
            send({ id, result: page });
            return;
          }
          if (!Object.hasOwn(methods, method)) throw new Error("方法不存在");
          const reply = methods[method as keyof typeof methods](params, owner, peer.signal);
          void Promise.resolve(reply).then(
            (result) => send({ id, result }),
            (error: unknown) => send({ id, error: error instanceof Error ? error.message : String(error) }),
          );
        } catch (error) {
          send({ id, error: error instanceof Error ? error.message : String(error) });
        }
      };
      socket.on("message", (data, binary) => {
        const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        if (!protectedRelay && !binary) void accept(bytes.toString("utf8"));
        if (protectedRelay) transport.onmessage?.({
          data: binary ? Uint8Array.from(bytes).buffer : bytes.toString("utf8"),
          isBinary: Boolean(binary),
        });
      });
      if (protectedRelay) {
        try {
          const channel = await openDaemonSecureChannel(transport, {
            daemonKeyPair: keys,
            minimumMode: "protected",
            events: { onmessage: (message) => { void accept(message); } },
          });
          sender.resolve((value) => channel.send(value));
        } catch (error) {
          sender.reject(error);
          if (error instanceof SecureChannelRejectedError) socket.close(error.closeCode, error.closeReason);
          else socket.close(1008, "Secure channel failed");
        }
      } else {
        sender.resolve(transport.send);
      }
    }

    const listener = new WebSocketServer({
      host: "127.0.0.1", port, path: "/ws", maxPayload: 10 * 1024 * 1024,
      perMessageDeflate: false,
    });
    server = listener;
    listener.on("connection", (socket) => void attach(socket, false));
    await new Promise<void>((ready, fail) => {
      listener.once("listening", ready);
      listener.once("error", fail);
    });
    listener.on("error", (error) => log.error({ err: error }, "Daemon listener error"));
    const address = listener.address();
    if (!address || typeof address === "string") throw new Error("Daemon 套接字不可用");
    const connection: DaemonConnection = {
      pid: process.pid,
      ...(managedByDesktop && { managedByDesktop: true as const }),
      direct: { kind: "direct", url: `ws://127.0.0.1:${address.port}/ws`, token: identity.token },
      pairing,
    };
    if (remote) {
      relay = startRelayTransport({
        logger: log, serverId: identity.id, relayEndpoint: remote.url,
        attachSocket: (socket) => attach(socket, true),
      });
    }
    writeJson(join(home, "connection.json"), connection);
    let closing: Promise<void> | undefined;
    closeDaemon = () => closing ??= (async () => {
      shuttingDown = true;
      for (const socket of sockets) socket.terminate();
      await groups?.stop();
      await board.stop();
      await relay?.stop();
      await new Promise<void>((done) => listener.close(() => done()));
    })().finally(() => {
      try { store?.close(); } finally { unlock(); }
    }).then(stopped.resolve, (error) => {
      stopped.reject(error);
      throw error;
    });
    return { connection, closed: stopped.promise, close: closeDaemon };
  } catch (error) {
    await groups?.stop();
    await relay?.stop();
    server?.close();
    try { store?.close(); } finally { unlock(); }
    throw error;
  }
}

export async function runDaemon(options: DaemonOptions = {}): Promise<void> {
  const daemon = await startDaemon(options);
  console.info(`AgentBoard2 daemon listening at ${daemon.connection.direct.url}`);
  const shutdown = () => void daemon.close().catch(() => undefined);
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  try {
    await daemon.closed;
    // A closed ConPTY can still keep a native handle in Node's event loop.
    process.exit(0);
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}
