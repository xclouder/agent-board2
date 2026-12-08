import { describe, expect, it } from "vitest";
import { desktopChatMarkdown } from "./chatImageEntries";
import { parseChatFileLink } from "./desktopChatFileLink";
import { chatPathReferences, confirmedChatPathReferences } from "./desktopChatPathReferences";

function recognized(text: string, paths: string[], streaming = false) {
  const { byToken } = chatPathReferences(desktopChatMarkdown.parse(text, {}), "J:/Test Workspace", streaming);
  return [...byToken].flatMap(([token, candidates]) =>
    confirmedChatPathReferences(candidates, new Set(paths)).map(({ start, end, href }) => ({
      text: token.content.slice(start, end), target: parseChatFileLink(href),
    })));
}

describe("confirmed file references in desktop chat", () => {
  it("links paths in prose and inline code while keeping punctuation and the authored link intact", () => {
    const markdown = "See (src/parser.ts:45:7), “docs/部署 笔记.md#L3”，and `README.md`. " +
      "Keep [src/parser.ts](https://example.invalid) and `src/missing.ts` plain where appropriate.";
    expect(recognized(markdown, ["src/parser.ts", "docs/部署 笔记.md", "README.md"])).toEqual([
      { text: "src/parser.ts:45:7", target: { path: "src/parser.ts", line: 45, column: 7 } },
      { text: "docs/部署 笔记.md#L3", target: { path: "docs/部署 笔记.md", line: 3 } },
      { text: "README.md", target: { path: "README.md" } },
    ]);
  });

  it("picks the longest existing spaced path and preserves literal punctuation in code spans", () => {
    const markdown = "Open src/folder with spaces/parser.ts:3. Then inspect `src/foo)bar%23.ts`.";
    expect(recognized(markdown, ["src/folder with spaces/parser.ts", "spaces/parser.ts", "src/foo)bar%23.ts"]))
      .toMatchObject([{ text: "src/folder with spaces/parser.ts:3" }, { text: "src/foo)bar%23.ts" }]);
  });

  it("skips versions, fenced commands, outside paths and a path still being streamed", () => {
    const markdown = "`v1.2.0` ../outside.md J:/Other/example.ts\n\n```\nsrc/in-fence.ts\n```\n\nSee src/parser.ts";
    const paths = ["v1.2.0", "outside.md", "example.ts", "src/in-fence.ts", "src/parser.ts"];
    expect(recognized(markdown, paths, true)).toEqual([]);
    expect(recognized(markdown, paths)).toMatchObject([{ text: "src/parser.ts" }]);
  });
});
