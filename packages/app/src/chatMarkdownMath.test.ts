import { expect, it } from "vitest";
import { chatMarkdown } from "./chatImageEntries";

it("recognizes chat math without changing prices, environment variables, code or citations", () => {
  const text = String.raw`Prices $5 or $10. Use $HOME then $PATH. A citation \[1, 2\]. $x^2$, $5+2$, \(y\).` +
    "\n\n`$x$`\n\n$$\n  x+y\n$$";
  const tokens = chatMarkdown.parse(text, { chatMath: true });
  expect(tokens.flatMap(({ children }) => children ?? []).filter(({ type }) => type === "math_inline").map(({ content }) => content))
    .toEqual(["x^2", "5+2", "y"]);
  expect(tokens.find(({ type }) => type === "math_block")?.meta?.source).toBe("$$\n  x+y\n$$");
  expect(chatMarkdown.parse(text, {}).flatMap(({ children }) => children ?? []).some(({ type }) => type === "math_inline")).toBe(false);
});

it("does not treat a delimiter inside a later source fence as a display formula closer", () => {
  const text = "$$\nunclosed\n\n~~~txt\n$$\n~~~\n\n# Heading";
  const tokens = chatMarkdown.parse(text, { chatMath: true });
  expect(tokens.find(({ type }) => type === "fence")?.content).toBe("$$\n");
  expect(tokens.some(({ type, content }) => type === "inline" && content === "Heading")).toBe(true);
  expect(chatMarkdown.parse("$$\n\\frac{1}{", { chatMath: true, chatMathStreaming: true })[0].meta?.closed).toBe(false);
});
