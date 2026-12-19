import { test, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash, key } from "../packages/daemon/src/account-admin.js";
import { once } from "node:events";
import { accountServer } from "../packages/daemon/src/account-server.js";
import { accountRequest, type AccountLogin, type AccountDirectory } from "@agentboard2/protocol";

test("web administration is scoped, activation is single use, and revocation retains workspaces", async () => {
  const proof = randomUUID(),
    password = randomUUID(),
    relay = "wss://example.com";
  const service = accountServer({ file: ":memory:", relay, bootstrap: proof });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  const address = service.address();
  if (!address || typeof address === "string") throw Error();
  const url = "http://127.0.0.1:" + address.port;
  let auth = "";
  const post = (action: string, body: object = {}, cookie = auth, origin = url) =>
    fetch(url + "/admin/api", {
      method: "POST",
      body: JSON.stringify({ ...body, action }),
      headers: { origin, cookie, "Content-Type": "application/json", "X-AB2-Admin": "1" },
    });
  const ok = async (action: string, body: object = {}) => {
    const r = await post(action, body);
    expect(r.status).toBe(200);
    return await r.json();
  };
  const email = "member@example.com";
  const admin = { email: "admin@example.com", password, proof, name: "Admin" };
  try {
    expect((await post("state", {}, "", "https://bad.example.com")).status).toBe(403);
    expect((await post("create-user", { email, name: "someone" })).status).toBe(401);
    expect((await post("root", { email: "root", proof: "incorrect" })).status).toBe(403);
    await ok("root", { email: "root", proof });
    const first = await post("bootstrap", admin);
    const cookie = first.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    auth = cookie.split(";")[0];
    const login = await first.json();
    expect(login.token).toBeUndefined();
    expect((await post("root", { email: "root", proof })).status).toBe(403);
    await expect(accountRequest(url, "directory", {}, auth.split("=")[1])).rejects.toThrow();
    expect((await post("disable", { email: admin.email })).status).toBe(400);
    const { link: old } = await ok("create-user", { name: "Member", email });
    const { link } = await ok("link", { email });
    expect((await post("activate", { link: old, password })).status).toBe(400);
    expect(await ok("activate", { link, password })).not.toHaveProperty("recovery");
    expect((await post("activate", { link, password })).status).toBe(400);
    const credentials = { email, password, device: "fixture" };
    expect((await post("login", credentials)).status).toBe(403);
    const { token } = await accountRequest<AccountLogin>(url, "login", credentials);
    const directory = () => accountRequest<AccountDirectory>(url, "directory", {}, token);
    const personal = (await directory()).workspace;
    expect((await post("create-org", { name: "private", email }, "ab2admin=" + token)).status).toBe(401);
    await expect(accountRequest(url, "org-create", { name: "private" }, token)).rejects.toThrow("系统管理员");
    const { id } = await ok("create-org", { name: "Research", email: admin.email });
    await ok("add", { id, email });
    expect((await directory()).organizations[0].owner).toBe(false);
    await ok("remove", { id, email });
    expect((await directory()).organizations).toHaveLength(0);
    await ok("transfer", { id, email });
    expect((await directory()).organizations[0].owner).toBe(true);
    expect((await post("disable", { email })).status).toBe(400);
    await ok("rename", { id, name: "Client" });
    expect((await post("dissolve", { id, confirm: "Research" })).status).toBe(400);
    await ok("dissolve", { id, confirm: "Client" });
    expect((await directory()).organizations).toHaveLength(0);
    await ok("disable", { email });
    await expect(directory()).rejects.toThrow();
    await expect(accountRequest(url, "login", credentials)).rejects.toThrow();
    await ok("enable", { email });
    const { token: before } = await accountRequest<AccountLogin>(url, "login", credentials);
    const hostToken = randomUUID();
    const { code } = await accountRequest<{ code: string }>(url, "begin", {
      email,
      name: "PC",
      publicKey: randomUUID(),
      digest: hash(hostToken),
    });
    const { id: host } = await accountRequest<{ id: string }>(url, "inspect", { code }, before);
    await accountRequest(url, "approve", { code, id: host }, before);
    const { link: reset } = await ok("link", { email });
    const replacement = randomUUID();
    await ok("activate", { link: reset, password: replacement });
    expect((await post("activate", { link: reset, password })).status).toBe(400);
    await expect(accountRequest(url, "directory", {}, before)).rejects.toThrow();
    await expect(accountRequest(url, "heartbeat", {}, hostToken)).rejects.toThrow();
    await expect(accountRequest(url, "login", credentials)).rejects.toThrow();
    const newSession = await accountRequest<AccountLogin>(url, "login", { ...credentials, password: replacement });
    expect((await accountRequest<AccountDirectory>(url, "directory", {}, newSession.token)).workspace.id).toBe(
      personal.id,
    );
    await ok("settings", { registration: "closed", days: 7, relay: "wss://new.example.com" });
    expect(await accountRequest(url, "info")).toMatchObject({ registration: "closed", relay: "wss://new.example.com" });
    const state = await ok("state");
    expect(state.events.some((e: { event: string }) => e.event === "解散组织")).toBe(true);
    for (const secret of [old, link, reset, password, token, proof, replacement])
      expect(JSON.stringify(state)).not.toContain(secret);
    await ok("logout");
    expect((await post("disable", { email })).status).toBe(401);
  } finally {
    service.closeAllConnections();
    service.close();
    await once(service, "close");
  }
});

test("existing administrator and personal workspace survive web schema installation", async () => {
  const root = mkdtempSync(join(tmpdir(), "ab2-web-"));
  const file = join(root, "legacy.db");
  const email = "legacy@example.com",
    password = randomUUID(),
    salt = randomUUID(),
    proof = randomUUID(),
    id = randomUUID();
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE users(email TEXT PRIMARY KEY,name TEXT,salt TEXT,password TEXT,recovery TEXT,admin INTEGER,revision INTEGER DEFAULT 0,catalog TEXT DEFAULT '{"roles":[],"rosters":[]}');
 CREATE TABLE personal(email TEXT PRIMARY KEY REFERENCES users(email),id TEXT UNIQUE NOT NULL);`);
  db.prepare("INSERT INTO users(email,name,salt,password,recovery,admin) VALUES(?,?,?,?,?,1)").run(
    email,
    "Admin",
    salt,
    (await key(password, salt)).toString("hex"),
    hash(proof),
  );
  db.prepare("INSERT INTO personal VALUES(?,?)").run(email, id);
  db.close();
  const service = accountServer({ file, relay: "wss://example.com" });
  try {
    service.listen(0, "127.0.0.1");
    await once(service, "listening");
    const addr = service.address();
    if (!addr || typeof addr === "string") throw Error();
    const origin = "http://127.0.0.1:" + addr.port;
    const login = await fetch(origin + "/admin/api", {
      method: "POST",
      headers: { origin, "Content-Type": "application/json", "X-AB2-Admin": "1" },
      body: JSON.stringify({ action: "login", email, password }),
    });
    expect(login.status).toBe(200);
    const { token } = await accountRequest<AccountLogin>(origin, "login", { email, password, device: "test" });
    expect((await accountRequest<AccountDirectory>(origin, "directory", {}, token)).workspace.id).toBe(id);
  } finally {
    service.closeAllConnections();
    service.close();
    await once(service, "close");
    rmSync(root, { recursive: true, force: true });
  }
});
