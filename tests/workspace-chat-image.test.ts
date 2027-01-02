import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { BoardClient } from "@agentboard2/client";
import { workspaceDownloadHandler } from "../packages/desktop/src/workspace-download.mjs";
import { downloadChatWorkspaceFile, loadLocalImageBlob } from "../packages/app/src/downloadChatWorkspaceFile.js";
import { downloadWorkspaceFile, openWorkspaceFile, openWorkspaceImage } from "../packages/daemon/src/workspace-content.js";

it("previews 20 MB images and reads larger local originals in verified chunks", async () => {
  const root = await mkdtemp(join(tmpdir(), "agentboard2-large-image-"));
  const file = { taskId: "task", path: "large.png" };
  const path = join(root, file.path);
  const data = Buffer.alloc(20_000_001);
  data.write("89504e470d0a1a0a", "hex");
  data[data.length - 1] = 42;
  try {
    await writeFile(path, data.subarray(0, 4_640_283));
    expect((await openWorkspaceImage(root, file.path)).data.length).toBe(6_187_044);
    await writeFile(path, data.subarray(0, -1));
    expect((await openWorkspaceImage(root, file.path)).data.length).toBe(26_666_668);
    expect((await openWorkspaceFile(root, file.path)).kind).toBe("image");
    await writeFile(path, data);
    for (const read of [openWorkspaceImage, openWorkspaceFile]) {
      await expect(read(root, file.path)).rejects.toThrow("超过预览上限 20 MB");
    }
    const client = {
      call: async (method: string, input: { path: string; offset: number; revision?: string }) => {
        expect(method).toBe("chat.workspace.download");
        return downloadWorkspaceFile(root, input.path, input.offset, input.revision);
      },
    } as unknown as BoardClient;
    const blob = await loadLocalImageBlob(client, file, () => true);
    expect(blob?.type).toBe("image/png");
    expect(Buffer.from(await blob!.arrayBuffer()).equals(data)).toBe(true);
    const destination = join(root, "saved.png");
    const event = { sender: new EventEmitter() };
    const save = workspaceDownloadHandler({
      assertRenderer() {},
      saveDialog: async () => ({ filePath: destination }),
    });
    await downloadChatWorkspaceFile(client, request => save(event, request), file, false, () => true);
    expect((await readFile(destination)).equals(data)).toBe(true);
    const { revision } = await downloadWorkspaceFile(root, file.path, 0);
    await writeFile(path, "invalid");
    await expect(downloadWorkspaceFile(root, file.path, 0, revision)).rejects.toThrow("文件已变化");
    await expect(loadLocalImageBlob(client, file, () => true)).rejects.toThrow("图片格式");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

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
