import { AdminError, webAdmin } from "./web-admin.js";
import { createServer } from "node:http";
import {
  administer,
  bootstrapMessage,
  hash,
  initialize,
  key,
  secret,
  settings,
  transaction,
  usage,
  type Policy,
} from "./account-admin.js";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import {
  orgSource,
  organizationChange,
  type OrgSource,
  accountCatalog,
  accountOrigin,
  type AccountInfo,
  type AccountDirectory,
} from "@agentboard2/protocol";

const code = () => randomBytes(6).toString("hex").toUpperCase();
const minute = 60000;
class Failure extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}
function deny(message = "未授权", status = 403): never {
  throw new Failure(message, status);
}
type Options = {
  file: string;
  relay: string;
  bootstrap?: string;
  registration?: Policy;
  onBootstrap?: (value: { credential: string; expires: number }) => void;
};
export function accountServer(options: Options) {
  if (!accountOrigin.safeParse(options.relay.replace(/^ws(s?):/, "http$1:")).success || !/^wss?:/.test(options.relay))
    throw Error("请配置安全的 AB2_RELAY_URL");
  if (options.registration && !["approval", "open", "invite", "closed"].includes(options.registration))
    throw Error("无效的注册策略");
  mkdirSync(dirname(options.file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(options.file);
  db.exec(`
 PRAGMA foreign_keys=ON;
 PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS users(email TEXT PRIMARY KEY,name TEXT,salt TEXT,password TEXT,recovery TEXT,admin INTEGER,revision INTEGER DEFAULT 0,catalog TEXT DEFAULT '{"roles":[],"rosters":[]}');
 CREATE TABLE IF NOT EXISTS personal(email TEXT PRIMARY KEY REFERENCES users(email),id TEXT UNIQUE NOT NULL);
 CREATE TABLE IF NOT EXISTS organizations(id TEXT PRIMARY KEY,owner TEXT REFERENCES personal(id),name TEXT,revision INTEGER DEFAULT 0,sources TEXT DEFAULT '[]');
 CREATE TABLE IF NOT EXISTS org_catalogs(org TEXT PRIMARY KEY REFERENCES organizations(id),catalog TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS memberships(org TEXT REFERENCES organizations(id),member TEXT REFERENCES personal(id),PRIMARY KEY(org,member));
 CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,email TEXT,token TEXT UNIQUE,name TEXT,created INTEGER,expires INTEGER);
 CREATE TABLE IF NOT EXISTS codes(digest TEXT PRIMARY KEY,purpose TEXT,expires INTEGER);
 CREATE TABLE IF NOT EXISTS hosts(id TEXT PRIMARY KEY,email TEXT,name TEXT,key TEXT,digest TEXT UNIQUE,code TEXT UNIQUE,expires INTEGER,enabled INTEGER DEFAULT 0,seen INTEGER DEFAULT 0, members TEXT DEFAULT '[]', sync INTEGER);
 CREATE TABLE IF NOT EXISTS tickets(digest TEXT PRIMARY KEY,host TEXT REFERENCES hosts(id) ON DELETE CASCADE,session TEXT REFERENCES sessions(id) ON DELETE CASCADE,expires INTEGER,used INTEGER DEFAULT 0);
 `);
  const run = (sql: string, ...args: (string | number)[]) => db.prepare(sql).run(...args);
  const one = (sql: string, ...args: (string | number)[]) => db.prepare(sql).get(...args);
  const all = (sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args);
  let issued: ReturnType<typeof initialize>;
  try {
    issued = initialize(db, options.registration, options.bootstrap);
  } catch (error) {
    db.close();
    throw error;
  }
  const info = (): AccountInfo => {
    const { policy, expires } = settings(db);
    return {
      service: "agentboard2",
      relay: web.prefs().relay,
      ...(one("SELECT 1 FROM users")
        ? { registration: policy }
        : { registration: "bootstrap" as const, bootstrapExpiresAt: expires }),
    };
  };
  let running = 0;
  const attempts = new Map<string, number>();
  const throttle = (id: string, max: number) => {
    if ((attempts.get(id) ?? 0) >= max || attempts.size > 10000) deny("请求过于频繁，请稍后重试", 429);
    attempts.set(id, (attempts.get(id) ?? 0) + 1);
  };
  const web = webAdmin(db, options.relay, throttle);
  const clean = setInterval(() => {
    attempts.clear();
    for (const table of ["tickets", "sessions", "codes", "hosts", "registrations"])
      run("DELETE FROM " + table + " WHERE expires < ?", Date.now());
  }, minute).unref();
  async function api(action: string, input: Record<string, unknown>, token: string, adminWeb = false) {
    const field = (k: string, max = 200) => {
      const v = input[k];
      if (typeof v !== "string" || !v.trim() || v.length > max) deny("请检查输入 " + k, 400);
      return v.trim();
    };
    const emailField = () => {
      const email = field("email").toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) deny("请输入有效邮箱", 400);
      return email;
    };
    const consume = (purpose: string, value: string) =>
      run("DELETE FROM codes WHERE digest=? AND purpose=? AND expires>?", hash(value), purpose, Date.now()).changes ===
      1;
    if (action === "info") return info();
    if (action === "registration-status") {
      throttle("status", 600);
      return web.status(field("receipt"));
    }
    if (action === "register" || action === "apply" || action === "login") {
      const email = emailField(),
        device = field("device", 100);
      throttle("auth:" + email, 10);
      throttle("auth", 120);
      const pass = input.password;
      if (typeof pass !== "string" || pass.length < 12 || pass.length > 256) deny("密码需为 12–256 位", 400);
      if (running >= 4) deny("请稍后重试", 429);
      const user = one("SELECT * FROM users WHERE email=?", email);
      const salt = String(user?.salt ?? secret());
      running++;
      const result = await key(pass, salt).finally(() => running--);
      // Re-read state after the async password derivation, serialized with local admin commands.
      return transaction(db, () => {
        let recovery;
        const proof = String(input.proof ?? "").trim();
        if (action === "apply") {
          if (adminWeb || info().registration !== "approval") deny("注册方式已变更，请重新连接");
          throttle("apply", 20);
          return web.apply(email, field("name", 80), input.note ? field("note") : "", salt, result.toString("hex"));
        }
        if (action === "register") {
          const name = field("name", 80);
          const mode = info().registration;
          if (adminWeb && mode !== "bootstrap") deny("初始化已完成");
          if (mode === "bootstrap") {
            if (
              !run(
                "UPDATE account_settings SET digest=NULL,expires=NULL WHERE id=1 AND digest=? AND expires>?",
                hash(proof),
                Date.now(),
              ).changes
            )
              deny("管理员初始化凭证无效或已过期，请向部署者获取最新凭证");
          }
          if (mode === "approval") deny("需要提交注册申请，等待管理员审批");
          if (web.pending(email)) deny("该邮箱已有待审批申请");
          if (mode === "open" && proof) deny("注册方式已变更，请重新检测服务器");
          if (mode === "closed" || (mode === "invite" && !consume("invite", proof))) deny("未开放注册或邀请码无效");
          if (one("SELECT email FROM users WHERE email=?", email)) deny("该邮箱已注册");
          recovery = secret();
          run(
            "INSERT INTO users(email,name,salt,password,recovery,admin) VALUES(?,?,?,?,?,?)",
            email,
            name,
            salt,
            result.toString("hex"),
            hash(recovery),
            Number(mode === "bootstrap"),
          );
        } else {
          if (
            !user ||
            web.unavailable(email) ||
            (adminWeb && !user.admin) ||
            !one("SELECT 1 FROM users WHERE email=? AND salt=?", email, salt) ||
            !timingSafeEqual(result, Buffer.from(String(user.password), "hex"))
          )
            deny("邮箱或密码错误");
          if (hash(proof) !== user.recovery && !consume("login:" + email, proof))
            deny("需要已登录设备生成的验证码或恢复密钥");
        }
        if (action === "register") {
          run("INSERT INTO personal(email,id) VALUES(?,?)", email, randomUUID());
          web.audit(email, adminWeb ? "创建首个管理员" : "注册账号");
        }
        if (adminWeb) return { token: web.issue(email), recovery };
        const session = secret();
        run(
          "INSERT INTO sessions VALUES(?,?,?,?,?,?)",
          randomUUID(),
          email,
          hash(session),
          device,
          Date.now(),
          Date.now() + web.prefs().days * 1440 * minute,
        );
        return { token: session, recovery };
      });
    }
    if (action === "begin") {
      throttle("begin", 40);
      const email = emailField(),
        name = field("name", 100),
        publicKey = field("publicKey"),
        digest = field("digest");
      if (input.organizationId || input.workspaceId || !/^[a-f0-9]{64}$/.test(digest)) deny();
      const pending = code(),
        expires = Date.now() + 10 * minute;
      run(
        "INSERT INTO hosts(id,email,name,key,digest,code,expires,sync) VALUES(?,?,?,?,?,?,?,?)",
        randomUUID(),
        email,
        name,
        publicKey,
        digest,
        hash(pending),
        expires,
        Number(input.sync === true),
      );
      return { code: pending, expires };
    }
    const allowed = (host: Record<string, unknown>, email: string) => host.email === email;
    if (action === "references") {
      const principal = one(
        "SELECT email FROM sessions WHERE token=? AND expires>? UNION ALL SELECT email FROM hosts WHERE digest=? AND enabled=1 AND code IS NULL",
        hash(token),
        Date.now(),
        hash(token),
      );
      if (!principal || web.unavailable(String(principal.email))) deny("组织访问已失效", 401);
      const me = String(one("SELECT id FROM personal WHERE email=?", String(principal.email))?.id);
      return all(
        "SELECT o.id,o.name,o.revision,o.sources,c.catalog FROM organizations o LEFT JOIN org_catalogs c ON c.org=o.id WHERE o.owner=? OR o.id IN (SELECT org FROM memberships WHERE member=?)",
        me,
        me,
      ).map((o) => ({
        id: o.id,
        name: o.name,
        revision: o.revision,
        sources: JSON.parse(String(o.sources)),
        catalog: JSON.parse(String(o.catalog ?? '{"roles":[],"rosters":[]}')),
      }));
    }
    if (["poll", "heartbeat", "redeem", "check", "detach", "sync"].includes(action)) {
      const host = one("SELECT * FROM hosts WHERE digest=?", hash(token));
      if (!host) deny("绑定已失效", 401);
      if (action === "detach") {
        run("DELETE FROM hosts WHERE digest=?", hash(token));
        return {};
      }
      if (host.code)
        return action === "poll" && Number(host.expires) > Date.now() ? { pending: true } : deny("未完成授权");
      if (web.unavailable(String(host.email))) {
        if (action === "heartbeat") return { enabled: false };
        deny("账号不可用", 401);
      }
      if (action === "poll")
        return {
          id: host.id,
          email: host.email,
          relay: web.prefs().relay,
          workspaceId: one("SELECT id FROM personal WHERE email=?", String(host.email))?.id,
        };
      if (action === "sync") {
        run("UPDATE hosts SET sync=? WHERE digest=?", Number(input.enabled === true), hash(token));
        return {};
      }
      if (action === "heartbeat") {
        if (host.enabled)
          run("UPDATE hosts SET seen=? WHERE digest=?", input.online === true ? Date.now() : 0, hash(token));
        const user = one("SELECT revision,catalog FROM users WHERE email=?", String(host.email))!;
        return {
          enabled: !!host.enabled,
          relay: web.prefs().relay,
          revision: user.revision,
          ...(host.enabled && host.sync && user.revision !== input.revision
            ? { catalog: JSON.parse(String(user.catalog)) }
            : {}),
        };
      }
      const digest = hash(field("ticket")),
        now = Date.now();
      const ticket = one(
        "SELECT s.email,t.used FROM tickets t JOIN sessions s ON s.id=t.session WHERE t.digest=? AND t.host=? AND t.expires>? AND s.expires>?",
        digest,
        String(host.id),
        now,
        now,
      );
      if (
        !host.enabled ||
        !ticket ||
        !allowed(host, String(ticket.email)) ||
        Boolean(ticket.used) !== (action === "check")
      )
        deny();
      if (action === "redeem") run("UPDATE tickets SET used=1,expires=? WHERE digest=?", now + 1440 * minute, digest);
      return { owner: ticket.email === host.email };
    }
    const session = one("SELECT * FROM sessions WHERE token=? AND expires>?", hash(token), Date.now());
    if (!session) deny("请重新登录", 401);
    const email = String(session.email);
    const user = one("SELECT * FROM users WHERE email=?", email)!;
    // Existing installations get a permanent personal ID on first authenticated use.
    run("INSERT OR IGNORE INTO personal(email,id) VALUES(?,?)", email, randomUUID());
    const workspace = {
      kind: "personal" as const,
      email,
      id: String(one("SELECT id FROM personal WHERE email=?", email)!.id),
    };
    const me = workspace.id;
    if (action === "review-registration") {
      if (!user.admin) deny("需要系统管理员权限");
      return transaction(db, () => web.review(email, input));
    }
    if (action === "workspace") return workspace;
    if (action === "org-create") {
      if (!user.admin) deny("请联系系统管理员创建组织");
      const id = randomUUID();
      run("INSERT INTO organizations(id,owner,name) VALUES(?,?,?)", id, me, field("name", 80));
      web.audit(email, "创建组织", String(input.name));
      return { id };
    }
    if (action === "org-join") {
      throttle("join:" + email, 15);
      const value = field("code").toUpperCase();
      const purpose = String(one("SELECT purpose FROM codes WHERE digest=?", hash(value))?.purpose);
      if (!purpose.startsWith("org:") || !consume(purpose, value)) deny("组织邀请码无效或已过期");
      const id = purpose.slice(4);
      if (one("SELECT owner FROM organizations WHERE id=?", id)?.owner !== me)
        run("INSERT OR IGNORE INTO memberships VALUES(?,?)", id, me);
      web.audit(email, "加入组织", id);
      return { id };
    }
    if (action.startsWith("org-")) {
      const id = field("id");
      const org = one("SELECT * FROM organizations WHERE id=?", id);
      if (!org) deny();
      if (action === "org-leave") {
        if (org.owner === me) deny("所有者无法退出");
        run("DELETE FROM memberships WHERE org=? AND member=?", id, me);
        web.audit(email, "退出组织", id);
        return {};
      }
      if (org.owner !== me) deny("仅组织所有者可操作");
      if (action === "org-remove") {
        run("DELETE FROM memberships WHERE org=? AND member=?", id, field("member"));
        web.audit(email, "移除成员", id);
        return {};
      }
      if (action === "org-invite") {
        const value = code();
        run("INSERT INTO codes VALUES(?,?,?)", hash(value), "org:" + id, Date.now() + 10 * minute);
        web.audit(email, "生成组织邀请码", id);
        return { code: value };
      }
      if (action === "org-config") {
        const parsed = organizationChange.safeParse(input.change);
        if (!parsed.success) deny("请检查角色、团队名称及成员分工", 400);
        const change = parsed.data;
        const current = one("SELECT catalog FROM org_catalogs WHERE org=?", id);
        const catalog = accountCatalog.parse(
          current ? JSON.parse(String(current.catalog)) : { roles: [], rosters: [] },
        );
        if (change.op === "remove") {
          if (catalog.rosters.some((t) => t.members.some((m) => m.roleId === change.id)))
            deny("请先解除组织团队对该角色的引用");
          catalog.roles = catalog.roles.filter((r) => r.id !== change.id);
          catalog.rosters = catalog.rosters.filter((t) => t.id !== change.id);
        } else {
          const item = change.op === "role" ? change.role : change.roster;
          const items = change.op === "role" ? catalog.roles : catalog.rosters;
          if (item.id && !items.some((v) => v.id === item.id)) deny("此配置不属于当前组织");
          if (items.some((v) => v.name === item.name && v.id !== item.id)) deny("组织内已有同名配置");
          const key = item.id ?? randomUUID();
          if (change.op === "role") {
            const sources: OrgSource[] = JSON.parse(String(org.sources));
            for (const dependency of [...change.role.skills, ...change.role.servers]) {
              if (dependency.name === "$project") continue;
              if (
                (dependency.organizationId && dependency.organizationId !== id) ||
                !sources.some((s) => dependency.name.startsWith("@" + s.scope + "/"))
              )
                deny("组织角色只能绑定本组织能力或按工程匹配的 MCP");
            }
            catalog.roles = [...catalog.roles.filter((r) => r.id !== key), { ...change.role, id: key, shared: true }];
          } else {
            if (
              change.roster.members.some(
                (m, i) => m.needs.some((n) => n >= i) || (m.roleId && !catalog.roles.some((r) => r.id === m.roleId)),
              )
            )
              deny("团队只能引用本组织角色和前置任务");
            catalog.rosters = [
              ...catalog.rosters.filter((t) => t.id !== key),
              { ...change.roster, id: key, shared: true },
            ];
          }
        }
        const json = JSON.stringify(catalog);
        if (!accountCatalog.safeParse(catalog).success || Buffer.byteLength(json) > 1500000) deny("组织配置过大");
        if (typeof input.revision !== "number" || org.revision !== input.revision) deny("组织配置已变更，请刷新", 409);
        db.exec("BEGIN IMMEDIATE");
        try {
          if (
            !run("UPDATE organizations SET revision=revision+1 WHERE id=? AND revision=?", id, input.revision).changes
          )
            deny("请刷新", 409);
          run("INSERT OR REPLACE INTO org_catalogs VALUES(?,?)", id, json);
          web.audit(email, "更新组织配置", String(org.name));
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
        return {};
      }
      if (action !== "org-source" && action !== "org-drop") deny();
      const parsed = orgSource.safeParse(input.source);
      if (action === "org-source" && !parsed.success) deny("只允许不含凭据的 Git 仓库、命名空间和分支或标签");
      const scope = parsed.data?.scope ?? field("scope");
      const sources: OrgSource[] = JSON.parse(String(org.sources)).filter((s: OrgSource) => s.scope !== scope);
      if (action === "org-source" && parsed.data) sources.push(parsed.data);
      if (sources.length > 128) deny("组织能力源过多");
      if (
        typeof input.revision !== "number" ||
        !run(
          "UPDATE organizations SET sources=?,revision=revision+1 WHERE id=? AND revision=?",
          JSON.stringify(sources),
          id,
          input.revision,
        ).changes
      )
        deny("组织能力库已更新，请刷新", 409);
      return {};
    }
    if (action === "directory") {
      const hosts = all("SELECT * FROM hosts WHERE code IS NULL")
        .filter((h) => allowed(h, email))
        .map((h) => ({
          id: String(h.id),
          name: String(h.name),
          publicKey: String(h.key),
          enabled: !!h.enabled,
          online: !!h.enabled && Number(h.seen) > Date.now() - 35000,
          lastSeen: Number(h.seen),
          owner: true as const,
        }));
      return {
        workspace,
        ...(user.admin ? { registrations: web.registrations(), registration: info().registration } : {}),
        relay: web.prefs().relay,
        organizations: all(
          "SELECT * FROM organizations WHERE owner=? OR id IN (SELECT org FROM memberships WHERE member=?)",
          me,
          me,
        ).map((org) => ({
          id: String(org.id),
          name: String(org.name),
          owner: org.owner === me,
          revision: Number(org.revision),
          sources: JSON.parse(String(org.sources)),
          catalog: JSON.parse(
            String(
              one("SELECT catalog FROM org_catalogs WHERE org=?", String(org.id))?.catalog ??
                '{"roles":[],"rosters":[]}',
            ),
          ),
          members:
            org.owner === me
              ? all(
                  "SELECT p.id,u.name FROM memberships m JOIN personal p ON p.id=m.member JOIN users u ON u.email=p.email WHERE m.org=?",
                  String(org.id),
                ).map((row) => ({ id: String(row.id), name: String(row.name) }))
              : [],
        })),
        email,
        name: String(user.name),
        admin: !!user.admin,
        hosts,
        revision: Number(user.revision),
        catalog: JSON.parse(String(user.catalog)),
        sessions: all("SELECT id,name,created FROM sessions WHERE email=? AND expires>?", email, Date.now()).map(
          (s) => ({ id: String(s.id), name: String(s.name), created: Number(s.created), current: s.id === session.id }),
        ),
      } satisfies AccountDirectory;
    }
    if (action === "login-code" || action === "invite") {
      if (action === "invite" && (!user.admin || info().registration !== "invite")) deny();
      const value = code();
      run(
        "INSERT INTO codes VALUES(?,?,?)",
        hash(value),
        action === "invite" ? "invite" : "login:" + email,
        Date.now() + 10 * minute,
      );
      return { code: value };
    }
    if (action === "logout" || action === "revoke") {
      run("DELETE FROM sessions WHERE id=? AND email=?", action === "logout" ? String(session.id) : field("id"), email);
      return {};
    }
    if (action === "publish") {
      const parsed = accountCatalog.safeParse(input.catalog);
      if (!parsed.success) deny("无效配置", 400);
      const { roles, rosters } = parsed.data;
      const ids = new Set(roles.map((r) => r.id));
      if (
        new Set(roles.map((r) => r.name)).size !== roles.length ||
        new Set(rosters.map((t) => t.name)).size !== rosters.length
      )
        deny("存在同名角色或团队，请先改名");
      if (
        new Set([...roles, ...rosters].map((r) => r.id)).size !== roles.length + rosters.length ||
        rosters.some((t) =>
          t.members.some(
            (m, i) =>
              (m.roleId && !ids.has(m.roleId) && !/^org:[a-f0-9-]{36}:[a-f0-9-]{36}$/.test(m.roleId)) ||
              m.needs.some((n) => n >= i),
          ),
        )
      )
        deny("配置冲突或角色依赖不完整");
      if (
        typeof input.revision !== "number" ||
        !run(
          "UPDATE users SET revision=revision+1,catalog=? WHERE email=? AND revision=?",
          JSON.stringify(parsed.data),
          email,
          input.revision,
        ).changes
      )
        deny("账号配置已变更，请刷新", 409);
      return {};
    }
    if (action === "inspect" || action === "approve") {
      throttle("approve:" + email, 15);
      const pending = one(
        "SELECT * FROM hosts WHERE email=? AND code=? AND expires>?",
        email,
        hash(field("code").toUpperCase()),
        Date.now(),
      );
      if (!pending) deny("授权码无效或已过期");
      if (action === "approve") {
        if (field("id") !== pending.id) deny();
        run("UPDATE hosts SET enabled=1,code=NULL,expires=NULL WHERE id=?", String(pending.id));
      }
      return {
        name: pending.name,
        id: pending.id,
        fingerprint: hash(String(pending.key)).slice(0, 16),
        sync: !!pending.sync,
      };
    }
    const id = field("id");
    const host = one("SELECT * FROM hosts WHERE id=? AND code IS NULL", id);
    if (!host || !allowed(host, email)) deny();
    if (action === "ticket" && host.enabled) {
      const ticket = secret();
      run("INSERT INTO tickets VALUES(?,?,?,?,0)", hash(ticket), id, String(session.id), Date.now() + minute);
      return { ticket };
    }
    if (host.email !== email) deny();
    if (action === "remove") run("DELETE FROM hosts WHERE id=?", id);
    else if (action === "disable" || action === "enable") {
      run("UPDATE hosts SET enabled=? WHERE id=?", Number(action === "enable"), id);
      if (action === "disable") run("DELETE FROM tickets WHERE host=?", id);
    } else deny();
    return {};
  }
  const server = createServer(async (req, res) => {
    if (req.url?.startsWith("/admin")) {
      try {
        await web.handle(req, res, info, (op, body) => api(op, body, "", true));
      } catch (error) {
        const expected = error instanceof AdminError || error instanceof Failure;
        res.writeHead(expected ? error.status : 400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: expected ? error.message : "操作失败，请检查请求" }));
      }
      return;
    }
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
    res.setHeader("Access-Control-Allow-Methods", "POST,OPTIONS");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    try {
      if (
        req.method !== "POST" ||
        !req.url?.startsWith("/api/v1/") ||
        !req.headers["content-type"]?.startsWith("application/json")
      )
        deny();
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) deny("请求过大", 413);
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (!body || typeof body !== "object") deny();
      res.end(
        JSON.stringify(await api(req.url.slice(8), body, req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? "")),
      );
    } catch (e) {
      res.statusCode = e instanceof Failure ? e.status : 400;
      res.end(JSON.stringify({ error: e instanceof Failure || e instanceof AdminError ? e.message : "请求失败" }));
    }
  });
  server.once("listening", () => {
    if (info().registration === "bootstrap") {
      if (issued && !options.bootstrap) {
        if (options.onBootstrap) options.onBootstrap(issued);
        else if (process.stdout.isTTY) console.log(bootstrapMessage(issued));
        else
          console.log(
            "等待首个管理员。为避免凭证进入日志，请在服务器交互终端运行 node account-server.mjs admin bootstrap。",
          );
      } else console.log("等待首个管理员。凭证遗失或过期时，请在服务器上运行 admin bootstrap。");
    }
    issued = undefined;
  });
  server.once("close", () => {
    clearInterval(clean);
    db.close();
  });
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.umask(0o077);
  const env = process.env;
  const file = resolve(env.AB2_ACCOUNT_DB ?? "accounts.db");
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === "--help" || command === "help" || (command === "admin" && (!args.length || args[0] === "--help")))
      console.log(usage);
    else if (command === "admin") console.log(await administer(file, args));
    else {
      if ((command && command !== "serve") || args.length) throw Error(usage);
      const server = accountServer({
        file,
        bootstrap: env.AB2_BOOTSTRAP,
        registration: env.AB2_REGISTRATION as Policy | undefined,
        relay: env.AB2_RELAY_URL ?? "",
      });
      server.listen(Number(env.AB2_ACCOUNT_PORT ?? 4080), env.AB2_ACCOUNT_BIND ?? "127.0.0.1", () =>
        console.log("AgentBoard2 account service listening"),
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : "操作失败");
    process.exitCode = 1;
  }
}
