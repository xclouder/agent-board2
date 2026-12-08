import { expect, test } from "vitest";
import { diffAnchorFold, diffAnchorIndex, parseWorkspaceDiff, pullRequestDiffRows } from "./workspaceDiff";

test("diff lines keep old and new line numbers and retain signs inside file content", () => {
  const patch = parseWorkspaceDiff([
    "diff --git a/note b/note",
    "--- a/note",
    "+++ b/note",
    "@@ -3,2 +3,3 @@",
    " unchanged",
    "--- old content",
    "+++ new content",
    "+",
    "\\ No newline at end of file",
    "@@ -100 +101,0 @@",
    "-outdated",
    "",
  ].join("\n"));
  expect(patch).toMatchObject({ added: 2, removed: 2, binary: false, truncated: false });
  expect(patch.lines).toEqual([
    { kind: "context", number: 3, text: "unchanged" },
    { kind: "removed", number: 4, text: "-- old content" },
    { kind: "added", number: 4, text: "++ new content" },
    { kind: "added", number: 5, text: "" },
    { kind: "separator", text: "@@ -100 +101,0 @@" },
    { kind: "removed", number: 100, text: "outdated" },
  ]);
});

test("untracked content is numbered and Git binary metadata stays out of the file view", () => {
  expect(parseWorkspaceDiff("+heading\r\n\r\n", true).lines).toEqual([
    { kind: "added", number: 1, text: "+heading" },
    { kind: "added", number: 2, text: "" },
  ]);
  expect(parseWorkspaceDiff("diff --git a/image b/image\nBinary files a/image and b/image differ\n"))
    .toMatchObject({ binary: true, lines: [], added: 0, removed: 0 });
});

test("locates a review comment on either side of a diff with shifted context", () => {
  const { lines } = parseWorkspaceDiff("@@ -10,2 +15,2 @@\n old context\n-before\n+after");
  expect(diffAnchorIndex(lines, 10, "old")).toBe(0);
  expect(diffAnchorIndex(lines, 16, "new")).toBe(2);
  expect(diffAnchorIndex(lines, 11, "new")).toBe(-1);
});

test("folds immutable PR context before, between, and after changes with correct old and new line numbers", () => {
  const patch = parseWorkspaceDiff("@@ -2 +2,2 @@\n-old\n+one\n+two\n@@ -5 +5,0 @@\n-removed");
  const head = "first\r\none\r\ntwo\r\nshifted\r\nlast before delete\r\nlast line\r\n";
  const collapsed = pullRequestDiffRows(patch, head, new Set());
  expect(collapsed.flatMap(({ fold }) => fold ? [fold] : [])).toEqual([
    { start: 1, oldStart: 1, count: 1 }, { start: 4, oldStart: 3, count: 2 }, { start: 6, oldStart: 6, count: 1 },
  ]);
  expect(diffAnchorFold(collapsed, { line: 3, side: "old" })).toBe(4);
  expect(diffAnchorFold(collapsed, { line: 3, side: "new" })).toBeUndefined();
  expect(diffAnchorFold(collapsed, { line: 5, side: "new" })).toBe(4);
  expect(diffAnchorFold(collapsed, { line: 5, side: "old" })).toBeUndefined();
  const open = pullRequestDiffRows(patch, head, new Set([4]));
  expect(open).toContainEqual({ kind: "context", number: 4, oldNumber: 3, text: "shifted" });
  expect(diffAnchorIndex(open, 5, "old")).toBe(open.findIndex(({ kind, text }) => kind === "removed" && text === "removed"));
  expect(pullRequestDiffRows(patch, head.replace("one", "changed elsewhere"), new Set())).toBe(patch.lines);
});
