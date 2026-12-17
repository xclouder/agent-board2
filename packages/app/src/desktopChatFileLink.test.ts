import { describe, expect, it } from "vitest";
import { chatFileRequestPath, chatFileTargetHref, chatWorkspaceFilePath, isMarkdownFile, markdownFileTarget, parseChatFileLink, resolveChatFilePath } from "./desktopChatFileLink";

describe("Markdown file preview", () => {
  it("matches document extensions, not containing directories or backups", () => {
    for (const path of ["README.MD", "docs/说明.markdown", "guide.mdown", "sample.mdx"]) expect(isMarkdownFile(path)).toBe(true);
    for (const path of ["README.md.txt", "folder.md/file", "readme", "demo.ts"]) expect(isMarkdownFile(path)).toBe(false);
  });

  it("resolves relative document links inside the workspace and preserves source locations", () => {
    expect(markdownFileTarget("docs/index.md", "../src/a%20b.ts#L12C3")).toEqual({ path: "src/a b.ts", line: 12, column: 3 });
    expect(markdownFileTarget("docs/index.md", "./intro.md#usage")?.path).toBe("docs/intro.md");
    for (const href of ["../../private", "..%2f..%2fprivate", "/etc/passwd", "C:/temp", "file:///a", "https://example.com", "#intro", "../.git/config"]) {
      expect(markdownFileTarget("docs/index.md", href)).toBeUndefined();
    }
  });
});

describe("desktop chat file targets", () => {
  it("keeps the path and the line and column from common transcript links", () => {
    expect(parseChatFileLink("./src/parser.ts#L45C7-L50")).toMatchObject({ path: "./src/parser.ts", line: 45, column: 7 });
    expect(parseChatFileLink("parser.ts:15:2")).toMatchObject({ path: "parser.ts", line: 15, column: 2 });
    expect(chatFileRequestPath(parseChatFileLink("file:///J:/My%20Project/parser.ts?comment=1#L3")!))
      .toBe("J:/My Project/parser.ts:3");
    expect(parseChatFileLink("file://server/share/code.ts#L4")?.path).toBe("//server/share/code.ts");
    expect(parseChatFileLink("./src/literal%23name.ts#L3")?.path).toBe("./src/literal#name.ts");
  });

  it("rejects URI schemes and decoded control characters", () => {
    for (const value of ["https://example.invalid/a", "javascript:alert(1)", "mailto:someone@example.invalid", "%64ata:test", "./bad%00.ts", "#L2"]) {
      expect(parseChatFileLink(value)).toBeUndefined();
    }
    expect(parseChatFileLink("./src/parser.ts#L0C3")?.column).toBeUndefined();
    expect(parseChatFileLink("./src/parser.ts:99999999999999999")?.line).toBeUndefined();
  });

  it("preserves literal file names when adding a location and resolves copy paths according to their workspace", () => {
    const literal = parseChatFileLink("./literal%23#name.ts:12:3", true)!;
    expect(literal).toEqual({ path: "./literal%23#name.ts", line: 12, column: 3 });
    expect(parseChatFileLink(chatFileTargetHref(literal))).toEqual(literal);
    expect(resolveChatFilePath("./src/parser.ts", "J:\\my project")).toBe("J:\\my project\\src\\parser.ts");
    expect(resolveChatFilePath("../src/parser.ts", "/mnt/project/sub")).toBe("/mnt/project/src/parser.ts");
    expect(resolveChatFilePath("../parser.ts", "\\\\server\\share")).toBe("\\\\server\\share\\parser.ts");
  });

  it("uses the same document for workspace-relative and absolute links without accepting sibling or parent paths", () => {
    const cwd = "J:\\Project";
    expect(chatWorkspaceFilePath("j:/Project/src/parser.ts", cwd)).toEqual(chatWorkspaceFilePath("./src/parser.ts", cwd));
    expect(chatWorkspaceFilePath("src/Parser.ts", cwd)?.key).not.toEqual(chatWorkspaceFilePath("src/parser.ts", cwd)?.key);
    expect(chatWorkspaceFilePath("\\src\\parser.ts", "J:/src")).toMatchObject({ path: "parser.ts" });
    expect(chatWorkspaceFilePath("//host/share/project/docs.md", "\\\\host\\share\\project")?.path).toBe("docs.md");
    expect(chatWorkspaceFilePath("/mnt/project/src/../README.md", "/mnt/project")?.path).toBe("README.md");
    for (const path of ["J:/Project2/src/parser.ts", "../other.txt", "//other/share/parser.ts", ".git/config", "j:relative", "./source.txt:stream"]) {
      expect(chatWorkspaceFilePath(path, cwd)).toBeUndefined();
    }
  });
});
