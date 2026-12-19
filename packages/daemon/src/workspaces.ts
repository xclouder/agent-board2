import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  accountCatalog,
  type AccountDirectory,
  type SharedCatalog,
  accountOrigin,
  accountRequest,
  personalWorkspace,
  type Params,
  type PersonalWorkspace,
  type Connection,
} from "@agentboard2/protocol";
import { readJson, writeJson } from "./store.js";

export type Owner = PersonalWorkspace & { server: string };
type Runtime = {
  connection: { direct: Extract<Connection, { kind: "direct" }> };
  close(): Promise<void>;
  busy(): boolean;
};
async function verify(server: string, token: string) {
  const profile = personalWorkspace.safeParse(await accountRequest(server, "workspace", {}, token));
  if (!profile.success) throw Error("请升级账号服务器以使用个人空间");
  return profile.data;
}
function key(owner: Owner) {
  return createHash("sha256")
    .update(JSON.stringify([owner.server, owner.id]))
    .digest("hex");
}
export class WorkspaceAccess {
  private tickets = new Map<string, { token: string; expires: number }>();
  constructor(readonly owner: Owner) {}
  issue(token: string) {
    for (const [id, t] of this.tickets) if (t.expires < Date.now()) this.tickets.delete(id);
    const id = randomUUID();
    this.tickets.set(id, { token, expires: Date.now() + 30000 });
    return id;
  }
  async redeem(value: unknown) {
    if (typeof value !== "string") return;
    const ticket = this.tickets.get(value);
    this.tickets.delete(value);
    if (!ticket || ticket.expires < Date.now()) return;
    const check = async () => {
      const current = await verify(this.owner.server, ticket.token);
      if (current.id !== this.owner.id || current.email !== this.owner.email) throw Error("个人空间授权失效");
    };
    await check();
    const request = <T>(op: string, body: unknown = {}) => accountRequest<T>(this.owner.server, op, body, ticket.token);
    return Object.assign(check, {
      references: () => request("references"),
      personal: async () => {
        const { workspace, revision, catalog, supportsPersonalGit } = await request<AccountDirectory>("directory");
        if (workspace.id !== this.owner.id || workspace.email !== this.owner.email) throw Error("个人空间授权失效");
        return {
          host:
            "account:" +
            createHash("sha256")
              .update(this.owner.server + "|" + this.owner.email)
              .digest("hex"),
          name: this.owner.email,
          revision,
          supportsPersonalGit,
          config: accountCatalog.parse(catalog),
          publish: (next: SharedCatalog) => request("publish", { revision, catalog: next }),
        };
      },
    });
  }
}
export class WorkspacePool {
  private entries = new Map<string, { access: WorkspaceAccess; runtime: Promise<Runtime>; instance?: Runtime }>();
  private closing = false;
  constructor(
    private root: string,
    private launch: (home: string, access: WorkspaceAccess) => Promise<Runtime>,
  ) {}
  private get(owner: Owner) {
    if (this.closing) throw Error("正在关闭");
    const id = key(owner),
      existing = this.entries.get(id);
    if (existing) {
      if (existing.access.owner.email !== owner.email) throw Error("个人空间归属不匹配");
      return existing;
    }
    const home = join(this.root, id);
    const file = join(home, "workspace.json");
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const previous = readJson<Owner | undefined>(file, () => undefined);
    if (previous && (key(previous) !== id || previous.email !== owner.email)) throw Error("个人空间归属不匹配");
    if (!previous) writeJson(file, owner);
    const access = new WorkspaceAccess(owner);
    const entry: { access: WorkspaceAccess; runtime: Promise<Runtime>; instance?: Runtime } = {
      access,
      runtime: this.launch(home, access),
    };
    this.entries.set(id, entry);
    entry.runtime.then(
      (value) => {
        entry.instance = value;
      },
      () => {
        this.entries.delete(id);
      },
    );
    return entry;
  }
  async open({ server, token, workspaceId }: Params<"workspace.open">) {
    const owner = await verify(server, token);
    if (workspaceId !== owner.id) throw Error("无权打开其他个人空间");
    const entry = this.get({ ...owner, server });
    const runtime = await entry.runtime;
    return { ...runtime.connection.direct, token: entry.access.issue(token) };
  }
  resume() {
    if (!existsSync(this.root)) return;
    for (const name of readdirSync(this.root)) {
      if (!/^[a-f0-9]{64}$/.test(name) || !existsSync(join(this.root, name, "account-host.json"))) continue;
      try {
        const saved = readJson<Owner>(join(this.root, name, "workspace.json"), () => {
          throw Error();
        });
        const owner = { ...personalWorkspace.parse(saved), server: accountOrigin.parse(saved.server) };
        if (key(owner) === name) this.get(owner);
      } catch {
        /* A damaged profile must not prevent the independent local board from opening. */
      }
    }
  }
  busy() {
    return [...this.entries.values()].some((e) => !e.instance || e.instance.busy());
  }
  async stop() {
    this.closing = true;
    await Promise.allSettled([...this.entries.values()].map(async (e) => (await e.runtime).close()));
  }
}
