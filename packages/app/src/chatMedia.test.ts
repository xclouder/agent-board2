import { expect, test } from "vitest";
import { chatMedia } from "./chatMedia";
import { chatMessageImages } from "./chatImageEntries";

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
