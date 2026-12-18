import assert from "node:assert/strict";
import { createServer } from "node:http";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const diagram = `sequenceDiagram
 participant C as 主 Agent
 participant F as 前端 Agent
 participant M as 消息邮箱
 participant B as 后端 Agent
 C->>F: 实现登录页面
 C->>B: 实现登录接口
 F->>M: 请提供接口参数定义
 M->>B: 投递消息
 B->>M: POST /login，参数如下
 M->>F: 投递接口定义
 F->>C: 前端完成
 B->>C: 后端完成`;
async function bundle(entry, globalName) {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, minify: true, globalName });
  return result.outputFiles[0].text;
}

const renderer = await bundle("packages/app/scripts/mermaid-frame.mjs");
const host = await bundle("packages/app/src/mermaidFrame.ts", "charts");
const server = createServer((request, response) => {
  if (request.url === "/mermaid/renderer.js") {
    response.setHeader("Content-Type", "application/javascript");
    response.end(renderer);
  } else {
    response.setHeader("Content-Type", "text/html");
    response.end("<!doctype html><body></body>");
  }
});
const browser = await chromium.launch({ channel: "chrome" });
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.addScriptTag({ content: host });
  const render = (source = diagram) => page.evaluate(async input => {
    const { width, height, xml } = await window.charts.renderInMermaidFrame(input);
    return width > 0 && height > 0 && xml.includes("消息邮箱");
  }, source);
  assert.ok(await render());
  const frame = await page.locator("iframe").elementHandle();
  const sandbox = await frame.contentFrame();
  await sandbox.evaluate(() => {
    const measure = SVGTextElement.prototype.getBBox;
    window.misses = 0;
    SVGTextElement.prototype.getBBox = function () {
      if (window.misses < 2) {
        window.misses++;
        return new DOMRect();
      }
      return measure.call(this);
    };
  });
  assert.ok(await render());
  assert.equal(await sandbox.evaluate(() => window.misses), 2);
  assert.ok(await frame.evaluate(el => el.isConnected));

  await sandbox.evaluate(() => { SVGTextElement.prototype.getBBox = () => new DOMRect(); });
  assert.ok(await render());
  assert.equal(await frame.evaluate(el => el.isConnected), false);
  const replacement = await page.locator("iframe").elementHandle();
  await assert.rejects(render("sequenceDiagram\n A->>"), /Parse error/i);
  assert.ok(await replacement.evaluate(el => el.isConnected));

  await page.addStyleTag({ content: "iframe { display:none !important }" });
  await (await replacement.contentFrame()).evaluate(() => { SVGTextElement.prototype.getBBox = () => new DOMRect(); });
  await assert.rejects(render(), /svg element not in render tree/);
  assert.equal(await page.locator("iframe").count(), 0);
} finally {
  server.close();
  await browser.close();
}
