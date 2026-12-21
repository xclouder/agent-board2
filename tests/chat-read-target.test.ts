import { appendFile, link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { Message } from "@agentboard2/protocol";
import type { BoardClient } from "@agentboard2/client";
import { chatReadTarget } from "../packages/daemon/src/chat-read-target.js";
import { downloadWorkspaceFile, workspaceNativePath } from "../packages/daemon/src/workspace-content.js";
import { withWorkspaceShellTarget } from "../packages/desktop/src/workspace-shell.mjs";
import { transferChatFile, type FileBridge } from "../packages/app/src/chatFileTransfer.js";
import { chatReadPath } from "../packages/app/src/desktopChatFileLink.js";

const createdAt = new Date().toISOString();
const message = (text: string) => ({ id: "test", role: "assistant", text, at: createdAt } as Message);
const href = (file: string) => "[报告](<" + file.replaceAll("\\", "/") + ">)";

it("grants only a conversation's published files and passes the selected report to the desktop shell", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ab2-links-")));
  try {
    const cwd = join(dir, "project");
    await mkdir(cwd);
    const path = join(dir, "报告 1.html");
    await writeFile(path, "hello");
    const row = message(href(path));
    const target = await chatReadTarget(cwd, chatReadPath(path, cwd), createdAt, [row], true);
    expect(target).toEqual({ cwd: dir, path: "报告 1.html" });
    const native = await workspaceNativePath(target.cwd, target.path);
    await expect(withWorkspaceShellTarget(native, path, "open", (item: unknown) => item))
      .resolves.toMatchObject({ action: "open", path });
    await expect(chatReadTarget(cwd, path, createdAt, [message("!" + href(path))], true)).resolves.toEqual(target);
    for (const messages of [[], [{ ...row, role: "user" as const }], [{ ...row, pending: true }],
      [message("`" + row.text + "`")], [message("~~~\n" + row.text + "\n~~~")]]) {
      await expect(chatReadTarget(cwd, path, createdAt, messages, true)).rejects.toThrow();
    }
    await expect(chatReadTarget(cwd, path, new Date(Date.now() + 60000).toISOString(), [row], true)).rejects.toThrow();
    await expect(chatReadTarget(cwd, join(dir, "other.txt"), createdAt, [row], true)).rejects.toThrow("Agent");
    await expect(chatReadTarget(cwd, dir, createdAt, [message(href(dir))], true)).rejects.toThrow();
    const alias = join(cwd, "alias");
    await symlink(dir, alias, process.platform === "win32" ? "junction" : "dir");
    const hidden = join(dir, ".env");
    await writeFile(hidden, "key");
    await expect(chatReadTarget(cwd, hidden, createdAt, [message(href(hidden))], true)).rejects.toThrow();
    await expect(downloadWorkspaceFile(cwd, "alias/" + target.path, 0)).rejects.toThrow();
    await link(path, join(dir, "copy.html"));
    await expect(chatReadTarget(cwd, path, createdAt, [row], true)).rejects.toThrow();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it("pauses between bounded blocks, resumes from disk and rejects changed remote data", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ab2-resume-")));
  try {
    const cwd = join(dir, "project");
    await mkdir(cwd);
    const path = join(dir, "report.bin");
    const data = Buffer.alloc(1000001, "test!");
    await writeFile(path, data);
    const row = message(href(path));
    const requests: number[] = [];
    const client = { async call(method: string, args: { offset: number; revision?: string }) {
      expect(method).toBe("chat.workspace.download");
      requests.push(args.offset);
      const target = await chatReadTarget(cwd, path, createdAt, [row], true);
      return downloadWorkspaceFile(target.cwd, target.path, args.offset, args.revision);
    } } as BoardClient;
    let written = Buffer.alloc(0);
    let revision = "";
    const disk = {
      async partial() { return revision ? { offset: written.length, revision } : null; },
      async append(_key: string, version: string, offset: number, bytes: number, base64: string) {
        expect(offset).toBe(written.length);
        expect(bytes).toBeLessThanOrEqual(384 * 1024);
        written = Buffer.concat([written, Buffer.from(base64, "base64")]);
        revision = version;
      },
    } as FileBridge;
    const resume = (current = () => true) => transferChatFile(client, disk, { taskId: "1", path }, "id", current, () => {});
    expect(await resume(() => !written.length)).toBeUndefined();
    expect(requests).toEqual([0]);
    const start = written.length;
    expect((await resume())?.size).toBe(data.length);
    expect(requests[1]).toBe(start);
    expect(data.equals(written)).toBe(true);
    written = written.subarray(0, start);
    await appendFile(path, "changed");
    await expect(resume()).rejects.toThrow("变化");
    expect(written.length).toBe(start);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
