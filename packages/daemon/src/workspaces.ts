import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  accountCatalog,
  type AccountDirectory,
  type SharedCatalog,
  accountRequest,
  personalWorkspace,
  type Params,
  type PersonalWorkspace,
} from "@agentboard2/protocol";
import { DatabaseSync } from "node:sqlite";
import { LibraryService, type LibraryState } from "./library.js";
import { readJson, writeJson, type Store } from "./store.js";

export type Owner = PersonalWorkspace & { server: string };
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
async function authorize(owner: Owner, token: string) {
  const check = async () => {
    const current = await verify(owner.server, token);
    if (current.id !== owner.id || current.email !== owner.email) throw Error("个人空间授权失效");
  };
  await check();
  const request = <T>(op: string, body: unknown = {}) => accountRequest<T>(owner.server, op, body, token);
  return Object.assign(check, {
    references: () => request("references"),
    personal: async () => {
      const { workspace, revision, catalog, supportsPersonalGit } = await request<AccountDirectory>("directory");
      if (workspace.id !== owner.id || workspace.email !== owner.email) throw Error("个人空间授权失效");
      return {
        host:
          "account:" +
          createHash("sha256")
            .update(owner.server + "|" + owner.email)
            .digest("hex"),
        name: owner.email,
        revision,
        supportsPersonalGit,
        config: accountCatalog.parse(catalog),
        publish: (next: SharedCatalog) => request("publish", { revision, catalog: next }),
      };
    },
  });
}
// Desktop logins authorize a connection to the existing board. Only the
// reusable configuration and its caches are scoped to an account.
export class DesktopProfiles {
  private tickets = new Map<string, { owner: Owner; token: string; expires: number }>();
  private profiles = new Map<string, LibraryService>();
  constructor(private root: string, private store: Store) {}

  async open({ server, token, workspaceId }: Params<"workspace.open">, url: string) {
    const owner = await verify(server, token);
    if (workspaceId !== owner.id) throw Error("无权打开其他个人空间");
    for (const [id, ticket] of this.tickets) if (ticket.expires < Date.now()) this.tickets.delete(id);
    const id = randomUUID();
    this.tickets.set(id, { owner: { ...owner, server }, token, expires: Date.now() + 30000 });
    return { kind: "direct" as const, url, token: id };
  }

  async redeem(token: unknown) {
    if (typeof token !== "string") return;
    const ticket = this.tickets.get(token);
    this.tickets.delete(token);
    if (!ticket || ticket.expires < Date.now()) return;
    return { owner: ticket.owner, session: await authorize(ticket.owner, ticket.token) };
  }

  legacyBoard(owner: Owner) {
    return existsSync(join(this.root, key(owner), "board.db"));
  }

  library(owner: Owner) {
    const id = key(owner);
    const cached = this.profiles.get(id);
    if (cached) return cached;
    const home = join(this.root, id);
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const file = join(home, "workspace.json");
    const prior = readJson<Owner | undefined>(file, () => undefined);
    if (prior && (key(prior) !== id || prior.email !== owner.email)) throw Error("个人空间归属不匹配");
    if (!prior) writeJson(file, owner);
    const config = join(home, "library.json");
    const legacy = join(home, "board.db");
    if (!existsSync(config) && existsSync(legacy)) {
      // Never launch a second board, rebind an old host, or resume queued work.
      const db = new DatabaseSync(legacy, { readOnly: true });
      try {
        const saved = db.prepare("SELECT data FROM board WHERE id=1").get();
        const library: LibraryState | undefined = saved && JSON.parse(String(saved.data)).library;
        if (library) writeJson(config, library);
      } finally { db.close(); }
    }
    const service = new LibraryService(home, this.store, id);
    this.profiles.set(id, service);
    return service;
  }
}
