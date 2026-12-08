import MarkdownIt from "markdown-it";
import { expect, it } from "vitest";
import { androidCodeStillGrowing, androidMarkdownCode, androidTableColumnWidths, readAndroidMarkdownTable } from "./androidChatMarkdown";

it("keeps table alignment, inline Markdown and the following block", () => {
  const tokens = new MarkdownIt().parse("| Header | Count |\n| :--- | ---: |\n| [A\\|B](https://example.com) | `12` |\n\nAfter", {});
  const { rows, end } = readAndroidMarkdownTable(tokens, 1);
  expect(rows.map((row) => row.map(({ text }) => text))).toEqual([["Header", "Count"], ["A|B", "12"]]);
  expect(rows[1].map(({ align }) => align)).toEqual(["left", "right"]);
  expect(rows[1][0].inline.map(({ type }) => type)).toContain("link_open");
  expect(tokens[end].type).toBe("paragraph_open");
});

it("measures one consistent column width and limits long cells", () => {
  const tokens = new MarkdownIt().parse(`| A | B |\n| --- | --- |\n| 中文说明文字 | ${"long word ".repeat(80)} |`, {});
  const { rows } = readAndroidMarkdownTable(tokens, 1);
  const sizes = androidTableColumnWidths(rows, 15);
  expect(sizes[0]).toBeGreaterThan(55);
  expect(sizes[1]).toBe(260);
  expect(androidTableColumnWidths(rows, 18)[1]).toBe(312);
});

it("preserves intentional blank lines and whitespace when presenting code", () => {
  expect(androidMarkdownCode("  line\t  \n\n")).toBe("  line\t  \n");
  expect(androidMarkdownCode("return 1;")).toBe("return 1;");
});

it("waits to highlight a fence that is still streaming inside a quoted list", () => {
  const markdown = new MarkdownIt();
  const partial = "> - ```js\n>   let answer = 1;";
  const tokens = markdown.parse(partial, {});
  expect(androidCodeStillGrowing(tokens, tokens.findIndex(({ type }) => type === "fence"))).toBe(true);
  const closed = `${partial}\n>   \`\`\``;
  const completed = markdown.parse(closed, {});
  expect(androidCodeStillGrowing(completed, completed.findIndex(({ type }) => type === "fence"))).toBe(false);
  expect(androidCodeStillGrowing(markdown.parse("~~~\n    ~~~", {}), 0)).toBe(true);
});
