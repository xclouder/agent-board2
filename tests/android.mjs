import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { BoardClient } from "@agentboard2/client";
import { enroll } from "./fixtures/account-host.mjs";
import { startDaemon } from "@agentboard2/daemon";

const appVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const apk = resolve(process.env.AGENTBOARD2_TEST_APK ?? `artifacts/AgentBoard2-android-${appVersion}.apk`);
const relay = process.env.AGENTBOARD2_TEST_RELAY;
assert.ok(relay?.startsWith("wss://"), "Set AGENTBOARD2_TEST_RELAY to a WSS endpoint reachable by PC and Android");

const devices = execFileSync("adb", ["devices"], { encoding: "utf8" })
  .split(/\r?\n/u).filter((line) => /\sdevice$/u.test(line)).map((line) => line.split(/\s+/u)[0]);
const serial = process.env.AGENTBOARD2_TEST_ANDROID_SERIAL ?? (devices.length === 1 ? devices[0] : undefined);
assert.ok(serial && devices.includes(serial), "Select a ready ADB device using AGENTBOARD2_TEST_ANDROID_SERIAL");

const appId = "app.agentboard2.mobile";
const dump = "/data/local/tmp/agentboard2-window.xml";
const home = mkdtempSync(join(tmpdir(), "agentboard2-android-test-"));
const path = join(home, "checkout");
const taskTitle = "Android relay command";
const marker = "ANDROID_PC_" + Date.now();
const projectName = "Windows PC " + marker.slice(-5);
const proof = join(path, "android-relay-check.txt");
const execute = promisify(execFile);
mkdirSync(path);
execFileSync("git", ["init", "-q", path], { stdio: "ignore" });

async function adb(args, options = {}) {
  const { stdout } = await execute("adb", ["-s", serial, ...args],
    { timeout: 25_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024, ...options });
  return stdout;
}

async function shell(...args) {
  return (await adb(["shell", ...args], { encoding: "utf8" })).trim();
}

async function capture(file) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, await adb(["exec-out", "screencap", "-p"], { encoding: "buffer" }));
}

async function elements() {
  let xml;
  try {
    const result = await shell("uiautomator", "dump", dump);
    if (!result.includes("dumped")) return [];
    xml = await adb(["exec-out", "cat", dump], { encoding: "utf8" });
  } catch {
    return [];
  }
  return Array.from(xml.matchAll(/<node\s+([^>]+)>/gu), ([, tag]) =>
    Object.fromEntries(Array.from(tag.matchAll(/([\w-]+)=(?:"([^"]*)"|'([^']*)')/gu), ([, key, double, single]) => [
      key, (double ?? single).replace(/&(quot|apos|lt|gt|amp);/gu, (_, name) =>
        ({ quot: '"', apos: "'", lt: "<", gt: ">", amp: "&" })[name]),
    ])));
}

function matches(node, text) {
  if (node.enabled === "false" || ![node.text, node["content-desc"]].includes(text)) return false;
  const [x1, y1, x2, y2] = (node.bounds?.match(/-?\d+/gu) ?? []).map(Number);
  return x2 > x1 && y2 > y1;
}

async function until(check, label, timeout = 25_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await sleep(350);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function find(label, timeout, filter = () => true) {
  return until(async () => (await elements()).find((node) => matches(node, label) && filter(node)), label, timeout);
}

async function tap(label, filter) {
  const { bounds } = await find(label, undefined, filter);
  const [x1, y1, x2, y2] = bounds.match(/\d+/gu).map(Number);
  await shell("input", "tap", Math.round((x1 + x2) / 2), Math.round((y1 + y2) / 2));
}

async function fill(label, value) {
  await tap(label, (node) => node.class === "android.widget.EditText");
  await sleep(500);
  for (const chunk of value.match(/.{1,22}/gu) ?? []) {
    const argument = chunk.replaceAll(" ", "%s").replaceAll("'", "'\\''");
    await shell(`input text '${argument}'`);
    await sleep(140);
  }
  await shell("input", "keyevent", "KEYCODE_BACK");
  if (label === "密码") return;
  let received;
  await until(async () => {
    received = (await elements()).find((node) => matches(node, label) && node.class === "android.widget.EditText")?.text ?? received;
    return received === value;
  }, label, 20_000).catch((error) => {
    const different = received && Array.from(value).findIndex((character, index) => character !== received[index]);
    throw new Error(`${error.message} (expected length ${value.length}, actual ${received?.length ?? 0}, first difference ${different ?? "unknown"})`);
  });
}

function openApp() {
  return shell("am", "start", "-W", "-n", `${appId}/.MainActivity`);
}

async function openWindowsProject() {
  await tap("机器与项目");
  await find("关闭侧边栏");
  const drawer = await until(async () => (await elements()).find((node) => node["resource-id"] === "project-drawer"),
    "the project drawer");
  const [left, , right] = drawer.bounds.match(/-?\d+/gu).map(Number);
  const [screenWidth] = (await shell("wm", "size")).match(/\d+x\d+/gu).at(-1).split("x").map(Number);
  assert.equal(left, 0, "the project drawer opens against the left edge");
  assert.ok(right < screenWidth, "the drawer leaves room to tap the backdrop");
  await tap(projectName);
  await find(projectName);
}

async function openBoard() {
  await openProjects();
  await tap("全局看板");
}

async function openProjects() {
  await tap((await elements()).some((node) => matches(node, "返回项目列表")) ? "返回项目列表" : "机器与项目");
}

async function openChatTabs() {
  const selector = await until(async () => (await elements()).find((node) => node["content-desc"]?.startsWith("会话页签，")), "会话页签");
  await tap(selector["content-desc"]);
}

const daemon = await startDaemon({
  home: join(home, "daemon"), name: "PC Android test", port: 0,
});
const fixture = await enroll(daemon, relay);
let forwarded = false;
const pc = new BoardClient(daemon.connection.direct);

try {
  await pc.connect();
  await pc.call("project.add", { name: projectName, path });
  if (process.env.AGENTBOARD2_TEST_SKIP_ANDROID_INSTALL !== "1") {
    console.log((await adb(["install", "-r", apk], { timeout: 120_000, encoding: "utf8" })).trim());
  }
  if (process.env.AGENTBOARD2_TEST_RESET_ANDROID === "1") {
    assert.ok(serial.startsWith("emulator-"), "The reset option is for an isolated emulator");
    assert.equal(await shell("pm", "clear", appId), "Success");
  } else {
    await shell("am", "force-stop", appId);
  }
  await adb(["reverse", "--no-rebind", "tcp:" + fixture.port, "tcp:" + fixture.port]);
  forwarded = true;
  await openApp();
  await openProjects();
  await tap("管理账号主机");
  await fill("账号服务器地址",fixture.server);
  await tap("连接服务器");
  await fill("邮箱",fixture.email);
  await fill("密码",fixture.password);
  await tap("登录");
  await find("我的主机");
  await shell("input", "keyevent", "KEYCODE_BACK");
  await openWindowsProject();
  console.log("Android authenticated the Windows daemon through the relay");

  await openProjects();
  await tap("设置");
  await find("执行环境");
  await tap("Agents");
  await find("返回设置");
  console.log("Android opened Agents from the Settings directory");
  for (let attempt = 0; attempt < 4; attempt++) {
    if ((await elements()).some((node) => matches(node, "默认 Agent") && node.clickable === "true")) break;
    const dimensions = (await shell("wm", "size")).match(/(\d+)x(\d+)/gu).at(-1).split("x").map(Number);
    const [width, height] = dimensions;
    await shell("input", "swipe", Math.round(width / 2), Math.round(height * 0.73),
      Math.round(width / 2), Math.round(height * 0.34), "350");
  }
  await until(async () => (await pc.call("board.get", {})).providers.some(({ id, detection }) => id === "codex" && detection?.chat),
    "the Codex Chat provider on Windows", 60_000);
  await tap("默认 Agent", (node) => node.clickable === "true");
  await tap("Codex");
  await until(async () => (await pc.call("board.get", {})).defaultProvider === "codex",
    "the default Agent setting on Windows");
  await tap("默认 Agent", (node) => node.clickable === "true");
  await tap("自动");
  await until(async () => !(await pc.call("board.get", {})).defaultProvider,
    "the restored Agent setting on Windows");
  if (process.env.AGENTBOARD2_TEST_ANDROID_PROVIDER_SCREENSHOT) {
    await capture(resolve(process.env.AGENTBOARD2_TEST_ANDROID_PROVIDER_SCREENSHOT));
  }
  console.log("Android opened the PC's Provider settings and changed its default Agent through the relay");
  await shell("input", "keyevent", "KEYCODE_BACK");
  await find("执行环境");
  if (process.env.AGENTBOARD2_TEST_LIVE_UPDATES === "1") {
    if (!(await elements()).some((node) => matches(node, "应用更新"))) {
      const [width, height] = (await shell("wm", "size")).match(/\d+x\d+/gu).at(-1).split("x").map(Number);
      await shell("input", "swipe", Math.round(width / 2), Math.round(height * 0.8),
        Math.round(width / 2), Math.round(height * 0.25), "350");
    }
    await tap("应用更新");
    await find(`AgentBoard2 ${appVersion}`);
    await tap("检查更新");
    await find("当前已是最新版本", 35_000);
    await tap("返回设置");
  }
  await tap("返回工作台");

  await tap("会话与任务");
  await tap("新建任务");
  await fill("任务标题（可选）", taskTitle);
  await fill("任务详情", `Run only this PowerShell command and submit for review: Set-Content android-relay-check.txt ${marker}`);
  await tap("加入待办");
  const queued = await until(async () =>
    (await pc.call("board.get", {})).tasks.find((task) => task.title === taskTitle),
  "the Android task on Windows");
  const { id } = queued;
  assert.equal(queued.stage, "todo");
  await openBoard();
  await tap(taskTitle, (node) => node.class === "android.widget.Button");
  await tap("启动任务");
  console.log("Android started the Codex task on Windows");
  let notified = false;
  await until(async () => {
    const { task } = await pc.call("task.get", { taskId: id });
    if (task.error) throw new Error(`The PC agent failed: ${task.error}`);
    if (task.permission && !notified) {
      notified = true;
      console.log("Codex is waiting for a command decision in the Android app");
    }
    if (process.env.AGENTBOARD2_TEST_APPROVE_ANDROID === "1" && task.permission && !existsSync(proof)) {
      const [executable, command] = task.permission.title.split(" -Command ");
      const binary = executable.replace(/ -NoProfile$/iu, "");
      if (/^"?[a-z]:[\\/]+windows[\\/]+system32[\\/]+windowspowershell[\\/]+v1\.0[\\/]+powershell\.exe"?$/iu.test(binary) &&
          [
            `'Set-Content android-relay-check.txt ${marker}'`,
            `'Set-Content android-relay-check.txt ${marker}\nGet-Content -LiteralPath android-relay-check.txt -ErrorAction Stop'`,
          ].includes(command?.replaceAll("\r\n", "\n"))) {
        const prompt = await until(async () => {
          const nodes = await elements();
          return nodes.some(node => matches(node, "允许一次")) && nodes;
        }, "the Android approval prompt");
        assert.equal(prompt.filter(node => node.clickable === "true" && matches(node, "停止")).length, 1);
        await tap("允许一次");
      }
    }
    return existsSync(proof);
  }, "the file created by the PC agent", 180_000);
  assert.equal(readFileSync(proof, "utf8").trim(), marker);
  console.log("The real Codex CLI on Windows wrote and verified the file requested by Android");

  await find("验收完成", 60_000);
  assert.equal((await pc.call("task.get", { taskId: id })).task.stage, "review");
  if (process.env.AGENTBOARD2_TEST_ANDROID_SCREENSHOT) {
    await capture(resolve(process.env.AGENTBOARD2_TEST_ANDROID_SCREENSHOT));
  }
  await tap("验收完成");
  await until(async () => (await pc.call("task.get", { taskId: id })).task.stage === "done", "Windows task completion");
  await shell("am", "force-stop", appId);
  await openApp();
  await openWindowsProject();
  await openChatTabs();
  await find(`关闭页签 ${taskTitle}`);
  await shell("input", "keyevent", "KEYCODE_BACK");
  await openBoard();
  await tap("已完成");
  await tap(taskTitle);
  await openChatTabs();
  await find(`关闭页签 ${taskTitle}`);
  console.log("Android accepted the result and recovered the connection and task after relaunch");
  const nativeId = "96f5ed69-a763-4099-bb2c-a41357abd516";
  const itemOne = "手机版本输入框要点击两次才能出现键盘";
  const itemTwo = "要出现输入键盘才可以左右滑动表格";
  await pc.call("provider.set", {
    providerId: "codex", config: { command: process.execPath, args: [resolve("tests/fixtures/agent.mjs"), "codex"] },
  });
  writeFileSync(join(path, `.agentboard-fixture-${nativeId}`), "created");
  writeFileSync(join(path, ".agentboard-native-history.json"), JSON.stringify([
    { id: nativeId, name: "Android native conversation", cwd: path, updatedAt: 1_778_000_000,
      prompt: `修复问题\n1.  ${itemOne}\n2. ${itemTwo}`, reply: [
        "Imported terminal response", "",
        "| First column | Middle column | Last column |",
        "| --- | --- | --- |",
        "| abcdefghijklmnopqrstuvwxyz | abcdefghijklmnopqrstuvwxyz | abcdefghijklmnopqrstuvwxyz |",
      ].join("\n") },
  ]));
  await tap("项目操作");
  await tap("会话历史");
  await tap("CLI 会话");
  await tap("Android native conversation");
  const importedReply = await find("Imported terminal response");
  const listNodes = await elements();
  const itemBounds = label => {
    const item = listNodes.find(node => matches(node, label));
    assert.ok(item, `Visible list item: ${label}`);
    return item.bounds.match(/-?\d+/gu).map(Number);
  };
  const [x1, y1, x2, y2] = itemBounds(itemOne);
  const [, secondTop, , secondBottom] = itemBounds(itemTwo);
  assert.ok(x2 - x1 > y2 - y1, "A short heading must not squeeze numbered text into a vertical strip");
  assert.ok(y2 <= secondTop && secondBottom <= Number(importedReply.bounds.match(/-?\d+/gu)[1]),
    "List items must not overlap each other or the following message");
  assert.ok(!(await elements()).some((node) => matches(node, "对话设置")), "The idle composer is collapsed");
  const imeShown = async () => /mInputShown=true/u.test(await shell("dumpsys", "input_method"));
  assert.equal(await imeShown(), false);
  const firstColumn = await find("First column");
  const [, headerTop, , headerBottom] = firstColumn.bounds.match(/\d+/gu).map(Number);
  const table = (await elements()).find(node => {
    if (node.class !== "android.widget.HorizontalScrollView" || node.scrollable !== "true") return false;
    const [, top, , bottom] = node.bounds.match(/\d+/gu).map(Number);
    return top <= headerTop && bottom >= headerBottom;
  });
  assert.ok(table, "The wide Markdown table is scrollable");
  const [left, top, right, bottom] = table.bounds.match(/\d+/gu).map(Number);
  const y = Math.round((top + bottom) / 2);
  await shell("input", "swipe", Math.round(right - (right - left) * 0.12), y,
    Math.round(left + (right - left) * 0.12), y, 850);
  await until(async () => {
    const nodes = await elements();
    return nodes.some(node => matches(node, "Last column")) &&
      !nodes.some(node => matches(node, "First column") && node.bounds === firstColumn.bounds);
  }, "horizontal table scrolling without the keyboard");
  assert.equal(await imeShown(), false);
  await tap("继续对话", node => node.class === "android.widget.EditText");
  await until(imeShown, "one tap on the collapsed editor opens the keyboard");
  await tap("对话设置");
  await tap("选择模型");
  await until(async () => (await elements()).some((node) => matches(node, "搜索 Codex 模型") || matches(node, "搜索 Codex 模型…")), "Codex model search");
  if (process.env.AGENTBOARD2_TEST_ANDROID_MODEL_SCREENSHOT) {
    await capture(resolve(process.env.AGENTBOARD2_TEST_ANDROID_MODEL_SCREENSHOT));
  }
  await tap("Fixture alternate");
  await until(async () => (await pc.call("board.get", {})).chats?.some(({ title, selectedOptions }) =>
    title === "Android native conversation" && selectedOptions?.model === "fixture-alternate"), "the model selected from Android");
  console.log("Android expanded the composer, opened the model sheet, and selected a PC Codex model");
  console.log("Android imported the PC's CLI conversation and displayed its transcript");
  if (process.env.AGENTBOARD2_TEST_ANDROID_HISTORY_SCREENSHOT) {
    await capture(resolve(process.env.AGENTBOARD2_TEST_ANDROID_HISTORY_SCREENSHOT));
  }

} catch (error) {
  const screenshot = process.env.AGENTBOARD2_TEST_ANDROID_PROVIDER_SCREENSHOT;
  if (screenshot) await capture(join(tmpdir(), "agentboard2-android-test-failure.png")).catch(() => {});
  throw error;
} finally {
  pc.close();
  await daemon.close();
  fixture.close();
  if (forwarded) await adb(["reverse","--remove","tcp:" + fixture.port]).catch(() => {});
  try { await shell("rm", "-f", dump); } catch { /* Device may already be offline. */ }
  try { rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); }
  catch (error) {
    if (process.platform !== "win32" || !["EPERM", "EBUSY"].includes(error.code)) throw error;
    console.warn("Windows still holds the isolated Android test profile:", home);
  }
}
