import type MarkdownIt from "markdown-it";

type Token = ReturnType<InstanceType<typeof MarkdownIt>["parse"]>[number];
type TableCell = { text: string; inline: Token[]; blockIndex: number; align?: "left" | "center" | "right" };

export function readAndroidMarkdownTable(tokens: Token[], start: number) {
  const rows: TableCell[][] = [];
  let end = start;
  for (; end < tokens.length && tokens[end].type !== "table_close"; end++) {
    const token = tokens[end];
    if (token.type === "tr_open") rows.push([]);
    if (token.type !== "th_open" && token.type !== "td_open") continue;
    const inline = tokens[end + 1]?.children ?? [];
    const align = /text-align:\s*(left|center|right)/u.exec(String(token.attrGet("style") ?? ""))?.[1] as TableCell["align"];
    const text = inline.map(({ type, content }) => ["text", "code_inline", "math_inline", "image"].includes(type) ? content : "").join("");
    rows.at(-1)?.push({ text, inline, blockIndex: end + 1, align });
  }
  return { rows, end: Math.min(tokens.length, end + 1) };
}

export function androidTableColumnWidths(rows: ReturnType<typeof readAndroidMarkdownTable>["rows"], fontSize: number) {
  const scale = fontSize / 15;
  return (rows[0] ?? []).map((_, index) => {
    let widest = 0;
    for (const row of rows) {
      let current = 0;
      let word = 0;
      let longestWord = 0;
      for (const glyph of row[index]?.text ?? "") {
        const wide = (glyph.codePointAt(0) ?? 0) >= 0x2e80;
        current += wide ? 2 : 1;
        word = wide || /\s/u.test(glyph) ? 0 : word + 1;
        longestWord = Math.max(longestWord, word);
      }
      widest = Math.max(widest, current * 7.4, longestWord * 8.8);
    }
    return Math.min(260 * scale, Math.max(55 * scale, widest * scale + 16));
  });
}

/** markdown-it includes the final separator newline in fenced and indented blocks. */
export function androidMarkdownCode(content: string) {
  return content.replace(/\n$/u, "");
}

export function androidCodeStillGrowing(tokens: Token[], index: number) {
  if (tokens.slice(index + 1).some(({ nesting }) => nesting !== -1)) return false;
  const block = tokens[index];
  if (block.type !== "fence" || !block.map) return true;
  // The token spans its opening line and content, plus the closing line when present.
  const contentLines = block.content ? androidMarkdownCode(block.content).split("\n").length : 0;
  return block.map[1] - block.map[0] === contentLines + 1;
}
