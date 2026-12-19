import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { IncomingMessage, ServerResponse } from "node:http";
import { orgSource, type OrgSource, accountOrigin, type AccountInfo } from "@agentboard2/protocol";
import { hash, secret, key, transaction, settings } from "./account-admin.js";
import { adminBrowser } from "./admin-browser.js";
import { adminStyles } from "./admin-styles.js";

export class AdminError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}
const minute = 60000;
type Input = Record<string, unknown>;
function field(body: Input, name: string, max = 200) {
  const v = body[name];
  if (typeof v !== "string" || !v.trim() || v.length > max) throw new AdminError("请检查输入内容");
  return v.trim();
}
export function webAdmin(db: DatabaseSync, defaultRelay: string, throttle: (k: string, max: number) => void) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS web_sessions(digest TEXT PRIMARY KEY,email TEXT REFERENCES users(email),expires INTEGER);
 CREATE TABLE IF NOT EXISTS user_status(email TEXT PRIMARY KEY REFERENCES users(email),disabled INTEGER DEFAULT 0,pending INTEGER DEFAULT 0,link TEXT UNIQUE,expires INTEGER);
 CREATE TABLE IF NOT EXISTS web_preferences(id INTEGER PRIMARY KEY CHECK(id=1),relay TEXT,days INTEGER DEFAULT 30);
 INSERT OR IGNORE INTO web_preferences(id) VALUES(1);
 CREATE TABLE IF NOT EXISTS admin_audit(id INTEGER PRIMARY KEY,at INTEGER,actor TEXT,event TEXT,target TEXT);
 CREATE TABLE IF NOT EXISTS registrations(
   id TEXT PRIMARY KEY,email TEXT NOT NULL,name TEXT,note TEXT,created INTEGER,expires INTEGER,
   receipt TEXT UNIQUE,salt TEXT,password TEXT,recovery TEXT,state TEXT DEFAULT 'pending',reason TEXT DEFAULT '');
 CREATE UNIQUE INDEX IF NOT EXISTS pending_email ON registrations(email) WHERE state='pending';
 CREATE TRIGGER IF NOT EXISTS admin_credentials_changed AFTER UPDATE OF password ON users
 BEGIN DELETE FROM web_sessions WHERE email=NEW.email; END;
 `);
  const one = (sql: string, ...args: (string | number)[]) => db.prepare(sql).get(...args);
  const all = (sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args);
  const run = (sql: string, ...args: (string | number)[]) => db.prepare(sql).run(...args);
  const prefs = () => {
    const row = one("SELECT * FROM web_preferences")!;
    return { relay: String(row.relay || defaultRelay), days: Number(row.days) };
  };
  const audit = (actor: string, event: string, target = "") =>
    run("INSERT INTO admin_audit(at,actor,event,target) VALUES(?,?,?,?)", Date.now(), actor, event, target);
  const unavailable = (email: string) =>
    !!one("SELECT 1 FROM user_status WHERE email=? AND (disabled=1 OR pending=1)", email);
  const issue = (email: string) => {
    const token = secret();
    run("INSERT INTO web_sessions VALUES(?,?,?)", hash(token), email, Date.now() + 30 * minute);
    audit(email, "登录管理后台");
    return token;
  };
  const queryUser = (email: string) =>
    one(
      "SELECT u.email,u.admin,p.id,s.disabled,s.pending FROM users u LEFT JOIN personal p ON u.email=p.email LEFT JOIN user_status s ON s.email=u.email WHERE u.email=?",
      email,
    );
  const profile = (email: string) => {
    if (!queryUser(email) || one("SELECT 1 FROM user_status WHERE email=? AND disabled=1", email))
      throw new AdminError("用户不存在或已停用");
    run("INSERT OR IGNORE INTO personal VALUES(?,?)", email, randomUUID());
    return String(queryUser(email)!.id);
  };
  const week = 7 * 1440 * minute;
  const pending = (email: string) =>
    !!one("SELECT 1 FROM registrations WHERE state='pending' AND email=? AND expires>?", email, Date.now());
  const registrations = () =>
    all(
      "SELECT id,email,name,note,created FROM registrations WHERE state='pending' AND expires>? ORDER BY created",
      Date.now(),
    ).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      email: String(r.email),
      note: String(r.note),
      created: Number(r.created),
    }));
  function apply(email: string, name: string, note: string, salt: string, password: string) {
    run("DELETE FROM registrations WHERE expires<=?", Date.now());
    if (pending(email) || queryUser(email)) throw new AdminError("邮箱已注册或正在审批中");
    if (Number(one("SELECT COUNT(*) n FROM registrations WHERE state='pending'")?.n) >= 500)
      throw new AdminError("待审批申请过多，请联系管理员");
    const receipt = secret(),
      now = Date.now();
    run(
      "INSERT INTO registrations(id,email,name,note,created,expires,receipt,salt,password) VALUES(?,?,?,?,?,?,?,?,?)",
      randomUUID(),
      email,
      name,
      note,
      now,
      now + week,
      hash(receipt),
      salt,
      password,
    );
    return { receipt };
  }
  function status(receipt: string) {
    const row = one("SELECT state,reason FROM registrations WHERE receipt=? AND expires>?", hash(receipt), Date.now());
    if (!row) throw new AdminError("申请记录已过期或无效，请登录或重新申请");
    return row;
  }
  // Both the admin cookie and the desktop session routes wrap decisions in a transaction.
  function review(actor: string, input: Input) {
    const id = field(input, "id"),
      decision = field(input, "decision");
    const row = one("SELECT * FROM registrations WHERE id=? AND state='pending' AND expires>?", id, Date.now());
    if (!row) throw new AdminError("申请已处理或过期");
    const email = String(row.email);
    let reason = "";
    if (decision === "approved") {
      if (queryUser(email)) throw new AdminError("邮箱已存在");
      const member = randomUUID();
      run(
        "INSERT INTO users(email,name,salt,password,admin) VALUES(?,?,?,?,0)",
        email,
        String(row.name),
        String(row.salt),
        String(row.password),
      );
      run("INSERT INTO personal(email,id) VALUES(?,?)", email, member);
      if (input.org) {
        const org = field(input, "org");
        if (!one("SELECT 1 FROM organizations WHERE id=?", org)) throw new AdminError("组织不存在");
        run("INSERT INTO memberships(org,member) VALUES(?,?)", org, member);
        audit(actor, "添加成员", org + " · " + email);
      }
    } else if (decision === "rejected") {
      reason = input.reason ? field(input, "reason") : "";
    } else throw new AdminError("无效审批操作");
    run(
      "UPDATE registrations SET state=?,reason=?,expires=?,salt=NULL,password=NULL,recovery=NULL,note=NULL WHERE id=?",
      decision,
      reason,
      Date.now() + week,
      id,
    );
    audit(actor, decision === "approved" ? "通过注册" : "拒绝注册", email);
    return {};
  }
  function dashboard(actor: string) {
    return {
      actor,
      ...prefs(),
      registrations: registrations(),
      registration: settings(db).policy,
      users: all(
        `SELECT u.email,u.name,u.admin,p.id,COALESCE(s.pending,0) pending,COALESCE(s.disabled,0) disabled,
    (SELECT COUNT(*) FROM sessions WHERE email=u.email AND expires>?) devices
    FROM users u LEFT JOIN personal p ON p.email=u.email LEFT JOIN user_status s ON s.email=u.email ORDER BY u.rowid DESC`,
        Date.now(),
      ),
      orgs: all("SELECT id,name,owner,revision,sources FROM organizations ORDER BY rowid DESC").map(o=>({...o,sources:JSON.parse(String(o.sources))})),
      members: all("SELECT org,member FROM memberships"),
      events: all("SELECT at,actor,event,target FROM admin_audit ORDER BY id DESC LIMIT 200"),
      online: Number(
        one(
          "SELECT COUNT(*) n FROM hosts h WHERE enabled=1 AND seen>? AND NOT EXISTS(SELECT 1 FROM user_status s WHERE s.email=h.email AND s.disabled=1)",
          Date.now() - 30000,
        )?.n,
      ),
      hosts: Number(one("SELECT COUNT(*) n FROM hosts WHERE code IS NULL")?.n),
    };
  }
  function change(actor: string, op: string, input: Input) {
    if (op === "review-registration") return review(actor, input);
    if (op === "settings") {
      const mode = field(input, "registration"),
        relay = field(input, "relay", 512),
        days = Number(input.days);
      if (!["approval", "closed", "invite", "open"].includes(mode) || !Number.isInteger(days) || days < 1 || days > 90)
        throw new AdminError("请检查注册策略与登录有效期");
      if (!/^wss?:/.test(relay) || !accountOrigin.safeParse(relay.replace(/^ws(s?):/, "http$1:")).success)
        throw new AdminError("请填写 WSS 地址，不含路径。明文连接仅允许本机调试");
      run("UPDATE account_settings SET policy=?", mode);
      run("UPDATE web_preferences SET relay=?,days=?", relay, days);
      audit(actor, "更新系统设置", mode + " · " + relay + " · " + days + " 天");
      return {};
    }
    if (["create-user", "enable", "disable", "link"].includes(op)) {
      const email = field(input, "email").toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AdminError("邮箱格式不正确");
      if (op === "create-user") {
        if (pending(email)) throw new AdminError("请先处理该邮箱的注册申请");
        if (queryUser(email)) throw new AdminError("邮箱已存在");
        run(
          "INSERT INTO users(email,name,salt,password,admin) VALUES(?,?,?,?,0)",
          email,
          field(input, "name", 80),
          secret(),
          hash(secret()) + hash(secret()),
        );
        run("INSERT INTO user_status(email,pending) VALUES(?,1)", email);
        profile(email);
      }
      const user = queryUser(email);
      if (!user || user.admin) throw new AdminError("无法对管理员或不存在的账号执行此操作");
      run("INSERT OR IGNORE INTO user_status(email) VALUES(?)", email);
      if (op === "disable" || op === "enable") {
        if (op === "disable" && one("SELECT 1 FROM organizations WHERE owner=?", String(user.id)))
          throw new AdminError("请先移交该用户负责的组织");
        run("UPDATE user_status SET disabled=?,link=NULL,expires=NULL WHERE email=?", Number(op === "disable"), email);
        if (op === "disable") {
          run("DELETE FROM sessions WHERE email=?", email);
          run("DELETE FROM codes WHERE purpose=?", "login:" + email);
          run("DELETE FROM hosts WHERE email=? AND code IS NOT NULL", email);
        }
        audit(actor, op === "disable" ? "停用用户" : "启用用户", email);
        return {};
      }
      if (user.disabled) throw new AdminError("请先启用用户");
      const link = secret();
      run(
        "UPDATE user_status SET link=?,expires=? WHERE email=?",
        hash(user.pending ? link : "reset:" + link),
        Date.now() + 30 * minute,
        email,
      );
      audit(actor, op === "create-user" ? "创建用户" : user.pending ? "重发激活链接" : "签发重置链接", email);
      return { link, pending: !!user.pending };
    }
    if (op === "create-org") {
      const id = randomUUID(),
        name = field(input, "name", 80),
        email = field(input, "email").toLowerCase();
      run("INSERT INTO organizations(id,name,owner) VALUES(?,?,?)", id, name, profile(email));
      audit(actor, "创建组织", name + " · " + email);
      return { id };
    }
    const id = field(input, "id"),
      org = one("SELECT owner,name,revision,sources FROM organizations WHERE id=?", id);
    if (!org) throw new AdminError("组织不存在");
    const name = String(org.name);
    if (op === "git-source" || op === "git-drop") {
      const parsed = orgSource.safeParse({ kind:"git", location:field(input,"location",2048), ref:input.ref||undefined });
      if (!parsed.success) throw new AdminError("请检查分支及不含凭据的 HTTPS 或 SSH 仓库地址");
      const {location,ref} = parsed.data;
      const sources: OrgSource[] = JSON.parse(String(org.sources));
      const next = sources.filter(s => s.location !== location || s.ref !== ref);
      if (op === "git-source") {
        if(next.length !== sources.length) throw new AdminError("该仓库和版本已添加");
        next.push(parsed.data);
        if(next.length>128) throw new AdminError("组织来源过多");
      } else if(next.length===sources.length) throw new AdminError("来源不存在");
      if(String(input.revision)!==String(org.revision)) throw new AdminError("组织来源已更新，请刷新",409);
      run("UPDATE organizations SET sources=?,revision=revision+1 WHERE id=?",JSON.stringify(next),id);
      audit(actor,op==="git-drop"?"撤下 Git 来源":"设置 Git 来源",name+" · "+location+" · "+(ref||"HEAD"));
      return {};
    }
    if (op === "dissolve") {
      if (input.confirm !== name) throw new AdminError("请输入完整组织名称");
      run("DELETE FROM codes WHERE purpose=?", "org:" + id);
      run("DELETE FROM memberships WHERE org=?", id);
      run("DELETE FROM org_catalogs WHERE org=?", id);
      run("DELETE FROM organizations WHERE id=?", id);
      audit(actor, "解散组织", name);
      return {};
    }
    if (op === "rename") {
      const next = field(input, "name", 80);
      run("UPDATE organizations SET name=?,revision=revision+1 WHERE id=?", next, id);
      audit(actor, "重命名组织", name + " → " + next);
      return {};
    }
    if (!["add", "remove", "transfer"].includes(op)) throw new AdminError("不支持的操作");
    const email = field(input, "email").toLowerCase();
    const member = op === "remove" ? String(queryUser(email)?.id) : profile(email);
    if (member === org.owner) throw new AdminError("不能对当前所有者执行此操作");
    if (op === "transfer") {
      run("DELETE FROM memberships WHERE org=? AND member=?", id, member);
      run("INSERT OR IGNORE INTO memberships VALUES(?,?)", id, String(org.owner));
      run("UPDATE organizations SET owner=?,revision=revision+1 WHERE id=?", member, id);
      run("DELETE FROM codes WHERE purpose=?", "org:" + id);
    } else if (op === "add") {
      if (!run("INSERT OR IGNORE INTO memberships VALUES(?,?)", id, member).changes)
        throw new AdminError("已是组织成员");
    } else if (!run("DELETE FROM memberships WHERE org=? AND member=?", id, member).changes)
      throw new AdminError("该成员已移除");
    audit(actor, op === "transfer" ? "移交组织" : op === "add" ? "添加成员" : "移除成员", name + " · " + email);
    return {};
  }

  let hashing = 0;
  async function activate(input: Input) {
    throttle("activation", 60);
    const link = field(input, "link"),
      password = input.password;
    const lookup = () =>
      one(
        "SELECT s.email,s.pending FROM user_status s WHERE s.link=CASE WHEN s.pending=1 THEN ? ELSE ? END AND s.disabled=0 AND s.expires>?",
        hash(link),
        hash("reset:" + link),
        Date.now(),
      );
    const initial = lookup();
    if (!initial) throw new AdminError("链接已失效，请联系管理员重新签发");
    if (input.action === "inspect-link") return { email: initial.email, pending: !!initial.pending };
    if (typeof password !== "string" || password.length < 12 || password.length > 256)
      throw new AdminError("密码应为 12–256 位");
    if (hashing >= 3) throw new AdminError("请稍后重试", 429);
    const salt = secret();
    hashing++;
    const result = await key(password, salt).finally(() => hashing--);
    return transaction(db, () => {
      const current = lookup();
      if (!current) throw new AdminError("链接已失效");
      const email = String(current.email);
      // A reset link alone now authorizes password replacement. Require fresh host consent.
      if (!current.pending) run("DELETE FROM hosts WHERE email=?", email);
      run("UPDATE users SET salt=?,password=?,recovery=NULL WHERE email=?", salt, result.toString("hex"), email);
      run("UPDATE user_status SET pending=0,link=NULL,expires=NULL WHERE email=?", email);
      run("DELETE FROM sessions WHERE email=?", email);
      run("DELETE FROM codes WHERE purpose=?", "login:" + email);
      audit(email, current.pending ? "激活账号" : "重置登录凭证");
      return {};
    });
  }
  async function handle(
    req: IncomingMessage,
    res: ServerResponse,
    info: () => AccountInfo,
    auth: (action: string, input: Input) => Promise<unknown>,
  ) {
    const path = req.url?.split("?")[0];
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    const send = (type: string, body: string) => {
      res.setHeader("Content-Type", type + "; charset=utf-8");
      res.end(body);
    };
    const json = (body: unknown) => send("application/json", JSON.stringify(body));
    if (req.method === "GET") {
      if (path === "/admin/style.css") return send("text/css", adminStyles);
      if (path === "/admin/app.js") return send("application/javascript", "(" + adminBrowser.toString() + ")();");
      if (["/admin", "/admin/", "/admin/activate"].includes(path!))
        return send(
          "text/html",
          '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>AgentBoard2 · 管理后台</title><link rel="stylesheet" href="/admin/style.css"><body><main id="app">正在连接账号服务…</main><script src="/admin/app.js"></script></body></html>',
        );
    }
    if (path !== "/admin/api" || req.method !== "POST") throw new AdminError("页面不存在", 404);
    const origin = req.headers.origin;
    if (
      !origin ||
      !accountOrigin.safeParse(origin).success ||
      new URL(origin).host !== req.headers.host ||
      req.headers["x-ab2-admin"] !== "1" ||
      !req.headers["content-type"]?.startsWith("application/json")
    )
      throw new AdminError("请通过同源 HTTPS 页面访问后台", 403);
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 16384) throw new AdminError("请求过大", 413);
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString()) as Input;
    const op = field(body, "action");
    const token = req.headers.cookie?.match(/(?:^|;\s*)ab2admin=([\w-]+)/)?.[1] ?? "";
    const cookie = (value: string) =>
      res.setHeader(
        "Set-Cookie",
        "ab2admin=" +
          value +
          "; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=" +
          (value ? 1800 : 0) +
          (origin.startsWith("https:") ? "; Secure" : ""),
      );
    run("DELETE FROM web_sessions WHERE expires<=?", Date.now());
    if (op === "inspect-link" || op === "activate") return json(await activate(body));
    if (op === "root") {
      throttle("root", 20);
      if (
        info().registration !== "bootstrap" ||
        body.email !== "root" ||
        !one(
          "SELECT 1 FROM account_settings WHERE digest=? AND expires>?",
          hash(field(body, "proof", 4096)),
          Date.now(),
        )
      )
        throw new AdminError("初始化凭证无效或已过期", 403);
      return json({});
    }
    if (op === "bootstrap" || op === "login") {
      const result = (await auth(op === "bootstrap" ? "register" : "login", { ...body, device: "Web 管理后台" })) as {
        token: string;
      };
      cookie(result.token);
      return json({});
    }
    if (op === "logout") {
      run("DELETE FROM web_sessions WHERE digest=?", hash(token));
      cookie("");
      return json({});
    }
    const admin = one(
      "SELECT w.email FROM web_sessions w JOIN users u ON w.email=u.email WHERE w.digest=? AND u.admin=1 AND w.expires>?",
      hash(token),
      Date.now(),
    );
    if (!admin) {
      if (op === "state") return json({ bootstrap: info().registration === "bootstrap" });
      throw new AdminError("请重新登录管理员账号", 401);
    }
    const actor = String(admin.email);
    if (op === "state") return json(dashboard(actor));
    return json(transaction(db, () => change(actor, op, body)));
  }
  return { handle, prefs, issue, audit, unavailable, apply, registrations, pending, status, review };
}
