import { parseWorkspaceDiff, type DiffLine } from "@agentboard2/protocol";

export { parseWorkspaceDiff, type DiffLine };

export type DiffAnchor = { line: number; side: "old" | "new" };

export function diffAnchorIndex(lines: DiffLine[], line: number, side: "old" | "new") {
  return lines.findIndex((row) => side === "old" ? row.kind !== "added" && (row.oldNumber ?? row.number) === line
    : row.kind !== "removed" && row.number === line);
}

export function diffAnchorFold(lines: DiffLine[], { line, side }: DiffAnchor) {
  return lines.find(({ fold }) => {
    if (!fold) return false;
    const start = side === "old" ? fold.oldStart : fold.start;
    return line >= start && line < start + fold.count;
  })?.fold?.start;
}

export function pullRequestDiffRows(patch: ReturnType<typeof parseWorkspaceDiff>, text: string | undefined, expanded: ReadonlySet<number> | "all") {
  const { lines, hunks } = patch;
  if (text === undefined || !hunks.length || patch.truncated || patch.incomplete) return lines;
  const source = text.split(/\r?\n/u);
  if (source.at(-1) === "") source.pop();
  if (lines.some(({ kind, number, text }) => (kind === "added" || kind === "context") && source[(number ?? 0) - 1] !== text)) return lines;
  const rows: DiffLine[] = [];
  let right = 1;
  let left = 1;
  function addFold(count: number, text: string) {
    if (!count) return;
    if (expanded === "all" || expanded.has(right)) {
      for (let i = 0; i < count; i++) rows.push({ kind: "context", number: right + i, oldNumber: left + i, text: source[right + i - 1] });
    } else rows.push({ kind: "fold", text, fold: { start: right, oldStart: left, count } });
  }
  for (const [index, hunk] of hunks.entries()) {
    const start = hunk.start + (hunk.count === 0 ? 1 : 0);
    const oldStart = hunk.oldStart + (hunk.oldCount === 0 ? 1 : 0);
    const count = start - right;
    if (count < 0 || count !== oldStart - left || start + hunk.count > source.length + 1) return lines;
    const separator = lines[hunk.row]?.kind === "separator" ? lines[hunk.row] : undefined;
    const preceding = source[start - 2]?.trim();
    addFold(count, preceding || separator?.text.split(" @@").at(1)?.trim() || "");
    const end = hunks[index + 1]?.row ?? lines.length;
    for (let row = hunk.row + (separator ? 1 : 0); row < end; row++) rows.push(lines[row]);
    right = start + hunk.count;
    left = oldStart + hunk.oldCount;
  }
  addFold(source.length + 1 - right, "");
  return rows;
}
