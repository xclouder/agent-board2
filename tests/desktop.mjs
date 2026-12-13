import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { _electron } from "playwright-core";
import { BoardClient } from "@agentboard2/client";
import { readConnection, startDaemon } from "@agentboard2/daemon";
import { createPairingLink } from "@agentboard2/protocol";
import { WebSocket } from "ws";

const require = createRequire(import.meta.url);
const desktop = resolve("packages/desktop");
const taskTitle = "Submit the first result";
const executablePath = process.env.AGENTBOARD2_TEST_DESKTOP || require("electron");
const home = mkdtempSync(join(tmpdir(), "agentboard2-desktop-"));
const projectPath = join(home, "checkout");
mkdirSync(projectPath);
const localHome = join(home, "local");
mkdirSync(localHome);
writeFileSync(join(localHome, "settings.json"), JSON.stringify({ port: 0, name: "Desktop fixture" }));
const remote = process.env.AGENTBOARD2_TEST_RELAY
  ? await startDaemon({ home: join(home, "remote"), port: 0, name: "Remote fixture", relay: process.env.AGENTBOARD2_TEST_RELAY })
  : undefined;
let app;
let client;
let pid;
let legacy;
const socket = (url) => new WebSocket(url);
const profile = "--user-data-dir=" + join(home, "profile");

const launch = () => _electron.launch({
  executablePath,
  args: process.env.AGENTBOARD2_TEST_DESKTOP ? [profile] : [desktop, profile],
  env: { ...process.env, AGENTBOARD2_HOME: localHome },
  timeout: 20_000,
});
const wait = (locator) => locator.waitFor({ state: "visible", timeout: 12_000 });
async function closeApp(application) {
  const launcher = application.process();
  const mainPid = await application.evaluate(() => process.pid);
  const timeout = new AbortController();
  const delay = new Promise((done) => {
    const timer = setTimeout(done, 5000);
    timeout.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  });
  await Promise.race([application.close().catch(() => undefined), delay]);
  timeout.abort();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try { process.kill(mainPid, 0); } catch (error) {
      if (error.code !== "ESRCH") throw error;
      if (launcher?.exitCode === null && launcher.signalCode === null) launcher.kill();
      return;
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error("Electron main process did not quit");
}

try {
  legacy = fork(resolve("tests/fixtures/legacy-daemon.mjs"), [localHome]);
  const [ready] = await once(legacy, "message", { signal: AbortSignal.timeout(10_000) });
  assert.equal(ready, "ready");
  app = await launch();
  const page = await app.firstWindow();
  page.on("pageerror", (error) => console.error("Renderer:", error));
  await wait(page.getByText("1 台在线"));
  assert.equal(readConnection(localHome).pid, legacy.pid);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await wait(page.getByText(/daemon 版本过旧/u));
  await page.getByRole("button", { name: "关闭弹窗", exact: true }).click();
  const shutdown = once(legacy, "exit", { signal: AbortSignal.timeout(15_000) });
  legacy.send("idle");
  await shutdown;
  await wait(page.getByRole("button", { name: "机器 Desktop fixture", exact: true }));
  pid = readConnection(localHome).pid;
  assert.notEqual(pid, legacy.pid);
  if (remote) {
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page.getByRole("button", { name: "Relay", exact: true }).click();
    await wait(page.getByText("Relay 未启用"));
    await page.getByLabel("Relay 地址", { exact: true }).fill("https://invalid.example");
    await page.getByRole("button", { name: "保存并重启 daemon" }).click();
    await wait(page.getByText(/请输入有效的/u));
    assert.equal(readConnection(localHome).pid, pid);
    await page.getByLabel("Relay 地址", { exact: true }).fill(process.env.AGENTBOARD2_TEST_RELAY);
    const publicEndpoint = new URL(process.env.AGENTBOARD2_TEST_RELAY);
    publicEndpoint.hostname = "localhost";
    const publicField = page.getByLabel("客户端访问地址（可选）", { exact: true });
    await publicField.fill(publicEndpoint.origin);
    await page.getByRole("button", { name: "保存并重启 daemon" }).click();
    await wait(page.getByText("Relay 已连接", { exact: true }));
    assert.notEqual(readConnection(localHome).pid, pid);
    assert.equal(readConnection(localHome).pairing?.connection.url, publicEndpoint.origin);
    await page.getByRole("button", { name: "显示二维码", exact: true }).click();
    await wait(page.getByLabel("Relay 配对二维码", { exact: true }));
    await page.getByLabel("Relay 地址", { exact: true }).fill("");
    await publicField.fill("");
    await page.getByRole("button", { name: "保存并重启 daemon" }).click();
    await wait(page.getByText("Relay 未启用"));
    assert.equal(readConnection(localHome).pairing, undefined);
    await page.getByRole("button", { name: "关闭弹窗", exact: true }).click();
  }
  const local = readConnection(localHome);
  pid = local.pid;
  assert.notEqual(pid, legacy.pid);
  assert.equal(legacy.exitCode, 0);
  client = new BoardClient(local.direct, {}, socket);
  await client.connect();
  await client.call("provider.set", {
    providerId: "codex", config: { command: process.execPath, args: [resolve("tests/fixtures/agent.mjs"), "codex"] },
  });
  await page.getByRole("button", { name: "＋ 添加项目", exact: true }).click();
  await page.getByLabel("项目目录", { exact: true }).fill(projectPath);
  await page.getByLabel("显示名称（可选）", { exact: true }).fill("UI Checkout");
  await page.getByRole("button", { name: "添加项目", exact: true }).click();
  await wait(page.getByRole("button", { name: "UI Checkout", exact: true }));

  await page.getByRole("button", { name: "UI Checkout", exact: true }).click();
  await wait(page.getByRole("heading", { name: "UI Checkout", exact: true }));
  assert.equal(await page.getByLabel("全局任务看板", { exact: true }).count(), 0);
  assert.equal(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered("Ctrl+Shift+I")), true);
  if (process.platform === "win32") {
    const mainPid = await app.evaluate(() => process.pid);
    execFileSync("powershell.exe", ["-NoProfile", "-Command",
      `$keys = New-Object -ComObject WScript.Shell; if (-not $keys.AppActivate(${mainPid})) { exit 1 }; Start-Sleep -Milliseconds 220; $keys.SendKeys('^+i')`],
    { windowsHide: true });
  } else await page.getByRole("button", { name: "新建任务", exact: true }).click();
  await wait(page.getByLabel("任务描述", { exact: true }));
  const optionalTaskTitle = page.getByLabel("任务标题（可选）", { exact: true });
  assert.equal(await optionalTaskTitle.count(), 0);
  await page.getByRole("button", { name: "展开执行设置", exact: true }).click();
  await wait(optionalTaskTitle);
  await page.getByRole("button", { name: "收起执行设置", exact: true }).click();
  assert.equal(await optionalTaskTitle.count(), 0);
  await page.getByLabel("任务描述", { exact: true }).fill(taskTitle);
  await page.getByRole("button", { name: "加入待办", exact: true }).click();
  const queued = await client.call("board.get", {});
  const queuedTask = queued.tasks.find(({ description }) => description === taskTitle);
  assert.equal(queuedTask?.projectId, queued.projects.find(({ name }) => name === "UI Checkout")?.id);
  assert.equal(queuedTask?.title, "");
  await page.getByRole("button", { name: /全局看板/u }).click();
  await page.getByRole("button", { name: taskTitle, exact: true }).click();
  await wait(page.getByRole("button", { name: `关闭页签 ${taskTitle}`, exact: true }));
  await wait(page.getByRole("button", { name: "配置执行", exact: true }));
  await page.getByRole("button", { name: /全局看板/u }).click();
  await page.getByRole("button", { name: taskTitle, exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "编辑任务", exact: true }).click();
  await page.getByRole("button", { name: "展开执行设置", exact: true }).click();
  const startTask = page.getByRole("button", { name: "启动任务", exact: true });
  assert.equal(await startTask.isEnabled(), false);
  await page.getByRole("button", { name: "Codex", exact: true }).click();
  const firstModel = page.getByRole("button", { name: "Fixture model", exact: true });
  const fastModel = page.getByRole("button", { name: "Fixture fast", exact: true });
  await fastModel.click();
  assert.equal(await firstModel.isVisible(), true);
  assert.equal(await page.getByRole("button", { name: "low", exact: true }).isVisible(), true);
  await firstModel.click();
  assert.equal(await fastModel.isVisible(), true);
  assert.equal(await page.getByRole("button", { name: "low", exact: true }).count(), 0);
  await page.getByRole("button", { name: "high", exact: true }).click();
  await startTask.click();
  await wait(page.getByText("fixture session", { exact: false }));
  await page.getByLabel("审核反馈", { exact: true }).fill("Explain the revised result");
  await page.getByRole("button", { name: "退回继续执行", exact: true }).click();
  await wait(page.getByText(/fixture session.*Explain the revised result/u));
  await page.getByRole("button", { name: "验收完成", exact: true }).click();
  await wait(page.getByRole("button", { name: `关闭页签 ${taskTitle}` }));
  await page.getByRole("button", { name: "＋ 对话", exact: true }).click();
  await page.getByRole("button", { name: "打开会话", exact: true }).click();
  await page.getByLabel("继续对话", { exact: true }).fill("Standalone conversation");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await wait(page.getByText(/fixture session.*Standalone conversation/u));
  await page.getByRole("button", { name: taskTitle, exact: true }).click();
  await wait(page.getByText(/fixture session.*Explain the revised result/u));
  await page.getByRole("button", { name: /全局看板/u }).click();
  await page.getByRole("button", { name: "新建任务", exact: true }).click();
  await page.getByLabel("任务描述", { exact: true }).fill("Quick note");
  await page.getByRole("button", { name: "加入待办", exact: true }).click();
  await page.getByRole("button", { name: "Quick note", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "编辑任务", exact: true }).click();
  await page.getByLabel("任务描述", { exact: true }).fill("Submit an internal task");
  await page.getByRole("button", { name: "展开执行设置", exact: true }).click();
  await page.getByRole("button", { name: "Codex", exact: true }).click();
  await page.getByRole("button", { name: "Fixture fast", exact: true }).click();
  await page.getByRole("button", { name: "low", exact: true }).click();
  await page.getByRole("button", { name: "启动任务", exact: true }).click();
  await wait(page.getByText(/fixture session.*Submit an internal task/u));
  await wait(page.getByRole("button", { name: "验收完成", exact: true }));
  await page.getByRole("button", { name: "返回看板", exact: true }).click();
  const internalTaskCard = page.getByRole("button", { name: "Submit an internal task", exact: true });
  await internalTaskCard.click();
  await wait(page.getByText(/fixture session.*Submit an internal task/u));
  await page.getByRole("button", { name: "返回看板", exact: true }).click();
  await internalTaskCard.click({ button: "right" });
  await page.getByRole("menuitem", { name: "编辑任务", exact: true }).click();
  await page.getByRole("button", { name: "删除任务", exact: true }).click();
  await page.getByRole("button", { name: "确认删除", exact: true }).click();
  await page.getByRole("button", { name: "确认删除", exact: true }).waitFor({ state: "hidden", timeout: 12_000 });
  assert.equal((await client.call("board.get", {})).tasks.some(({ description }) => description === "Submit an internal task"), false);
  await page.getByRole("button", { name: "UI Checkout", exact: true }).click();
  await page.getByRole("button", { name: taskTitle, exact: true }).click();
  if (process.env.AGENTBOARD2_TEST_SCREENSHOT) await page.screenshot({ path: process.env.AGENTBOARD2_TEST_SCREENSHOT });
  const nativeId = "a6d68b50-5564-43e5-ace6-c96b7cfaf3e9";
  writeFileSync(join(projectPath, `.agentboard-fixture-${nativeId}`), "created");
  writeFileSync(join(projectPath, ".agentboard-native-history.json"), JSON.stringify([
    { id: nativeId, name: "Desktop native conversation", cwd: projectPath, updatedAt: 1_778_000_000,
      prompt: "Previously asked from the CLI", reply: "Previously answered in the CLI" },
  ]));
  await page.getByRole("button", { name: "会话历史", exact: true }).click();
  await page.getByRole("button", { name: "导入 CLI 会话", exact: true }).click();
  await page.getByRole("button", { name: /Desktop native conversation/u }).click();
  await wait(page.getByText("Previously answered in the CLI", { exact: true }));
  if (process.env.AGENTBOARD2_TEST_DESKTOP_HISTORY_SCREENSHOT) {
    await page.screenshot({ path: process.env.AGENTBOARD2_TEST_DESKTOP_HISTORY_SCREENSHOT });
  }
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await wait(page.getByRole("heading", { name: "新 Agent", exact: true }));
  await wait(page.getByRole("heading", { name: "已安装", exact: true }));
  await page.getByRole("button", { name: "默认 Agent", exact: true }).click();
  await page.getByRole("menuitem", { name: "空白终端", exact: true }).click();
  assert.equal((await client.call("board.get", {})).defaultProvider, "blank-terminal");
  await page.getByRole("button", { name: "默认 Agent", exact: true }).click();
  await page.getByRole("menuitem", { name: "自动", exact: true }).click();
  if (process.env.AGENTBOARD2_TEST_PROVIDER_SCREENSHOT) {
    await page.screenshot({ path: process.env.AGENTBOARD2_TEST_PROVIDER_SCREENSHOT });
  }
  await page.getByRole("button", { name: "显示 Codex 详情", exact: true }).click();
  await wait(page.getByLabel("命令", { exact: true }));
  await page.getByLabel("新环境变量名称", { exact: true }).fill("DESKTOP_TEST");
  await page.getByLabel("DESKTOP_TEST", { exact: true }).fill("fixture value");
  await page.getByRole("button", { name: "保存", exact: true, disabled: false }).click();
  await wait(page.getByRole("button", { name: "移除", exact: true }));
  await page.getByRole("button", { name: "AI Provider 账号", exact: true }).click();
  await wait(page.getByRole("heading", { name: "Antigravity Chat 登录", exact: true }));
  await page.getByRole("button", { name: "Chat 账号类型", exact: true }).click();
  await page.getByRole("menuitem", { name: "Gemini API Key", exact: true }).click();
  await page.getByLabel("Gemini API Key", { exact: true }).fill("desktop-test-api-key");
  await page.getByRole("button", { name: "保存 Chat 登录方式", exact: true }).click();
  await wait(page.getByRole("button", { name: "移除已保存的 Key", exact: true }));
  assert.equal((await client.call("provider.antigravity.auth", {})).auth.method, "gemini-api-key");
  await page.getByRole("button", { name: "应用更新", exact: true }).click();
  await wait(page.getByText(/0\.0\.1/u).last());
  if (process.env.AGENTBOARD2_TEST_LIVE_UPDATES === "1") {
    await page.getByRole("button", { name: "检查更新", exact: true }).click();
    await wait(page.getByText("当前已是最新版本", { exact: true }));
  }
  await page.getByRole("button", { name: "关闭弹窗", exact: true }).click();
  await page.getByRole("button", { name: /全局看板/u }).click();

  if (remote) {
    const remoteClient = new BoardClient(remote.connection.direct, {}, socket);
    try {
      await remoteClient.connect();
      const project = await remoteClient.call("project.add", { path: projectPath, name: "Remote UI Checkout" });
      await remoteClient.call("task.create", { projectId: project.id, title: "Remote card", description: "Separate machine" });
    } finally { remoteClient.close(); }
    await page.getByRole("button", { name: "连接远程机器", exact: true }).click();
    await page.getByLabel("配对链接", { exact: true }).fill(createPairingLink(remote.connection.pairing));
    await page.getByRole("button", { name: "连接机器", exact: true }).click();
    await wait(page.getByText("2 台在线"));
    await wait(page.getByRole("button", { name: "Remote card", exact: true }));
    await page.getByRole("button", { name: "Remote UI Checkout", exact: true }).click();
    await wait(page.getByRole("heading", { name: "Remote UI Checkout", exact: true }));
    assert.equal(await page.getByRole("button", { name: taskTitle, exact: true }).count(), 0);
    await page.getByRole("button", { name: /全局看板/u }).click();
  }
  await closeApp(app);
  app = undefined;
  const snapshot = await client.call("board.get", {});
  assert.equal(snapshot.tasks.find(({ title }) => title === taskTitle)?.stage, "done");
  app = await launch();
  const reopened = await app.firstWindow();
  await wait(reopened.getByRole("button", { name: taskTitle, exact: true }));
  if (remote) await wait(reopened.getByRole("button", { name: "Remote card", exact: true }));
  assert.equal(readConnection(localHome).pid, pid);
  await reopened.getByRole("button", { name: "UI Checkout", exact: true }).click();
  await wait(reopened.getByRole("button", { name: `关闭页签 ${taskTitle}`, exact: true }));
  await wait(reopened.getByRole("button", { name: "关闭页签 Standalone conversation", exact: true }));
  await wait(reopened.getByRole("button", { name: "关闭页签 Desktop native conversation", exact: true }));
  await closeApp(app);
  app = undefined;
  assert.equal(readConnection(localHome).managedByDesktop, true);
  assert.equal(await client.call("daemon.shutdown", {}), true);
  console.log("Desktop workflow passed");
} catch (error) {
  console.error(error);
  throw error;
} finally {
  try {
    if (app) await closeApp(app).catch(() => undefined);
  } finally {
    client?.close();
    if (legacy?.exitCode === null && legacy.signalCode === null) legacy.kill();
    await remote?.close();
    try { process.kill(pid ?? readConnection(localHome).pid); } catch { /* No test daemon to stop. */ }
    try { rmSync(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }); }
    catch (error) {
      if (process.platform !== "win32" || !["EPERM", "EBUSY"].includes(error.code)) throw error;
      console.warn("Windows still holds the isolated Electron test profile:", home);
    }
  }
}

// The packaged Electron debugger can leave its transport open after both windows have exited.
process.exit(0);
