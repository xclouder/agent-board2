import { expect, test } from "vitest";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { accountRequest, type AccountInfo, type AccountLogin, type AccountDirectory } from "@agentboard2/protocol";
import { accountServer } from "../packages/daemon/src/account-server.js";
import { administer } from "../packages/daemon/src/account-admin.js";

test("bootstrap expiry, rotation, restart, policy changes and admin recovery preserve identity", async () => {
  const root = mkdtempSync(join(tmpdir(), "ab2-admin-"));
  const file = join(root, "accounts.db"),
    output = join(root, "init.txt"),
    reset = join(root, "reset.txt");
  const issued: { credential: string; expires: number }[] = [];
  const make = () => accountServer({ file, relay: "ws://127.0.0.1:4090", onBootstrap: (v) => issued.push(v) });
  const cli = (...args: string[]) => administer(file, args);
  let server = make();
  let url = "";
  async function listen() {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error();
    url = "http://127.0.0.1:" + addr.port;
  }
  async function close() {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
  const info = () => accountRequest<AccountInfo>(url, "info");
  const request = { email: "admin@example.com", password: randomUUID(), name: "Admin", device: "Desktop" };
  const register = (proof: string, email = request.email) =>
    accountRequest<AccountLogin>(url, "register", { ...request, email, proof });
  try {
    await listen();
    expect(issued).toHaveLength(1);
    const initial = issued[0];
    expect(initial.expires - Date.now()).toBeGreaterThan(29 * 60000);
    expect(initial.expires - Date.now()).toBeLessThanOrEqual(30 * 60000);
    expect((await info()).bootstrapExpiresAt).toBe(initial.expires);
    expect(JSON.stringify(await info())).not.toContain(initial.credential);
    expect(readFileSync(file).includes(initial.credential)).toBe(false);
    await close();
    server = make();
    await listen();
    expect(issued).toHaveLength(1);
    const db = new DatabaseSync(file);
    try {
      db.exec("UPDATE account_settings SET expires=0");
    } finally {
      db.close();
    }
    await expect(register(initial.credential)).rejects.toThrow("过期");
    expect(await cli("status")).toContain("过期");
    await cli("bootstrap", "--output", output);
    const proof = readFileSync(output, "utf8").split("\n")[0].split("：")[1];
    await expect(register(initial.credential)).rejects.toThrow("初始化");
    await expect(cli("bootstrap", "--output", output)).rejects.toThrow();
    const owner = await register(proof);
    expect((await info()).registration).toBe("approval");
    await expect(cli("bootstrap", "--output", reset)).rejects.toThrow("已创建");
    const directory = (token: string) => accountRequest<AccountDirectory>(url, "directory", {}, token);
    const original = await directory(owner.token);
    expect(original.admin).toBe(true);
    await cli("registration", "open");
    const other = await register("", "other@example.com");
    expect((await directory(other.token)).admin).toBe(false);
    await expect(cli("registration", "invalid")).rejects.toThrow();
    await cli("registration", "closed");
    await close();
    server = make();
    await listen();
    expect(issued).toHaveLength(1);
    expect((await info()).registration).toBe("closed");
    await expect(register("", "third@example.com")).rejects.toThrow("未开放");
    await cli("registration", "default");
    expect((await info()).registration).toBe("approval");
    const code = (await accountRequest<{ code: string }>(url, "login-code", {}, owner.token)).code;
    await expect(cli("reset-admin", request.email, "--output", reset)).rejects.toThrow("confirm");
    await expect(cli("reset-admin", "other@example.com", "--confirm", "--output", reset)).rejects.toThrow("管理员");
    await expect(cli("reset-admin", request.email, "--confirm", "--output", output)).rejects.toThrow();
    expect((await directory(owner.token)).admin).toBe(true);
    await cli("reset-admin", request.email, "--confirm", "--output", reset);
    await expect(directory(owner.token)).rejects.toThrow();
    expect((await directory(other.token)).admin).toBe(false);
    const [, pw, rec] = readFileSync(reset, "utf8").split("\n");
    const login = (password: string, proof: string) =>
      accountRequest<AccountLogin>(url, "login", { ...request, password, proof });
    const password = pw.split("：")[1];
    await expect(login(request.password, owner.recovery!)).rejects.toThrow("密码");
    await expect(login(password, code)).rejects.toThrow("验证码");
    await expect(login(password, owner.recovery!)).rejects.toThrow("验证码");
    const fresh = await login(password, rec.split("：")[1]);
    expect((await directory(fresh.token)).workspace).toEqual(original.workspace);
  } finally {
    if (server.listening) await close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("registration approval requires admin, a live application and an atomic decision", async () => {
  const root = mkdtempSync(join(tmpdir(), "ab2-approval-"));
  const file = join(root, "accounts.db");
  const bootstrap = randomUUID();
  const service = accountServer({ file, relay: "wss://relay.example.com", bootstrap });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  const address = service.address();
  if (!address || typeof address === "string") throw Error();
  const url = "http://127.0.0.1:" + address.port;
  const data = { email: "member@example.com", name: "Member", password: randomUUID(), device: "PC" };
  try {
    const apply = () => accountRequest<{ receipt: string; recovery: string }>(url, "apply", data);
    await expect(apply()).rejects.toThrow();
    const admin = await accountRequest<AccountLogin>(url, "register", {
      ...data,
      email: "root@example.com",
      proof: bootstrap,
    });
    const queue = async () =>
      (await accountRequest<AccountDirectory>(url, "directory", {}, admin.token)).registrations!;
    const review = (id: string, decision: string, token = admin.token, org = "") =>
      accountRequest(url, "review-registration", { id, decision, org }, token);
    const check = (receipt: string) => accountRequest(url, "registration-status", { receipt });
    const one = await apply();
    expect(one).not.toHaveProperty("token");
    await expect(apply()).rejects.toThrow("审批");
    await expect(accountRequest(url, "register", data)).rejects.toThrow("审批");
    const login = (proof: string) => accountRequest<AccountLogin>(url, "login", { ...data, proof });
    await expect(login(one.recovery)).rejects.toThrow();
    const [r] = await queue();
    expect(Object.keys(r).sort()).toEqual(["created", "email", "id", "name", "note"]);
    await expect(check(r.id)).rejects.toThrow();
    await expect(review(r.id, "approved", "")).rejects.toThrow();
    await expect(review(r.id, "approved", admin.token, "missing")).rejects.toThrow("组织");
    expect(await check(one.receipt)).toMatchObject({ state: "pending" });
    await review(r.id, "rejected");
    expect(await check(one.receipt)).toMatchObject({ state: "rejected" });
    await expect(login(one.recovery)).rejects.toThrow();
    const second = await apply();
    const [s] = await queue();
    const db = new DatabaseSync(file);
    try {
      db.prepare("UPDATE registrations SET expires=0 WHERE id=?").run(s.id);
    } finally {
      db.close();
    }
    await expect(check(second.receipt)).rejects.toThrow();
    await expect(review(s.id, "approved")).rejects.toThrow();
    const third = await apply();
    const [{ id }] = await queue();
    const results = await Promise.allSettled([review(id, "approved"), review(id, "approved")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await check(third.receipt)).toMatchObject({ state: "approved" });
    await expect(login(third.receipt)).rejects.toThrow();
    const member = await login(third.recovery);
    const dir = await accountRequest<AccountDirectory>(url, "directory", {}, member.token);
    expect(dir).toMatchObject({ admin: false, hosts: [], organizations: [] });
    expect(dir.registrations).toBeUndefined();
    await expect(review(id, "approved", member.token)).rejects.toThrow("权限");
    expect(await queue()).toEqual([]);
  } finally {
    service.closeAllConnections();
    service.close();
    await once(service, "close");
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
