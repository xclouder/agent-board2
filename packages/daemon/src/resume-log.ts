import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { open, realpath, type FileHandle } from "node:fs/promises";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { sameConversationLog, type NativeConversationLog } from "@agentboard2/providers";

export async function openResumeLog(log: NativeConversationLog) {
  if (await realpath(log.path).catch(() => undefined) !== log.path) throw new Error("日志已移动，请刷新会话历史");
  const file = await open(log.path, "r");
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || !sameConversationLog(log, info)) throw new Error("日志已更改，请刷新会话历史");
    return { file, size: Number(info.size), stamp: info.mtimeNs.toString() };
  } catch (error) {
    await file.close();
    throw error;
  }
}

export function resumeLogIdentity(log: NativeConversationLog) {
  return createHash("sha256").update(`${log.dev}:${log.ino}:${log.birthtimeNs}:${log.path}`).digest("hex");
}

export async function resumeLogCheckpoint(file: FileHandle, through: number, size: number, stamp: string) {
  const hash = createHash("sha256");
  const length = Math.min(through, 4096);
  if (length > 0) {
    const buffer = Buffer.alloc(length);
    const first = await file.read(buffer, 0, length, 0);
    hash.update(buffer.subarray(0, first.bytesRead));
    if (length < through) {
      const last = await file.read(buffer, 0, length, through - length);
      hash.update(buffer.subarray(0, last.bytesRead));
    }
  }
  return { hash: hash.update(String(through)).digest("hex"), size, stamp };
}

export async function snapshotResumeLogs(logs: NativeConversationLog[], directory: string, signal: AbortSignal) {
  const paths: string[] = [];
  let remaining = 256 * 1024 * 1024;
  for (const log of logs) {
    signal.throwIfAborted();
    const { file, size } = await openResumeLog(log);
    try {
      remaining -= size;
      if (remaining < 0) throw new Error("完整会话日志超过 256 MB");
      const target = join(directory, `${paths.length + 1}-${basename(log.path)}`);
      if (size > 0) {
        await pipeline(file.createReadStream({ autoClose: false, end: size - 1 }),
          createWriteStream(target, { flags: "wx", mode: 0o600 }), { signal });
      } else {
        const empty = await open(target, "wx", 0o600);
        await empty.close();
      }
      paths.push(target);
    } finally { await file.close(); }
  }
  return paths;
}

export function resumeLogPage(buffer: Buffer, bytesRead: number, offset: number, size: number, follow = false) {
  const end = offset + bytesRead;
  let length = bytesRead;
  if ((follow || end < size) && bytesRead) {
    // Keep a UTF-8 character together when a page ends in the middle of it.
    let lead = bytesRead - 1;
    while (lead > Math.max(0, bytesRead - 4) && (buffer[lead] & 0xc0) === 0x80) lead--;
    const byte = buffer[lead];
    const width = byte >= 0xf0 && byte <= 0xf4 ? 4 : byte >= 0xe0 && byte < 0xf0 ? 3 : byte >= 0xc2 && byte < 0xe0 ? 2 : 1;
    if (lead + width > bytesRead) length = lead;
    if (length === bytesRead && buffer[length - 1] === 13) length--;
  }
  return { offset, through: offset + length, nextOffset: length > 0 && end < size ? offset + length : undefined,
    text: buffer.toString("utf8", 0, length) };
}
