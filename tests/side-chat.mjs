import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron } from "playwright-core";
import { BoardClient } from "@agentboard2/client";
import { readConnection } from "@agentboard2/daemon";
import { WebSocket } from "ws";

const home = mkdtempSync(join(tmpdir(), "agentboard2-side-chat-"));
const checkout = join(home, "project");
mkdirSync(checkout);
writeFileSync(join(home, "settings.json"), JSON.stringify({ port: 0, name: "Side fixture" }));
let app, client, page;
try {
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron"),
    args: [resolve("packages/desktop"), "--user-data-dir=" + join(home, "profile")],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, AGENTBOARD2_HOME: home },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  const button = name => page.getByRole("button", { name, exact: true });
  await page.getByTestId("online-machine").first().waitFor();
  const openSettings = async () => {
    await button("设置").click();
    await button("聊天").click();
  };
  const radio = name => page.getByRole("radiogroup", { name: "消息字号" }).getByRole("radio", { name, exact: true });
  await openSettings();
  assert.equal(await radio("中").getAttribute("aria-checked"), "true");
  await radio("中").press("ArrowRight");
  assert.equal(await radio("大").getAttribute("aria-checked"), "true");
  await page.reload();
  await page.getByTestId("online-machine").first().waitFor();
  await openSettings();
  await page.getByRole("radio", { name: "大", exact: true, checked: true }).waitFor();
  await radio("大").press("Home");
  assert.equal(await radio("小").getAttribute("aria-checked"), "true");
  await radio("中").click();
  await button("返回工作台").click();
  console.log("Settings, navigation and persistence passed");
  client = new BoardClient(readConnection(home).direct, {}, url => new WebSocket(url));
  await client.connect();
  const project = await client.call("project.add", { path: checkout, name: "Side project" });
  for (const providerId of ["codex", "cursor"]) {
    await client.call("provider.set", { providerId,
      config: { command: process.execPath, args: [resolve("tests/fixtures/agent.mjs"), providerId] } });
  }
  await button("Side project").click();
  await page.getByRole("heading", { name: "Side project", exact: true }).waitFor();
  const source = await client.call("chat.create", { projectId: project.id, providerId: "codex", title: "Original" });
  await button("Original").click();
  const send = text => client.call("chat.send", { taskId: source.id, messageId: crypto.randomUUID(), draft: { text } });
  const reply = text => page.locator("[data-chat-quote-source]").filter({ hasText: text });
  await send("Explain Alpha");
  await reply("Alpha").waitFor();
  await send("Later Beta");
  await reply("Beta").waitFor();
  const inputs = page.getByLabel("继续对话", { exact: true });
  await inputs.fill("Keep this draft");
  const select = async word => {
    await reply(word).scrollIntoViewIfNeeded();
    const point = await reply(word).evaluate((root, word) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const start = node.data.indexOf(word);
        if (start < 0) continue;
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + word.length);
        const box = range.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
    }, word);
    await page.mouse.dblclick(point.x, point.y);
    await button("侧边聊天中提问").waitFor();
    return point;
  };
  await select("Alpha");
  assert.equal(await button("侧边聊天中提问").getAttribute("title"), "继承到这条回复为止的对话");
  await button("添加到聊天").waitFor();
  if (process.env.AGENTBOARD2_SIDE_SCREENSHOTS) await page.screenshot({ path: join(process.env.AGENTBOARD2_SIDE_SCREENSHOTS, "selection.png") });
  await button("侧边聊天中提问").click();
  const side = inputs.nth(1);
  await side.waitFor();
  await page.waitForFunction(() => document.activeElement?.value === "> Alpha\n\n");
  assert.equal(await inputs.first().inputValue(), "Keep this draft");
  assert.equal(await reply("Beta").count(), 1);
  const history = taskId => client.call("chat.page", { taskId });
  const branch = (await client.call("board.get", {})).chats.find(chat => chat.forkedFrom?.taskId === source.id);
  assert.ok(branch);
  const users = async id => (await history(id)).messages.filter(m => m.role === "user").map(m => m.text);
  assert.deepEqual(await users(branch.id), ["Explain Alpha"]);
  if (process.env.AGENTBOARD2_SIDE_SCREENSHOTS) await page.screenshot({ path: join(process.env.AGENTBOARD2_SIDE_SCREENSHOTS, "split.png") });
  await page.keyboard.type("Why?");
  await side.press("Enter");
  await page.getByText("Why?", { exact: true }).waitFor();
  assert.deepEqual(await users(branch.id), ["Explain Alpha", "> Alpha\n\nWhy?"]);
  assert.deepEqual(await users(source.id), ["Explain Alpha", "Later Beta"]);
  assert.equal(await inputs.first().inputValue(), "Keep this draft");

  // Both panes should reflow together without changing the draft.
  const sizes = page.getByRole("radiogroup", { name: "消息字号" });
  const fontSize = locator => locator.evaluate(node => getComputedStyle(node).fontSize);
  const originalReply = reply("Beta").getByText(/fixture session.*Later Beta/u);
  const sideMessage = page.getByText("Why?", { exact: true });
  assert.equal(await fontSize(originalReply), "14px");
  for (const [name, expected] of [["大", "16px"], ["小", "12px"], ["中", "14px"]]) {
    await button("聊天设置").first().click();
    await sizes.getByRole("radio", { name, exact: true }).click();
    assert.equal(await fontSize(originalReply), expected);
    assert.equal(await fontSize(sideMessage), expected);
  }
  assert.equal(await inputs.first().inputValue(), "Keep this draft");

  // A provider without native forks still gets an editable quote in the adjacent pane.
  await inputs.first().click();
  const other = await client.call("chat.create", { projectId: project.id, providerId: "cursor", title: "Another" });
  await button("Another").click();
  await client.call("chat.send", { taskId: other.id, messageId: crypto.randomUUID(), draft: { text: "Explain Gamma" } });
  await reply("Gamma").waitFor();
  const point = await select("Gamma");
  await page.mouse.click(point.x, point.y, { button: "right" });
  await page.getByRole("menuitem", { name: "侧边聊天中提问", exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.value === "> Gamma\n\n");
  assert.equal(await inputs.count(), 2);
  const fallback = (await client.call("board.get", {})).chats.find(chat => chat.providerId === "cursor" && chat.id !== other.id);
  assert.ok(fallback);
  assert.deepEqual(await users(fallback.id), []);
  await inputs.first().fill("Current draft");
  await select("Gamma");
  await button("添加到聊天").click();
  assert.equal(await inputs.first().inputValue(), "Current draft\n\n> Gamma\n\n");
  assert.equal(await side.inputValue(), "> Gamma\n\n");
  console.log("Selected reply side chat, quote, focus, shared font size, isolated send and non-forking agent passed");
} catch (error) {
  if (page) console.error((await page.locator("body").innerText()).slice(-1500));
  throw error;
} finally {
  client?.close();
  if (app) await Promise.race([app.close().catch(() => {}), new Promise(resolve => setTimeout(resolve, 5000))]);
  try { process.kill(readConnection(home).pid); } catch { /* Test daemon already exited. */ }
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(0);
