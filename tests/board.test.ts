import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test } from "vitest";
import { BoardClient, ProtocolUpgradeError } from "@agentboard2/client";
import { startDaemon } from "@agentboard2/daemon";
import { negotiateRpc, type Connection, type Conversation, type ConversationPage, type Stage } from "@agentboard2/protocol";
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

test("chooses the highest shared RPC version and identifies the endpoint that must update", async () => {
  const daemon = await start();
  const old = new BoardClient(daemon.connection.direct, {}, socket, { min: 1, max: 1 });
  const latest = new BoardClient(daemon.connection.direct, {}, socket, { min: 1, max: 4 });
  const future = new BoardClient(daemon.connection.direct, {}, socket, { min: 3, max: 4 });
  clients.push(old, latest, future);
  expect((await old.connect()).rpc?.version).toBe(1);
  expect((await latest.connect()).rpc?.version).toBe(2);
  expect((await old.call("board.get", {})).projects).toEqual([]);
  await expect(old.call("chat.page", { taskId: "missing" })).rejects.toMatchObject({ side: "daemon" });
  await expect(future.connect()).rejects.toBeInstanceOf(ProtocolUpgradeError);
  expect(negotiateRpc({ min: 1, max: 2 }, { min: 3, max: 4 })).toBe("client");
  expect(negotiateRpc({ min: 3, max: 4 }, { min: 1, max: 2 })).toBe("daemon");
});

test("persists a paused queue, de-duplicates retries, and sends edited messages in queue order", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const events: ConversationPage[] = [];
  const client = new BoardClient(daemon.connection.direct, { chatPage: (page) => events.push(page) }, socket);
  clients.push(client);
  await client.connect();
  const other = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: {
    command: process.execPath, args: [fixture, "codex"],
  } });
  const project = await client.call("project.add", { path: scratch() });
  const task = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  await client.call("chat.page", { taskId: task.id });
  const submit = (messageId: string, text: string) => ({ taskId: task.id, messageId, draft: { text } });
  await client.call("chat.send", submit("initial", "Wait forever"));
  const second = submit("second", "queued second");
  await Promise.all([client.call("chat.send", second), other.call("chat.send", second)]);
  await client.call("chat.send", submit("third", "queued third"));
  await other.call("chat.queue.move", { taskId: task.id, messageId: "third", direction: "up" });
  await other.call("chat.queue.edit", submit("third", "edited and sent first"));
  await expect.poll(() => events.at(-1)?.queued?.map(({ id }) => id)).toEqual(["third", "second"]);
  await client.call("task.cancel", { taskId: task.id });
  await waitTask(client, task.id, "running");
  expect((await other.call("chat.page", { taskId: task.id })).queuePaused).toBe(true);
  client.close();
  other.close();
  await daemon.close();
  const restart = await start({ home });
  const reconnected = await connect(restart.connection.direct);
  await reconnected.call("chat.send", second);
  expect((await reconnected.call("chat.page", { taskId: task.id })).queued?.map(({ id }) => id)).toEqual(["third", "second"]);
  await reconnected.call("chat.queue.resume", { taskId: task.id });
  await expect.poll(async () => {
    const page = await reconnected.call("chat.page", { taskId: task.id });
    return [page.task.active, page.queued?.length, page.messages.filter(({ role }) => role === "user").map(({ id }) => id)];
  }, { timeout: 12_000 }).toEqual([false, 0, ["initial", "third", "second"]]);
  const found = await reconnected.call("chat.find", { taskId: task.id, query: "edited and sent first" });
  expect(found.matches.some(({ id }) => id === "third")).toBe(true);
});

test("answers multiple Codex questions atomically and rejects stale decisions", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: {
    command: process.execPath, args: [fixture, "codex"],
  } });
  const project = await client.call("project.add", { path: scratch() });
  const task = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  await client.call("chat.send", { taskId: task.id, messageId: "question-message", draft: { text: "Ask several questions" } });
  const page = () => client.call("chat.page", { taskId: task.id });
  await expect.poll(async () => (await page()).task.permission?.questions?.length, { timeout: 15_000 }).toBe(2);
  const permissionId = (await page()).task.permission!.id;
  await expect(client.call("chat.question", { taskId: task.id, permissionId, answers: { choice: "One" } })).rejects.toThrow();
  const decision = { taskId: task.id, permissionId, answers: { choice: "One", text: "typed answer" } };
  await client.call("chat.question", decision);
  await expect(client.call("chat.question", decision)).rejects.toThrow();
  expect((await waitTask(client, task.id, "running")).messages.at(-1)?.text).toContain("One / typed answer");
});

test("preserves the source on fork and persists a provider-confirmed rewind", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const seen: ConversationPage[] = [];
  const client = new BoardClient(daemon.connection.direct, { chatPage: (page) => seen.push(page) }, socket);
  clients.push(client);
  await client.connect();
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const project = await client.call("project.add", { path: scratch() });
  const task = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  await client.call("chat.page", { taskId: task.id });
  const controls = await client.call("chat.controls", { taskId: task.id });
  expect(controls.goal).toBeNull();
  expect(controls.usage?.at(0)?.usedPercent).toBe(17);
  expect((await client.call("chat.goal", { taskId: task.id, action: "set", objective: "Test goal" })).goal?.objective).toBe("Test goal");
  await client.call("chat.goal", { taskId: task.id, action: "clear" });
  for (const text of ["Keep this prompt", "Discard this prompt"]) {
    await client.call("chat.send", { taskId: task.id, messageId: text, draft: { text } });
    await waitTask(client, task.id, "running");
  }
  await expect.poll(() => seen.some((page) => page.messages.some((row) => row.id === "Discard this prompt" && row.nativeTurnId))).toBe(true);
  const source = await client.call("chat.session.info", { taskId: task.id });
  const fork = await client.call("chat.fork", { taskId: task.id, messageId: "Keep this prompt" });
  expect((await client.call("chat.session.info", { taskId: fork.id })).id).not.toBe(source.id);
  expect((await client.call("chat.page", { taskId: fork.id })).messages.filter(({ role }) => role === "user").map(({ id }) => id))
    .toEqual(["Keep this prompt"]);
  expect((await client.call("chat.page", { taskId: task.id })).messages.filter(({ role }) => role === "user")).toHaveLength(2);
  await client.call("chat.rewind", { taskId: task.id, messageId: "Discard this prompt" });
  client.close();
  await daemon.close();
  const restarted = await start({ home });
  const reopened = await connect(restarted.connection.direct);
  const page = await reopened.call("chat.page", { taskId: task.id });
  expect(page.epoch).toBe(1);
  expect(page.messages.filter(({ role }) => role === "user").map(({ id }) => id)).toEqual(["Keep this prompt"]);
});

test("Antigravity separates Chat credentials from host CLI settings and shares the OAuth URL only with the starter", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const observer = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "antigravity", config: {
    command: process.execPath, args: [fixture, "antigravity"], env: { AGY_ADC_AUTH: "true" },
  } });
  const begin = await client.call("provider.antigravity.login", {});
  const flowId = begin.flow!.id!;
  await expect.poll(async () => (await client.call("provider.antigravity.auth", {})).flow?.phase, { timeout: 10_000 })
    .toBe("waiting");
  expect((await client.call("provider.antigravity.auth", {})).flow?.url).toMatch(/^https:\/\/accounts.google.com\//u);
  expect((await observer.call("provider.antigravity.auth", {})).flow).toEqual({ phase: "waiting" });
  await expect(observer.call("provider.antigravity.answer", { flowId, answer: "fixture-login-code" })).rejects.toThrow();
  await expect(client.call("provider.antigravity.answer", { flowId, answer: "https://example.org/?code=wrong" })).rejects.toThrow();
  await client.call("provider.antigravity.answer", { flowId, answer: "fixture-login-code" });
  await expect.poll(async () => (await client.call("provider.antigravity.auth", {})).flow?.phase, { timeout: 10_000 })
    .toBe("signedIn");
  const status = await client.call("provider.antigravity.configure", {
    auth: { method: "gemini-api-key" }, apiKey: "fixture-api-key",
  });
  expect(status.savedKey).toBe(true);
  expect(JSON.stringify(status)).not.toContain("fixture-api-key");
  expect(JSON.stringify(await client.call("board.get", {}))).not.toContain("fixture-api-key");
  expect(readFileSync(join(home, "board.db-wal")).includes(Buffer.from("fixture-api-key"))).toBe(false);
  const cwd = scratch();
  const project = await client.call("project.add", { path: cwd });
  const conversation = await client.call("chat.create", { projectId: project.id, providerId: "antigravity" });
  await client.call("chat.controls", { taskId: conversation.id });
  const launchRecord = () => JSON.parse(readFileSync(join(cwd, ".agentboard-acp-auth.json"), "utf8"));
  expect(launchRecord()).toMatchObject({ method: "gemini-api-key", testKey: true, inheritedSelector: false });
  await client.call("provider.antigravity.configure", {
    auth: { method: "agent-platform", gcpProject: "fixture-cloud", gcpLocation: "global" }, apiKey: null,
  });
  await client.call("chat.controls", { taskId: conversation.id });
  expect(launchRecord()).toMatchObject({
    method: "agent-platform", testKey: false, inheritedSelector: false, project: "fixture-cloud", location: "global",
  });
  await client.call("provider.antigravity.configure", {
    auth: { method: "oauth-business", gcpProject: "enterprise-fixture", gcpLocation: "us-central1" },
  });
  await client.call("chat.controls", { taskId: conversation.id });
  expect(launchRecord()).toMatchObject({
    method: "oauth-business", testKey: false, inheritedSelector: false,
    project: "enterprise-fixture", location: "us-central1",
  });
  await client.call("provider.antigravity.configure", { auth: { method: "oauth-personal" } });
  await client.call("chat.controls", { taskId: conversation.id });
  expect(launchRecord()).toMatchObject({ method: "oauth-personal", testKey: false, inheritedSelector: false });
});

test("imports CodeBuddy transcripts only when their recorded workspace matches the project", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const cwd = scratch();
  const codebuddyHome = scratch();
  const bucket = cwd.replace(/[/\\:]+/gu, "-").replace(/-+/gu, "-").replace(/^-|-$/gu, "");
  const folder = join(codebuddyHome, "projects", bucket);
  mkdirSync(folder, { recursive: true });
  const sessionId = "d3dbf4d0-1da2-4844-9ed7-a857f2ed84ae";
  writeFileSync(join(cwd, `.agentboard-fixture-${sessionId}`), "created");
  writeFileSync(join(folder, sessionId + ".jsonl"), [
    { type: "message", sessionId, cwd, role: "user", content: "First CodeBuddy question" },
    { type: "message", sessionId, cwd, role: "assistant", content: [{ type: "output_text", text: "CodeBuddy answered" }] },
  ].map((row) => JSON.stringify(row)).join("\n"));
  const mismatched = "764ff196-0557-4729-bc7b-6c761084467a";
  writeFileSync(join(folder, mismatched + ".jsonl"), JSON.stringify({
    type: "message", sessionId: mismatched, cwd: scratch(), role: "user", content: "Other project message",
  }));
  await client.call("provider.set", { providerId: "codebuddy", config: {
    command: process.execPath, args: [fixture, "codebuddy"], env: { CODEBUDDY_CONFIG_DIR: codebuddyHome },
  } });
  const project = await client.call("project.add", { path: cwd });
  const view = await client.call("chat.history", { projectId: project.id, providerId: "codebuddy" });
  expect(view.map(({ id }) => id)).toEqual([sessionId]);
  const chat = await client.call("chat.adopt", { projectId: project.id, providerId: "codebuddy", sessionId });
  expect((await client.call("task.get", { taskId: chat.id })).messages.map(({ text }) => text))
    .toEqual(["First CodeBuddy question", "CodeBuddy answered"]);

  const large = "88e1faac-be12-4ba0-a04f-b0dc26112f11";
  writeFileSync(join(cwd, `.agentboard-fixture-${large}`), "created");
  const first = JSON.stringify({ type: "message", sessionId: large, cwd, role: "user", content: "Head prompt" });
  const tail = JSON.stringify({ type: "message", sessionId: large, cwd, role: "assistant", content: "Newest CLI response" });
  const padding = JSON.stringify({ type: "metadata", padding: "x".repeat(720 * 1024) }) + "\n";
  writeFileSync(join(folder, large + ".jsonl"), `${first}\n${padding.repeat(19)}${tail}\n`);
  const longChat = await client.call("chat.adopt", { projectId: project.id, providerId: "codebuddy", sessionId: large });
  expect((await client.call("task.get", { taskId: longChat.id })).messages.at(-1)?.text).toBe("Newest CLI response");
});

test("a CLI-first tab adopts a native conversation without replacing the board tab", async () => {
  const home = scratch();
  const providerModule = pathToFileURL(resolve("packages/providers/dist/index.js")).href;
  writeFileSync(join(home, "settings.json"), JSON.stringify({ plugins: ["terminal-agent.mjs"] }));
  writeFileSync(join(home, "terminal-agent.mjs"), `
    import { builtInProviders } from ${JSON.stringify(providerModule)};
    export default {
      ...builtInProviders.find(({ id }) => id === "codex"), id: "terminal-fixture",
      command: ${JSON.stringify(process.execPath)}, args: ${JSON.stringify([fixture, "codex"])},
      terminal: { command: ${JSON.stringify(process.execPath)} },
    };
  `);
  const client = await connect((await start({ home })).connection.direct);
  const cwd = scratch();
  const project = await client.call("project.add", { path: cwd });
  const providerId = "terminal-fixture";
  const chat = await client.call("chat.create", { projectId: project.id, providerId });
  const started = await client.call("chat.terminal.open", { taskId: chat.id });
  expect(started.terminal?.active).toBe(true);
  expect(started.nativeConversationPending).toBe(true);
  await client.call("chat.terminal.close", { taskId: chat.id });
  await expect(client.call("task.message", { taskId: chat.id, text: "Should not fork silently" })).rejects.toThrow();
  const sessionId = "b379bdad-5220-4a2c-9470-7fb3de129b8e";
  writeFileSync(join(cwd, `.agentboard-fixture-${sessionId}`), "created");
  writeFileSync(join(cwd, ".agentboard-native-history.json"), JSON.stringify([
    { id: sessionId, cwd, name: "Started in CLI", updatedAt: 1_778_000_000, prompt: "CLI input", reply: "CLI output" },
  ]));
  const adopted = await client.call("chat.adopt", { projectId: project.id, providerId, taskId: chat.id, sessionId });
  expect(adopted.id).toBe(chat.id);
  expect(adopted.nativeConversationPending).toBeUndefined();
  expect((await client.call("task.get", { taskId: chat.id })).messages.map(({ text }) => text)).toEqual(["CLI input", "CLI output"]);
});

test.each(["codex", "antigravity"])("%s imports project CLI history and continues its native conversation", async (providerId) => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const cwd = scratch();
  const other = scratch();
  const project = await client.call("project.add", { path: cwd });
  const sessionId = "4db84f5d-fcd7-4cd1-852b-fd8c286b1ae1";
  writeFileSync(join(cwd, `.agentboard-fixture-${sessionId}`), "created");
  writeFileSync(join(cwd, ".agentboard-native-history.json"), JSON.stringify([
    { id: sessionId, cwd, name: "CLI from this project", updatedAt: 1_778_000_000, prompt: "Prior question", reply: "Prior answer" },
    { id: "another-session", name: "A different project", cwd: other, updatedAt: 1_778_000_001 },
  ]));
  await client.call("provider.set", { providerId, config: { command: process.execPath, args: [fixture, providerId] } });
  expect(await client.call("chat.history", { projectId: project.id, providerId })).toEqual([
    { id: sessionId, title: "CLI from this project", updatedAt: new Date(1_778_000_000_000).toISOString() },
  ]);
  await expect(client.call("chat.adopt", { projectId: project.id, providerId, sessionId: "another-session" })).rejects.toThrow();
  const chat = await client.call("chat.adopt", { projectId: project.id, providerId, sessionId });
  expect((await client.call("task.get", { taskId: chat.id })).messages.map(({ text }) => text)).toEqual(["Prior question", "Prior answer"]);
  expect((await client.call("chat.adopt", { projectId: project.id, providerId, sessionId })).id).toBe(chat.id);
  await client.call("task.message", { taskId: chat.id, text: "Continue imported CLI" });
  const continued = await waitTask(client, chat.id, "running");
  expect(continued.messages.at(-1)?.text).toContain(`fixture session ${sessionId}: Continue imported CLI [restored]`);
});

test("changes the provider in place and forwards prior context on the next send", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const cwd = scratch();
  const project = await client.call("project.add", { path: cwd });
  for (const providerId of ["codex", "cursor"]) {
    await client.call("provider.set", { providerId, config: { command: process.execPath, args: [fixture, providerId] } });
  }
  const catalog = await client.call("provider.models", { providerId: "cursor" });
  expect(catalog.choices.map(({ id }) => id)).toContain("cursor-fast");
  const chat = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  await client.call("task.message", { taskId: chat.id, text: "Prior conversation" });
  const prior = await waitTask(client, chat.id, "running");
  await client.call("chat.approval", { taskId: chat.id, approval: "manual" });
  await expect(client.call("chat.switchProvider", { taskId: chat.id, providerId: "cursor", model: "missing-model" }))
    .rejects.toThrow("所选模型在此会话中不可用");
  expect((await client.call("task.get", { taskId: chat.id })).task.providerId).toBe("codex");
  const switched = await client.call("chat.switchProvider", { taskId: chat.id, providerId: "cursor", model: "cursor-fast" });
  expect(switched).toMatchObject({ id: chat.id, providerId: "cursor", active: false, chatApproval: "manual", selectedOptions: { model: "cursor-fast" } });
  expect(switched.controls?.options[0]).toMatchObject({ id: "cursor-model", current: "cursor-fast" });
  const idle = await client.call("task.get", { taskId: chat.id });
  expect(idle.messages.map(({ text }) => text)).toEqual(prior.messages.map(({ text }) => text));
  await client.call("task.message", { taskId: chat.id, text: "Continue on Cursor" });
  await waitTask(client, chat.id, "running");
  const { prompt, model } = JSON.parse(readFileSync(join(cwd, ".agentboard-cursor-prompt"), "utf8"));
  expect(prompt).toContain("Prior conversation");
  expect(prompt).toContain("Continue on Cursor");
  expect(model).toBe("cursor-fast");
  await client.call("task.message", { taskId: chat.id, text: "Second Cursor prompt" });
  await waitTask(client, chat.id, "running");
  expect(JSON.parse(readFileSync(join(cwd, ".agentboard-cursor-prompt"), "utf8")).prompt).toBe("Second Cursor prompt");
});

test("switches the model after a Codex draft loses its unmaterialized rollout", async () => {
  const home = scratch();
  const cwd = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: {
    command: process.execPath, args: [fixture, "codex"], env: { FIXTURE_LAZY_CODEX_ROLLOUT: "1" },
  } });
  const project = await client.call("project.add", { path: cwd });
  const chat = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  await client.call("chat.controls", { taskId: chat.id });
  await client.call("provider.set", { providerId: "codex", config: { enabled: true } });
  const queryMarker = join(cwd, ".agentboard-fixture-model-query");
  const originalThread = readFileSync(queryMarker, "utf8");
  const other = await connect(daemon.connection.direct);
  const switching = client.call("chat.option", { taskId: chat.id, option: "model", value: "fixture-alternate" });
  void switching.catch(() => undefined);
  await expect.poll(() => readFileSync(queryMarker, "utf8"), { timeout: 10_000 }).not.toBe(originalThread);
  await expect(other.call("task.message", { taskId: chat.id, text: "Must wait for selection" })).rejects.toThrow();
  const changed = await switching;
  expect(changed.options).toContainEqual(expect.objectContaining({ id: "model", current: "fixture-alternate" }));
  client.close();
  await daemon.close();

  const reopened = await connect((await start({ home })).connection.direct);
  await reopened.call("task.message", { taskId: chat.id, text: "First message after changing models" });
  const finished = await waitTask(reopened, chat.id, "running");
  expect(finished.task.error).toBeUndefined();
  expect(readFileSync(join(cwd, ".agentboard-fixture-turn-model"), "utf8")).toBe("fixture-alternate");
  expect(finished.messages.at(-1)?.text).toContain("First message after changing models");
  const first = finished.messages.find(({ role }) => role === "user")!;
  await reopened.call("chat.rewind", { taskId: chat.id, messageId: first.id });
  await reopened.call("provider.set", { providerId: "codex", config: { enabled: true } });
  await expect(reopened.call("chat.option", { taskId: chat.id, option: "model", value: "fixture-model" }))
    .rejects.toThrow("no rollout found");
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

test.each([
  ["codex", "Fixture model"],
  ["cursor", "Fixture Cursor model"],
  ["codebuddy", "Fixture ACP model"],
])("lists %s models without creating a board conversation", async (providerId, label) => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId, config: {
    command: process.execPath, args: [fixture, providerId], env: { FIXTURE_MODEL_CATALOG: "1" },
  } });
  const result = await client.call("provider.models", { providerId });
  expect(result.choices).toContainEqual({ id: "fixture-model", label });
  const snapshot = await client.call("board.get", {});
  expect(snapshot.capabilities?.providerModels).toBe(true);
  expect(snapshot.chats).toEqual([]);
});

test("persists Provider defaults and overrides without exposing secret values or restarting live chats", async () => {
  const home = scratch();
  const cwd = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: {
    command: process.execPath, args: [fixture, "codex"], surface: "chat",
  } });
  const secret = "provider-env-fixture-secret";
  await client.call("provider.environment", { providerId: "codex", name: "FIXTURE_RECORD_PERMISSIONS", value: "1" });
  const configured = await client.call("provider.environment", { providerId: "codex", name: "TEST_SECRET", value: secret });
  expect(configured.envKeys).toContain("TEST_SECRET");
  expect(JSON.stringify(configured)).not.toContain(secret);
  await client.call("provider.defaults", { approval: "manual", codexHistoryHome: home });
  const project = await client.call("project.add", { path: cwd });
  const task = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  await client.call("task.message", { taskId: task.id, text: "Manual approval" });
  await waitTask(client, task.id, "running");
  expect(JSON.parse(readFileSync(join(cwd, ".agentboard-fixture-permissions.json"), "utf8")))
    .toEqual({ policy: "on-request", sandbox: "read-only", reviewer: "user" });

  await client.call("provider.default", { providerId: "blank-terminal" });
  await client.call("provider.defaults", { surface: "cli" });
  await client.call("task.message", { taskId: task.id, text: "Keep using this session" });
  const continued = await waitTask(client, task.id, "running");
  expect(continued.messages.at(-1)?.text).not.toContain("[restored]");
  client.close();
  await daemon.close();
  const reopened = await connect((await start({ home })).connection.direct);
  expect(await reopened.call("board.get", {})).toMatchObject({
    capabilities: { providerSettings: true }, defaultProvider: "blank-terminal",
    providerDefaults: { approval: "manual", surface: "cli" },
  });
  const cleared = await reopened.call("provider.environment", { providerId: "codex", name: "TEST_SECRET" });
  expect(cleared.envKeys).not.toContain("TEST_SECRET");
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
