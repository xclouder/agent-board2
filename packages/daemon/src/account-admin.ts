import { createHash, randomBytes, scrypt } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const secret = () => randomBytes(32).toString("base64url");
export function key(password: string, salt: string) {
  return new Promise<Buffer>((ok, fail) =>
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (err, out) =>
      err ? fail(err) : ok(out),
    ),
  );
}
export type Policy = "approval" | "invite" | "open" | "closed";
const policies = ["approval", "invite", "open", "closed"];
const lifetime = 30 * 60_000;
export function transaction<T>(db: DatabaseSync, fn: () => T) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
export function settings(db: DatabaseSync) {
  const row = db.prepare("SELECT COALESCE(policy,fallback) AS policy,expires FROM account_settings WHERE id=1").get();
  if (!row || !policies.includes(String(row.policy))) throw Error("请先使用新版账号服务启动并初始化数据库");
  return { policy: row.policy as Policy, expires: Number(row.expires) };
}
function issue(db: DatabaseSync, credential = secret()) {
  if (db.prepare("SELECT 1 FROM users LIMIT 1").get()) throw Error("管理员已创建，不可重新初始化");
  if (credential.length < 24 || credential.trim() !== credential)
    throw Error("AB2_BOOTSTRAP 需要至少 24 字符且首尾不能有空白");
  const expires = Date.now() + lifetime;
  db.prepare("UPDATE account_settings SET digest=?,expires=? WHERE id=1").run(hash(credential), expires);
  return { credential, expires };
}
export function initialize(db: DatabaseSync, fallback: Policy = "approval", bootstrap?: string) {
  return transaction(db, () => {
    db.exec(
      "CREATE TABLE IF NOT EXISTS account_settings(id INTEGER PRIMARY KEY CHECK(id=1),fallback TEXT NOT NULL,policy TEXT,digest TEXT,expires INTEGER)",
    );
    const first = db.prepare("INSERT OR IGNORE INTO account_settings(id,fallback) VALUES(1,?)").run(fallback).changes;
    db.prepare("UPDATE account_settings SET fallback=? WHERE id=1").run(fallback);
    if (first && !db.prepare("SELECT 1 FROM users LIMIT 1").get()) return issue(db, bootstrap || undefined);
  });
}
export function bootstrapMessage(value: { credential: string; expires: number }) {
  return (
    "管理员初始化凭证：" +
    value.credential +
    "\n有效期 30 分钟，截止 " +
    new Date(value.expires).toISOString() +
    "。仅显示一次。\n打开账号服务 /admin，使用 root 和初始化凭证创建管理员，也可在 AgentBoard2「多设备互联」初始化。"
  );
}
export const usage = `node account-server.mjs [serve]
node account-server.mjs admin status
node account-server.mjs admin bootstrap [--output <新文件>]
node account-server.mjs admin reset-admin <邮箱> --confirm [--output <新文件>]
node account-server.mjs admin registration [approval|invite|open|closed|default]
通过 AB2_ACCOUNT_DB 指定已初始化的账号数据库。default 取消策略覆盖，恢复服务启动配置。
bootstrap 立即替换旧凭证。reset-admin 重置密码及恢复密钥，注销该账号所有会话。`;

export async function administer(file: string, args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { confirm: { type: "boolean" }, output: { type: "string" } },
  });
  const [op, value] = positionals;
  if (
    positionals.length > 2 ||
    !["status", "bootstrap", "reset-admin", "registration"].includes(op) ||
    (["status", "bootstrap"].includes(op) && value !== undefined) ||
    (values.confirm && op !== "reset-admin") ||
    (values.output !== undefined && !["bootstrap", "reset-admin"].includes(op))
  )
    throw Error(usage);
  if (!existsSync(file)) throw Error("找不到账号数据库，请检查 AB2_ACCOUNT_DB 并先启动服务");
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000");
    const current = settings(db);
    if (op === "status") {
      const ready = !!db.prepare("SELECT 1 FROM users LIMIT 1").get();
      return (
        "数据库：" +
        file +
        "\n注册策略：" +
        current.policy +
        "\n" +
        (ready
          ? "管理员已创建"
          : current.expires > Date.now()
            ? "等待初始化，截止 " + new Date(current.expires).toISOString()
            : "初始化凭证已过期，请执行 admin bootstrap")
      );
    }
    if (op === "registration") {
      if (value !== undefined) {
        if (value !== "default" && !policies.includes(value))
          throw Error("注册策略仅支持 approval、invite、open、closed、default");
        db.prepare("UPDATE account_settings SET policy=? WHERE id=1").run(value === "default" ? null : value);
      }
      return "注册策略：" + settings(db).policy;
    }
    if (!values.output && !process.stdout.isTTY) throw Error("请在交互终端操作，或通过 --output 指定受保护的新文件");
    function deliver(message: string) {
      if (!values.output) return message;
      writeFileSync(values.output, message + "\n", { flag: "wx", mode: 0o600 });
      return "凭证已写入指定文件，请安全保存并及时移除该文件。";
    }
    if (op === "bootstrap") return transaction(db, () => deliver(bootstrapMessage(issue(db))));
    if (!value || !values.confirm) throw Error("请指定管理员邮箱并使用 --confirm 确认重置密码、恢复密钥和注销全部会话");
    const email = value.trim().toLowerCase();
    const password = secret(),
      recovery = secret(),
      salt = secret();
    const derived = await key(password, salt);
    return transaction(db, () => {
      const changed = db
        .prepare("UPDATE users SET salt=?,password=?,recovery=? WHERE email=? AND admin=1")
        .run(salt, derived.toString("hex"), hash(recovery), email);
      if (!changed.changes) throw Error("未找到该管理员");
      db.prepare("DELETE FROM sessions WHERE email=?").run(email);
      db.prepare("DELETE FROM codes WHERE purpose=?").run("login:" + email);
      return deliver(
        "已重置管理员凭证，所有旧登录会话已撤销。请安全保存以下信息。\n新密码：" +
          password +
          "\n新恢复密钥：" +
          recovery,
      );
    });
  } finally {
    db.close();
  }
}
