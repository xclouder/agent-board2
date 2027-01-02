import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BoardClient } from "@agentboard2/client";
import { startDaemon } from "@agentboard2/daemon";
import { afterEach, expect, test } from "vitest";
import { WebSocket } from "ws";

let home: string;
let daemon: Awaited<ReturnType<typeof startDaemon>>;
let client: BoardClient;

async function connect() {
  daemon = await startDaemon({ home, port: 0 });
  client = new BoardClient(daemon.connection.direct, {}, url => new WebSocket(url) as unknown as globalThis.WebSocket);
  await client.connect();
}

async function setup() {
  home = mkdtempSync(join(tmpdir(), "agentboard2-integration-"));
  await connect();
  const project = await client.call("project.add", { path: home, name: "测试项目" });
  await client.call("provider.set", { providerId: "codex", config: {
    command: process.execPath, args: [resolve("tests/fixtures/agent.mjs"), "codex"], env: { FIXTURE_TASK_OPTIONS: "1" },
  } });
  await client.call("provider.default", { providerId: "codex" });
  return project;
}

afterEach(async () => {
  client?.close();
  await daemon?.close();
  if (home) rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

async function cli(args: string[], stdin = "", failure = false) {
  const child = spawn(process.execPath, ["packages/cli/dist/index.js", "--home", home, "integration", ...args],
    { windowsHide: true });
  let out = "", err = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { out += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { err += chunk; });
  const result = new Promise(resolve => child.on("close", resolve));
  child.stdin.end(stdin);
  expect(await result, out + err).toBe(failure ? 1 : 0);
  expect(failure ? out : err).toBe("");
  expect(out + err).not.toMatch(/codex|fixture-|providerId|selectedOptions|model|effort|speed/i);
  return JSON.parse(failure ? err : out);
}

const execution = { providerId: "codex", options: { model: "fixture-alternate", effort: "low", speed: "priority" as const } };
const config = { category: "deep", name: "深度分析", description: "对比两个版本", execution };

test("CLI discovers projects and configs, runs the selected options and reports status only", { timeout: 60000 }, async () => {
  const { id, name, path } = await setup();
  expect(await cli(["projects"])).toEqual([{ id, name, path }]);
  expect(await cli(["execute-configs"])).toEqual([{ category: "default", name: "默认执行", isDefault: true }]);
  const todo = await cli(["task", "create", "--project", id, "--description", "待办", "--todo"]);
  expect(todo).toEqual({ taskId: expect.any(String), projectId: id, category: "default", status: "todo" });
  await client.call("executeConfig.change", { op: "add", config });
  expect(await cli(["execute-configs"])).toEqual([{ category: "deep", name: config.name, description: config.description, isDefault: true }]);
  const description = '比较 "a.trace" 和 "b.trace"\n检查渲染线程 & GPU';
  const task = await cli(["task", "create", "--stdin"], JSON.stringify({ projectId: id, category: "deep", description }));
  expect(task).toEqual({ taskId: expect.any(String), projectId: id, category: "deep", status: "running" });
  const { taskId } = task;
  await expect.poll(async () => (await client.call("task.get", { taskId })).task.active, { timeout: 10000 }).toBe(false);
  expect((await client.call("task.get", { taskId })).task).toMatchObject({ description, selectedOptions: execution.options });
  expect(JSON.parse(readFileSync(join(path, ".task-options"), "utf8"))).toMatchObject({
    model: "fixture-alternate", effort: "low", serviceTier: "priority",
  });
  expect(await cli(["task", "status", taskId])).toEqual({ ...task, status: "waiting" });
  expect(await cli(["task", "status", todo.taskId])).toEqual(todo);
});

test("defaults survive a restart and edits do not change existing drafts", async () => {
  const { id: projectId } = await setup();
  const change = (op: "default" | "delete", category: string) => client.call("executeConfig.change", { op, category });
  await client.call("executeConfig.change", { op: "add", config });
  await expect(client.call("executeConfig.change", { op: "add", config })).rejects.toThrow();
  await client.call("executeConfig.change", { op: "add", config: { ...config, category: "quick" } });
  await change("default", "quick");
  client.close();
  await daemon.close();
  await connect();
  const input = { projectId, description: "对比", todo: true };
  const task = await client.call("integration.create", input);
  expect(task.category).toBe("quick");
  await client.call("executeConfig.change", { op: "edit", config: { ...config, category: "quick", execution: { providerId: "codex" } } });
  expect((await client.call("task.get", { taskId: task.taskId })).task.execution).toEqual(execution);
  await change("delete", "quick");
  expect((await client.call("integration.create", input)).category).toBe("deep");
  await change("delete", "deep");
  expect((await client.call("integration.configs", {}))[0].category).toBe("default");
  expect(await client.call("integration.status", { taskId: task.taskId })).toEqual(task);
  for (const provider of (await client.call("board.get", {})).providers) {
    if (provider.enabled) await client.call("provider.set", { providerId: provider.id, config: { enabled: false } });
  }
  await expect(client.call("integration.create", input)).rejects.toThrow("NO_EXECUTOR");
});

test("invalid requests never fall back or leak private details", { timeout: 60000 }, async () => {
  const { id: projectId } = await setup();
  const submit = async (input: object) => (await cli(["task", "create", "--stdin"],
    JSON.stringify({ projectId, description: "test", ...input }), true)).error.code;
  expect(await submit({ providerId: "codex" })).toBe("INVALID_INPUT");
  expect((await cli(["task", "create", "--model", "fixture-model"], "", true)).error.code).toBe("INVALID_INPUT");
  expect(await submit({ projectId: "missing" })).toBe("PROJECT_NOT_FOUND");
  expect(await submit({ category: "missing" })).toBe("UNKNOWN_CATEGORY");
  await client.call("executeConfig.change", { op: "add", config: { ...config,
    execution: { providerId: "codex", options: { model: "fixture-unavailable" } } } });
  expect(await submit({})).toBe("CONFIG_UNAVAILABLE");
  await client.call("provider.set", { providerId: "codex", config: { enabled: false } });
  expect(await submit({})).toBe("CONFIG_UNAVAILABLE");
  expect((await cli(["task", "status", "missing"], "", true)).error.code).toBe("TASK_NOT_FOUND");
  expect((await client.call("board.get", {})).tasks).toHaveLength(0);
});
