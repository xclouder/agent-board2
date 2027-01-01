import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { publishModule as save } from "../scripts/publish-module.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { WebSocket } from "ws";
import { BoardClient } from "@agentboard2/client";
import { startDaemon } from "@agentboard2/daemon";
import type { Snapshot } from "@agentboard2/protocol";
import { startDaemon as startFromSource } from "../packages/daemon/src/index.js";

const poll = { timeout: 8000, interval: 75 };

async function fixture(run: (home: string, client: BoardClient, updates: Snapshot[]) => Promise<void>,
  setup?: (home: string) => Promise<{ rpcBundle?: string }>) {
  const home = mkdtempSync(join(tmpdir(), "ab2-cordis-"));
  const updates: Snapshot[] = [];
  const daemon = await startDaemon({ home, port: 0, ...await setup?.(home) });
  const client = new BoardClient(daemon.connection.direct, { board: snapshot => updates.push(snapshot) }, url => new WebSocket(url));
  try {
    await client.connect();
    await run(home, client, updates);
  } finally {
    client.close();
    await daemon.close();
    rmSync(home, { recursive: true, force: true });
  }
}

test("Cordis reload keeps the connection, drains old calls and cleans up failed and retired effects", async () => {
  await fixture(async (home, client) => {
    const file = join(home, "demo.mjs");
    const settings = join(home, "settings.json");
    const log = join(home, "disposed");
    const disposed = () => existsSync(log) ? readFileSync(log, "utf8") : "";
    const status = () => client.call("plugin.runtime", {});
    const call = (input = "") => client.call("plugin.call", { name: "demo.version", input });
    const configure = (suffix: string, enabled = true) =>
      save(settings, JSON.stringify({ cordis: [{ entry: "demo.mjs", enabled, config: { suffix } }] }));
    const code = (version: string) => `
      import { appendFileSync, existsSync, writeFileSync } from "node:fs";
      import { setTimeout as sleep } from "node:timers/promises";
      export default {
        name: "demo", inject: ["board"],
        apply(ctx, { suffix }) {
          let events = 0;
          ctx.on("board/update", () => events++);
          ctx.effect(() => () => appendFileSync(${JSON.stringify(log)}, "${version}"));
          if ("${version}" === "bad") throw Error("broken setup");
          ctx.provide("command:demo.version", async input => {
            if (input === "block") {
              writeFileSync(${JSON.stringify(join(home, "entered"))}, "yes");
              while (!existsSync(${JSON.stringify(join(home, "release"))})) await sleep(20);
            }
            if (input === "events") return [events, ctx.board.snapshot().projects.length];
            return "${version}" + suffix;
          });
        }
      };`;
    expect((await status()).plugins).toContain("workspace");
    await save(file, code("A"));
    await configure("1");
    await expect.poll(async () => (await status()).plugins, poll).toContain("demo");
    expect(await call()).toBe("A1");
    const pending = call("block");
    try {
      await expect.poll(() => existsSync(join(home, "entered")), poll).toBe(true);
      await save(file, code("B"));
      await expect.poll(() => call(), poll).toBe("B1");
      expect(disposed()).toBe("");
    } finally { writeFileSync(join(home, "release"), ""); }
    expect(await pending).toBe("A1");
    await expect.poll(disposed, poll).toBe("A");
    const revision = (await status()).revision;
    await save(file, code("bad"));
    await expect.poll(async () => (await status()).error, poll).toContain("broken setup");
    expect((await status()).revision).toBe(revision);
    expect(await call()).toBe("B1");
    expect(disposed()).toBe("Abad");
    await save(file, code("C"));
    await configure("2");
    await expect.poll(() => call(), poll).toBe("C2");
    expect((await status()).error).toBeUndefined();
    await client.call("project.add", { path: home });
    expect(await call("events")).toEqual([1, 1]);
    await save(settings, "{");
    await expect.poll(async () => (await status()).error, poll).toBeTruthy();
    expect(await call()).toBe("C2");
    await configure("3");
    await expect.poll(() => call(), poll).toBe("C3");
    await configure("3", false);
    await expect.poll(async () => (await status()).plugins, poll).not.toContain("demo");
    await expect(call()).rejects.toThrow("插件命令不存在");
    await expect.poll(disposed, poll).toBe("AbadBCC");
  });
});

test("failed startup releases the home and Cordis resolves services from earlier plugins", async () => {
  const home = mkdtempSync(join(tmpdir(), "ab2-cordis-start-"));
  const settings = join(home, "settings.json");
  try {
    await save(join(home, "read.mjs"), `
      export default { name: "reader", inject: ["answer"], apply(ctx) {
        ctx.provide("command:read", () => ctx.answer);
      } };`);
    await save(join(home, "provide.mjs"), `
      export default function provide(ctx) { ctx.provide("answer", 42); }`);
    await save(settings, JSON.stringify({ cordis: [{ entry: "read.mjs" }] }));
    // Exercise the source loader too. Single-file transpilers do not inline
    // Cordis const enums the way a project build does.
    await expect(startFromSource({ home, port: 0 })).rejects.toThrow("缺少依赖");
    await save(settings, JSON.stringify({ cordis: [{ entry: "provide.mjs" }, { entry: "read.mjs" }] }));
    const daemon = await startFromSource({ home, port: 0 });
    const client = new BoardClient(daemon.connection.direct, {}, url => new WebSocket(url));
    try {
      await client.connect();
      expect(await client.call("plugin.call", { name: "read", input: {} })).toBe(42);
    } finally {
      client.close();
      await daemon.close();
    }
    expect(existsSync(join(home, "daemon.lock"))).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("a provider replacement lets the running turn finish and resumes the same session on the next turn", async () => {
  await fixture(async (home, client, updates) => {
    const file = join(home, "provider.cjs");
    const entry = (version: string, id = "fixture") => `
      const { existsSync, writeFileSync } = require("node:fs");
      const { setTimeout: sleep } = require("node:timers/promises");
      module.exports = {
        id: "${id}", name: "${version}", command: "unused", args: [],
        async open(launch, sessionId) {
          return {
            id: sessionId ?? "same-session",
            async run(input, hooks) {
              writeFileSync(${JSON.stringify(join(home, "started"))}, "");
              while (!existsSync(${JSON.stringify(join(home, "finish"))})) await sleep(20);
              return "${version} " + (sessionId ?? "first");
            },
            close() { writeFileSync(${JSON.stringify(join(home, "closed"))}, ""); },
          };
        }
      };`;
    const settings = join(home, "settings.json");
    await save(file, entry("before"));
    await save(settings, JSON.stringify({ plugins: ["provider.cjs"] }));
    const provider = () => updates.at(-1)?.providers.find(row => row.id === "fixture")?.name;
    await expect.poll(provider, poll).toBe("before");
    const project = await client.call("project.add", { path: home });
    const { id: taskId } = await client.call("chat.create", { projectId: project.id, providerId: "fixture" });
    const message = () => client.call("task.message", { taskId, text: "go" });
    const last = async () => (await client.call("task.get", { taskId })).messages.at(-1)?.text;
    try {
      await message();
      await expect.poll(() => existsSync(join(home, "started")), poll).toBe(true);
      await save(file, entry("after"));
      await expect.poll(provider, poll).toBe("after");
      expect(existsSync(join(home, "closed"))).toBe(false);
    } finally { writeFileSync(join(home, "finish"), ""); }
    await expect.poll(last, poll).toBe("before first");
    await message();
    await expect.poll(last, poll).toBe("after same-session");
    await save(file, entry("invalid", "codex"));
    await expect(client.call("plugin.reload", {})).rejects.toThrow("ID 已存在");
    expect(provider()).toBe("after");
    await save(settings, JSON.stringify({ plugins: [] }));
    await expect.poll(provider, poll).toBeUndefined();
    expect(await last()).toBe("after same-session");
  });
});

test("development RPC bundle changes take effect without losing the board or accepting a broken build", async () => {
  const source = (version: string) => `
    import builtin from "${pathToFileURL(join(process.cwd(), "packages/daemon/dist/rpc/index.js")).href}";
    export default builtin.map(group => group.name !== "host" ? group : {
      ...group,
      apply(ctx) {
        group.apply(ctx);
        ctx.set("rpc:diagnostics.ping", () => ({ relayMs: ${version} }));
      }
    });`;
  await fixture(async (home, client) => {
    const bundle = join(home, "rpc-dev.mjs");
    const project = await client.call("project.add", { path: home });
    const status = () => client.call("plugin.runtime", {});
    const ping = () => client.call("diagnostics.ping", {});
    expect(await ping()).toEqual({ relayMs: 1 });
    await save(bundle, source("2"));
    await expect.poll(ping, poll).toEqual({ relayMs: 2 });
    await save(bundle, "export default [");
    await expect.poll(async () => (await status()).error, poll).toBeTruthy();
    expect(await ping()).toEqual({ relayMs: 2 });
    expect((await client.call("board.get", {})).projects[0].id).toBe(project.id);
  }, async home => {
    const rpcBundle = join(home, "rpc-dev.mjs");
    await save(rpcBundle, source("1"));
    return { rpcBundle };
  });
});
