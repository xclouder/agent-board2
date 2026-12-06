import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { BoardClient } from "@agentboard2/client";
import { startDaemon } from "@agentboard2/daemon";
import type { Connection, Conversation, Stage } from "@agentboard2/protocol";
import { WebSocket } from "ws";

const fixture = resolve("tests/fixtures/agent.mjs");
const temp: string[] = [];
const daemons: Array<Awaited<ReturnType<typeof startDaemon>>> = [];
const clients: BoardClient[] = [];

function scratch(): string {
  const path = mkdtempSync(join(tmpdir(), "agentboard2-test-"));
  temp.push(path);
  return path;
}

async function start(options = {} as Parameters<typeof startDaemon>[0]) {
  const daemon = await startDaemon({ port: 0, home: scratch(), ...options });
  daemons.push(daemon);
  return daemon;
}

function socket(url: string): globalThis.WebSocket {
  return new WebSocket(url) as unknown as globalThis.WebSocket;
}

async function connect(connection: Connection) {
  const client = new BoardClient(connection, {}, socket);
  clients.push(client);
  await client.connect();
  return client;
}

async function waitTask(client: BoardClient, taskId: string, stage: Stage): Promise<Conversation> {
  await expect.poll(async () => {
    const { task } = await client.call("task.get", { taskId });
    return [task.stage, task.active];
  }, { timeout: 15_000 }).toEqual([stage, false]);
  return client.call("task.get", { taskId });
}

afterEach(async () => {
  clients.splice(0).forEach((client) => client.close());
  for (const daemon of daemons.splice(0)) await daemon.close();
  for (const path of temp.splice(0)) rmSync(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
});

test("keeps standalone tabs outside the board and preserves a conversation across cancellation and restart", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const path = scratch();
  writeFileSync(join(path, "notes.txt"), "notes");
  const project = await client.call("project.add", { path });
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  await client.call("provider.default", { providerId: "codex" });
  const chat = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  expect((await client.call("board.get", {})).tasks).toEqual([]);
  expect(await client.call("project.files", { projectId: project.id, taskId: chat.id, query: "notes" })).toEqual(["notes.txt"]);
  const controls = await client.call("chat.controls", { taskId: chat.id });
  expect(controls.commands).toContainEqual(expect.objectContaining({ name: "fixture-skill", kind: "skill" }));
  await client.call("chat.option", { taskId: chat.id, option: "model", value: "fixture-model" });
  await client.call("chat.option", { taskId: chat.id, option: "effort", value: "high" });
  await client.call("task.message", { taskId: chat.id, text: "Wait forever" });
  await client.call("task.cancel", { taskId: chat.id });
  await waitTask(client, chat.id, "running");
  await client.call("task.message", {
    taskId: chat.id, text: "Continue chat", attachments: [{ kind: "reference", name: "notes.txt", path: "notes.txt" }],
  });
  await waitTask(client, chat.id, "running");
  await client.call("chat.rename", { taskId: chat.id, title: "Persistent chat" });
  client.close();
  await daemon.close();
  const after = await connect((await start({ home })).connection.direct);
  const snapshot = await after.call("board.get", {});
  expect(snapshot.chats?.[0]?.title).toBe("Persistent chat");
  const restored = await after.call("chat.controls", { taskId: chat.id });
  expect(restored.options).toContainEqual(expect.objectContaining({ id: "effort", current: "high" }));
  expect((await after.call("task.get", { taskId: chat.id })).messages.at(-1)?.text).toContain("Continue chat");
});

test.each(["codex", "antigravity", "cursor", "codebuddy"])("%s supports the complete task and review flow", async (providerId) => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const hostId = (await client.call("board.get", {})).host.id;
  const provider = await client.call("provider.set", {
    providerId, config: { command: process.execPath, args: [fixture, providerId], env: { FIXTURE: "example" } },
  });
  expect(provider.envKeys).toEqual(["FIXTURE"]);
  expect(JSON.stringify(provider)).not.toContain("example");
  const project = await client.call("project.add", { path: scratch(), name: "Project Alpha" });
  const task = await client.call("task.create", { projectId: project.id, title: "Feature", description: "Ask a question" });
  expect(task.stage).toBe("todo");
  await expect(client.call("task.finish", { taskId: task.id })).rejects.toThrow();
  await client.call("task.start", { taskId: task.id, providerId });
  await expect(client.call("task.start", { taskId: task.id, providerId })).rejects.toThrow();
  const ordinary = await waitTask(client, task.id, "running");
  expect(ordinary.messages.at(-1)?.text).toContain("Ask a question");
  const nativeSession = ordinary.messages.at(-1)?.text.match(/session ([^:]+):/)?.[1];
  expect(nativeSession).toBeTruthy();

  await client.call("task.message", { taskId: task.id, text: "Permission please" });
  await expect.poll(async () => (await client.call("task.get", { taskId: task.id })).task.permission?.title)
    .toBe("fixture command");
  const pending = (await client.call("task.get", { taskId: task.id })).task.permission!;
  await expect(client.call("task.permission", { taskId: task.id, permissionId: "stale", optionId: "accept" })).rejects.toThrow();
  await client.call("task.permission", { taskId: task.id, permissionId: pending.id, optionId: "accept" });
  await waitTask(client, task.id, "running");

  await client.call("task.message", { taskId: task.id, text: "Submit first deliverable" });
  const review = await waitTask(client, task.id, "review");
  expect(review.messages.at(-1)?.text).toContain(`${nativeSession}: Submit first deliverable`);
  expect(review.messages.at(-1)?.text).not.toContain("AGENTBOARD2_SUBMIT");

  client.close();
  await daemon.close();
  const restarted = await start({ home });
  const after = await connect(restarted.connection.direct);
  expect((await after.call("board.get", {})).host.id).toBe(hostId);
  await after.call("task.message", { taskId: task.id, text: "Submit revised deliverable" });
  const revised = await waitTask(after, task.id, "review");
  expect(revised.messages.at(-1)?.text).toContain(`${nativeSession}: Submit revised deliverable [restored]`);
  expect(revised.messages.slice(0, review.messages.length)).toEqual(review.messages);
  const done = await after.call("task.finish", { taskId: task.id });
  expect(done.stage).toBe("done");
  await expect(after.call("task.message", { taskId: task.id, text: "unexpected" })).rejects.toThrow();
});

test("imports an early JSON board once and keeps its conversation rows", async () => {
  const home = scratch();
  const path = scratch();
  const at = new Date().toISOString();
  const project = { id: "legacy-project", name: "Legacy", path };
  const task = {
    id: "legacy-task", projectId: project.id, title: "Legacy task",
    description: "Legacy description", cwd: path, stage: "done",
    active: false, createdAt: at, updatedAt: at,
  };
  const messages = [{ id: "legacy-message", role: "assistant", text: "message\u0000tail", at }];
  const oldFile = join(home, "board.json");
  writeFileSync(oldFile, JSON.stringify({ version: 1, providers: {}, projects: [project], tasks: [{ task, messages }] }));
  const migrated = await start({ home });
  const first = await connect(migrated.connection.direct);
  expect(await first.call("task.get", { taskId: task.id })).toEqual({ task, messages });
  first.close();
  await migrated.close();
  rmSync(oldFile);
  const reopened = await start({ home });
  const second = await connect(reopened.connection.direct);
  expect(await second.call("task.get", { taskId: task.id })).toEqual({ task, messages });
});

test("keeps host datasets independent and rejects a second writer and unauthorized clients", async () => {
  const home = scratch();
  const shared = scratch();
  const first = await start({ home });
  const second = await start();
  const a = await connect(first.connection.direct);
  const b = await connect(second.connection.direct);
  const project = await a.call("project.add", { path: shared, name: "Shared Git repository" });
  const other = await b.call("project.add", { path: shared, name: "Shared Git repository" });
  expect(other.id).not.toEqual(project.id);
  expect((await a.call("board.get", {})).host.id).not.toEqual((await b.call("board.get", {})).host.id);
  await expect(startDaemon({ home, port: 0 })).rejects.toThrow("already using");
  await expect(connect({ ...first.connection.direct, token: "wrong" })).rejects.toThrow();
});

test.each([
  ["antigravity", "Verification fixture", "账号需要验证"],
  ["codebuddy", "Refusal fixture", "Fixture provider refused"],
])("%s keeps a provider error actionable", async (providerId, description, error) => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", {
    providerId, config: { command: process.execPath, args: [fixture, providerId] },
  });
  const project = await client.call("project.add", { path: scratch() });
  const task = await client.call("task.create", { projectId: project.id, title: "Provider error", description });
  await client.call("task.start", { taskId: task.id, providerId });
  expect((await waitTask(client, task.id, "running")).task.error).toContain(error);
  await client.call("task.message", { taskId: task.id, text: "Submit after recovery" });
  expect((await waitTask(client, task.id, "review")).task.error).toBeUndefined();
});

test("validates a real existing worktree again before continuing", async () => {
  const root = scratch();
  const worktree = join(root, "worktree");
  const main = join(root, "main");
  mkdirSync(main);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: main, stdio: "ignore" });
  git("init");
  git("-c", "user.name=AgentBoard2", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "fixture");
  git("worktree", "add", "-b", "test-branch", worktree);
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", {
    providerId: "cursor", config: { command: process.execPath, args: [fixture, "cursor"] },
  });
  const project = await client.call("project.add", { path: main });
  await expect(client.call("task.create", {
    projectId: project.id, title: "Invalid", description: "Invalid", cwd: root,
  })).rejects.toThrow();
  const task = await client.call("task.create", {
    projectId: project.id, title: "Worktree", description: "Submit result", cwd: worktree,
  });
  await client.call("task.start", { taskId: task.id, providerId: "cursor" });
  await waitTask(client, task.id, "review");
  rmSync(join(worktree, ".git"));
  await expect(client.call("task.message", { taskId: task.id, text: "Continue" })).rejects.toThrow("worktree");
  expect((await client.call("task.get", { taskId: task.id })).task.stage).toBe("review");
});

test("supports a separately configured provider module and recovers interrupted runs", async () => {
  const home = scratch();
  const plugin = `
    export default {
      id: "fixture-plugin", name: "Fixture Plugin", command: "unused", args: [],
      async open(launch, previousId) {
        return {
          id: previousId ?? "module-session", closed: false,
          async run(input) {
            if (input.startsWith("Reject")) throw new Error("Plugin request failed");
            return "Plugin replied";
          },
          close() { throw new Error("Plugin cleanup failed"); },
        };
      },
    };
  `;
  writeFileSync(join(home, "plugin.mjs"), plugin);
  writeFileSync(join(home, "settings.json"), JSON.stringify({ plugins: ["plugin.mjs"] }));
  const first = await start({ home });
  const client = await connect(first.connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  const pluginTask = await client.call("task.create", { projectId: project.id, title: "Plugin", description: "Reply" });
  await client.call("task.start", { taskId: pluginTask.id, providerId: "fixture-plugin" });
  expect((await waitTask(client, pluginTask.id, "running")).messages.at(-1)?.text).toBe("Plugin replied");
  await client.call("task.message", { taskId: pluginTask.id, text: "Reject this turn" });
  expect((await waitTask(client, pluginTask.id, "running")).task.error).toBe("Plugin request failed");
  await client.call("provider.set", {
    providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] },
  });
  const interrupted = await client.call("task.create", {
    projectId: project.id, title: "Recovery", description: "Wait forever",
  });
  await client.call("task.start", { taskId: interrupted.id, providerId: "codex" });
  await expect.poll(async () => (await client.call("task.get", { taskId: interrupted.id })).task.active).toBe(true);
  await first.close();
  const second = await start({ home });
  const after = await connect(second.connection.direct);
  expect((await after.call("task.get", { taskId: interrupted.id })).task.error).toContain("中断");
  await after.call("task.message", { taskId: interrupted.id, text: "Submit recovered result" });
  await waitTask(after, interrupted.id, "review");
});
