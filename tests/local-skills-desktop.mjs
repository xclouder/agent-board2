import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { _electron } from "playwright-core";
import { BoardClient } from "@agentboard2/client";
import { readConnection } from "@agentboard2/daemon";
import { WebSocket } from "ws";

const root = mkdtempSync(join(tmpdir(), "agentboard2-skills-"));
const home = join(root, "home");
mkdirSync(home);
const checkout = join(home, "project");
mkdirSync(checkout);
writeFileSync(join(home, "settings.json"), JSON.stringify({ port: 0, name: "Teams fixture" }));
let app, client;
try {
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron"),
    args: [resolve("packages/desktop"), "--user-data-dir=" + join(home, "profile")],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, AGENTBOARD2_HOME: home, AGENTBOARD2_TEST_DESKTOP: "1" },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.getByTestId("online-machine").first().waitFor();
  for (const name of ["团队协作", "团队管理", "角色管理", "能力管理", "多设备互联"])
    assert.equal(await button(name).count(), 0);
  async function library() {
    await button("设置").click();
    await button("能力库").click();
    await button("能力源").waitFor();
  }
  client = new BoardClient(readConnection(home).direct, {}, (url) => new WebSocket(url));
  await client.connect();
  await client.call("project.add", { path: checkout, name: "Teams project" });
  const configure = (file, ...args) =>
    client.call("provider.set", {
      providerId: "codex",
      config: { command: process.execPath, args: [resolve("tests/fixtures/" + file), ...args] },
    });
  await configure("quick-ask.mjs");
  await page.getByText("Teams project", { exact: true }).first().waitFor();
  await library();

  await page.setViewportSize({ width: 1380, height: 1040 });
  const shot = async (n) => {
    if (process.env.AB2_PREVIEW) await page.screenshot({ path: join(process.env.AB2_PREVIEW, n + ".png") });
  };
  const location = join(home, "custom"),
    input = join(home, "input");
  for (const name of ["trace-review", "log-filter", "report-writer"]) {
    mkdirSync(join(input, name), { recursive: true });
    writeFileSync(
      join(input, name, "SKILL.md"),
      "---\nname: " + name + "\ndescription: 分析启动耗时，定位主线程卡顿\n---\n# Analyze",
    );
  }
  await button("Skills").click();
  await button("更改目录").click();
  await page.getByLabel("新目录").fill(location);
  await button("检查目录").click();
  await page.getByText("目录可写，未发现冲突").waitFor();
  await shot("directory");
  await button("保存并切换").click();
  await page.getByText(location, { exact: true }).waitFor();
  await button("从目录导入").click();
  await page.getByLabel("导入目录").fill(input);
  await button("扫描目录").click();
  await button("导入 3 个 Skill").waitFor();
  await shot("import");
  await button("导入 3 个 Skill").click();
  await button("用所选 Skill 创建角色").waitFor();
  await shot("library");
  await button("用所选 Skill 创建角色").click();
  await page.getByLabel("角色名称").fill("性能分析师");
  await page.getByLabel("角色提示词").fill("检查启动性能并报告瓶颈。");
  await page.getByRole("checkbox", { name: "@local/log-filter" }).click();
  await shot("role");
  await button("保存角色").click();
  await button("编辑角色").waitFor();
  const db = await client.call("team.library", {});
  assert.equal(db.localLibrary.location, location);
  assert.equal(db.roles[0].skills.length, 2);
  await button("Skills").click();
  await button("更改目录").click();
  await button("恢复默认目录").click();
  await button("检查目录").click();
  await button("保存并切换").click();
  await page.getByText(db.localLibrary.defaultLocation, { exact: true }).waitFor();
  console.log("Live desktop passed");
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
process.exit(0);
