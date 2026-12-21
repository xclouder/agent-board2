import MarkdownIt from "markdown-it";

const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true });
// Share the label of a workspace link or image, never its path, data or remote resource.
const validLink = markdown.validateLink;
markdown.validateLink = href => /^file:\/\//iu.test(href) || validLink(href);
markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);
markdown.renderer.rules.link_open = (tokens, index) => {
  const href = tokens[index].attrGet("href") ?? "";
  return /^https?:\/\//iu.test(href) ? `<a href="${markdown.utils.escapeHtml(href)}" rel="noreferrer">` : "<a>";
};

const executionLabel = /^(?:执行(?:细节|详情|记录|过程|步骤|日志|命令)|操作(?:记录|步骤|日志)|排查(?:状态|过程|记录|步骤)|工具(?:调用|输出)|命令(?:输出|记录)|运行日志|调试日志|验证(?:过程|日志|命令)|execution (?:details|log|steps)|tool (?:calls|output)|command output)(?:\s*[:：]|$)/iu;
const executionCode = /^(?:bash|sh|zsh|shell|console|cmd|powershell|pwsh|log|diff|patch)(?:\s|$)/iu;
const resultLabel = /^(?:(?:关键|核心|主要|最终)?(?:分析|发现|结论|建议|结果)|验收标准|总结|风险|conclusion|findings|summary)(?:\s*[:：]|$)/iu;

function labelText(line) {
  return line.replace(/^\s*(?:\d+[.、)]\s*)?/u, "").replace(/\*\*|__/gu, "").trim();
}

// Work on Markdown blocks so a log section can end at the next peer heading,
// and a heading inside a fenced example never changes the surrounding section.
function replyBody(answer) {
  const tokens = markdown.parse(answer.replace(/^\[\[AGENTBOARD2_SUBMIT:[\da-f]+\]\][ \t]*$|^\[TEAM_RESULT\].*$/gimu, ""), {});
  const kept = [];
  let skipHeading = 0;
  let skipParagraphs = false;
  for (let i = 0; i < tokens.length;) {
    const start = i;
    const first = tokens[i++];
    if (first.nesting === 1) {
      while (i < tokens.length && tokens[i].level > first.level) i++;
      i++; // matching close token
    }
    const heading = first.type === "heading_open" ? Number(first.tag.slice(1)) : 0;
    const inline = tokens[start + 1];
    if (heading && heading <= skipHeading) skipHeading = 0;
    if (skipHeading) continue;
    if (heading || first.type === "hr") skipParagraphs = false;
    if (heading && executionLabel.test(labelText(inline.content))) {
      skipHeading = heading;
      continue;
    }
    if (first.type === "paragraph_open") {
      // A soft break can put a status line and the conclusion in one paragraph.
      const text = inline.content.split("\n").filter(line => {
        const label = labelText(line);
        if (executionLabel.test(label)) {
          skipParagraphs = !/[:：]\s*\S/u.test(label);
          return false;
        }
        if (resultLabel.test(label) || /^(?:\*\*|__)/u.test(line)) skipParagraphs = false;
        return !skipParagraphs;
      }).join("\n");
      if (!text) continue;
      if (text !== inline.content) inline.children = markdown.parseInline(text, {})[0].children;
      kept.push(first, inline, tokens[i - 1]);
      continue;
    }
    if (skipParagraphs || first.type === "fence" && executionCode.test(first.info.trim())) continue;
    for (let j = start; j < i; j++) kept.push(tokens[j]);
  }
  while (kept.at(-1)?.type === "hr") kept.pop();
  return markdown.renderer.render(kept, markdown.options, {}).trim();
}

export function replyDocument({ question, answer, format } = {}) {
  if (!["html", "pdf", "png"].includes(format) || typeof question !== "string" || !question.trim() ||
      typeof answer !== "string" || !answer.trim()) throw new Error("缺少可导出的问答，或格式无效");
  if (question.length + answer.length > 1_000_000) throw new Error("问答过长，无法导出");
  const body = replyBody(answer);
  if (!body) throw new Error("过滤执行记录后没有可导出的回复");
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>问答 · AgentBoard2</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f1f5fa;color:#202d41;font:16px/1.78 system-ui,"Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
main{max-width:860px;margin:auto;background:white;padding:clamp(20px,5vw,48px)}
header{padding:20px 24px;border-radius:10px;background:#eef4ff;color:#172d51;white-space:pre-wrap;font-size:1.12em;font-weight:600}
.label{display:block;margin-bottom:8px;font-size:14px;font-weight:700;color:#315da7;break-after:avoid}
article{margin-top:28px}
h1,h2,h3,h4,h5,h6{font-size:1.12em;line-height:1.45;margin:1.3em 0 .5em;break-after:avoid}
h1{font-size:1.45em}h2{font-size:1.25em}
p,ol,ul,blockquote,table,pre{margin:.65em 0}
article>:nth-child(2){margin-top:0}article>:last-child{margin-bottom:0}
ol,ul{padding-left:1.6em}li::marker{color:#486ca7}
blockquote{padding:0 16px;border-left:3px solid #acc1df;color:#50617b}
a[href]{color:#245abd}hr{border:0;border-top:1px solid #d9e1ed;margin:22px 0}
pre,code{background:#f1f4f8;border-radius:4px;font: .9em/1.6 Consolas,monospace;white-space:pre-wrap}
code{padding:.12em .3em}pre{padding:14px}pre code{padding:0;font-size:inherit}
table{width:100%;border-collapse:collapse;font-size:.93em}
td,th{border:1px solid #d6dfed;text-align:left;padding:7px 10px}th{background:#f3f6fa}tr{break-inside:avoid}
@page{size:A4;margin:16mm}
@media print{body{font-size:11pt;background:white;print-color-adjust:exact}main{padding:0}}
</style></head>
<body><main><header><span class="label">提问</span>${markdown.utils.escapeHtml(question.trim())}</header>
<article><div class="label">关键分析与结论</div>${body}</article></main></body></html>`;
}
