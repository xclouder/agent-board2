import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { _electron } from "playwright-core";
import { BoardClient } from "@agentboard2/client";
import { readConnection } from "@agentboard2/daemon";
import { WebSocket } from "ws";

const require = createRequire(import.meta.url);
const appVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const desktop = resolve("packages/desktop");
const executablePath = process.env.AGENTBOARD2_TEST_DESKTOP || require("electron");
const home = mkdtempSync(join(tmpdir(), "agentboard2-desktop-"));
const projectPath = join(home, "checkout");
mkdirSync(projectPath);
const localHome = join(home, "local");
mkdirSync(localHome);
writeFileSync(join(localHome, "settings.json"), JSON.stringify({ port: 0, name: "Desktop fixture" }));
let app;
let client;
let pid;
let legacy;
const socket = (url) => new WebSocket(url);
const profile = "--user-data-dir=" + join(home, "profile");

const launch = () => _electron.launch({
  executablePath,
  args: process.env.AGENTBOARD2_TEST_DESKTOP ? [profile] : [desktop, profile],
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, AGENTBOARD2_HOME: localHome },
  timeout: 20_000,
});
const wait = (locator) => locator.waitFor({ state: "visible", timeout: 12_000 });
const mouseBack = page => page.evaluate(() => {
  for (const type of ["mousedown", "mouseup"]) {
    document.body.dispatchEvent(new MouseEvent(type, { button: 3, bubbles: true, cancelable: true }));
  }
});
async function checkDesktopBack(application, page) {
  const board = page.getByRole("textbox", { name: "筛选任务", exact: true });
  const project = page.getByRole("button", { name: "UI Checkout", exact: true });
  const tabs = page.getByTestId("desktop-chat-tabs");
  await board.fill("saved filter");
  await project.click();
  await wait(tabs);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const exit = page.getByRole("button", { name: "返回工作台", exact: true });
  await wait(exit);
  const win = await application.browserWindow(page);
  await win.evaluate(win => win.emit("app-command", { preventDefault() {} }, "browser-forward"));
  assert.ok(await exit.isVisible());
  await win.evaluate(win => win.emit("app-command", { preventDefault() {} }, "browser-backward"));
  await wait(tabs);
  await page.getByRole("button", { name: "新建任务", exact: true }).click();
  const draft = page.getByLabel("任务详情", { exact: true });
  await draft.fill("Unsaved");
  await wait(page.getByRole("dialog"));
  await mouseBack(page);
  await wait(page.getByRole("button", { name: "放弃并关闭", exact: true }));
  await page.getByRole("button", { name: "放弃并关闭", exact: true }).click();
  await draft.waitFor({ state: "hidden" });
  await mouseBack(page);
  await wait(board);
  assert.equal(await board.inputValue(), "saved filter");
  await board.clear();
}
async function checkQuickAsk(application, board, client) {
  await client.call("provider.set", { providerId: "codex", config: {
    command: process.execPath, args: [resolve("tests/fixtures/quick-ask.mjs")],
  } });
  const opened = application.waitForEvent("window", { timeout: 8000 });
  await board.getByRole("button", { name: "快速问答", exact: true }).click();
  const popup = await opened;
  popup.setDefaultTimeout(10000);
  await popup.getByText("问答设置", { exact: true }).click();
  await popup.getByText("修改快捷键", { exact: true }).click();
  await popup.keyboard.press("Control+Alt+Shift+F9");
  await wait(popup.getByText("Ctrl+Alt+Shift+F9", { exact: true }));
  assert.ok(await application.evaluate(({ globalShortcut }) => globalShortcut.isRegistered("Ctrl+Alt+Shift+F9")));
  await popup.getByText("关闭快捷键", { exact: true }).click();
  await wait(popup.getByText("已关闭", { exact: true }));
  await popup.getByText("恢复默认", { exact: true }).click();
  await popup.getByPlaceholder("留空使用 Agent 默认模型").fill("small");
  await popup.getByText("保存问答设置", { exact: true }).click();
  await wait(popup.getByText("已保存", { exact: true }));
  await popup.getByText("返回快速问答", { exact: true }).click();
  const input = popup.getByPlaceholder("每次提问独立回答");
  await wait(input);
  assert.ok(await input.evaluate(node => document.activeElement === node));
  await input.fill("Hello");
  await input.press("Shift+Enter");
  await popup.keyboard.type("World");
  await input.press("Enter");
  await wait(popup.getByText("small/Hello World", { exact: true }));
  const native = await application.browserWindow(popup);
  assert.ok(await native.evaluate(win => win.isAlwaysOnTop()));
  async function checkVisibility(visible) {
    for (let i = 0; i < 50; i++) {
      if (await native.evaluate(win => win.isVisible()) === visible) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail("Unexpected quick ask window visibility");
  }
  await popup.keyboard.press("Escape");
  await checkVisibility(false);
  await board.getByRole("button", { name: "快速问答", exact: true }).click();
  await checkVisibility(true);
  await wait(popup.getByText("small/Hello World", { exact: true }));
  await popup.close();
}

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
  await wait(page.getByText(/正在使用旧版 daemon/u));
  assert.equal(readConnection(localHome).pid, legacy.pid);
  const shutdown = once(legacy, "exit", { signal: AbortSignal.timeout(15_000) });
  legacy.send("idle");
  await shutdown;
  await wait(page.getByText("Desktop fixture", { exact: true }));
  pid = readConnection(localHome).pid;
  assert.notEqual(pid, legacy.pid);
  if (process.platform === "win32" && process.env.AGENTBOARD2_TEST_DESKTOP) {
    const output = execFileSync("cmd.exe", ["/d", "/c", "agentboard2.cmd", "integration", "execute-configs"], {
      cwd: dirname(executablePath), env: { ...process.env, AGENTBOARD2_HOME: localHome },
      encoding: "utf8", windowsHide: true, timeout: 30000,
    });
    assert.deepEqual(JSON.parse(output), [{ category: "default", name: "默认执行", isDefault: true }]);
  }
  assert.equal(await page.getByRole("button", { name: "连接远程机器", exact: true }).count(), 0);
  const local = readConnection(localHome);
  pid = local.pid;
  assert.notEqual(pid, legacy.pid);
  assert.equal(legacy.exitCode, 0);
  client = new BoardClient(local.direct, {}, socket);
  await client.connect();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "快捷键", exact: true }).click();
  await wait(page.getByText("Ctrl+Shift+K", { exact: true }));
  await page.getByText("修改快捷键", { exact: true }).click();
  await page.keyboard.press("Control+Alt+Shift+F8");
  await wait(page.getByText("Ctrl+Alt+Shift+F8", { exact: true }));
  assert.ok(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered("Ctrl+Alt+Shift+F8")));
  await assert.rejects(page.evaluate(() => window.agentboard2.askShortcut("Ctrl+Alt+Shift+F8")), /快捷键已被占用/u);
  await page.getByText("关闭快捷键", { exact: true }).click();
  await wait(page.getByText("已关闭", { exact: true }));
  assert.ok(!await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered("Ctrl+Alt+Shift+F8")));
  await page.getByText("恢复默认", { exact: true }).click();
  // A running desktop instance can own the default key in a shared test session.
  if (process.env.AGENTBOARD2_TEST_SKIP_GLOBAL_SHORTCUT === "1") {
    await wait(page.getByText("Ctrl+Shift+K", { exact: true }).or(page.getByText(/快捷键已被占用/u)));
  } else await wait(page.getByText("Ctrl+Shift+K", { exact: true }));
  const middleClickSwitch = page.getByRole("switch", { name: "全局连续两次按鼠标滚轮打开全局看板", exact: true });
  await wait(middleClickSwitch);
  if (process.platform === "win32") {
    assert.deepEqual(await page.evaluate(() => window.agentboard2.boardMiddleClick()), { enabled: true, active: true, supported: true });
    assert.equal(await middleClickSwitch.isChecked(), true);
    await middleClickSwitch.click();
    await wait(page.getByRole("switch", { name: "全局连续两次按鼠标滚轮打开全局看板", exact: true, checked: false }));
    assert.deepEqual(await page.evaluate(() => window.agentboard2.boardMiddleClick()), { enabled: false, active: false, supported: true });
    await middleClickSwitch.click();
    await wait(page.getByRole("switch", { name: "全局连续两次按鼠标滚轮打开全局看板", exact: true, checked: true }));
    assert.deepEqual(await page.evaluate(() => window.agentboard2.boardMiddleClick()), { enabled: true, active: true, supported: true });
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send("agentboard2:open-board"));
  await wait(page.getByRole("textbox", { name: "筛选任务", exact: true }));
  await checkQuickAsk(app, page, client);
  await client.call("provider.set", {
    providerId: "codex", config: { command: process.execPath, args: [resolve("tests/fixtures/agent.mjs"), "codex"],
      env: { AGENTBOARD2_A2UI: "1", FIXTURE_TASK_EFFORTS: "1" } },
  });
  await client.call("provider.set", {
    providerId: "cursor", config: { command: process.execPath, args: [resolve("tests/fixtures/agent.mjs"), "cursor"] },
  });
  await wait(page.getByTestId("online-machine").first());
  assert.equal(await page.getByText(/台在线$/u).count(), 0);
  assert.equal(await page.getByRole("button", { name: "账号与设备", exact: true }).count(), 0);
  await page.getByRole("button", { name: /全局看板/u }).click();
  const [taskFilterBox, createTaskBox] = await Promise.all([
    page.getByRole("textbox", { name: "筛选任务", exact: true }).boundingBox(),
    page.getByRole("button", { name: "新建任务", exact: true }).boundingBox(),
  ]);
  assert.ok(taskFilterBox && createTaskBox);
  assert.ok(createTaskBox.y + createTaskBox.height < taskFilterBox.y, "creation stays in the top bar above the board filter");
  assert.ok(createTaskBox.height >= 32 && taskFilterBox.height >= 32);
  const addProject = page.getByRole("button", { name: "添加项目", exact: true });
  const connectMachine = page.getByRole("button", { name: "管理账号主机", exact: true });
  const settings = page.getByRole("button", { name: "设置", exact: true });
  for (const control of [addProject, connectMachine, settings]) {
    assert.equal((await control.textContent()).trim(), "");
    assert.equal(await control.locator("svg").count(), 1);
  }
  const [projectButton, machineButton] = await Promise.all([addProject.boundingBox(), connectMachine.boundingBox()]);
  assert.deepEqual([machineButton.y, machineButton.width, machineButton.height],
    [projectButton.y, projectButton.width, projectButton.height]);
  const removablePath = join(home, "removable");
  mkdirSync(removablePath);
  const removable = await client.call("project.add", { path: removablePath, name: "Removable project" });
  const removableProject = page.getByRole("button", { name: removable.name, exact: true });
  const removeProject = page.getByRole("menuitem", { name: "删除项目", exact: true });
  await removableProject.click();
  assert.equal(await removeProject.count(), 0);
  await removableProject.click({ button: "right" });
  await removeProject.click();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await removableProject.click({ button: "right" });
  await removeProject.click();
  await page.getByRole("button", { name: "确认移除", exact: true }).click();
  await removableProject.waitFor({ state: "hidden" });
  assert.ok(!(await client.call("board.get", {})).projects.some(({ id }) => id === removable.id));
  await page.getByRole("button", { name: /全局看板/u }).click();
  await settings.click();
  assert.equal(await page.getByRole("dialog").count(),0);
  for (const name of ["Agents","AI Provider 账号","项目","能力库","插件管理","聊天","快速问答","语音输入","账号与设备","应用更新"]) {
    await wait(page.getByRole("button",{ name, exact:true }));
  }
  await page.getByRole("button",{ name:"新建任务",exact:true }).click();
  await wait(page.getByLabel("任务详情", {exact:true}));
  await page.getByRole("button",{ name:"关闭弹窗",exact:true }).click();
  await page.getByRole("button", { name: "项目", exact: true }).click();
  const recentCount = page.getByRole("button", { name: "最近项目显示数量" });
  await wait(recentCount.getByText(/5 个（推荐）/u));
  await recentCount.click();
  await page.getByRole("menuitem", { name: "2 个", exact: true }).click();
  await wait(recentCount.getByText(/2 个/u));
  await page.getByLabel("默认项目父目录", { exact: true }).fill(home);
  await page.getByRole("button", { name: "保存目录", exact: true }).click();
  await wait(page.getByText("已保存到 Desktop fixture", { exact: true }));
  await page.getByRole("button", { name: "聊天", exact: true }).click();
  await wait(page.getByRole("radiogroup", { name: "聊天宽度", exact: true }));
  const [scrollSwitch, previewSwitch] = await Promise.all([
    page.getByRole("switch", { name: "发送时滚动到最新消息", exact: true }).boundingBox(),
    page.getByRole("switch", { name: "切换链接预览", exact: true }).boundingBox(),
  ]);
  assert.equal(scrollSwitch?.x, previewSwitch?.x);
  assert.ok(previewSwitch.y > scrollSwitch.y + scrollSwitch.height);
  await page.getByRole("button", { name: "返回工作台", exact: true }).click();
  await addProject.click();
  await page.getByLabel("项目目录", { exact: true }).fill(projectPath);
  await page.getByLabel("显示名称（可选）", { exact: true }).fill("UI Checkout");
  await page.getByRole("button", { name: "添加项目", exact: true }).filter({ hasText: "添加项目" }).click();
  await wait(page.getByRole("button", { name: "UI Checkout", exact: true }));

  await checkDesktopBack(app, page);
  await page.getByRole("button", { name: "UI Checkout", exact: true }).click();
  await wait(page.getByRole("heading", { name: "UI Checkout", exact: true }));
  assert.equal(await page.getByLabel("全局任务看板", { exact: true }).count(), 0);
  const checkShortcut = process.env.AGENTBOARD2_TEST_SKIP_GLOBAL_SHORTCUT !== "1";
  if (checkShortcut) assert.equal(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered("Ctrl+Shift+I")), true);
  if (process.platform === "win32" && checkShortcut) {
    const mainPid = await app.evaluate(() => process.pid);
    execFileSync("powershell.exe", ["-NoProfile", "-Command",
      `$keys = New-Object -ComObject WScript.Shell; if (-not $keys.AppActivate(${mainPid})) { exit 1 }; Start-Sleep -Milliseconds 220; $keys.SendKeys('^+i')`],
    { windowsHide: true });
  } else await page.getByRole("button", { name: "新建任务", exact: true }).click();
  await wait(page.getByLabel("任务标题（可选）", { exact: true }));
  const draft = page.getByLabel("任务详情", { exact: true });
  const closeDraft = page.getByRole("button", { name: "关闭弹窗", exact: true });
  const discard = page.getByRole("button", { name: "放弃并关闭", exact: true });
  const newTask = page.getByRole("button", { name: "新建任务", exact: true });
  const executionSettings = page.getByRole("button", { name: "执行设置", exact: true });
  const defaultEffort = page.getByRole("button", { name: "默认推理强度", exact: true });
  const selectedEffort = (effort, model = "fixture-model") =>
    page.getByText(`codex · ${model} · ${effort}`, { exact: true });
  await executionSettings.click();
  await defaultEffort.waitFor({ state: "visible", timeout: 30_000 });
  await wait(selectedEffort("medium"));
  await defaultEffort.click();
  await page.getByRole("menuitem", { name: "high", exact: true }).click();
  await wait(selectedEffort("high"));
  await closeDraft.click();
  await draft.waitFor({ state: "hidden" });
  await newTask.click();
  await wait(page.getByRole("dialog").filter({ has: draft }));
  await draft.fill("Unsaved idea");
  // The IME can consume keydown, then release Escape after composition ends.
  for (const keydown of [{ isComposing: true }, { keyCode: 229 }, {}, null]) {
    await draft.evaluate((input, down) => {
      const init = { key: "Escape", code: "Escape", bubbles: true };
      const withComposition = !down || Object.keys(down).length === 0;
      if (withComposition) input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      if (down) input.dispatchEvent(new KeyboardEvent("keydown", { ...init, ...down }));
      if (withComposition) input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keyup", init));
    }, keydown);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await discard.count(), 0);
    assert.equal(await draft.inputValue(), "Unsaved idea");
  }
  await page.keyboard.press("Escape");
  await wait(page.getByRole("dialog").filter({ has: discard }));
  await page.keyboard.press("Escape");
  await discard.waitFor({ state: "hidden" });
  assert.equal(await draft.inputValue(), "Unsaved idea");
  await closeDraft.click();
  await discard.click();
  await draft.waitFor({ state: "hidden" });
  await newTask.click();
  await wait(draft);
  assert.equal(await draft.inputValue(), "");
  await page.getByLabel("任务标题（可选）", { exact: true }).fill("Desktop workflow");
  await page.getByLabel("任务详情", { exact: true }).fill("Submit the first result");
  await draft.evaluate(input => {
    const clipboardData = new DataTransfer();
    const canvas = document.createElement("canvas");
    const png = Uint8Array.from(atob(canvas.toDataURL().split(",")[1]), c => c.charCodeAt(0));
    clipboardData.items.add(new File([png], "capture.png", { type: "image/png" }));
    clipboardData.items.add(new File(["brief"], "brief.txt", { type: "text/plain" }));
    input.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  });
  const capture = page.getByRole("button", { name: "预览图片 capture.png", exact: true });
  await wait(capture);
  await wait(page.getByRole("button", { name: "预览附件 brief.txt" }));
  await executionSettings.click();
  await wait(selectedEffort("high"));
  await page.getByText("Fixture alternate", { exact: true }).click();
  await wait(selectedEffort("low", "fixture-alternate"));
  await page.getByRole("switch", { name: "Fast", exact: true }).click();
  await closeDraft.click();
  await page.getByRole("button", { name: "继续编辑", exact: true }).click();
  assert.equal(await draft.inputValue(), "Submit the first result");
  assert.equal(await page.getByRole("switch", { name: "Fast", exact: true }).isChecked(), true);
  const picker = page.getByRole("button", { name: "选择项目", exact: true });
  await picker.click();
  await page.getByRole("tab", { name: "新建项目" }).click();
  await page.getByLabel("项目名称", { exact: true }).fill("New demo");
  await page.getByRole("button", { name: "创建并选择" }).click();
  await wait(picker.getByText("New demo", { exact: true }));
  await wait(page.getByRole("button", { name: /^最近项目：New demo/u }));
  assert.equal(await page.getByLabel("任务详情", { exact: true }).inputValue(), "Submit the first result");
  assert.equal(await page.getByRole("switch", { name: "Fast", exact: true }).isChecked(), true);
  await picker.click();
  await wait(page.getByText("最近项目", { exact: true }));
  await wait(page.getByRole("button", { name: "New demo", exact: true }).filter({ hasText: join(home, "New demo") }));
  await page.getByLabel("搜索项目", { exact: true }).fill(projectPath);
  await page.getByText(projectPath, { exact: true }).click();
  await wait(picker.getByText("UI Checkout", { exact: true }));
  const worktree = page.getByLabel("已有 Git worktree（可选）", { exact: true });
  await worktree.fill(projectPath);
  await page.getByRole("button", { name: /^最近项目：New demo/u }).click();
  await wait(picker.getByText("New demo", { exact: true }));
  assert.equal(await worktree.inputValue(), "");
  await page.getByRole("button", { name: /^最近项目：UI Checkout/u }).click();
  await wait(picker.getByText("UI Checkout", { exact: true }));
  assert.equal(await page.getByRole("switch", { name: "Fast", exact: true }).isChecked(), true);
  await page.getByText("Fixture model", { exact: true }).click();
  await wait(selectedEffort("high"));
  await page.getByRole("button", { name: "low", exact: true }).click();
  await wait(selectedEffort("low"));
  assert.match(await defaultEffort.innerText(), /high/u);
  assert.equal(await page.getByRole("switch", { name: "Fast", exact: true }).count(), 0);
  await page.getByRole("button", { name: "加入待办", exact: true }).click();
  const queued = await client.call("board.get", {});
  assert.equal(queued.tasks.find(({ title }) => title === "Desktop workflow")?.execution?.options?.effort, "low");
  assert.equal(queued.tasks.find(({ title }) => title === "Desktop workflow")?.projectId,
    queued.projects.find(({ name }) => name === "UI Checkout")?.id);
  await page.getByRole("button", { name: /全局看板/u }).click();
  const workflowCard = page.getByRole("button", { name: "Desktop workflow", exact: true });
  const finishItem = page.getByRole("menuitem", { name: "标记完成", exact: true });
  await workflowCard.click({ button: "right" });
  await wait(page.getByRole("menuitem", { name: "删除", exact: true }));
  assert.equal(await finishItem.count(), 0);
  await page.getByRole("menuitem", { name: "编辑", exact: true }).click();
  await page.getByLabel("任务描述", { exact: true }).fill("Submit the edited briefing");
  await executionSettings.click();
  await wait(selectedEffort("low"));
  await defaultEffort.click();
  await page.getByRole("menuitem", { name: "跟随模型", exact: true }).click();
  await wait(selectedEffort("low"));
  assert.match(await defaultEffort.innerText(), /跟随模型/u);
  await wait(capture);
  await page.getByRole("button", { name: "移除附件 brief.txt" }).click();
  await page.getByRole("button", { name: "保存修改", exact: true }).click();
  await wait(workflowCard.getByText("Submit the edited briefing", { exact: true }));
  const disposable = await client.call("task.create", {
    projectId: queued.projects.find(({ name }) => name === "UI Checkout").id,
    title: "Disposable task", description: "Wait forever " + "long-path".repeat(40),
  });
  const disposableCard = page.getByRole("button", { name: disposable.title, exact: true });
  const runningTasks = page.getByTestId("task-column-running");
  const waitingTasks = page.getByTestId("task-column-waiting");
  const keyFilter = page.getByRole("checkbox", { name: "只看关键任务" });
  const taskSearch = page.getByRole("textbox", { name: "筛选任务" });
  await page.getByRole("button", { name: "标为关键任务 · Disposable task" }).click();
  const phone = await page.context().newCDPSession(page);
  await phone.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 1, mobile: false });
  await runningTasks.waitFor({ state: "detached" });
  await taskSearch.fill("workflow");
  await wait(workflowCard);
  await disposableCard.waitFor({ state: "hidden" });
  await keyFilter.click();
  await wait(page.getByText("无匹配项", { exact: true }));
  await page.getByRole("button", { name: "清除任务搜索" }).click();
  await wait(disposableCard);
  assert.equal(await workflowCard.count(), 0);
  await keyFilter.click();
  await wait(workflowCard);
  await phone.send("Emulation.clearDeviceMetricsOverride");
  await phone.detach();
  await wait(runningTasks);
  await keyFilter.click();
  await workflowCard.waitFor({ state: "hidden" });
  await wait(disposableCard);
  await taskSearch.fill("Desktop workflow");
  await disposableCard.waitFor({ state: "hidden" });
  assert.equal(await workflowCard.count(), 0);
  await taskSearch.clear();
  await wait(disposableCard);
  await client.call("task.start", { taskId: disposable.id, providerId: "codex" });
  await wait(runningTasks.getByRole("button", { name: disposable.title, exact: true }));
  await client.call("task.cancel", { taskId: disposable.id });
  await wait(waitingTasks.getByRole("button", { name: disposable.title, exact: true }));
  await waitingTasks.getByRole("button", { name: "取消关键标记 · Disposable task" }).click();
  await disposableCard.waitFor({ state: "hidden" });
  await keyFilter.click();
  await wait(workflowCard);
  await wait(disposableCard);
  // A long unbroken description must not push the last column off screen.
  for (const width of [860, 1200, 1440]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 800), width);
    await page.waitForFunction((width) => Math.abs(window.innerWidth - width) < 32, width);
    await page.waitForFunction(() => {
      const columns = [...document.querySelectorAll('[data-testid^="task-column-"]')];
      const board = columns[0]?.parentElement;
      if (!board || columns.length !== 5 || board.scrollWidth > board.clientWidth) return false;
      const first = columns[0].getBoundingClientRect();
      return columns.every((column) => {
        const box = column.getBoundingClientRect();
        return box.top === first.top && box.width > 0 && Math.abs(box.width - first.width) < 1 &&
          box.left >= 0 && box.right <= window.innerWidth && column.scrollWidth <= column.clientWidth;
      });
    }, undefined, { timeout: 5000 });
    if (process.env.AGENTBOARD2_TEST_BOARD_SCREENSHOTS) {
      await page.screenshot({ path: join(process.env.AGENTBOARD2_TEST_BOARD_SCREENSHOTS, "board-" + width + ".png") });
    }
  }
  assert.equal(await runningTasks.getByRole("button", { name: disposable.title, exact: true }).count(), 0);
  await disposableCard.click();
  await page.getByRole("button", { name: "手动验收完成", exact: true }).click();
  await page.getByRole("button", { name: /全局看板/u }).click();
  await wait(page.getByTestId("task-column-done").getByRole("button", { name: disposable.title, exact: true }));
  await disposableCard.click({ button: "right" });
  await wait(page.getByRole("menuitem", { name: "删除", exact: true }));
  assert.equal(await finishItem.count(), 0);
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await wait(disposableCard);
  await disposableCard.click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  await page.getByRole("button", { name: "确认删除", exact: true }).click();
  await disposableCard.waitFor({ state: "hidden" });
  for (const stage of ["waiting", "review"]) {
    const task = await client.call("task.create", {
      projectId: disposable.projectId, title: "Finish from " + stage,
      description: stage === "review" ? "Submit for review" : "Wait for feedback",
    });
    await client.call("task.start", { taskId: task.id, providerId: "codex" });
    const card = { name: task.title, exact: true };
    await page.getByTestId("task-column-" + stage).getByRole("button", card).click({ button: "right" });
    await finishItem.click();
    await wait(page.getByTestId("task-column-done").getByRole("button", card));
    await client.call("task.delete", { taskId: task.id });
  }
  await workflowCard.click();
  await wait(capture);
  assert.equal(await page.getByRole("button", { name: "预览附件 brief.txt" }).count(), 0);
  await page.getByRole("button", { name: "启动任务", exact: true }).click();
  // Launch stays on the board. Reopen the running task from its card.
  await wait(page.getByTestId("task-column-review").getByRole("button", { name: "Desktop workflow", exact: true }));
  await workflowCard.click();
  await wait(page.getByText("fixture session", { exact: false }));
  await page.getByLabel("审核反馈", { exact: true }).fill("Which branch?");
  await page.getByRole("button", { name: "发送追问", exact: true }).click();
  await wait(page.getByText(/fixture session.*Which branch/u));
  await wait(page.getByRole("button", { name: "验收完成", exact: true }));
  await page.getByLabel("审核反馈", { exact: true }).fill("Submit the revised result");
  await page.getByRole("button", { name: "退回继续执行", exact: true }).click();
  await wait(page.getByText(/fixture session.*Submit the revised result/u));
  await page.getByRole("button", { name: "验收完成", exact: true }).click();
  await wait(page.getByRole("button", { name: "关闭页签 Desktop workflow" }));
  // A second client creates a chat without stealing the desktop's active tab.
  const otherDevice = await client.call("chat.create", {
    projectId: disposable.projectId, providerId: "codex", title: "Other device",
  });
  const otherTab = page.getByRole("button", { name: "Other device", exact: true });
  await wait(otherTab);
  const originalTab = page.getByRole("button", { name: "Desktop workflow", exact: true });
  assert.equal(await originalTab.getAttribute("aria-current"), "page");
  await client.call("chat.send", { taskId: otherDevice.id, messageId: crypto.randomUUID(), draft: { text: "Remote hello" } });
  await wait(otherTab.locator("[data-chat-unread-dot]"));
  await otherTab.click();
  await wait(page.getByText(/fixture session.*Remote hello/u));
  await otherTab.locator("[data-chat-unread-dot]").waitFor({ state: "hidden" });
  await mouseBack(page);
  await wait(page.getByText(/fixture session.*Submit the revised result/u));
  assert.equal(await originalTab.getAttribute("aria-current"), "page");
  await otherTab.click();
  await page.getByRole("button", { name: "回复方式 · 自动选择" }).click();
  await page.getByRole("menuitem", { name: "交互式 UI" }).click();
  await wait(page.getByRole("button", { name: "回复方式 · 交互式 UI" }));
  await client.call("chat.send", { taskId: otherDevice.id, messageId: crypto.randomUUID(), draft: { text: "Configure my build" } });
  const form = page.getByRole("group", { name: "Build", exact: true });
  await wait(form.getByRole("radio", { name: "Android" }));
  await wait(page.getByText("25%", { exact: true }));
  await form.getByText("Android", { exact: true }).click();
  await form.getByRole("textbox", { name: "Branch" }).fill("release");
  await form.getByRole("checkbox", { name: "Use cache" }).check();
  await form.getByRole("button", { name: "提交回答" }).click();
  await wait(page.getByText(/fixture session.*Android.*release.*是/u));
  await wait(page.getByText("100%", { exact: true }));
  await page.getByRole("button", { name: "按Time排序" }).click();
  for (const name of ["Core 3 60%", "Hits 9 90%", "Mon -2ms"]) {
    const point = page.getByRole("button", { name, exact: true });
    await point.click();
    await wait(page.getByRole("button", { name, exact: true, pressed: true }));
  }
  await wait(page.getByText("Mon · -2ms", { exact: true }));
  await page.getByRole("button", { name: "放大查看 消息发送流程" }).click();
  await wait(page.getByText(/同步执行状态/u));
  await page.getByRole("button", { name: "放大时序图" }).click();
  await wait(page.getByText("125%", { exact: true }));
  await page.getByRole("button", { name: "重置缩放" }).click();
  await page.getByRole("button", { name: "关闭弹窗" }).click();
  await page.getByText(/同步执行状态/u).waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "放大查看 构建与发布" }).click();
  await page.getByRole("button", { name: "节点 测试通过？" }).click();
  await wait(page.getByText("已选中 · 测试通过？", { exact: true }));
  await page.getByRole("button", { name: "放大流程图" }).click();
  await wait(page.getByText("125%", { exact: true }));
  await page.getByRole("button", { name: "清除选择" }).click();
  await page.getByRole("button", { name: "关闭弹窗" }).click();
  await wait(page.getByText("Time ↑", { exact: true }));
  await page.getByText("Preview changes", { exact: true }).or(page.getByText("▸ Preview changes", { exact: true })).first().click();
  await wait(page.getByText(/-old.*\+new/su).last());
  await originalTab.click();
  await wait(page.getByText(/fixture session.*Submit the revised result/u));
  await otherTab.click();
  await page.getByRole("button", { name: "放大查看 Web Game 到 GPU 的两条路径" }).click();
  await page.getByRole("button", { name: "节点 Binary Command Buffer" }).click();
  await page.getByRole("button", { name: "追踪上下游" }).click();
  await wait(page.getByRole("button", { name: "只看相邻" }));
  await page.getByRole("button", { name: "节点 标准 WebGL API" }).click();
  await wait(page.getByText("已选中 · 标准 WebGL API", { exact: true }));
  await page.getByRole("button", { name: "只看相邻" }).click();
  await page.getByRole("button", { name: "清除选择" }).click();
  await page.getByRole("button", { name: "关闭弹窗" }).click();
  await originalTab.click();
  await client.call("chat.rename", { taskId: otherDevice.id, title: "Other device renamed" });
  const renamedTab = page.getByRole("button", { name: "Other device renamed", exact: true });
  await wait(renamedTab);
  assert.equal(await renamedTab.locator("[data-chat-unread-dot]").count(), 0);
  await client.call("chat.archive", { taskId: otherDevice.id, archived: true });
  await renamedTab.waitFor({ state: "hidden" });
  const localClose = await client.call("chat.create", {
    projectId: disposable.projectId, providerId: "codex", title: "Close locally",
  });
  await page.getByRole("button", { name: "关闭页签 Close locally", exact: true }).click();
  await client.call("chat.rename", { taskId: localClose.id, title: "Keep closed" });
  await client.call("provider.defaults", { surface: "cli" });
  await client.call("provider.default", { providerId: "blank-terminal" });
  await page.getByRole("button", { name: "新建对话", exact: true }).click();
  assert.equal(await page.getByText("空白终端", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "打开会话", exact: true }).click();
  const model = page.getByRole("button", { name: "选择模型", exact: true });
  const attach = page.getByRole("button", { name: "添加附件", exact: true });
  const access = page.getByRole("button", { name: "访问权限", exact: true });
  const send = page.getByRole("button", { name: "发送消息", exact: true });
  for (const control of [attach, access, send]) {
    assert.equal((await control.textContent()).trim(), "");
    assert.equal(await control.locator("svg").count(), 1);
  }
  const [attachBox, accessBox, modelBox, sendBox] = await Promise.all(
    [attach, access, model, send].map((button) => button.boundingBox()),
  );
  assert.ok(attachBox.x < accessBox.x && accessBox.x < modelBox.x && modelBox.x < sendBox.x);
  const centerY = ({ y, height }) => y + height / 2;
  assert.ok([accessBox, modelBox, sendBox].every((box) => Math.abs(centerY(box) - centerY(attachBox)) <= 1));
  assert.equal(await attach.locator("..").getAttribute("title"), "添加附件");
  const circle = send.locator("svg").locator("..");
  const circleBox = await circle.boundingBox();
  assert.equal(await circle.evaluate((node) => getComputedStyle(node).backgroundColor), "rgb(38, 130, 58)");
  assert.equal(circleBox.width, 26);
  assert.equal(circleBox.height, 26);
  assert.ok(sendBox.width >= 32 && sendBox.height >= 32);
  assert.equal(circleBox.y + circleBox.height / 2, sendBox.y + sendBox.height / 2);
  await model.click();
  await page.getByLabel("搜索 Codex 模型", { exact: true }).fill("alternate");
  assert.equal(await page.getByRole("switch", { name: "Fast 快速模式" }).count(), 0);
  assert.equal(await page.getByRole("menuitem", { name: "Fixture model", exact: true }).count(), 0);
  await page.getByRole("menuitem", { name: "Fixture alternate", exact: true }).click();
  await wait(model.getByText("Fixture alternate", { exact: true }));
  await model.click();
  const search = page.getByLabel("搜索 Codex 模型", { exact: true });
  await wait(search);
  const fastToggle = checked => page.getByRole("switch", { name: "Fast 快速模式", exact: true, checked });
  await fastToggle(false).click();
  await wait(fastToggle(true));
  assert.equal(await page.getByRole("button", { name: /^Fast (开启|关闭)$/ }).count(), 0);
  const [buttonBox, searchBox] = await Promise.all([model.boundingBox(), search.boundingBox()]);
  assert.ok(searchBox.y < buttonBox.y, "Model menu opens just above the model trigger");
  assert.equal(await page.getByRole("heading", { name: "Agent 会话选项", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "目标", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "上下文和账号用量", exact: true }).count(), 0);
  if (process.env.AGENTBOARD2_TEST_CHAT_MODEL_SCREENSHOT) {
    await page.screenshot({ path: process.env.AGENTBOARD2_TEST_CHAT_MODEL_SCREENSHOT });
  }
  await fastToggle(true).click();
  await wait(fastToggle(false));
  const cursor = page.getByRole("tab", { name: "Cursor", exact: true });
  assert.equal(await cursor.locator("svg, img").count(), 1);
  await cursor.click();
  await page.getByLabel("搜索 Cursor 模型", { exact: true }).fill("fast");
  await page.getByRole("menuitem", { name: "Cursor Fast", exact: true }).click();
  await page.getByRole("button", { name: "切换到 Cursor", exact: true }).click();
  await wait(model.getByText("Cursor Fast", { exact: true }));
  await model.click();
  await page.getByRole("tab", { name: "Codex", exact: true }).click();
  await page.getByRole("menuitem", { name: "Fixture alternate", exact: true }).click();
  await page.getByRole("button", { name: "切换到 Codex", exact: true }).click();
  await wait(model.getByText("Fixture alternate", { exact: true }));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 680));
  await page.waitForFunction(() => window.innerWidth < 1000);
  await model.click();
  await wait(search);
  const narrowSearch = await search.boundingBox();
  assert.ok(narrowSearch.x >= 0 && narrowSearch.x + narrowSearch.width <= await page.evaluate(() => window.innerWidth));
  await page.keyboard.press("Escape");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
  await access.click();
  await wait(page.getByRole("menuitem", { name: "手动审批", exact: true }));
  const modes = await page.getByRole("menuitem").evaluateAll((items) =>
    items.map((item) => item.querySelector("svg path")?.getAttribute("d")));
  assert.ok(modes.every(Boolean) && new Set(modes).size === modes.length);
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("menuitem", { name: "手动审批", exact: true }).count(), 0);
  const defaultTip = await access.locator("..").getAttribute("title");
  const nextApproval = defaultTip.endsWith("完全访问") ? "手动审批" : "完全访问";
  const nextMode = page.getByRole("menuitem", { name: nextApproval, exact: true });
  await access.click();
  const nextIcon = await nextMode.locator("svg path").getAttribute("d");
  await nextMode.click();
  await page.waitForFunction((tip) => document.querySelector('[aria-label="访问权限"]')?.parentElement.title === tip,
    `访问权限 · ${nextApproval}`);
  assert.equal(await access.locator("svg path").getAttribute("d"), nextIcon);
  await access.click();
  await wait(nextMode);
  assert.equal(await nextMode.locator("svg").count(), 2);
  await page.getByRole("menuitem", { name: "恢复 Provider 默认", exact: true }).click();
  await page.waitForFunction((tip) => document.querySelector('[aria-label="访问权限"]')?.parentElement.title === tip, defaultTip);
  const composer = page.getByLabel("继续对话", { exact: true });
  await composer.evaluate((input) => {
    const data = new DataTransfer();
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII="),
      (character) => character.charCodeAt(0));
    data.items.add(new File([png], "draft.png", { type: "image/png" }));
    input.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: data, cancelable: true }));
  });
  const thumbnail = page.getByRole("button", { name: "预览图片 draft.png", exact: true });
  await wait(thumbnail);
  assert.equal(await thumbnail.locator("img").evaluate((image) => image.decode().then(() => image.naturalWidth)), 1);
  await thumbnail.click();
  const imageDialog = page.getByRole("dialog", { name: "图片预览", exact: true });
  await wait(imageDialog);
  const picture = imageDialog.locator("img");
  await picture.waitFor({ state: "visible" });
  const fitted = await picture.evaluate((node) => node.getBoundingClientRect().width);
  await imageDialog.getByRole("button", { name: "放大", exact: true }).click();
  assert.ok(await picture.evaluate((node) => node.getBoundingClientRect().width) > fitted);
  await imageDialog.getByRole("button", { name: "适应窗口", exact: true }).click();
  assert.equal(await picture.evaluate((node) => node.getBoundingClientRect().width), fitted);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "移除 draft.png", exact: true }).click();
  assert.equal(await thumbnail.count(), 0);
  await page.getByLabel("继续对话", { exact: true }).fill("Standalone conversation");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await wait(page.getByText(/fixture session.*Standalone conversation/u));
  await page.getByLabel("继续对话", { exact: true }).fill("Wait forever");
  await page.getByLabel("继续对话", { exact: true }).press("Enter");
  const stop = page.getByRole("button", { name: "停止", exact: true });
  await wait(stop);
  assert.equal(await stop.locator("svg").locator("..").evaluate((node) => getComputedStyle(node).backgroundColor), "rgb(166, 54, 70)");
  await page.getByLabel("继续对话", { exact: true }).fill("Queued from the composer");
  await page.getByRole("button", { name: "加入队列", exact: true }).click();
  await wait(page.getByText("Queued from the composer", { exact: true }));
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await page.getByRole("button", { name: "继续发送", exact: true }).click();
  await wait(page.getByText(/fixture session.*Queued from the composer/u));
  await wait(page.getByLabel("继续对话", { exact: true }));
  if (process.env.AGENTBOARD2_TEST_SCREENSHOT) await page.screenshot({ path: process.env.AGENTBOARD2_TEST_SCREENSHOT });
  await page.getByRole("button", { name: "Desktop workflow", exact: true }).click();
  await wait(page.getByText(/fixture session.*Submit the revised result/u));
  const nativeId = "a6d68b50-5564-43e5-ace6-c96b7cfaf3e9";
  writeFileSync(join(projectPath, `.agentboard-fixture-${nativeId}`), "created");
  writeFileSync(join(projectPath, ".agentboard-native-history.json"), JSON.stringify([
    { id: nativeId, name: "Desktop native conversation", cwd: projectPath, updatedAt: 1_778_000_000,
      prompt: "Previously asked from the CLI", reply: "Previously answered in the CLI" },
  ]));
  const historyButton = (name) => page.getByRole("button", { name, exact: true });
  assert.equal(await historyButton("代理会话历史").count(), 0);
  await historyButton("会话历史").click();
  await wait(historyButton("当前项目"));
  await wait(historyButton("展开会话预览 Keep closed"));
  const archivedPreview = historyButton("展开会话预览 Other device renamed");
  assert.equal(await archivedPreview.count(), 0);
  await historyButton("已归档").click();
  await archivedPreview.click();
  await historyButton("恢复").click();
  await historyButton("收起会话预览 Other device renamed").waitFor({ state: "hidden" });
  await historyButton("全部项目").click();
  await archivedPreview.click();
  await historyButton("归档").click();
  await historyButton("收起会话预览 Other device renamed").waitFor({ state: "hidden" });
  await historyButton("CLI 会话").click();
  await page.getByText("Desktop native conversation", { exact: true }).click();
  await wait(page.getByText("Previously answered in the CLI", { exact: true }));
  if (process.env.AGENTBOARD2_TEST_DESKTOP_HISTORY_SCREENSHOT) {
    await page.screenshot({ path: process.env.AGENTBOARD2_TEST_DESKTOP_HISTORY_SCREENSHOT });
  }
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await wait(page.getByRole("heading", { name: "新 Agent", exact: true }));
  // Host CLI probing has a 30-second per-provider deadline.
  await page.getByRole("heading", { name: "已安装", exact: true }).waitFor({ state: "visible", timeout: 45_000 });
  assert.equal(await page.getByRole("heading", { name: "默认打开方式", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Codex CLI", exact: true }).count(), 0);
  await page.getByRole("button", { name: "默认 Agent", exact: true }).click();
  await wait(page.getByRole("menuitem", { name: "自动", exact: true }));
  assert.equal(await page.getByRole("menuitem", { name: "空白终端", exact: true }).count(), 0);
  await page.getByRole("menuitem", { name: "自动", exact: true }).click();
  if (process.env.AGENTBOARD2_TEST_PROVIDER_SCREENSHOT) {
    await page.getByRole("button", { name: "刷新已安装 Agent", disabled: false }).waitFor({ timeout: 45_000 });
    await page.screenshot({ path: process.env.AGENTBOARD2_TEST_PROVIDER_SCREENSHOT });
  }
  await page.getByRole("button", { name: "显示 Codex 详情", exact: true }).click();
  await wait(page.getByLabel("命令", { exact: true }));
  await page.getByRole("button", { name: "检测 Codex 的可用模型", exact: true }).click();
  await wait(page.getByText("Fixture model · fixture-model", { exact: true }));
  if (process.env.AGENTBOARD2_TEST_PROVIDER_SCREENSHOT) {
    await page.screenshot({ path: process.env.AGENTBOARD2_TEST_PROVIDER_SCREENSHOT });
  }
  await page.getByLabel("新环境变量名称", { exact: true }).fill("DESKTOP_TEST");
  await page.getByLabel("DESKTOP_TEST", { exact: true }).fill("fixture value");
  await page.getByRole("button", { name: "保存", exact: true, disabled: false }).click();
  await wait(page.getByLabel("DESKTOP_TEST", { exact: true }).locator("..")
    .getByRole("button", { name: "移除", exact: true }));
  await page.getByRole("button", { name: "AI Provider 账号", exact: true }).click();
  await wait(page.getByRole("heading", { name: "Antigravity Chat 登录", exact: true }));
  await page.getByRole("button", { name: "Chat 账号类型", exact: true }).click();
  await page.getByRole("menuitem", { name: "Gemini API Key", exact: true }).click();
  await page.getByLabel("Gemini API Key", { exact: true }).fill("desktop-test-api-key");
  await page.getByRole("button", { name: "保存 Chat 登录方式", exact: true }).click();
  await wait(page.getByRole("button", { name: "移除已保存的 Key", exact: true }));
  assert.equal((await client.call("provider.antigravity.auth", {})).auth.method, "gemini-api-key");
  await page.getByRole("button", { name: "应用更新", exact: true }).click();
  await wait(page.getByText(`AgentBoard2 ${appVersion}`, { exact: true }));
  if (process.env.AGENTBOARD2_TEST_LIVE_UPDATES === "1") {
    await page.getByRole("button", { name: "检查更新", exact: true }).click();
    await wait(page.getByText("当前已是最新版本", { exact: true }));
  }
  await page.getByRole("button", { name: "返回工作台", exact: true }).click();
  await page.getByRole("button", { name: /全局看板/u }).click();

  await closeApp(app);
  app = undefined;
  const snapshot = await client.call("board.get", {});
  assert.equal(snapshot.tasks.find(({ title }) => title === "Desktop workflow")?.stage, "done");
  app = await launch();
  const reopened = await app.firstWindow();
  await wait(reopened.getByRole("button", { name: "Desktop workflow", exact: true }));
  assert.equal(readConnection(localHome).pid, pid);
  await reopened.getByRole("button", { name: "UI Checkout", exact: true }).click();
  await wait(reopened.getByRole("button", { name: "关闭页签 Desktop workflow", exact: true }));
  await wait(reopened.getByRole("button", { name: "关闭页签 Standalone conversation", exact: true }));
  await wait(reopened.getByRole("button", { name: "关闭页签 Desktop native conversation", exact: true }));
  assert.equal(await reopened.getByRole("button", { name: "关闭页签 Keep closed", exact: true }).count(), 0);
  await closeApp(app);
  app = undefined;
  assert.equal(readConnection(localHome).managedByDesktop, true);
  const localProject = snapshot.projects.find(({ name }) => name === "UI Checkout");
  const blankTerminal = await client.call("chat.create", { projectId: localProject.id, providerId: "blank-terminal" });
  await client.call("chat.terminal.open", { taskId: blankTerminal.id });
  await client.call("chat.terminal.close", { taskId: blankTerminal.id });
  const deadline = Date.now() + 15_000;
  let stopped = false;
  while (!stopped) {
    try { stopped = await client.call("daemon.shutdown", {}); }
    catch (error) {
      if (Date.now() >= deadline || !/正在运行的 Agent/u.test(error.message)) throw error;
      await new Promise((done) => setTimeout(done, 300));
    }
  }
  assert.equal(stopped, true);
  let alive = true;
  while (alive && Date.now() < deadline) {
    try { process.kill(pid, 0); }
    catch (error) {
      if (error.code !== "ESRCH") throw error;
      alive = false;
    }
    if (alive) await new Promise((done) => setTimeout(done, 150));
  }
  assert.equal(alive, false, "The managed daemon must exit after closing its Windows terminal");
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
