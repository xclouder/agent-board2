import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { accountServer } from "../dist/account-server.mjs";

const bootstrap = randomUUID(),
  password = randomUUID(),
  email = "admin@example.com";
const server = accountServer({ file: ":memory:", relay: "wss://relay.example.com", bootstrap });
server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = "http://127.0.0.1:" + server.address().port + "/admin";
let browser;
try {
  browser = await chromium.launch({ channel: process.env.AB2_BROWSER || "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1360, height: 850 } });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (err) => console.error("pageerror", err.message));
  const btn = (name, p = page) => p.getByRole("button", { name, exact: true });
  const fill = (name, value, p = page) => p.locator('[name="' + name + '"]').fill(value);
  const shot = async (name) => {
    if (!process.env.AB2_PREVIEW) return;
    mkdirSync(process.env.AB2_PREVIEW, { recursive: true });
    await page.screenshot({ path: join(process.env.AB2_PREVIEW, name + ".png") });
  };
  await page.goto(url);
  await btn("登录 root").waitFor();
  await shot("root");
  await fill("proof", bootstrap);
  await btn("登录 root").click();
  await fill("name", "林晨");
  await fill("email", email);
  await fill("password", password);
  await fill("repeat", password);
  await btn("创建管理员").click();
  const recovery = await page.locator("code").innerText();
  await btn("已安全保存").click();
  await btn("系统概览").waitFor();
  const createUser = async (name, email) => {
    await btn("＋ 创建用户").click();
    await fill("name", name);
    await fill("email", email);
    await btn("生成激活链接").click();
    const link = await page.locator("input[name=address]").inputValue();
    await btn("关闭").click();
    return link;
  };
  const activate = async (link) => {
    const view = await browser.newPage();
    view.setDefaultTimeout(6000);
    await view.goto(link);
    await fill("password", password, view);
    await fill("repeat", password, view);
    await btn("确认并保存", view).click();
    await btn("已安全保存", view).waitFor();
    await view.close();
  };
  await activate(await createUser("陈雨", "chen@example.com"));
  await activate(await createUser("周宁", "zhou@example.com"));
  await createUser("王琪", "wang@example.com");
  const createOrg = async (name, owner) => {
    await btn("＋ 创建组织").click();
    await fill("name", name);
    await page.locator("select[name=email]").selectOption(owner);
    await btn("创建组织").click();
    await page.locator("dialog").waitFor({ state: "detached" });
  };
  await createOrg("客户端研发", "chen@example.com");
  await createOrg("质量工程", "zhou@example.com");
  await shot("overview");
  await btn("组织管理").click();
  await page.getByRole("row").filter({ hasText: "客户端研发" }).getByText("管理成员").click();
  await page.locator("select[name=email]").selectOption("zhou@example.com");
  await btn("添加成员").click();
  await btn("移除").waitFor();
  await btn("关闭").click();
  await shot("organizations");
  await btn("用户管理").click();
  await shot("users");
  await page.getByRole("row").filter({ hasText: "王琪" }).getByText("停用").click();
  await page.locator("dialog").getByText("停用用户", { exact: true }).last().click();
  await page.getByText("已停用", { exact: true }).waitFor();
  await btn("系统设置").click();
  await page.locator("select[name=registration]").selectOption("closed");
  page.once("dialog", (d) => d.accept());
  await btn("保存设置").click();
  await page.getByText("已保存", { exact: true }).waitFor();
  await btn("操作审计").click();
  await page.getByText("更新系统设置").waitFor();
  await btn("退出登录").click();
  await fill("email", email);
  await fill("password", password);
  await fill("proof", recovery);
  await btn("登录管理后台").click();
  await btn("系统概览").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("mobile");
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  console.log("Admin browser flow passed");
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
