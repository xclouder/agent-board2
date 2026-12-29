import { expect, it } from "vitest";
import { androidChatMath } from "./androidChatMath";
import { chatMarkdown } from "./chatImageEntries";
import { readAndroidMarkdownTable } from "./androidChatMarkdown";

it("typesets consecutive bracketed distance calculations as standalone SVGs", () => {
  const formulas = [String.raw`D(A,B)=\sum_{i=1}^{n}(A_i-B_i)^2`, "(92-99)^2+(85-90)^2+(3-1)^2", "=49+25+4=78"];
  const text = "用数学公式表示就是：\n" + formulas.map((value) => `\\[\n${value}\n\\]`).join("\n");
  const blocks = chatMarkdown.parse(text, { chatMath: true }).filter(({ type }) => type === "math_block");
  expect(blocks.map(({ content }) => content.trim())).toEqual(formulas);
  for (const block of blocks) {
    const result = androidChatMath(block.content, true);
    expect(result?.xml).toContain("<path");
    expect(result?.xml).not.toMatch(/<use|<image|href=/u);
    expect(result?.width).toBeGreaterThan(0);
    expect(result?.height).toBeGreaterThan(0);
  }
  expect(androidChatMath(formulas[0], true)!.height).toBeGreaterThan(androidChatMath(formulas[0], false)!.height);
});

it("preserves the stretched brace and its Chinese annotation in the dot product calculation", () => {
  const expression = String.raw`D^2=2-2\underbrace{(a_1b_1+a_2b_2)}_{\text{向量点积}}`;
  const [block] = chatMarkdown.parse("\\[\n" + expression + "\n\\]", { chatMath: true });
  expect(block.type).toBe("math_block");
  const result = androidChatMath(block.content, true);
  expect(result?.xml).toContain("向量点积</text>");
  expect(result?.xml.match(/<svg\b/gu)).toHaveLength(1);
  expect(result?.xml.match(/<clipPath\b/gu)).toHaveLength(2);
});

it.each([
  String.raw`\overbrace{a+b+c+d}^{\text{四项之和}}+\underbrace{x+y}_{z}`,
  String.raw`\left(\begin{matrix}1\\2\\3\\4\\5\end{matrix}\right)`,
])("positions each segment of stretched delimiters independently in %s", (expression) => {
  const { xml } = androidChatMath(expression, true)!;
  const clips = Array.from(xml.matchAll(/<clipPath id="([^"]+)"/gu), ([, id]) => id);
  expect(clips.length).toBeGreaterThan(1);
  expect(new Set(clips).size).toBe(clips.length);
  for (const id of clips) expect(xml).toContain(`clip-path="url(#${id})"`);
  expect(xml).not.toMatch(/NaN|Infinity/u);
});

it("keeps inline formulas in table measurements and renders fractions", () => {
  const tokens = chatMarkdown.parse("| 公式 |\n| --- |\n| $x_i^2+y_i^2$ |", { chatMath: true });
  expect(readAndroidMarkdownTable(tokens, 1).rows[1][0].text).toBe("x_i^2+y_i^2");
  const sum = androidChatMath("x^2+y_i", false)!;
  expect(sum.width).toBeGreaterThan(androidChatMath("x^2", false)!.width + androidChatMath("y_i", false)!.width);
  expect(androidChatMath(String.raw`x \in \mathbb{R}`, false)?.xml).toContain("<path");
  expect(androidChatMath(String.raw`\frac{1}{2}`, false)?.xml).toContain("<rect");
});

it("falls back to source for invalid or excessive input without breaking the next formula", () => {
  for (const expression of ["", "\\frac{1", "\\href{https://example.com}{x}", "\\require{html}", "x".repeat(5000)]) {
    expect(androidChatMath(expression, true)).toBeUndefined();
  }
  expect(androidChatMath("x^2", false)?.xml).toContain("<path");
});
