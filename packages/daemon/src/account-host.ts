import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { rmSync } from "node:fs";
import {
  accountRequest,
  accountCatalog,
  relayEndpointSchema,
  AccountError,
  type AccountHostStatus,
  type Params,
  type PersonalWorkspace,
} from "@agentboard2/protocol";
import { readJson, writeJson, type Identity } from "./store.js";
import type { LibraryService } from "./library.js";
import { backupHost } from "./host-backup.js";
import type { RelayTransportController } from "./relay-transport.js";

type Binding = {
  desktopWorkspace?: string;
  server: string;
  email: string;
  name: string;
  sync: boolean;
  token: string;
  id?: string;
  relay?: string;
  backup: string;
  code?: string;
  expires?: number;
};
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export class AccountHost {
  private file: string;
  private binding?: Binding;
  private link?: RelayTransportController;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private busy = false;
  private issue?: string;
  private synced?: number;
  constructor(
    private home: string,
    private identity: Identity,
    private library: LibraryService,
    private connect: (id: string, url: string) => RelayTransportController,
    private desktop = false,
  ) {
    this.file = join(home, "account-host.json");
    try {
      this.binding = readJson<Binding | undefined>(this.file, () => undefined);
    } catch {
      this.issue = "账号主机配置读取失败，请检查 account-host.json";
    }
  }
  latency() {
    return this.link?.latency();
  }
  private owner() {
    return readJson<{ server: string; email: string; id?: string } | undefined>(
      join(this.home, "personal-owner.json"),
      () => undefined,
    );
  }
  private status(): AccountHostStatus {
    const b = this.binding;
    return {
      bound: !!b?.id,
      name: b?.name ?? this.identity.name,
      server: b?.server,
      email: b?.email,
      id: b?.id,
      code: b?.code,
      expires: b?.expires,
      backup: b?.backup,
      sync: b?.sync,
      synced: this.synced,
      issue: this.issue ?? this.link?.issue?.(),
      publicKey: this.identity.publicKey,
      online: this.link?.connected() ?? false,
      fingerprint: hash(this.identity.publicKey).slice(0, 16),
    };
  }
  desktopOwner() {
    const b = this.binding;
    if (!b?.id || !b.desktopWorkspace) return;
    return { server: b.server, id: b.desktopWorkspace, email: b.email, kind: "personal" as const };
  }
  async command(input: Params<"account.host">, user?: PersonalWorkspace & { server: string }): Promise<AccountHostStatus> {
    const current = this.binding;
    const differentOwner = !!(this.desktop && current && (!user || user.server !== current.server ||
      user.id !== current.desktopWorkspace || user.email !== current.email));
    if (input.op === "status") {
      const status = this.status();
      return differentOwner ? { ...status, differentOwner, code: undefined, backup: undefined } : status;
    }
    if (this.desktop) {
      if (input.op === "begin" && (!user || user.server !== input.server || user.email !== input.email.toLowerCase()))
        throw Error("只能绑定到当前登录账号");
      if (input.op === "sync" || (input.op === "begin" && input.sync)) throw Error("个人配置随登录账号同步");
      if (input.op === "finish" && differentOwner) throw Error("请使用原账号完成授权");
    }
    if (this.busy || this.stopped) throw Error("主机正在处理其他操作");
    this.busy = true;
    try {
      const b = this.binding;
      if (input.op === "backup") return { ...this.status(), ...(differentOwner && { differentOwner, code: undefined }), backup: backupHost(this.home) };
      if (input.op === "sync") {
        if (!b?.id) throw Error("请先注册主机");
        if (input.enabled && !b.sync) backupHost(this.home);
        await accountRequest(b.server, "sync", { enabled: input.enabled }, b.token);
        writeJson(this.file, { ...b, sync: input.enabled });
        b.sync = input.enabled;
        this.synced = undefined;
        return this.status();
      }
      if (input.op === "begin") {
        const transfer = this.desktop && differentOwner && b?.id && input.replaceId === b.id;
        if (input.replaceId && !transfer) throw Error("主机绑定已变化，请刷新后确认");
        if (!transfer && (b || this.issue)) throw Error("请先处理已有绑定");
        const prior = this.desktop ? undefined : this.owner();
        if (prior && (prior.server !== input.server || prior.email !== input.email.toLowerCase()))
          throw Error("此数据目录已属于另一个个人空间，请使用独立目录");
        const backup = backupHost(this.home);
        if (transfer && b) {
          // Revoke before enrolling. A failed new enrollment must never restore the old grant.
          try { await accountRequest(b.server, "detach", {}, b.token); }
          catch (e) {
            if (!(e instanceof AccountError && e.status === 401)) throw Error("原账号服务器不可用，未转移绑定");
          }
          await this.disconnect();
        }
        const token = randomBytes(32).toString("base64url");
        const email = input.email.toLowerCase();
        const { code, expires } = await accountRequest<{ code: string; expires: number }>(input.server, "begin", {
          email,
          name: input.name,
          sync: input.sync,
          publicKey: this.identity.publicKey,
          digest: hash(token),
        });
        const pending = {
          ...(this.desktop && { desktopWorkspace: user!.id }),
          server: input.server,
          email,
          name: input.name,
          sync: input.sync,
          backup,
          token,
          code,
          expires,
        };
        writeJson(this.file, pending);
        this.binding = pending;
      } else if (input.op === "finish") {
        if (!b || b.id) throw Error("无待确认的绑定");
        const result = await accountRequest<{
          id: string;
          relay: string;
          email: string;
          workspaceId: string;
          pending?: boolean;
        }>(b.server, "poll", {}, b.token);
        if (result.pending) return this.status();
        if (result.email !== b.email || !result.id) throw Error("绑定身份不匹配");
        const prior = this.desktop ? user :
          this.owner() ?? readJson<{ id: string } | undefined>(join(this.home, "workspace.json"), () => undefined);
        if (!result.workspaceId || (prior?.id && prior.id !== result.workspaceId))
          throw Error("个人空间不匹配，请检查账号服务");
        if (!this.desktop) writeJson(join(this.home, "personal-owner.json"), { id: result.workspaceId, email: b.email, server: b.server });
        const bound = {
          ...b,
          id: result.id,
          relay: relayEndpointSchema.parse(result.relay),
          code: undefined,
          expires: undefined,
        };
        writeJson(this.file, bound);
        this.binding = bound;
        await this.start();
      } else if (b) {
        if (input.op === "cancel" && b.id) throw Error("主机已绑定");
        if (!this.desktop && b.id && !this.owner())
          writeJson(join(this.home, "personal-owner.json"), { email: b.email, server: b.server });
        await this.disconnect();
        try {
          await accountRequest(b.server, "detach", {}, b.token);
        } catch {
          /* Local credential is already removed. */
        }
      }
      return this.status();
    } finally {
      this.busy = false;
    }
  }
  private async disconnect() {
    rmSync(this.file, { force: true });
    this.binding = undefined;
    this.issue = undefined;
    this.synced = undefined;
    clearTimeout(this.timer);
    const link = this.link;
    this.link = undefined;
    await link?.stop();
  }
  async start() {
    if (this.desktop && !this.binding?.desktopWorkspace) return;
    const b = this.binding;
    if (!b?.id || !b.relay || this.stopped) return;
    try {
      const state = await accountRequest<{ enabled: boolean; revision: number; catalog?: unknown; relay?: string }>(
        b.server,
        "heartbeat",
        { online: this.link?.connected(), revision: this.synced },
        b.token,
      );
      if (this.stopped || this.binding !== b) return;
      if (!state.enabled) {
        const old = this.link;
        this.link = undefined;
        await old?.stop();
        this.issue = "账号已停用该主机";
        return;
      }
      if (state.relay && state.relay !== b.relay) {
        const relay = relayEndpointSchema.parse(state.relay);
        const old = this.link;
        this.link = undefined;
        await old?.stop();
        if (this.stopped || this.binding !== b) return;
        b.relay = relay;
        writeJson(this.file, b);
      }
      this.link ??= this.connect(b.id, b.relay);
      this.issue = undefined;
      if (b.sync && state.catalog) {
        const config = accountCatalog.parse(state.catalog);
        await this.library.manage({
          revision: this.library.list().revision,
          change: { op: "accountSync", host: "account:" + hash(b.server + "|" + b.email), name: b.email, config },
        });
        this.synced = state.revision;
      }
    } catch (e) {
      if (this.stopped || this.binding !== b) return;
      this.issue = e instanceof Error ? e.message : "账号服务不可用";
      if (e instanceof AccountError && e.status === 401) {
        const old = this.link;
        this.link = undefined;
        await old?.stop();
        this.issue = "服务器已解绑，请清除本机绑定";
      }
    } finally {
      if (!this.stopped && this.binding === b) this.timer = setTimeout(() => void this.start(), 10000);
    }
  }
  async references() {
    const b = this.binding;
    if (!b?.id || this.stopped) return [];
    const refs = await accountRequest<unknown>(b.server, "references", {}, b.token);
    if (this.binding !== b || this.stopped) throw Error("绑定已解除");
    return refs;
  }
  async authorize(id: string, ticket: string) {
    const b = this.binding;
    if (!b || b.id !== id || this.stopped) throw Error("未绑定");
    const validate = async (action: string) => {
      const result = await accountRequest<{ owner: boolean }>(b.server, action, { ticket }, b.token);
      if (this.binding !== b || this.stopped) throw Error("绑定已解除");
      return result;
    };
    const { owner } = await validate("redeem");
    return { owner, check: () => validate("check") };
  }
  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.link?.stop();
  }
}
