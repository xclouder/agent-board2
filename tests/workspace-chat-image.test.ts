import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openWorkspaceImage } from "../packages/daemon/src/workspace-content.js";

it("loads real workspace images without following redirected or out-of-scope paths", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "agentboard2-chat-image-"));
  const workspace = join(scratch, "workspace");
  const outside = join(scratch, "outside");
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7/0AAAAASUVORK5CYII=";
  try {
    await mkdir(workspace);
    await mkdir(outside);
    await writeFile(join(workspace, "preview.png"), Buffer.from(png, "base64"));
    await writeFile(join(workspace, "masquerade.png"), "not an image");
    await writeFile(join(outside, "external.png"), Buffer.from(png, "base64"));
    await symlink(outside, join(workspace, "redirect"), process.platform === "win32" ? "junction" : "dir");
    await expect(openWorkspaceImage(workspace, "preview.png")).resolves.toEqual({
      kind: "image", name: "preview.png", mimeType: "image/png", data: png,
    });
    await expect(openWorkspaceImage(workspace, "masquerade.png")).rejects.toThrow("图片格式与文件名不一致");
    await expect(openWorkspaceImage(workspace, join(outside, "external.png"))).rejects.toThrow("当前工作区");
    await expect(openWorkspaceImage(workspace, "redirect/external.png")).rejects.toThrow("符号链接");
    await expect(openWorkspaceImage(workspace, "\\\\fixture.invalid\\share\\preview.png")).rejects.toThrow("当前工作区");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
