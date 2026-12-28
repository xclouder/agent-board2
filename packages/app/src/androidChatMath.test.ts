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
