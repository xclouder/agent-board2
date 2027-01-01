import { randomUUID, timingSafeEqual } from "node:crypto";
import { resolve, join } from "node:path";
import { WebSocketServer } from "ws";
import pino from "pino";
import {
  isMediaRequest, legacyRpcVersions, negotiateRpc, protocolUpgradeMessage, rpcV2Methods, rpcVersionRange, rpcVersions,
  precedingChatPlans, requests, requestEnvelope,
  type Connection, type Conversation, type ServerFrame,
} from "@agentboard2/protocol";
import {
  RpcMux, importPublicKey, importSecretKey, openDaemonSecureChannel, SecureChannelRejectedError,
  type Transport,
} from "@agentboard2/relay-wire/e2ee";
import { builtInProviders } from "@agentboard2/providers";
import { PluginRuntime } from "./plugin-runtime.js";
import { startRelayTransport, type RelaySocketLike } from "./relay-transport.js";
import { AccountHost } from "./account-host.js";
export { restoreHost } from "./host-backup.js";
export type { Services as DaemonServices } from "./rpc/plugin.js";
export type { Context as DaemonContext, Plugin as DaemonPlugin } from "@deepseek-ai/cordis";
import { DesktopProfiles, type Owner } from "./workspaces.js";
import { PanelPlugins } from "./panel-plugins.js";
import { Teams } from "./teams.js";
import { Board } from "./board.js";
import { Diagnostics } from "./diagnostics.js";
import { boardUpdates } from "./board-delta.js";
import { ChatBrowserHost, managedBrowserRuntime, type BrowserRuntime } from "./chat-browser-host.js";
import { PortPreviewHost } from "./port-preview.js";
import { DictationCleanup } from "./dictation-cleanup.js";
import { HostDictation } from "./host-dictation.js";
import { resumeHistoryPages } from "./resume-history-pages.js";
import { defaultHome, loadIdentity, lockHome, readJson, Store, writeJson } from "./store.js";

export interface DaemonOptions {
  home?: string;
  port?: number;
  name?: string;
  desktopBoard?: boolean;
  browserRuntime?: BrowserRuntime;
  /** Optional entry built by the RPC development watcher. */
  rpcBundle?: string;
}

export interface DaemonConnection {
  pid: number;
  managedByDesktop?: true;
  direct: Extract<Connection, { kind: "direct" }>;
}

interface Settings {
  name?: string;
  port?: number;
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

export async function startDaemon(options: DaemonOptions = {}): Promise<{
  connection: DaemonConnection;
  closed: Promise<void>;
  busy():boolean;
  close(): Promise<void>;
}> {
  const home = resolve(options.home ?? defaultHome());
  const unlock = lockHome(home);
  let server: WebSocketServer | undefined;
  const managedByDesktop = !options.home && process.env.AGENTBOARD2_MANAGED_DAEMON === "1";
  const desktop = managedByDesktop || options.desktopBoard === true;
  let account: AccountHost | undefined;
  let runtime: PluginRuntime | undefined;
  let stopServices: (() => Promise<void>) | undefined;

  let store: Store | undefined;
  let browser: ChatBrowserHost | undefined;
  let preview: PortPreviewHost | undefined;
  let closeDaemon: (() => Promise<void>) | undefined;
  const stopped = Promise.withResolvers<void>();
  void stopped.promise.catch(() => undefined);
  let shuttingDown = false;
  try {
    const settingsFile = join(home, "settings.json");
    const settings = readJson<Settings>(settingsFile, () => ({}));
    const port = options.port ?? settings.port ?? 8765;
    const identity = loadIdentity(home, options.name ?? settings.name);
    const keys = { publicKey: importPublicKey(identity.publicKey), secretKey: importSecretKey(identity.secretKey) };
    const providers = new Map(builtInProviders.map(plugin => [plugin.id, plugin]));
    const sockets = new Set<RelaySocketLike>();
    const peers = new Set<(frame: ServerFrame) => void>();
    const browserRuntime = options.browserRuntime ?? managedBrowserRuntime();
    if (browserRuntime) browser = new ChatBrowserHost(browserRuntime, home, () => {
      const address = server?.address();
      return typeof address === "object" && address ? address.port : undefined;
    });
    store = new Store(home);
    const profiles = new DesktopProfiles(home + ".workspaces", store);
    let teams: Teams;
    const board = new Board(store, { id: identity.id, name: identity.name }, providers, (frame) => {
      if (closeDaemon && !shuttingDown && "event" in frame && frame.event === "board") {
        teams.schedule();
        runtime?.publish(frame.data);
      }
      for (const peer of peers) peer(frame);
    }, home, !!browser, true);
    preview=new PortPreviewHost(taskId=>board.assertPreviewWorkspace(taskId),()=>{
      const address=server?.address();
      return new Set(address&&typeof address==="object"?[address.port]:[]);
    });
    teams = new Teams(store, board, error => log.error({ err: error }, "Team scheduling failed"));
    board.teamRuntime = teams;
    const plugins = new PanelPlugins(home, board);
    const dictation = new HostDictation(home);
    const cleanup = new DictationCleanup(home, (id) => board.textTaskTarget(id), () => board.dictationCleanupProviders());
    stopServices = async () => {
      plugins.close();
      teams.close();
      browser?.close();
      preview?.close();
      for (const socket of sockets) socket.terminate();
      await Promise.all([runtime?.close(), account?.stop(), board.stop(), dictation.close(), cleanup.close()]);
    };

    const diagnostics = new Diagnostics(home);
    account = new AccountHost(home,identity,board.library,(serverId,relayEndpoint)=>startRelayTransport({
      logger:log,serverId,relayEndpoint,attachSocket:socket=>attach(socket,true,serverId)
    }), desktop);
    const extensions = new PluginRuntime(home, {
      board, teams, panels: plugins, dictation, cleanup, searches: new WeakMap(),
      host: { account, browser, diagnostics, openWorkspace: input => profiles.open(input, connection.direct.url) },
    }, error => log.error({ err: error }, "Daemon plugin error"), options.rpcBundle);
    runtime = extensions;
    await extensions.reload();

    async function attach(socket: RelaySocketLike, protectedRelay: boolean,accountId?:string): Promise<void> {
      sockets.add(socket);
      const owner = randomUUID();
      const peer = new AbortController();
      const readResumeHistory = resumeHistoryPages(board, !protectedRelay, peer.signal);
      let version: number | undefined;
      let previewOnly = false;
      let mediaOnly = false;
      let mux: RpcMux | undefined;
      let encryptedWrite: ((packet: ArrayBuffer) => Promise<void>) | undefined;
      let accountOwner=false;
      let profile: Owner | undefined;
      let references: () => Promise<unknown> = desktop && !protectedRelay ? async () => [] : () => account!.references();
      let personal: NonNullable<Awaited<ReturnType<DesktopProfiles["redeem"]>>>["session"]["personal"] | undefined;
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
      let write: ((data: string) => void | Promise<void>) | undefined;
      const sender = Promise.withResolvers<NonNullable<typeof write>>();
      void sender.promise.catch(() => undefined);
      let queue = Promise.resolve();
      let queuedBytes = 0;
      const enqueue = (frame: ServerFrame, method?: string, acknowledged?: () => void): void => {
        if (socket.readyState !== 1) return;
        const value = JSON.stringify(frame);
        if (mux) {
          if ("id" in frame) return mux.send(value, frame.id, method);
          return mux.send(value, undefined, frame.event, acknowledged);
        }
        const bytes = Buffer.byteLength(value);
        if (queuedBytes + bytes > 64 * 1024 * 1024) {
          socket.terminate();
          return;
        }
        const idle = queuedBytes === 0;
        queuedBytes += bytes;
        // Start writing immediately on an idle socket so synchronous publishers cannot delay the reply.
        const deliver = async () => (write ?? await sender.promise)(value);
        queue = (idle ? deliver() : queue.then(deliver))
          .catch(() => socket.terminate())
          .finally(() => { queuedBytes -= bytes; });
      };
      const viewed = new Map<string, { persisted: number; epoch: number }>();
      // Only one page per conversation can be in flight. Retain a dirty index,
      // not an entire conversation or a queue of stale serialized snapshots.
      const sending = new Map<string, { dirty?: number }>();
      const pushPage = (id: string, dirty?: number, current?: Conversation) => {
        const previous = viewed.get(id);
        if (!previous) return;
        const pending = sending.get(id);
        if (pending) {
          pending.dirty = Math.min(pending.dirty ?? Infinity, dirty ?? previous.persisted);
          return;
        }
        const page = board.conversationPage({ taskId: id }, current);
        const overlap = page.epoch === previous.epoch && previous.persisted >= page.start && previous.persisted <= page.total;
        const start = overlap ? Math.max(page.start, Math.min(previous.persisted, dirty ?? previous.persisted)) : page.start;
        viewed.set(id, { epoch: page.epoch, persisted: page.persistedTotal ?? page.total });
        const offset = start - page.start;
        const omittedPlans = precedingChatPlans(page.messages, offset);
        const precedingPlans = omittedPlans ? { ...page.precedingPlans, ...omittedPlans } : page.precedingPlans;
        const state: { dirty?: number } = {};
        if (mux) sending.set(id, state);
        enqueue({ event: "chat.page", data: { ...page, windowStart: page.start, start, precedingPlans,
          messages: page.messages.slice(offset) } }, undefined, () => {
          sending.delete(id);
          if (state.dirty === undefined || peer.signal.aborted) return;
          try { pushPage(id, state.dirty); } catch { viewed.delete(id); } // Deleted while awaiting ACK.
        });
      };
      let updates: ReturnType<typeof boardUpdates> | undefined;
      const forward = (frame: ServerFrame) => {
        if (updates && "event" in frame && frame.event === "board") {
          const delta = updates.update(frame.data);
          if (delta) enqueue({ event: "board.delta", data: delta });
          return;
        }
        if (version === 2 && "event" in frame && frame.event === "conversation") {
          pushPage(frame.data.task.id, frame.dirtyIndex, frame.data);
          return;
        }
        enqueue(frame);
      };
      socket.on("close", (...args) => {
        mux?.close();
        sockets.delete(socket);
        peers.delete(forward);
        clearTimeout(authTimer);
        clearTimeout(sessionTimer);
        peer.abort(new Error("客户端连接已关闭"));
        browser?.disconnect(owner);
        preview?.disconnect(owner);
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
        const finish = version !== undefined && parsed.data.trace
          ? diagnostics.begin(parsed.data.trace, method, protectedRelay ? account?.latency() : undefined) : undefined;
        const send = (frame: ServerFrame) => {
          if (finish && "id" in frame) frame.daemonMs = finish("error" in frame);
          enqueue(frame, method);
        };
        if (version === undefined) {
          if (authenticating) return;
          authenticating = true;
          const auth = params && typeof params === "object" ? params as Record<string, unknown> : {};
          const { groupId, ticket } = auth;
          let checkSession: (() => Promise<unknown>) | undefined;
          if(accountId && method==="auth" && groupId==="account-v1" && typeof ticket==="string" && ticket.length<=256){
            const grant=await account?.authorize(accountId,ticket).catch(()=>undefined);
            checkSession=grant?.owner?grant.check:undefined;
            accountOwner=grant?.owner===true;
            if (accountOwner) profile = account?.desktopOwner();
          } else if (!protectedRelay && method === "auth") {
            const login = await profiles.redeem(auth.token).catch(() => undefined);
            if (login) {
              profile = login.owner;
              references = login.session.references;
              personal = login.session.personal;
              checkSession = login.session;
            }
          }
          if (peer.signal.aborted) return;
          if (method !== "auth" || (!checkSession && (protectedRelay || !sameToken(identity.token,auth.token)))) {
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
          const scope = params && typeof params === "object" && "scope" in params ? params.scope : undefined;
          const multiplex = protectedRelay && selected >= 2 && auth.relayMux === 1 && scope !== "preview";
          if (scope !== undefined && !(scope === "media" && multiplex) &&
              !(scope === "preview" && protectedRelay && preview && selected >= 2)) {
            send({ id, error: "预览转发需要个人主机连接" });
            void queue.then(() => socket.close(1008, "Unsupported connection scope"));
            return;
          }
          version = selected;
          previewOnly = scope === "preview";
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
          if (previewOnly) {
            send({ id, result: { host: { id: accountId??identity.id, name: identity.name }, capabilities: { remotePortPreview: true },
              rpc: { version, supported: rpcVersions } } });
            return;
          }
          // Auth itself is a legacy text record so old clients can negotiate safely.
          const rpc = { version, supported: rpcVersions, localBuild: protectedRelay ? undefined : process.env.AGENTBOARD2_MANAGED_BUILD,
            ...(multiplex && { relayMux: 1 as const }) };
          const enableMux = () => {
            if (multiplex && encryptedWrite) mux = new RpcMux(encryptedWrite, (text) => void accept(text), () => socket.terminate());
          };
          if (scope === "media") {
            mediaOnly = true;
            send({ id, result: { host: { id: identity.id, name: identity.name }, capabilities: { diagnostics: true }, rpc } });
            enableMux();
            return;
          }
          // Short-lived desktop RPCs need host metadata but no board or event subscription.
          if (!protectedRelay && auth.metadataOnly === true) {
            const { host, capabilities } = board.connectionInfo();
            send({ id, result: { host, capabilities: { ...capabilities, personalWorkspaces: true, singleHostBoard: true }, rpc } });
            return;
          }
          peers.add(forward);
          const initial = board.snapshot();
          if (version >= 2 && auth.boardDelta === true) updates = boardUpdates(initial);
          const snapshot = updates?.snapshot ?? initial;
          send({ id, result: {
            ...snapshot,
            capabilities: protectedRelay ? snapshot.capabilities : { ...snapshot.capabilities, personalWorkspaces: true, singleHostBoard: true },
            rpc,
          } });
          enableMux();
          return;
        }
        try {
          if (shuttingDown) throw new Error("Daemon 正在关闭");
          if (mediaOnly && !isMediaRequest(method)) throw new Error("媒体连接只允许读取图片和文件");
          if (previewOnly || method === "chat.preview") {
            if (!previewOnly || method !== "chat.preview" || !preview) throw new Error("此连接无权执行该操作");
            void preview.request(owner, requests["chat.preview"].parse(params)).then(
              (result) => send({ id, result }),
              (error: unknown) => send({ id, error: error instanceof Error ? error.message : String(error) }),
            );
            return;
          }
          if (version < 2 && rpcV2Methods.has(method)) {
            send({ id, error: protocolUpgradeMessage("client"), upgrade: "client" });
            return;
          }
          if(protectedRelay && (method==="account.host"||method==="workspace.open"))throw Error("仅本机可绑定主机");
          if (profile && method === "workspace.open") throw Error("不可从个人空间切换其他账号");
          if(protectedRelay&&!accountOwner)throw Error("仅主机所有者可访问");
          if (protectedRelay && method.startsWith("plugin.")) throw new Error("仅本机可使用插件");
          if (method === "plugin.runtime" || method === "plugin.reload" || method === "plugin.call") {
            if (profile) throw Error("仅本机主空间可使用 daemon 插件");
            const result = method === "plugin.runtime" ? extensions.status() :
              method === "plugin.reload" ? await extensions.reload() : await extensions.invoke(method, params, owner, peer.signal);
            send({ id, result });
            return;
          }
          if (protectedRelay && method.startsWith("speech.cleanup.")) {
            throw new Error("请在本机使用 AI 语音修订");
          }
          if(method.startsWith("relay.")||method==="team.access")throw Error("配对模式已停用，请使用个人空间");
          if (method === "daemon.shutdown" && !protectedRelay && !profile && managedByDesktop) {
            if (board.busy) throw new Error("请先结束正在运行的 Agent 与终端，再重启 daemon");
            if (dictation.activeRecording) throw new Error("请先结束语音输入，再重启 daemon");
            shuttingDown = true;
            send({ id, result: true });
            void queue.then(() => closeDaemon?.()).catch((error) => log.error({ err: error }, "Daemon shutdown error"));
            return;
          }
          if (method === "chat.page") {
            const input = requests["chat.page"].parse(params);
            const page = board.conversationPage(input);
            if (input.before === undefined && input.around === undefined && input.aroundMessageId === undefined) {
              viewed.set(input.taskId, { epoch: page.epoch, persisted: page.persistedTotal ?? page.total });
            }
            send({ id, result: page });
            return;
          }
          if (method === "chat.send") {
            const input = requests[method].parse(params);
            let acknowledged = false;
            try {
              const result = await board.submitChat(input, (task) => {
                send({ id, result: task });
                acknowledged = true;
              });
              if (!acknowledged) send({ id, result });
            } catch (error) {
              if (!acknowledged) throw error;
              log.error({ err: error, taskId: input.taskId }, "Chat update failed after message was saved");
            }
            return;
          }
          if (method === "chat.readRestriction.configure") {
            if (protectedRelay) throw new Error("请在会话所在主机上设置文件读取限制");
            const { enabled } = requests[method].parse(params);
            send({ id, result: board.configureChatReadRestriction(enabled) });
            return;
          }
          if (method === "chat.resume.search.configure") {
            if (protectedRelay) throw new Error("请在运行 daemon 的电脑上设置会话全文搜索");
            const { enabled } = requests[method].parse(params);
            send({ id, result: board.configureResumeSearch(enabled) });
            return;
          }
          let reply: unknown;
          if (method === "account.host") {
            const command = requests[method].parse(params);
            if (profile && command.op === "begin" &&
                (profile.server !== command.server || profile.email !== command.email.toLowerCase()))
              throw Error("只能绑定到当前个人空间");
            reply = account!.command(command, profile).then(status => ({
              ...status, legacyBoard: profile && profiles.legacyBoard(profile),
            }));
          }
          else if (method === "speech.setup") reply = { ...dictation.setup(), ...(!protectedRelay && { cleanupSupported: true }) };
          else if (method === "speech.record.start") {
            const { id, words, projectId } = requests[method].parse(params);
            const context = words ?? (projectId ? { removeFillers: true, terms: board.projectDictationTerms(projectId) } : undefined);
            reply = dictation.start(owner, id, peer.signal, context, !protectedRelay && words ? cleanup.activeCorrectionWord() : undefined);
          }
          else if (method === "speech.record.finish") {
            reply = dictation.finish(owner, requests[method].parse(params).id).then((result) =>
              !protectedRelay && result.text.trim() && cleanup.enabled ? { ...result, cleanup: true } : result);
          }
          else if (method === "chat.resume.history") reply = readResumeHistory(requests[method].parse(params));
          else if (method === "chat.resume.search") reply = board.resumeSearch(requests[method].parse(params), !protectedRelay, peer.signal);
          else if (method === "chat.resume.preview") reply = board.resumePreview(requests[method].parse(params), !protectedRelay, peer.signal);
          else if (method === "chat.resume.handoff.info") reply = board.resumeHandoffInfo(requests[method].parse(params), !protectedRelay, peer.signal);
          else if (method === "chat.resume.handoff") reply = board.resumeHandoff(requests[method].parse(params), !protectedRelay, peer.signal);
          else if (method === "chat.resume.log") reply = board.resumeLog(requests[method].parse(params), !protectedRelay, peer.signal);
          else if (method === "chat.workspace.nativePath") reply = board.getWorkspaceNativePath(requests[method].parse(params), !protectedRelay);
          else if (method === "chat.resume.summaries") reply = board.resumeSummaries(requests[method].parse(params), !protectedRelay);
          else if (method === "chat.resume.nativeSearch") reply = board.searchNativeResume(requests[method].parse(params), owner, peer.signal);
          else if (method === "chat.resume.nativeSearch.cancel") {
            reply = board.cancelNativeResume(owner, requests[method].parse(params).requestId);
          }
          else if (method === "chat.history") reply = board.nativeHistory(requests[method].parse(params), !protectedRelay);
          else {
            const library = profile && (method.startsWith("team.") || method === "task.start")
              ? profiles.library(profile) : board.library;
            const invoke = () => board.usingLibrary(library, () => extensions.invoke(method, params, owner, peer.signal));
            const startId=method==="task.start"?requests["task.start"].parse(params).taskId:undefined;
            const pending=startId?store!.state.tasks.find(e=>e.task.id===startId):undefined;
            if((pending?.roleLock?.organization&&!pending.teamId)||["team.library","team.manage","team.start","team.roleTask","team.previewRole"].includes(method) ||
              method==="team.control" && requests["team.control"].parse(params).member?.roleId){
              const selected = () => {
                if (method === "team.start") {
                  const { rosterId, members } = requests["team.start"].parse(params);
                  return [rosterId, ...members.map(m => m.roleId)];
                }
                if (method === "team.roleTask") return [requests["team.roleTask"].parse(params).roleId];
                if (method === "team.control") return [requests["team.control"].parse(params).member?.roleId];
                if (method === "team.previewRole") return [requests["team.previewRole"].parse(params).reference];
                return [pending?.roleLock?.role.id];
              };
              const lookup = method === "team.manage" ? "cached" : method === "team.library" ? "refresh" :
                new Set(selected().flatMap(id => id?.startsWith("org:") ? [id.split(":")[1]] : []));
              const refs=await references();
              if(peer.signal.aborted)return;
              if (personal && (method === "team.library" || method === "team.manage")) {
                const profile = await personal();
                if (peer.signal.aborted) return;
                reply = library.withReferences(refs, () => library.withPersonal(profile,invoke), lookup);
              } else reply=library.withReferences(refs,invoke,lookup);
            }else reply=invoke();
          }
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
            events: { onmessage: (message) => {
              if (!mux) void accept(message);
              else if (typeof message === "string") socket.terminate();
              else mux.receive(message);
            } },
          });
          encryptedWrite = (packet) => channel.send(packet);
          sender.resolve(write = (value) => channel.send(value));
        } catch (error) {
          sender.reject(error);
          if (error instanceof SecureChannelRejectedError) socket.close(error.closeCode, error.closeReason);
          else socket.close(1008, "Secure channel failed");
        }
      } else {
        sender.resolve(write = transport.send);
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
    };
    writeJson(join(home,"connection.json"),connection);
    let closing: Promise<void> | undefined;
    closeDaemon = () => closing ??= (async () => {
      shuttingDown = true;
      await stopServices!();
      await new Promise<void>((done) => listener.close(() => done()));
    })().finally(() => {
      try { store?.close(); } finally { unlock(); }
    }).then(stopped.resolve, (error) => {
      stopped.reject(error);
      throw error;
    });
    void account.start();
    plugins.startPolling();
    teams.schedule();
    return { connection, closed: stopped.promise, close: closeDaemon,busy:()=>board.busy||dictation.activeRecording };
  } catch (error) {
    try {
      if (stopServices) await stopServices();
      else {
        browser?.close();
        preview?.close();
      }
    } finally {
      server?.close();
      try { store?.close(); } finally { unlock(); }
    }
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
