import { appendFile, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { downloadWorkspaceFile, workspaceNativePath } from "../packages/daemon/src/workspace-content.js";
import { linkedFileAction, withWorkspaceShellTarget } from "../packages/desktop/src/workspace-shell.mjs";

it("confines OS actions to the session workspace and opens only non-launchable targets", async () => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), "agentboard2-native-file-")));
  const cwd = join(scratch, "workspace");
  const outside = join(scratch, "outside");
  try {
    await mkdir(cwd);
    await mkdir(outside);
    await mkdir(join(cwd, "docs"));
    await writeFile(join(cwd, "docs", "Guide File.txt"), "Synthetic document");
    await writeFile(join(cwd, "docs", "preview.cmd"), "@echo off");
    await writeFile(join(cwd, "docs", "unknown.custom"), "unregistered type");
    await writeFile(join(cwd, "docs", "renamed.txt"), Buffer.from([0x4d, 0x5a, 0x00, 0x00]));
    await writeFile(join(cwd, "docs", "document.docx"), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]));
    await writeFile(join(outside, "outside.txt"), "outside");
    await symlink(outside, join(cwd, "outside-link"), process.platform === "win32" ? "junction" : "dir");
    await symlink(join(cwd, "docs"), join(cwd, "docs-link"), process.platform === "win32" ? "junction" : "dir");
    const inspect = async (path: string, action = "open") => withWorkspaceShellTarget(await workspaceNativePath(cwd, path), path, action,
      (target: { path: string; action: string }) => target);
    await expect(inspect("docs/Guide File.txt")).resolves.toMatchObject({ action: "open" });
    await expect(inspect("docs-link/Guide File.txt")).resolves.toMatchObject({ action: "open", path: join(cwd, "docs", "Guide File.txt") });
    await expect(inspect("docs/preview.cmd")).resolves.toMatchObject({ action: "reveal" });
    await expect(inspect("docs/renamed.txt")).resolves.toMatchObject({ action: "reveal" });
    await expect(inspect("docs/unknown.custom")).resolves.toMatchObject({ action: "reveal" });
    await expect(inspect("docs/document.docx")).resolves.toMatchObject({ action: "open" });
    await expect(inspect("docs/Guide File.txt", "copy")).resolves.toEqual({ action: "copy", path: join(cwd, "docs", "Guide File.txt") });
    await expect(inspect("docs", "copy")).rejects.toThrow("无法复制文件夹");
    await expect(inspect("docs/Guide File.txt", "reveal")).resolves.toMatchObject({ action: "reveal" });
    await expect(inspect("docs/Guide File.txt", "prefer-editor")).resolves.toMatchObject({ action: "editor" });
    await expect(inspect("docs", "prefer-editor")).resolves.toMatchObject({ action: "open" });
    await expect(inspect("")).resolves.toEqual({ path: cwd, action: "open" });
    for (const path of ["../outside/outside.txt", "outside-link/outside.txt", ".git/config",
      "docs/Guide File.txt:payload", join(outside, "outside.txt"), "//fixture.invalid/share/file.txt"]) {
      await expect(inspect(path)).rejects.toThrow("当前工作区");
    }
    await expect(withWorkspaceShellTarget({ cwd, path: join(outside, "outside.txt") }, "outside.txt", "open", () => {}))
      .rejects.toThrow("当前工作区");
    if (process.platform === "win32") {
      const requested = "docs/Guide File.txt";
      const selected = await workspaceNativePath(cwd, requested);
      await withWorkspaceShellTarget(selected, requested, "open", async ({ action, path }) => {
        expect(action).toBe("open");
        await expect(writeFile(path, "replacement content")).rejects.toThrow();
        await expect(rename(join(cwd, "docs"), join(cwd, "renamed docs"))).rejects.toThrow();
      });
      await expect(writeFile(selected.path, "approved edit after dispatch")).resolves.toBeUndefined();
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

it("recognizes Windows launchable associations and executable macOS bundles", () => {
  const file = { isDirectory: () => false, isFile: () => true, mode: 0o600 };
  const directory = { isDirectory: () => true, isFile: () => false, mode: 0o755 };
  const text = Buffer.from("display only");
  expect(linkedFileAction({ names: ["J:\\workspace\\open.custom. "], info: file, head: text }, "win32", ".EXE;.CUSTOM")).toBe("reveal");
  expect(linkedFileAction({ names: ["/workspace/Installer.app"], info: directory, head: Buffer.alloc(0) }, "darwin")).toBe("reveal");
});

it("downloads stable binary ranges from the workspace and rejects reparse escapes", async () => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), "agentboard2-download-")));
  const cwd = join(scratch, "checkout");
  const outside = join(scratch, "outside");
  try {
    await mkdir(cwd);
    await mkdir(outside);
    await writeFile(join(outside, "outside.bin"), "outside");
    await symlink(outside, join(cwd, "redirect"), process.platform === "win32" ? "junction" : "dir");
    await expect(downloadWorkspaceFile(cwd, "redirect/outside.bin", 0)).rejects.toThrow();
    await expect(downloadWorkspaceFile(cwd, "../outside/outside.bin", 0)).rejects.toThrow("当前工作区");

    const path = join(cwd, "notes.bin");
    const source = Buffer.alloc(410_000, 0xff);
    source[0] = 0;
    await writeFile(path, source);
    const first = await downloadWorkspaceFile(cwd, "notes.bin", 0);
    expect(first.bytes).toBe(393_216);
    const video = await downloadWorkspaceFile(cwd, "notes.bin", 10, first.revision, true);
    expect(video.bytes).toBe(96 * 1024);
    expect(Buffer.from(video.data, "base64").equals(source.subarray(10, 10 + video.bytes))).toBe(true);
    const rest = await downloadWorkspaceFile(cwd, "notes.bin", first.bytes, first.revision);
    expect(Buffer.concat([Buffer.from(first.data, "base64"), Buffer.from(rest.data, "base64")])).toEqual(source);
    await appendFile(path, "changed");
    await expect(downloadWorkspaceFile(cwd, "notes.bin", first.bytes, first.revision)).rejects.toThrow("远程文件已变化");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
