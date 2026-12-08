import { expect, test } from "vitest";
import { androidSyntaxLanguage, highlightAndroidCode, highlightAndroidDiff } from "./androidCodeSyntax";
import { parseWorkspaceDiff, pullRequestDiffRows } from "./workspaceDiff";

test("uses the explicit grammar and handles React, module, and workspace configuration paths", () => {
  expect(androidSyntaxLanguage("C:\\work\\ChatPanel.tsx")).toBe("typescript");
  expect(androidSyntaxLanguage("dir/check.mjs")).toBe("javascript");
  expect(androidSyntaxLanguage("config/.env.local")).toBe("ini");
  expect(androidSyntaxLanguage("example.ts", " PYTHON ")).toBe("python");
  expect(androidSyntaxLanguage("example.ts", "constructor")).toBeUndefined();
});

test("preserves text and multiline syntax state when a folded region precedes a change", () => {
  const patch = parseWorkspaceDiff("@@ -2,3 +2,3 @@\n-old description\n+new description\n  */\n export const size = 2");
  const source = ["/**", "new description", " */", "export const size = 2"].join("\n");
  const syntax = highlightAndroidDiff(pullRequestDiffRows(patch, source, "all"), "ChatPane.tsx");
  expect(syntax.get("removed:2")).toEqual([{ text: "old description", color: "#59636e" }]);
  expect(syntax.get("added:2")).toEqual([{ text: "new description", color: "#59636e" }]);
  const line = syntax.get("context:4");
  expect(line?.map(({ text }) => text).join("")).toBe("export const size = 2");
  expect(line).toContainEqual({ text: "export", color: "#cf222e" });
});

test("limits highlighting work and leaves unsupported or oversized source available for plain rendering", () => {
  const lines = ["const first = 1", "const later = 2", "'".repeat(70_000)];
  const syntax = highlightAndroidCode(lines, "javascript", 60, 1);
  expect(syntax).toHaveLength(1);
  expect(syntax[0]?.map(({ text }) => text).join("")).toBe(lines[0]);
  expect(highlightAndroidCode(lines, undefined)).toEqual([]);
  expect(highlightAndroidCode([lines[2]], "javascript")).toEqual([]);
});
