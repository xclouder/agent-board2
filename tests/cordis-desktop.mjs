import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import { _electron } from "playwright-core";
import { BoardClient } from "@agentboard2/client";
import { readConnection } from "@agentboard2/daemon";
import { WebSocket } from "ws";

const home = mkdtempSync(join(tmpdir(), "agentboard2-client-"));
const local = join(home, "local");
const path = join(home, "tapd");
mkdirSync(local);
cpSync(resolve("plugins/tapd"), path, { recursive: true });
writeFileSync(join(local, "settings.json"), JSON.stringify({ port: 0, name: "Cordis fixture" }));
const source = join(path, "client.mjs");
const original = readFileSync(source, "utf8");
const fixture = title => writeFileSync(join(path, "tapd.mjs"), `
  export function webDescription() {}
  export function connect() {
    return async name => name === "iterations_get" ? [{ id: "123", name: "Sprint" }] : [{
      id: "9876543210987654321", title: "${title}", current_owner: "fixture", priority: "高", iteration_id: "123", status: "new",
    }];
  }`);
fixture("fixture bug");
let app, page, client;
try {
  // Keep discovery away from installed provider CLIs. Only the test agent is needed.
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: undefined, AGENTBOARD2_HOME: local };
  for (const key of Object.keys(env)) if (key.toUpperCase() === "PATH") delete env[key];
  env.PATH = process.platform === "win32" ? [dirname(process.execPath), join(process.env.SystemRoot, "System32"),
    process.env.SystemRoot].join(";") : "/usr/bin:/bin";
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron"),
    args: [resolve("packages/desktop"), "--user-data-dir=" + join(home, "profile")],
    env,
    timeout: 40000,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(35000);
  page.on("pageerror", e => console.error(e));
  page.on("console", msg => { if (msg.type() === "error") console.error(msg.text().slice(0, 500)); });
  const button = name => page.getByRole("button", { name, exact: true });
  await page.getByText("Cordis fixture", { exact: true }).waitFor();
  client = new BoardClient(readConnection(local).direct, {}, url => new WebSocket(url));
  await client.connect();
  const project = await client.call("project.add", { path, name: "Fixture project" });
  await client.call("provider.set", { providerId: "codex", config: {
    enabled: true, command: process.execPath, args: [resolve("tests/fixtures/agent.mjs"), "codex"],
  } });
  await client.call("plugin.install", { path });
  await client.call("plugin.configure", { id: "tapd", enabled: true, values: {
    owner: "fixture", iteration: "123", providerId: "codex", projectId: project.id,
  } });
  const filter = page.getByLabel("筛选任务", { exact: true });
  await filter.fill("keep my search");
  async function reload(revision) {
    await button("设置").click();
    await button("插件管理").click();
    await button("TAPD 设置").waitFor();
    await button("重新加载客户端插件").click();
    await page.getByText("当前版本 " + revision + " · fleet", { exact: false }).waitFor();
    await button("返回工作台").click();
  }
  await reload(2);
  assert.equal(await filter.inputValue(), "keep my search");
  await button("Token 看板").click();
  await button("全局看板").click();
  await button("TAPD 缺陷").waitFor();
  await button("设置").click();
  await button("界面布局").click();
  const save = () => button("保存布局").click();
  const token = page.locator('[data-layout-entry="usage"]');
  const tapd = page.locator('[data-layout-entry="panel.tapd/bugs"]');
  await tapd.dragTo(token);
  assert.deepEqual(await page.locator("[data-layout-entry]").evaluateAll(rows => rows.map(row => row.dataset.layoutEntry)),
    ["home", "panel.tapd/bugs", "usage"]);
  await page.getByRole("switch", { name: "显示Token 看板" }).click();
  await button("导出布局").click();
  const transfer = page.getByLabel("布局 JSON", { exact: true });
  const exported = await transfer.inputValue();
  await transfer.fill('{"version":100}');
  await button("应用到预览").click();
  await page.getByText(/布局格式不正确/).first().waitFor();
  await transfer.fill(exported);
  await button("应用到预览").click();
  await save();
  await page.getByText("已保存默认布局").first().waitFor();
  if (process.env.AGENTBOARD2_TEST_LAYOUT_SCREENSHOT) {
    await button("保存布局").scrollIntoViewIfNeeded();
    await page.screenshot({ path: process.env.AGENTBOARD2_TEST_LAYOUT_SCREENSHOT });
  }
  await button("返回工作台").click();
  assert.equal(await button("Token 看板").count(), 0);
  const manual = await client.call("task.create", { title: "Existing issue", description: "Handwritten", projectId: project.id });
  const menu = name => page.getByRole("menuitem", { name, exact: true });
  await button(manual.title).click({ button: "right" });
  await menu("关联 TAPD 缺陷").click();
  await page.getByRole("button", { name: /fixture bug/ }).click();
  await button(manual.title).getByText(/TAPD.*高/).waitFor();
  const linked = (await client.call("board.get", {})).tasks.find(t => t.id === manual.id);
  assert.equal(linked.description, "Handwritten");
  assert.equal(linked.source.priority, "高");
  await button(manual.title).click({ button: "right" });
  await menu("解除关联 · TAPD 缺陷").click();
  await button("确认解除").click();
  await button(manual.title).getByText(/TAPD.*高/).waitFor({ state: "detached" });
  await button("TAPD 缺陷").click();
  const frame = page.frameLocator('iframe[title="TAPD 缺陷"]');
  const search = frame.getByLabel("搜索缺陷");
  await frame.getByText("fixture bug", { exact: true }).waitFor();
  await search.fill("fixture");
  await frame.getByLabel("筛选迭代").click();
  await frame.getByRole("checkbox").check();
  await search.click();
  writeFileSync(source, "export default {");
  await page.getByText(/面板加载失败/).waitFor();
  assert.equal(await search.inputValue(), "fixture");
  writeFileSync(source, original.replace("每 5 分钟同步", "client v2"));
  await frame.getByText("client v2").waitFor();
  assert.equal(await search.inputValue(), "fixture");
  assert.equal(await frame.getByRole("checkbox", { includeHidden: true }).isChecked(), true);
  fixture("fixture updated");
  await frame.getByText("fixture updated", { exact: true }).waitFor();
  await frame.getByRole("button", { name: "开始排查" }).click();
  await frame.getByRole("button", { name: "打开任务" }).click();
  await page.getByTestId("desktop-chat-tabs").waitFor();
  await button("发送消息").waitFor();
  const tasks = (await client.call("board.get", {})).tasks;
  assert.equal(tasks.filter(t => t.source?.pluginId === "tapd").length, 1);
  assert.equal(tasks.find(t => t.source?.pluginId === "tapd").source.key, "69991863/9876543210987654321");
  const draft = page.getByLabel("继续对话", { exact: true });
  await draft.fill("still unsent");
  await reload(3);
  await button("发送消息").waitFor();
  assert.equal(await draft.inputValue(), "still unsent");
  const manifest = join(path, "agentboard-plugin.json");
  const info = JSON.parse(readFileSync(manifest, "utf8"));
  info.contributes.ui.find(row => row.slot === "chat.header").label = "工单新版入口";
  writeFileSync(manifest, JSON.stringify(info));
  await button("工单新版入口").waitFor();
  assert.equal(await button("TAPD 工单").count(), 0);
  assert.equal(await draft.inputValue(), "still unsent");
  await button("工单新版入口").click();
  await page.getByRole("heading", { name: "TAPD 工单详情" }).waitFor();
  await button("收起").click();
  await button("引用 TAPD 单").click();
  await button("[TAPD #7654321] fixture updated").and(page.locator(":not([aria-haspopup])")).click();
  assert.match(await draft.inputValue(), /still unsent.*fixture updated.*https:\/\/tapd.tencent.com/s);
  await button("设置").click();
  await button("界面布局").click();
  await button("极简聊天").click();
  await button("底部详情").click();
  await button("右侧").click();
  await page.getByRole("switch", { name: "仅当前项目" }).click();
  await save();
  await page.getByText("已保存当前项目布局").first().waitFor();
  await button("返回工作台").click();
  assert.match(await draft.inputValue(), /still unsent/);
  assert.equal(await button("快速问答").count(), 0);
  await button("工单新版入口").click();
  const details = await page.getByRole("heading", { name: "TAPD 工单详情" }).boundingBox();
  assert.ok(details && details.y > (await draft.boundingBox()).y);
  await button("收起").click();
  await button("全局看板").click();
  await button("快速问答").waitFor();
  assert.equal(await button("Token 看板").count(), 0);
  await client.call("plugin.configure", { id: "tapd", enabled: false });
  await button("TAPD 缺陷").waitFor({ state: "detached" });
  await client.call("plugin.configure", { id: "tapd", enabled: true });
  await button("TAPD 缺陷").waitFor();
  await button("新建任务").click();
  await page.getByLabel("任务详情", { exact: true }).fill("unsent");
  console.log("Cordis desktop, layout editing, links, references, sandbox rollback, TAPD client + host reload, background task and chat passed");
} catch (error) {
  if (page) console.error((await page.locator("body").innerText({ timeout: 2000 }).catch(() => "")).slice(0, 1000));
  console.error(error);
  process.exitCode = 1;
} finally {
  if (app) await Promise.race([app.close().catch(() => {}), sleep(5000)]);
  let daemon;
  try {
    daemon = readConnection(local);
    if (!client) {
      client = new BoardClient(daemon.direct, {}, url => new WebSocket(url));
      await client.connect();
    }
    const deadline = Date.now() + 15000;
    for (;;) {
      try { await client.call("daemon.shutdown", {}); break; }
      catch (e) {
        if (Date.now() >= deadline || !/正在运行的 Agent/u.test(e.message)) throw e;
        await sleep(300);
      }
    }
  } catch (e) {
    if (daemon) { console.error(e); process.exitCode = 1; }
  }
  client?.close();
  for (let i = 0; daemon && i < 60; i++) {
    try { process.kill(daemon.pid, 0); } catch { break; }
    await sleep(150);
  }
  try { rmSync(home, { force: true, recursive: true, maxRetries: 5, retryDelay: 250 }); }
  catch (e) {
    if (process.platform !== "win32" || !["EPERM", "EBUSY"].includes(e.code)) throw e;
    console.warn("Windows still holds the isolated Electron test profile:", home);
  }
}
process.exit(process.exitCode ?? 0);
