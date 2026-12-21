import { expect, test } from "vitest";
import { replyDocument } from "../packages/desktop/src/reply-document.mjs";

const render = (answer: string, question = "哪个方案更好？") =>
  replyDocument({ format: "html", answer, question });

test("keeps findings and conclusions around execution sections and drops workflow markers", () => {
  const html = render([
    "## 关键分析", "方案 A 的**延迟更小**。",
    "## 执行过程", "内部记录", "### 子步骤", "内部步骤",
    "## 结论", "推荐方案 A。", "", "```powershell", "内部命令", "```", "",
    "---", "", "**排查状态**：内部状态", "", "[TEAM_RESULT] 内部数据", "[[AGENTBOARD2_SUBMIT:abcdef]]",
  ].join("\n"));
  expect(html).toContain("哪个方案更好？");
  expect(html).toContain("<strong>延迟更小</strong>");
  expect(html).toContain("推荐方案 A。");
  expect(html).not.toMatch(/内部|排查状态|执行过程|子步骤|<hr|AGENTBOARD2_SUBMIT|TEAM_RESULT/u);
});

test("keeps conclusions next to execution details even without a blank line", () => {
  const html = render("原因是超时。\n**排查状态**：内部信息\n执行过程：\n- 内部步骤\n\n结论：重试。\n**命令输出**：内部命令");
  expect(html).toContain("原因是超时。");
  expect(html).toContain("结论：重试。");
  expect(html).not.toMatch(/内部|排查状态|执行过程|命令输出/u);
});

test("renders safe, offline Markdown and never embeds local file links or remote images", () => {
  const html = render([
    "| 指标 | 结果 |", "|---|---|", "| 时长 | 3s |", "",
    "[源码](C:/projects/private/secret.ts) [报告](file:///private/report) ![截图](https://example.com/tracker)",
    "[文档](https://example.com/docs) <script>alert(1)</script>",
  ].join("\n"), "<img src=x onerror=alert(2)>");
  expect(html).toContain("<table>");
  expect(html).toContain("源码");
  expect(html).toContain('href="https://example.com/docs"');
  expect(html).toContain("&lt;img");
  expect(html).not.toMatch(/<script|<img|private|tracker/u);
});

test("never writes an unsupported format or a document with only logs", () => {
  expect(() => render("## 执行细节\n测试记录")).toThrow(/没有可导出/u);
  expect(() => render("仅结论", " ")).toThrow();
  expect(() => replyDocument({ format: "../exe", question: "q", answer: "a" })).toThrow();
});
