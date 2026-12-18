import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { _electron } from "playwright-core";
import { BoardClient } from "@agentboard2/client";
import { readConnection } from "@agentboard2/daemon";
import { WebSocket } from "ws";

const home = mkdtempSync(join(tmpdir(), "agentboard2-teams-"));
const checkout = join(home, "project");
mkdirSync(checkout);
writeFileSync(join(home, "settings.json"), JSON.stringify({ port: 0, name: "Teams fixture" }));
let app, client;
try {
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron"),
    args: [resolve("packages/desktop"), "--user-data-dir=" + join(home, "profile")],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, AGENTBOARD2_HOME: home },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const button = name => page.getByRole("button", { name, exact: true });
  await button("团队协作").waitFor();
  client = new BoardClient(readConnection(home).direct, {}, url => new WebSocket(url));
  await client.connect();
  await client.call("project.add", { path: checkout, name: "Teams project" });
  const configure = (file, ...args) => client.call("provider.set", { providerId: "codex",
    config: { command: process.execPath, args: [resolve("tests/fixtures/" + file), ...args] } });
  await configure("quick-ask.mjs");
  await page.getByText("Teams project", { exact: true }).first().waitFor();
  await button("团队协作").click();
  await page.getByLabel("目标与验收要求").fill("Submit team demo");
  await button("生成协作计划").click();
  await button("批准并运行").waitFor();
  assert.equal((await client.call("board.get", {})).tasks.length, 0);
  await configure("agent.mjs", "codex");
  await button("批准并运行").click();
  await page.getByText(/3 \/ 3 已提交/u).waitFor();
  await button("查看汇总").waitFor();
  await page.getByText("80.0%", { exact: true }).waitFor();
  await button("全局看板").click();
  await button("团队汇总 T3 · Submit team demo · 负责人汇总").waitFor();
  await page.getByRole("button", { name: /^团队子任务 T1 · Submit team demo · /u }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "查看所属团队" }).click();
  await button("查看汇总").waitFor();
  await button("团队控制台").click();
  await button("查看团队").first().click();
  await button("节点 3 · 负责人汇总").click();
  await button("打开节点会话").click();
  await page.getByText(/fixture session .*团队目标：Submit team demo/u).first().waitFor();
  await button("查看团队").first().click();
  await button("新建团队").click();
  await page.getByLabel("目标与验收要求").fill("Submit staged");
  await button("在项目会话中规划").click();
  await page.getByText(/Draft ready/u).first().waitFor().catch(async error => {
    console.log((await client.call("team.list", {})).map(t => [t.staged, t.members.length]));
    console.log((await page.locator("body").innerText()).slice(-900));
    throw error;
  });
  await button("查看团队").first().click();
  await button("审查和编辑计划").click();
  assert.equal((await client.call("board.get", {})).tasks.length, 3);
  await button("批准并运行").click();
  await page.getByText(/2 \/ 2 已提交/u).waitFor();
  console.log("Team planning, approval, console, usage, summary and project session passed");
} finally {
  client?.close();
  if (app) await Promise.race([app.close().catch(() => {}), new Promise(resolve => setTimeout(resolve, 5000))]);
  try { process.kill(readConnection(home).pid); } catch { /* Test daemon already exited. */ }
  try { rmSync(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }); }
  catch (error) {
    if (process.platform !== "win32" || !["EPERM", "EBUSY"].includes(error.code)) throw error;
    console.warn("Windows still holds the isolated Electron test profile:", home);
  }
}
// Electron's debugger transport can outlive the isolated test window on Windows.
process.exit(0);
