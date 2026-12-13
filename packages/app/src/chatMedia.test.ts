import { expect, test } from "vitest";
import { chatWorkspaceFilePath } from "./desktopChatFileLink";
import { chatMedia } from "./chatMedia";
import { chatMarkdown, chatMessageImages, paragraphImages } from "./chatImageEntries";

test("previews media links without discarding signed URL parameters or workspace file names", () => {
  const url = "https://example.com/demo%20clip.MP4?token=abc#t=2";
  expect(chatMedia(url, "演示")).toEqual({
    kind: "video", name: "演示", extension: "mp4", mimeType: "video/mp4", source: { uri: url },
  });
  expect(chatMedia("file:///C:/work/output/demo%20clip.webm")).toMatchObject({
    kind: "video", source: { path: "C:/work/output/demo clip.webm" },
  });
  expect(chatMedia("screenshots/构建%20结果.png")).toMatchObject({
    kind: "image", name: "构建 结果.png", source: { path: "screenshots/构建 结果.png" },
  });
  expect(chatMedia("media/task#1.mov", undefined, false, true)?.source).toEqual({ path: "media/task#1.mov" });
});

test("keeps Markdown images in the image gallery and recognizes video separately", () => {
  expect(chatMessageImages({
    id: "reply", text: "![图片](https://example.com/image?id=1)\n\n![演示](https://example.com/demo.mp4)",
  })).toEqual([{ id: expect.any(String), name: "图片", source: { uri: "https://example.com/image?id=1" } }]);
  expect(chatMedia("javascript:clip.mp4")).toBeUndefined();
  expect(chatMedia("https://user:pass@example.com/clip.mp4")).toBeUndefined();
  expect(chatMedia("//other-machine/share/clip.mp4")).toBeUndefined();
  expect(chatMedia("https://example.com/article?file=clip.mp4")).toBeUndefined();
});

test("resolves drive-prefixed Markdown media against the host workspace without escaping it", () => {
  const resolve = (href: string) => {
    const media = chatMedia(href);
    return media && "path" in media.source && chatWorkspaceFilePath(media.source.path, "J:\\ai-ideas\\game")?.path;
  };
  expect(resolve("/J:/ai-ideas/game/final.jpg")).toBe("final.jpg");
  expect(resolve("/j%3A/ai-ideas/game/demo%20clip.mp4")).toBe("demo clip.mp4");
  expect(resolve("/J:/ai-ideas/game/../private.png")).toBeUndefined();
  expect(resolve("/C:/ai-ideas/game/out.mov")).toBeUndefined();
  expect(resolve("/J:/ai-ideas/game2/final.jpg")).toBeUndefined();
  expect(chatMessageImages({ id: "m", text: "![shot](/J:/ai-ideas/game/final.jpg)" })[0].source)
    .toEqual({ path: "J:/ai-ideas/game/final.jpg" });
});

test("shows inline workspace image links once and avoids duplicate gallery or external previews", () => {
  const tokens = chatMarkdown.parseInline("截图 [实战](/J:/game/shot.jpg) [原图](/J:/game/shot.jpg) ![图](b.png) [网页](https://example.org/x.png) [视频](a.mp4)", {})[0].children!;
  expect([...paragraphImages(tokens, false).keys()]).toEqual(["J:/game/shot.jpg", "b.png"]);
  expect([...paragraphImages(tokens, true).keys()]).toEqual(["J:/game/shot.jpg"]);
});
