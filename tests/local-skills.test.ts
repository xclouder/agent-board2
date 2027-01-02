import { afterEach, expect, test } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { startDaemon } from "@agentboard2/daemon";
import { BoardClient } from "@agentboard2/client";
import { WebSocket } from "ws";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { localSkillTool, type LibraryChange, type LocalCandidate } from "@agentboard2/protocol";
import { LibraryService } from "../packages/daemon/src/library.js";
import type { Store } from "../packages/daemon/src/store.js";
import { teamBridge } from "../packages/providers/src/team-mcp.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 4 });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "ab2-skills-"));
  roots.push(root);
  const state = { tasks: [] } as unknown as Store["state"];
  const store = { state, update: (fn: (s: typeof state) => void) => fn(state) } as Store;
  const home = join(root, "home");
  const lib = new LibraryService(home, store);
  const change = (change: LibraryChange) => lib.manage({ revision: lib.list().revision, change });
  const file = (path: string, name: string, body = name) => {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "SKILL.md"), "---\nname: " + name + "\ndescription: test\n---\n" + body);
  };
  return { root, home, lib, store, change, file };
}
const args = {
  name: "trace-review",
  description: "分析慢帧",
  instructions: "检查日志。",
  files: [{ path: "scripts/run.py", content: "print(1)" }],
};
const items = (rows: LocalCandidate[]) =>
  rows.filter((r) => !r.error).map((row) => ({ path: row.path, digest: row.digest! }));

test("import selected independent skills, move the library and restore it with role references intact", async () => {
  const { root, home, lib, store, change, file } = setup();
  const initial = lib.list().localLibrary!;
  expect(existsSync(initial.location)).toBe(true);
  const location = join(root, "import");
  file(join(location, "first"), "one");
  file(join(location, "second"), "two");
  mkdirSync(join(location, "empty"));
  writeFileSync(join(location, "first", "mcp.json"), '{"command":"should-not-run"}');
  const rows = (await change({ op: "previewSkills", location })).localPreview!;
  expect(rows.find((r) => r.path === "empty")?.error).toMatch(/SKILL.md/);
  const imported = await change({ op: "importSkills", location, items: items(rows) });
  expect(imported.releases.map((r) => r.name).sort()).toEqual(["@local/one", "@local/two"]);
  expect(imported.releases.every((r) => r.kind === "skill")).toBe(true);
  file(join(location, "first"), "one", "modified");
  expect(readFileSync(join(initial.location, "one", "SKILL.md"), "utf8")).not.toContain("modified");
  const saved = await change({
    op: "role",
    role: {
      name: "测试",
      providerId: "codex",
      persona: "",
      manual: true,
      mode: "inherit",
      servers: [],
      skills: [{ name: "@local/one", range: "latest", optional: false }],
    },
  });
  const id = saved.roles[0].id;
  const lock = lib.lock(id, "project");
  const target = join(root, "中文", "skills");
  await change({ op: "localDirectory", location: target, preview: true });
  expect(existsSync(target)).toBe(false);
  await change({ op: "localDirectory", location: target });
  expect(new LibraryService(home, store).list().localLibrary?.location).toBe(target);
  expect(lib.lock(id, "project").packages).toEqual(lock.packages);
  expect((await lib.createSkill(args)).location).toBe(join(target, args.name));
  await change({ op: "localDirectory", location: initial.location });
  expect(existsSync(join(target, args.name, "SKILL.md"))).toBe(true);
  expect(existsSync(join(initial.location, args.name, "scripts", "run.py"))).toBe(true);
  expect(lib.list().releases).toHaveLength(3);
});

test("reject stale selection, nested destinations, collisions and unsafe file paths without switching", async () => {
  const { root, lib, change, file } = setup();
  const { location } = lib.list().localLibrary!;
  const from = join(root, "input");
  file(from, "one");
  const rows = (await change({ op: "previewSkills", location: from })).localPreview!;
  file(from, "one", "changed");
  await expect(change({ op: "importSkills", location: from, items: items(rows) })).rejects.toThrow(/变化/);
  for (const path of ["../bad", "C:/bad", "scripts/../../bad", "mcp.yaml", "SKILL.md", ".env"]) {
    await expect(lib.createSkill({ ...args, files: [{ path, content: "bad" }] })).rejects.toThrow();
  }
  await expect(lib.createSkill(args, () => false)).rejects.toThrow(/结束/);
  expect(readdirSync(location)).toEqual([]);
  await lib.createSkill(args);
  await expect(lib.createSkill(args)).rejects.toThrow(/已存在/);
  await expect(change({ op: "localDirectory", location: join(location, "nested") })).rejects.toThrow(/包含/);
  await expect(change({ op: "localDirectory", location: "relative" })).rejects.toThrow(/绝对/);
  file(join(root, "dest", "other"), args.name, "different");
  await expect(change({ op: "localDirectory", location: join(root, "dest") })).rejects.toThrow(/冲突/);
  expect(lib.list().localLibrary?.location).toBe(location);
  expect(readFileSync(join(root, "dest", "other", "SKILL.md"), "utf8")).toContain("different");
});

test("an existing @local subscription keeps its identity, and rescans preserve locked versions", async () => {
  const { lib, root, file, change } = setup();
  const location = join(root, "subscribed");
  file(location, "other");
  writeFileSync(join(location, "agentboard.yaml"), "namespace: local\n");
  await change({ op: "sync", source: { kind: "local", location } });
  const saved = await lib.createSkill(args);
  expect(saved.name).toBe("@local-1/trace-review");
  const db = lib.list();
  const source = db.sources.find((s) => s.id === db.localLibrary?.sourceId)!;
  await expect(change({ op: "forget", id: source.id })).rejects.toThrow(/本地能力库/);
  const path = join(saved.location, "SKILL.md");
  const old = db.releases.find((r) => r.name === saved.name)!;
  writeFileSync(path, readFileSync(path, "utf8").replace("1.0.0", "1.1.0") + "\n更新");
  const updated = await change({ op: "refreshLocal" });
  expect(updated.history.some((h) => h.digest === old.digest)).toBe(true);
  expect(updated.releases.find((r) => r.name === saved.name)?.version).toBe("1.1.0");
  expect(updated.releases.find((r) => r.name === "@local/other")).toBeDefined();
  expect(readFileSync(join(lib.home, "capability-store", old.digest, "SKILL.md"), "utf8")).not.toContain("更新");
});

test("real stdio library MCP limits calls to the active turn and creates a usable Skill", async () => {
  const { lib } = setup();
  const call = async (_: string, args: unknown) => lib.createSkill(args);
  let active = true;
  const bridge = await teamBridge([localSkillTool], () => (active ? call : undefined));
  const { command, args: argv, env } = bridge.config;
  const client = new Client({ name: "local-library-test", version: "1" });
  try {
    await client.connect(
      new StdioClientTransport({ command, args: argv, env: Object.fromEntries(env.map((e) => [e.name, e.value])) }),
    );
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["create_local_skill"]);
    const result = await client.callTool({ name: localSkillTool.name, arguments: args });
    expect(result.isError).toBeFalsy();
    expect(lib.list().releases[0]).toMatchObject({ localOrigin: "agent", name: "@local/trace-review" });
    active = false;
    expect(
      (await client.callTool({ name: localSkillTool.name, arguments: { ...args, name: "inactive" } })).isError,
    ).toBe(true);
    expect(lib.list().releases).toHaveLength(1);
  } finally {
    await client.close();
    bridge.close();
  }
});

test("a Codex task writes through MCP to the configured directory and receives a chat receipt", async () => {
  const { root, home } = setup();
  const daemon = await startDaemon({ home, port: 0 });
  const client = new BoardClient(
    daemon.connection.direct,
    {},
    (url) => new WebSocket(url) as unknown as globalThis.WebSocket,
  );
  try {
    await client.connect();
    const location = join(root, "custom");
    const db = await client.call("team.library", {});
    await client.call("team.manage", { revision: db.revision, change: { op: "localDirectory", location } });
    const project = await client.call("project.add", { path: home });
    const providerId = "codex";
    await client.call("provider.set", {
      providerId,
      config: {
        command: process.execPath,
        args: [resolve("tests/fixtures/skill-agent.mjs")],
      },
    });
    const { id: taskId } = await client.call("chat.create", { projectId: project.id, providerId });
    await client.call("chat.send", { taskId, messageId: "save", draft: { text: "保存 Skill" } });
    await expect
      .poll(async () => (await client.call("chat.page", { taskId })).messages.find((m) => m.savedSkill)?.savedSkill, {
        timeout: 20000,
        interval: 250,
      })
      .toMatchObject({ name: "@local/log-review", location: join(location, "log-review") });
    expect(readFileSync(join(location, "log-review", "SKILL.md"), "utf8")).toContain("列出关键行");
    expect((await client.call("team.library", {})).releases[0].localOrigin).toBe("agent");
  } finally {
    client.close();
    await daemon.close();
  }
});
