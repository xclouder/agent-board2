import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { createRequire } from "node:module";
import { accountRequest } from "@agentboard2/protocol";
import { _electron } from "playwright-core";
import { gitConfig } from "./fixtures/git-config.mjs";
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
  const fixture = gitConfig(root);
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron"),
    args: [resolve("packages/desktop"), "--user-data-dir=" + join(root, "profile")],
    env: { ...process.env, ...fixture.env, ELECTRON_RUN_AS_NODE: undefined, AGENTBOARD2_HOME: home },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const fill = (label, value) => page.getByLabel(label, { exact: true }).fill(value);
  const shot = async (name) => {
    if (process.env.AB2_PREVIEW) await page.screenshot({ path: join(process.env.AB2_PREVIEW, name + ".png") });
  };
  await page.getByTestId("online-machine").first().waitFor();
  await button("设置").click();
  await button("账号与设备").click();
  await button("连接服务器").waitFor();
  if (!(await page.getByRole("heading",{name:"账号与设备",exact:true}).isVisible()) ||
      await button("关闭弹窗").count() || await button("全局看板").count())
    throw Error("Account navigation did not replace the board");
  await button("返回工作台").click();
  await button("连接服务器").waitFor({state:"detached"});
  await button("管理账号主机").click();
  await fill("账号服务器地址", "http://127.0.0.1:" + server.address().port);
  await shot("account-server");
  await button("连接服务器").click();
  await page.getByText("首次部署 · 创建管理员",{exact:true}).waitFor();
  await shot("bootstrap-admin");
  await fill("用户名", "Damon");
  await fill("邮箱", "damon@example.com");
  const password = randomUUID();
  await fill("密码", password);
  await fill("确认密码", password);
  await fill("管理员初始化凭证", bootstrap);
  await button("授权并创建管理员").click();
  await button("组织空间").click();
  if(await button("创建组织").count() || await button("生成组织邀请码").count())throw Error("Administration exposed in client");
  {
  const address="http://127.0.0.1:"+server.address().port;
  const {token}=await accountRequest(address,"login",{email:"damon@example.com",password,device:"fixture"});
  await accountRequest(address,"org-create",{name:"客户端研发"},token);
  await button("刷新").first().click();
  const initial=await accountRequest(address,"directory",{},token);
  const [org]=initial.organizations;
  await button("我的主机").click();
  await button("备份本机数据").waitFor();
  await button("个人配置").click();
  await page.getByText("已同步",{exact:true}).waitFor();
  if(await button("备份本机数据").count() || await button("预览待合并配置").count() || await page.getByText(/个人配置 · 版本/).count()) throw Error("Unexpected legacy controls");
  await shot("personal-config-empty");
  await accountRequest(address,"publish",{revision:initial.revision,catalog:{...initial.catalog,gitSources:[{...fixture.source,id:randomUUID()}]}},token);
  await button("刷新").first().click();
  await button("扫描到本机").waitFor();
  await shot("personal-config-pending");
  await button("扫描到本机").click();
  await page.getByText("@team · main",{exact:true}).waitFor({timeout:30000});
  await page.getByText(/1 个团队.*1 个角色/).waitFor();
  await shot("personal-config-synced");
  await button("停止同步").click();
  await button("确认").click();
  await button("同步到账号").waitFor({timeout:30000});
  await button("能力库").click();
  await button("取消订阅").click();
  await button("确认取消订阅").click();
  await button("确认取消订阅").waitFor({state:"detached"});
  await button("账号与设备").click();
  await button("组织空间").click();
  await accountRequest(address,"org-source",{id:org.id,revision:org.revision,source:fixture.source},token);
  await button("刷新").first().click();
  await button("扫描并审查版本").waitFor();
  await shot("workspace-organizations");
  await button("扫描并审查版本").click();
  await button("确认").click();
  await page.getByText(/扫描完成 · @team/).waitFor({timeout:30000});
  if(await button("新建组织角色").count())throw Error("Unexpected org editor");
  }
  if(await button("导入个人空间").count())throw Error("Unexpected import action");
  if(await button("关闭弹窗").count())throw Error("Account page should not be a modal");
  await button("能力库").click();
  await button("1 Team").click();
  await page.getByText("客户端交付组",{exact:true}).waitFor();
  await shot("source-teams");
  await button("1 Role").click();
  await page.getByText("客户端交付组",{exact:true}).waitFor({state:"detached"});
  await page.getByText("客户端开发",{exact:true}).waitFor();
  await shot("source-roles");
  await button("1 Role").click();
  await page.getByText("客户端开发",{exact:true}).waitFor({state:"detached"});
  await button("角色").click();
  await button("另存为个人角色").waitFor();
  await shot("referenced-roles");
  await button("团队").click();
  await page.getByText("客户端交付组",{exact:true}).waitFor();
  if(await button("管理配置").count())throw Error("Organization team is editable in personal space");
  await button("返回工作台").click();
  await button("设置").click();
  await button("账号与设备").click();
  await button("我的主机").click();
  await button("开启个人远程访问").waitFor();
  await shot("personal-space");
  await button("开启个人远程访问").click();
  await fill("主机名称", "办公室开发机");
  await shot("host-setup");
  await button("确认开启").click();
  await button("解除本机绑定").waitFor();
  await button("刷新").click();
  await button("停用").waitFor();
  if(await button("机器 办公室开发机").count() || await button("解绑").count()) throw Error("Local host duplicated");
  await page.getByText(/远程访问在线/).waitFor();
  await shot("host-bound");
  await page.reload();
  await page.getByTestId("online-machine").first().waitFor();
  await button("设置").click();
  await button("账号与设备").click();
  await button("停用").waitFor();
  await button("解除本机绑定").click();
  await button("确认").click();
  await button("开启个人远程访问").waitFor();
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
  await button("暂不开启").click();
  await page.getByText("远端工程", { exact: true }).first().waitFor();
  await button("设置").click();
  await button("账号与设备").click();
  console.log("Headless host registration and account discovery passed");
  const url = "http://127.0.0.1:" + server.address().port;
  const applicant = {email:"denied@example.com",name:"Test",device:"test",password};
  const {receipt} = await accountRequest(url,"apply",applicant);
  await button("刷新").click();
  const {token} = await accountRequest(url,"login",{email:"damon@example.com",password,device:"review"});
  if(await page.getByRole("button",{name:/注册审批/}).count())throw Error("Registration review exposed in client");
  const pending=await accountRequest(url,"directory",{},token);
  await accountRequest(url,"review-registration",{id:pending.registrations[0].id,decision:"rejected",reason:"请补充说明"},token);
  if ((await accountRequest(url,"registration-status",{receipt})).reason !== "请补充说明") throw Error("Missing reason");
  await button("切换账号").click();
  await button("连接服务器").click();
  await button("注册新账号").click();
  await fill("用户名","Alice");await fill("邮箱","alice@example.com");await fill("密码",password);
  await fill("确认密码",password);
  await fill("申请说明（选填）","客户端开发");
  await shot("apply");
  await button("提交注册申请").click();
  await button("检查审批状态").click();
  await page.getByText("申请仍在等待管理员处理").waitFor();
  await page.reload();
  await page.getByTestId("online-machine").first().waitFor();
  await button("设置").click();
  await button("账号与设备").click();
  await button("检查审批状态").waitFor();
  const {registrations} = await accountRequest(url,"directory",{},token);
  await accountRequest(url,"review-registration",{id:registrations[0].id,decision:"approved"},token);
  await button("检查审批状态").click();
  await button("前往登录").click();
  await fill("密码",password);
  if(await page.getByLabel("设备验证码或恢复密钥").count()) throw Error("Unexpected second factor");
  await button("登录").click();
  await button("开启个人远程访问").waitFor();
  if(await button("停用").count())throw Error("Host leaked across personal workspaces");
  await button("组织空间").click();
  if(await button("生成组织邀请码").count())throw Error("Organization leaked across accounts");
  await button("退出账号").click();
  await button("连接服务器").waitFor();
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
