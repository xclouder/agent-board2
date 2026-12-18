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
  await button("团队任务 · Submit team demo").waitFor();
  assert.equal(await page.getByRole("button", { name:/^团队子任务/u }).count(),0);
  await button("团队任务 · Submit team demo").click();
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
  const skills = join(home, "skills");
  mkdirSync(skills);
  writeFileSync(join(skills, "SKILL.md"), "---\nname: trace-review\ndescription: 分析客户端启动时序，检查主线程耗时与首帧渲染。\n---\n# Review");
  writeFileSync(join(skills, "skill.json"), JSON.stringify({name:"trace-review",version:"1.2.0",description:"分析客户端启动时序，检查主线程耗时与首帧渲染。"}));
  const menu = name => page.getByRole("menuitem", {name,exact:true});
  const shot = async name => {
    if (!process.env.AB2_PREVIEW) return;
    await page.waitForTimeout(400);
    await page.screenshot({path:join(process.env.AB2_PREVIEW,name+".png")});
  };
  await page.setViewportSize({width:1380,height:1040});
  await button("能力管理").click();
  await button("本地目录").click();
  await page.getByLabel("命名空间").fill("android");
  await page.getByLabel("目录路径").fill(skills);
  await button("扫描并订阅").click();
  await page.getByText("@android",{exact:true}).waitFor();
  await button("Skills").click();
  await button("查看版本与引用").click();
  await button("批准引用").click();
  await button("重新获取").waitFor();
  await shot("skills");
  await button("角色管理").click();
  await button("＋ 新建角色").click();
  await page.getByLabel("角色名称").fill("客户端开发");
  await page.getByLabel("角色提示词").fill("审查 Android 客户端性能，列出可复现的证据和修复建议。");
  await button("添加技能").click();
  await menu("@android/trace-review").click();
  await page.getByText(/依赖预览.*trace-review/u).waitFor();
  await shot("role-editor");
  await button("保存角色").click();
  await button("编辑角色").waitFor();
  await shot("roles");
  await button("团队管理").click();
  await button("＋ 新建常驻团队").click();
  await button("添加任务").click();
  await button("绑定角色").click();
  await menu("客户端开发").click();
  await page.getByLabel("职责与交付物").fill("定位启动瓶颈并汇总检查结果");
  await page.getByLabel("常驻团队名称").fill("客户端性能小组");
  await button("保存为常驻团队").click();
  await button("更新常驻配置").waitFor();
  await button("团队管理").click();
  await button("创建任务").waitFor();
  await shot("rosters");
  await button("创建任务").click();
  await page.getByLabel("目标与验收要求").fill("分析首页启动卡顿");
  await button("批准并运行").click();
  await page.getByText(/0 \/ 2 已提交/u).waitFor();
  await button("全局看板").click();
  await button("团队任务 · 分析首页启动卡顿").waitFor();
  await button("新建任务").click();
  await page.getByLabel("任务详情",{exact:true}).fill("核对启动日志中的首帧时间");
  await page.getByLabel("任务标记（可选）").fill("首帧时间核对");
  await button("执行设置").click();
  await button("选择项目").click();
  await button("Teams project").last().click();
  await button("使用角色").click();
  await button("选择角色").click();
  await menu("客户端开发").click();
  await shot("create-role-task");
  await button("加入待办").click();
  await button("首帧时间核对").waitFor();
  await shot("objectives");
  const active = (await client.call("team.list",{})).find(t=>t.goal==="分析首页启动卡顿");
  assert.ok(active?.rosterId);
  assert.equal(active.members[0].role,"客户端开发");
  console.log("Library, role, reusable team and objective passed");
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
