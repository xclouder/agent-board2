import { expect, test } from "vitest";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  accountRequest,
  createAccountLoginQr,
  parseAccountLoginQr,
  type AccountDirectory,
  type AccountLogin,
  type AccountLoginQr,
} from "@agentboard2/protocol";
import { accountServer } from "../packages/daemon/src/account-server.js";

test("encodes and validates account QR login links", () => {
  const code = "a".repeat(32);
  const link = createAccountLoginQr("https://119.45.228.146/", code);
  expect(link.startsWith("agentboard2://login#")).toBe(true);
  expect(parseAccountLoginQr(link)).toEqual({ server: "https://119.45.228.146", code });

  expect(() => createAccountLoginQr("http://119.45.228.146", code)).toThrow();
  expect(() => createAccountLoginQr("https://119.45.228.146", "short")).toThrow();
  expect(() => parseAccountLoginQr("https://119.45.228.146/admin")).toThrow();
  expect(() => parseAccountLoginQr("agentboard2://login#server=http%3A%2F%2Fevil.example&code=" + code)).toThrow();
});

test("issues single-use QR login codes, supports rotation and cancellation, and creates independent sessions", async () => {
  const root = mkdtempSync(join(tmpdir(), "ab2-qr-login-"));
  const bootstrap = randomUUID();
  const service = accountServer({
    registration: "approval",
    file: join(root, "accounts.db"),
    bootstrap,
    relay: "wss://119.45.228.146",
  });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  const address = service.address();
  if (!address || typeof address === "string") throw Error();
  const server = "http://127.0.0.1:" + address.port;
  const call = <T = unknown>(op: string, body: unknown = {}, token?: string) =>
    accountRequest<T>(server, op, body, token);
  try {
    await expect(call("login-qr")).rejects.toThrow("重新登录");
    const desktop = await call<AccountLogin>("register", {
      name: "Damon",
      email: "damon@example.com",
      password: randomUUID(),
      device: "Desktop",
      proof: bootstrap,
    });

    const firstQr = await call<AccountLoginQr>("login-qr", {}, desktop.token);
    expect(firstQr.code.length).toBeGreaterThanOrEqual(24);
    expect(firstQr.expires).toBeGreaterThan(Date.now());

    // Issuing a newer QR supersedes the previous unredeemed one.
    const secondQr = await call<AccountLoginQr>("login-qr", {}, desktop.token);
    expect(secondQr.code).not.toBe(firstQr.code);
    await expect(call("login-qr-redeem", { code: firstQr.code, device: "Android" })).rejects.toThrow("无效或已过期");

    // Round-trip through QR payload format and redeem on mobile.
    const parsed = parseAccountLoginQr(createAccountLoginQr(server, secondQr.code));
    expect(parsed).toEqual({ server, code: secondQr.code });
    const phone = await call<AccountLogin>("login-qr-redeem", { code: parsed.code, device: "Pixel 9" });
    expect(phone.token).toBeTruthy();
    expect(phone.token).not.toBe(desktop.token);

    // Single-use: a second redeem of the same code must fail.
    await expect(call("login-qr-redeem", { code: parsed.code, device: "Replay" })).rejects.toThrow("无效或已过期");

    // Independent device session appears in directory and can be revoked without affecting desktop.
    const dir = await call<AccountDirectory>("directory", {}, phone.token);
    expect(dir.email).toBe("damon@example.com");
    expect(dir.sessions.map((s) => s.name).sort()).toEqual(["Desktop", "Pixel 9"]);

    const phoneSession = dir.sessions.find((s) => s.name === "Pixel 9")!;
    await call("revoke", { id: phoneSession.id }, desktop.token);
    await expect(call("directory", {}, phone.token)).rejects.toThrow("重新登录");
    expect((await call<AccountDirectory>("directory", {}, desktop.token)).sessions).toHaveLength(1);

    // Explicit cancellation immediately revokes an unused QR code.
    const thirdQr = await call<AccountLoginQr>("login-qr", {}, desktop.token);
    await call("login-qr-cancel", {}, desktop.token);
    await expect(call("login-qr-redeem", { code: thirdQr.code, device: "Android" })).rejects.toThrow("无效或已过期");
  } finally {
    service.closeAllConnections?.();
    await new Promise<void>((resolve) => service.close(() => resolve()));
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
