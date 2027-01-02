import { createHash, randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, readlink, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { workspaceFileLimit, workspaceImageLimit, workspaceSizeError, type Results, type WorkspaceText } from "@agentboard2/protocol";
import { withWindowsWorkspaceHandles } from "../windows-workspace-handles.cjs";
import { inspectionPath } from "./workspace-inspection.js";

const images = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" } as const;
const decoder = new TextDecoder("utf-8", { fatal: true });
const writes = new Map<string, Promise<unknown>>();

function nativeRelativePath(cwd: string, value: string) {
  const parts = value === "" ? [] : value.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || /[\\:\x00-\x1f\x7f]/u.test(part) ||
    (process.platform === "win32" && (/[<>|?*"]|[. ]$/u.test(part) || /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu.test(part))))) {
    throw new Error("请选择当前工作区内的路径");
  }
  inspectionPath(cwd, value);
  return parts;
}

/** Follow a workspace link only after its destination has been checked. */
export async function workspaceNativePath(cwd: string, input: string): Promise<Results["chat.workspace.nativePath"]> {
  let parts = nativeRelativePath(cwd, input);
  // Electron resolves the Windows path while holding its ancestors open.
  if (process.platform === "win32") return { cwd, path: join(cwd, ...parts) };
  let location = cwd;
  let hops = 0;
  for (let index = 0; index < parts.length; index++) {
    const part = join(location, parts[index]);
    const entry = await lstat(part);
    if (entry.isSymbolicLink()) {
      if (++hops > 32) throw new Error("文件链接包含循环");
      const target = resolve(location, await readlink(part));
      const next = relative(cwd, target).split(sep).join("/");
      parts = [...nativeRelativePath(cwd, next), ...parts.slice(index + 1)];
      location = cwd;
      index = -1;
    } else {
      if (!entry.isDirectory() && (index !== parts.length - 1 || !entry.isFile())) {
        throw new Error("此路径不是文件或文件夹");
      }
      location = part;
    }
  }
  const canonical = await realpath(location);
  inspectionPath(cwd, relative(cwd, canonical));
  const info = await lstat(canonical);
  if (!info.isFile() && !info.isDirectory()) throw new Error("此路径不是文件或文件夹");
  return { cwd, path: canonical };
}

async function canonicalFile(cwd: string, path: string) {
  const selected = inspectionPath(cwd, path);
  const parent = await realpath(dirname(selected));
  const target = join(parent, basename(selected));
  inspectionPath(cwd, relative(cwd, target));
  if (!(await lstat(target)).isFile()) throw new Error("此路径不是普通文件");
  const canonical = await realpath(target);
  inspectionPath(cwd, relative(cwd, canonical));
  if (!(await lstat(canonical)).isFile()) throw new Error("此路径不是普通文件");
  return canonical;
}

async function read(path: string, action: "预览" | "编辑" = "预览", limit = workspaceFileLimit) {
  const fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await fd.stat();
    if (!info.isFile()) throw new Error("此路径不是普通文件");
    if (info.size > limit) throw new Error(workspaceSizeError(info.size, action, limit));
    const buffer = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await fd.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    const after = await fd.stat();
    if (length !== info.size || after.size !== info.size || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs) {
      throw new Error("文件正在变化，请重新打开");
    }
    return { data: buffer.subarray(0, length), mode: info.mode };
  } finally { await fd.close(); }
}

function textFile(path: string, data: Buffer): WorkspaceText {
  if (data.includes(0)) throw new Error("此文件无法按文本预览");
  let text: string;
  try { text = decoder.decode(data); }
  catch { throw new Error("此文件不是 UTF-8 文本"); }
  return { kind: "text", name: basename(path), text, revision: createHash("sha256").update(data).digest("hex") };
}

export async function openWorkspaceFile(cwd: string, path: string): Promise<Results["chat.workspace.open"]> {
  const selected = await canonicalFile(cwd, path);
  const mimeType = images[extname(selected).toLowerCase() as keyof typeof images];
  const { data } = await read(selected, "预览", mimeType ? workspaceImageLimit : workspaceFileLimit);
  return mimeType ? { kind: "image", name: basename(path), mimeType, data: data.toString("base64") }
    : textFile(selected, data);
}

export async function downloadWorkspaceFile(cwd: string, path: string, offset: number, expected?: string, stream = false):
Promise<Results["chat.workspace.download"]> {
  const parts = nativeRelativePath(cwd, path);
  const selected = join(cwd, ...parts);
  const checkLink = (address: string) => inspectionPath(cwd, relative(cwd, address));
  if (process.platform === "win32") {
    return withWindowsWorkspaceHandles(selected, (resolved) => readDownloadChunk(cwd, path, resolved, offset, expected, stream), true, checkLink);
  }
  let checked = cwd;
  for (const part of parts) {
    checked = join(checked, part);
    const info = await lstat(checked);
    if (info.isSymbolicLink()) throw new Error("下载路径不能经过符号链接");
  }
  return readDownloadChunk(cwd, path, selected, offset, expected, stream);
}

async function readDownloadChunk(cwd: string, path: string, selected: string, offset: number, expected?: string, stream = false):
Promise<Results["chat.workspace.download"]> {
  const version = (info: BigIntStats) => createHash("sha256")
    .update([selected, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join("\0")).digest("hex");
  const changed = () => new Error("远程文件已变化，请重新下载");
  const fd = await open(selected, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (process.platform === "linux") {
      inspectionPath(cwd, relative(cwd, await realpath(`/proc/self/fd/${fd.fd}`)));
    }
    const info = await fd.stat({ bigint: true });
    const revision = version(info);
    const size = Number(info.size);
    if (!info.isFile() || !Number.isSafeInteger(size)) throw new Error("此文件无法下载");
    if ((expected && expected !== revision) || offset > size) throw changed();
    const buffer = Buffer.alloc(Math.min(size - offset, (stream ? 96 : 384) * 1024));
    for (let read = 0; read < buffer.length;) {
      const { bytesRead } = await fd.read(buffer, read, buffer.length - read, offset + read);
      if (!bytesRead) throw changed();
      read += bytesRead;
    }
    // Verify the open file and the workspace entry before releasing any bytes.
    if (version(await fd.stat({ bigint: true })) !== revision ||
        (process.platform !== "win32" && (await canonicalFile(cwd, path) !== selected ||
          version(await lstat(selected, { bigint: true })) !== revision))) throw changed();
    return { name: basename(path), size, offset, bytes: buffer.length, data: buffer.toString("base64"), revision };
  } finally { await fd.close(); }
}

/** Inline content can request only ordinary raster files under the active workspace. */
export async function openWorkspaceImage(cwd: string, path: string): Promise<Results["chat.image"]> {
  if (/^[/\\]{2}/u.test(path) || path.includes("\0")) throw new Error("请选择当前工作区内的图片");
  const within = isAbsolute(path) ? relative(cwd, path) : path;
  const selected = inspectionPath(cwd, within);
  const mimeType = images[extname(selected).toLowerCase() as keyof typeof images];
  if (!mimeType) throw new Error("此文件不是可预览的图片");
  let component = cwd;
  for (const part of relative(cwd, selected).split(sep)) {
    component = join(component, part);
    if ((await lstat(component)).isSymbolicLink()) throw new Error("图片路径不能经过符号链接");
  }
  const canonical = await canonicalFile(cwd, relative(cwd, selected));
  const { data } = await read(canonical, "预览", workspaceImageLimit);
  const valid = mimeType === "image/png" ? data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
    : mimeType === "image/jpeg" ? data.subarray(0, 3).toString("hex") === "ffd8ff"
      : mimeType === "image/gif" ? /^GIF8[79]a$/u.test(data.subarray(0, 6).toString("latin1"))
        : data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP";
  if (!valid) throw new Error("图片格式与文件名不一致");
  return { kind: "image", name: basename(selected), mimeType, data: data.toString("base64") };
}

function encodeDraft(draft: string, original: WorkspaceText, bytes: Buffer): Buffer {
  const endings = original.text.match(/\r\n|\r|\n/gu) ?? [];
  const crlf = endings.filter((end) => end === "\r\n").length;
  const cr = endings.filter((end) => end === "\r").length;
  const lf = endings.length - crlf - cr;
  const ending = crlf > lf && crlf >= cr ? "\r\n" : cr > lf && cr > crlf ? "\r" : "\n";
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? "\uFEFF" : "";
  const result = Buffer.from(bom + draft.replace(/\r\n?|\n/gu, ending), "utf8");
  if (result.includes(0)) throw new Error("文本不能包含空字符");
  if (result.length > workspaceFileLimit) throw new Error(workspaceSizeError(result.length, "编辑"));
  return result;
}

export async function saveWorkspaceFile(cwd: string, path: string, revision: string, draft: string): Promise<Results["chat.workspace.save"]> {
  const selected = await canonicalFile(cwd, path);
  const job = (writes.get(selected) ?? Promise.resolve()).catch(() => {}).then(async (): Promise<Results["chat.workspace.save"]> => {
    if (await canonicalFile(cwd, path) !== selected) throw new Error("文件位置已变化，请重新打开");
    const { data, mode } = await read(selected, "编辑");
    const original = textFile(selected, data);
    if (original.revision !== revision) return { outcome: "conflict", file: original };
    const next = encodeDraft(draft, original, data);
    if (data.equals(next)) return { outcome: "saved", file: original };

    const temp = join(dirname(selected), ".agentboard2-" + randomUUID() + ".tmp");
    const fd = await open(temp, "wx", mode & 0o777);
    try {
      try {
        await fd.writeFile(next);
        await fd.chmod(mode & 0o777);
        await fd.sync();
      } finally { await fd.close(); }
      if (await canonicalFile(cwd, path) !== selected) throw new Error("文件位置已变化，请重新打开");
      const current = textFile(selected, (await read(selected, "编辑")).data);
      if (current.revision !== revision) return { outcome: "conflict", file: current };
      await rename(temp, selected);
      return { outcome: "saved", file: textFile(selected, next) };
    } finally { await rm(temp, { force: true }); }
  });
  writes.set(selected, job);
  try { return await job; }
  finally { if (writes.get(selected) === job) writes.delete(selected); }
}
