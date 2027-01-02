import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { _electron } from "playwright-core";
import { BoardClient } from "@agentboard2/client";
import { readConnection } from "@agentboard2/daemon";
import { WebSocket } from "ws";

const root = mkdtempSync(join(tmpdir(), "agentboard2-teams-"));
const home = join(root, "home");
mkdirSync(home);
const checkout = join(home, "project");
mkdirSync(checkout);
writeFileSync(join(home, "settings.json"), JSON.stringify({ port: 0, name: "Teams fixture" }));
let app, client, page;
try {
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron"),
    args: [resolve("packages/desktop"), "--user-data-dir=" + join(home, "profile")],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, AGENTBOARD2_HOME: home },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.getByTestId("online-machine").first().waitFor();
  for (const name of ["团队协作", "团队管理", "角色管理", "能力管理", "多设备互联"])
    assert.equal(await button(name).count(), 0);
  client = new BoardClient(readConnection(home).direct, {}, (url) => new WebSocket(url));
  await client.connect();
  await client.call("project.add", { path: checkout, name: "Teams project" });
  const configure = (file, ...args) =>
    client.call("provider.set", {
      providerId: "codex",
      config: { command: process.execPath, args: [resolve("tests/fixtures/" + file), ...args] },
    });
  await configure("agent.mjs", "codex");
  await page.setViewportSize({ width: 1440, height: 960 });
  page.on("pageerror", (e) => console.error(e.message));
  let db = await client.call("team.library", {});
  for (const name of ["Dev", "Reviewer"]) {
    db = await client.call("team.manage", {
      revision: db.revision,
      change: {
        op: "role",
        role: {
          name,
          providerId: "codex",
          manual: false,
          mode: "inherit",
          servers: [],
          skills: [],
          persona: "Act as " + name,
        },
      },
    });
  }
  const goal = "Submit canvas";
  const text = (name) => page.getByText(name, { exact: true });
  await button("新建任务").click();
  await page.getByLabel("任务详情", { exact: true }).fill(goal);
  await button("执行设置").click();
  await button("选择项目").click();
  await button("Teams project").last().click();
  await button("团队协作").click();
  await button("＋ 创建团队").click();
  await page.getByLabel("团队名称").fill("Dev Review");
  await button("添加角色 Dev").click();
  await page.getByLabel("角色职责").fill("修改功能并提交 MR");
  await button("可写").click();
  const board = page.getByTestId("team-canvas");
  await button("添加角色 Reviewer").dragTo(board, { targetPosition: { x: 530, y: 232 } });
  await page.getByLabel("角色职责").fill("评审改动，反馈问题");
  await button("整理布局").click();
  await button("从 Dev 连线").dragTo(button("节点 2 · Reviewer"));
  await button("何时交接").click();
  await page.getByRole("menuitem", { name: "收到 MR 链接", exact: true }).click();
  await button("从 Reviewer 连线").click();
  await button("节点 1 · Dev").click();
  await button("减少次数").click();
  await button("从 Reviewer 连线").dragTo(button("交付结论"));
  const src = await button("节点 2 · Reviewer").boundingBox();
  const dest = await button("节点 1 · Dev").boundingBox();
  await page.mouse.move(src.x + 50, src.y + 20);
  await page.mouse.down();
  await page.mouse.move(dest.x + 50, dest.y + 260, { steps: 8 });
  await page.mouse.up();
  const forward = await button("交接 1 · 收到 MR 链接").boundingBox();
  const backward = await button("交接 2 · 发现问题").boundingBox();
  assert.ok(Math.abs(forward.x - backward.x) > forward.width);
  await button("整理布局").click();
  await button("试运行").click();
  await button("未提供 MR 链接").click();
  await button("填入示例链接").click();
  await button("补充并继续").click();
  for (let i = 0; i < 2; i++) {
    await button("发现问题").click();
    await button("已提供 MR 链接").click();
  }
  await button("发现问题").click();
  await button("本次再退回 1 次").click();
  await button("已提供 MR 链接").click();
  await button("评审通过").click();
  await text("模拟结论：交付完成，验证通过。").first().waitFor();
  assert.equal((await client.call("team.list", {})).length, 0);
  assert.equal((await client.call("board.get", {})).tasks.length, 0);
  await button("← 返回编辑").click();
  await button("保存并使用").click();
  await button("编辑团队").click();
  await button("交接 2 · 发现问题").click();
  await button("增加次数").click();
  if (process.env.AB2_PREVIEW) await page.screenshot({ path: join(process.env.AB2_PREVIEW, "canvas-editor.png") });
  await button("保存并使用").click();
  await button("编辑团队").waitFor();
  assert.equal((await client.call("team.library", {})).rosters[0].canvas.edges[1].limit, 3);
  assert.equal(await page.getByLabel("任务详情", { exact: true }).inputValue(), goal);
  await button("加入待办").click();
  await button("团队任务 · " + goal).click();
  const latest = async () => (await client.call("team.list", {}))[0];
  assert.equal((await latest()).members[0].taskId, undefined);
  await button("开始执行").click();
  await page.getByLabel("MR 链接", { exact: true }).fill("https://example.org/team/merge_requests/10");
  const waiting = await latest();
  assert.equal(waiting.members[1].taskId, undefined);
  await assert.rejects(client.call("team.control", { id: waiting.id, revision: waiting.revision, action: "resume" }));
  await button("补充并继续").click();
  await text("评审已通过，已验证修改").first().waitFor({ timeout: 30000 });
  const result = await latest();
  assert.equal(result.status, "completed");
  assert.equal(result.members.length, 2);
  assert.equal(result.members[0].attempts[0].taskId, waiting.members[0].taskId);
  assert.deepEqual(result.flow.counts, { 1: 1 });
  assert.equal(result.flow.history.length, 4);
  assert.equal(result.flow.history[0].taskId, waiting.members[0].taskId);
  if (process.env.AB2_PREVIEW) await page.screenshot({ path: join(process.env.AB2_PREVIEW, "canvas-result.png") });
  console.log("Canvas create, drag, trial, queued start, MR gate, repair and completion passed");
} catch (e) {
  if (page) {
    console.log((await page.locator("body").innerText()).slice(-1000));
    await page.screenshot({ path: join(tmpdir(), "abcanvas.png") }).catch(() => {});
  }
  if (client) console.log(JSON.stringify(await client.call("team.list", {})).slice(-1400));
  console.error(e);
  process.exitCode = 1;
} finally {
  client?.close();
  if (app) await Promise.race([app.close().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 5000))]);
  try {
    process.kill(readConnection(home).pid);
  } catch {
    /* Test daemon already exited. */
  }
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  } catch (error) {
    if (process.platform !== "win32" || !["EPERM", "EBUSY"].includes(error.code)) throw error;
    console.warn("Windows still holds the isolated Electron test profile:", home);
  }
}
// Electron's debugger transport can outlive the isolated test window on Windows.
process.exit(process.exitCode || 0);
