import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { createRequire } from "node:module";
import { _electron } from "playwright-core";
import { teamRelay } from "./fixtures/team-relay.mjs";
import { accountServer } from "../packages/daemon/dist/account-server.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readConnection, startDaemon } from "@agentboard2/daemon";

const root = mkdtempSync(join(tmpdir(), "ab2-account-ui-"));
const home = join(root, "home");
mkdirSync(home);
writeFileSync(join(home, "settings.json"), JSON.stringify({ name: "工作站 A", port: 0 }));
const relay = await teamRelay();
let bootstrap;
const server = accountServer({ file: join(root, "accounts.db"), onBootstrap: result=>{bootstrap=result.credential}, relay: relay.url });
server.listen(0, "127.0.0.1");
await once(server, "listening");
let app, page, remote;
const controller = new AbortController();
const cli = promisify(execFile);
try {
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron"),
    args: [resolve("packages/desktop"), "--user-data-dir=" + join(root, "profile")],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, AGENTBOARD2_HOME: home },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const fill = (label, value) => page.getByLabel(label, { exact: true }).fill(value);
  const shot = async (name) => {
    if (process.env.AB2_PREVIEW) await page.screenshot({ path: join(process.env.AB2_PREVIEW, name + ".png") });
  };
  await button("团队协作").waitFor();
  await button("账号与主机").click();
  await fill("账号服务器地址", "http://127.0.0.1:" + server.address().port);
  await shot("account-server");
  await button("检测并继续").click();
  await page.getByText("首次部署 · 创建管理员",{exact:true}).waitFor();
  await shot("bootstrap-admin");
  await fill("用户名", "Damon");
  await fill("邮箱", "damon@example.com");
  const password = randomUUID();
  await fill("密码", password);
  await fill("确认密码", password);
  await fill("管理员初始化凭证", bootstrap);
  await button("创建账号").click();
  await button("已保存").click();
  await button("组织空间").click();
  await fill("新组织名称","客户端研发");
  await button("创建组织").click();
  await button("生成组织邀请码").waitFor();
  await button("新建组织角色").click();
  await fill("角色名称","客户端开发");
  await fill("角色提示词","负责客户端实现和单元测试");
  await button("保存组织角色").click();
  await button("新建组织团队").click();
  await fill("组织团队名称","客户端交付组");
  await button("添加分工").click();
  await button("绑定角色").click();
  await page.getByRole("menuitem",{name:"客户端开发",exact:true}).click();
  await fill("角色或任务名","实现功能");
  await fill("职责与交付物","完成客户端实现并提交测试结果");
  await button("保存组织团队").click();
  await page.getByText("客户端交付组",{exact:true}).waitFor();
  await shot("workspace-organizations");
  await button("查看配置").last().click();
  await page.getByText(/实现功能 · 客户端开发/).waitFor();
  await shot("organization-team");
  if(await button("导入个人空间").count())throw Error("Unexpected import action");
  await button("关闭弹窗").click();
  await button("角色管理").click();
  await button("另存为个人角色").waitFor();
  await shot("referenced-roles");
  await button("团队管理").click();
  await page.getByText("客户端交付组",{exact:true}).waitFor();
  if(await button("管理配置").count())throw Error("Organization team is editable in personal space");
  await page.getByRole("button",{name:/全局看板/}).click();
  await button("账号与主机").click();
  await button("我的主机").click();
  await button("设置主机").click();
  await fill("主机名称", "办公室开发机");
  await shot("host-setup");
  await button("确认注册主机").click();
  await button("解除本机绑定").waitFor();
  await button("刷新").click();
  await button("停用").waitFor();
  await shot("host-bound");
  await page.reload();
  await button("团队协作").waitFor();
  await button("账号与主机").click();
  await button("停用").waitFor();
  await button("解除本机绑定").click();
  await button("确认").click();
  await button("设置主机").waitFor();
  const other = join(root, "headless");
  remote = await startDaemon({ home: other, name: "Build workstation", port: 0 });
  const args = [resolve("packages/cli/dist/index.js"), "--home", other];
  await cli(process.execPath, [...args, "project", "add", root, "--name", "远端工程"]);
  const registration = cli(
    process.execPath,
    [
      ...args,
      "host",
      "register",
      "--server",
      "http://127.0.0.1:" + server.address().port,
      "--name",
      "远程主机",
      "--email",
      "damon@example.com",
    ],
    { signal: controller.signal, timeout: 45000 },
  );
  registration.catch(() => {});
  let code;
  for (let i = 0; i < 12 && !code; i++) {
    const result = await cli(process.execPath, [...args, "host", "status"]);
    code = JSON.parse(result.stdout).code;
  }
  if (!code) throw Error("Missing CLI code");
  await fill("主机授权码", code);
  await button("检查主机").click();
  await button("确认绑定").click();
  await registration;
  await page.waitForTimeout(11000);
  await button("刷新").click();
  await button("仅作为客户端").click();
  await page.getByText("远端工程", { exact: true }).first().waitFor();
  await button("账号与主机").click();
  console.log("Headless host registration and account discovery passed");
  await button("登录设备").click();
  await button("生成邀请码").click();
  const invite=(await page.getByText(/^邀请码\s/).innerText()).slice(-12);
  await button("切换账号").click();
  await button("检测并继续").click();
  await button("注册新账号").click();
  await fill("用户名","Alice");await fill("邮箱","alice@example.com");await fill("密码",password);
  await fill("确认密码",password);await fill("邀请码",invite);
  await button("创建账号").click();await button("已保存").click();
  await button("设置主机").waitFor();
  if(await button("停用").count())throw Error("Host leaked across personal workspaces");
  await button("组织空间").click();
  if(await button("生成组织邀请码").count())throw Error("Organization leaked across accounts");
  await button("退出账号").click();
  await button("检测并继续").waitFor();
  console.log("Server discovery, administrator registration, explicit binding, session restore and logout passed");
} catch (e) {
  console.error(
    await page
      ?.getByRole("alert")
      .allTextContents()
      .catch(() => []),
  );
  throw e;
} finally {
  controller.abort();
  await remote?.close();
  if (app) await Promise.race([app.close().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 5000))]);
  try {
    process.kill(readConnection(home).pid);
  } catch {}
  server.closeAllConnections();
  server.close();
  relay.close();
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (e) {
    if (!["EPERM", "EBUSY"].includes(e.code)) throw e;
  }
}
process.exit(0);
