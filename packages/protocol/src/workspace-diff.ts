import { pullRequestHunkHeader } from "./pull-request.js";

export type DiffLine = { kind: "added" | "removed" | "context" | "separator" | "fold"; number?: number; oldNumber?: number; text: string;
  fold?: { start: number; oldStart: number; count: number } };
export function parseWorkspaceDiff(text: string, untracked = false) {
  const lines: DiffLine[] = [];
  const hunks: Array<NonNullable<ReturnType<typeof pullRequestHunkHeader>> & { row: number }> = [];
  const source = text.split(/\r?\n/u);
  if (source.at(-1) === "") source.pop();
  let added = 0;
  let removed = 0;
  let binary = false;
  let oldNumber = 0;
  let newNumber = 0;
  let oldRemaining = 0;
  let newRemaining = 0;
  let truncated = false;
  for (const [index, line] of source.entries()) {
    if (lines.length === 6000) {
      truncated = true;
      break;
    }
    if (untracked) {
      lines.push({ kind: "added", number: index + 1, text: line });
      added++;
      continue;
    }
    const hunk = pullRequestHunkHeader(line);
    if (hunk) {
      hunks.push({ ...hunk, row: lines.length });
      oldNumber = hunk.oldStart;
      newNumber = hunk.start;
      oldRemaining = hunk.oldCount;
      newRemaining = hunk.count;
      if (lines.length) lines.push({ kind: "separator", text: line });
      continue;
    }
    if (oldRemaining === 0 && newRemaining === 0) {
      if (/^(?:Binary files .* differ|GIT binary patch)$/u.test(line)) binary = true;
      continue;
    }
    switch (line[0]) {
      case "+":
        if (!newRemaining) break;
        lines.push({ kind: "added", number: newNumber++, text: line.slice(1) });
        newRemaining--;
        added++;
        break;
      case "-":
        if (!oldRemaining) break;
        lines.push({ kind: "removed", number: oldNumber++, text: line.slice(1) });
        oldRemaining--;
        removed++;
        break;
      case " ":
        if (!oldRemaining || !newRemaining) break;
        lines.push({ kind: "context", number: newNumber, ...(oldNumber !== newNumber && { oldNumber }), text: line.slice(1) });
        newNumber++;
        oldNumber++;
        oldRemaining--;
        newRemaining--;
        break;
    }
  }
  return { lines, hunks, added, removed, binary, truncated, incomplete: Boolean(oldRemaining || newRemaining) };
}
