import type { BoardClient } from "@agentboard2/client";
import type { Results } from "@agentboard2/protocol";
import type { WorkspaceDownload } from "./connectionStorage";

export async function* workspaceFileChunks(client: BoardClient, file: { taskId: string; path: string },
  first: Results["chat.workspace.download"], current = () => true, start = 0) {
  const { size, revision } = first;
  let offset = start;
  if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(start) || start < 0 || start > size) {
    throw new Error("无效的文件长度或下载位置");
  }
  let chunk = first;
  while (current()) {
    const { bytes } = chunk;
    if (chunk.offset !== offset || chunk.revision !== revision || chunk.size !== size ||
        !Number.isSafeInteger(bytes) || bytes < 0 || offset + bytes > size || (!bytes && offset !== size) ||
        chunk.data.length !== Math.ceil(bytes / 3) * 4) {
      throw new Error("下载数据不完整");
    }
    if (bytes) yield chunk;
    offset += bytes;
    if (offset === size || !current()) return;
    chunk = await client.call("chat.workspace.download", { ...file, offset, revision });
  }
}

export async function loadLocalImageBlob(client: BoardClient, file: { taskId: string; path: string }, current: () => boolean) {
  const first = await client.call("chat.workspace.download", { ...file, offset: 0 });
  const header = atob(first.data.slice(0, 16));
  const type = /\.png$/iu.test(first.name) && header.startsWith("\x89PNG\r\n\x1a\n") ? "image/png"
    : /\.jpe?g$/iu.test(first.name) && header.startsWith("\xff\xd8\xff") ? "image/jpeg"
    : /\.gif$/iu.test(first.name) && /^GIF8[79]a/u.test(header) ? "image/gif"
    : /\.webp$/iu.test(first.name) && header.startsWith("RIFF") && header.slice(8) === "WEBP" ? "image/webp" : undefined;
  if (!type) throw new Error("图片格式与文件名不一致");
  const parts: BlobPart[] = [];
  for await (const chunk of workspaceFileChunks(client, file, first, current)) {
    const binary = atob(chunk.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
    parts.push(bytes);
  }
  if (current()) return new Blob(parts, { type });
}

export async function downloadChatWorkspaceFile(client: BoardClient, save: WorkspaceDownload,
  file: { taskId: string; path: string }, openAfter: boolean, current: () => boolean, report = false) {
  const first = await client.call("chat.workspace.download", { ...file, offset: 0 });
  const { name, size } = first;
  if (!current()) return;
  const id = await save({ action: "start", name, size, openAfter, ...(report && { report }) });
  if (!id) return;
  let completed = false;
  try {
    for await (const { offset, data } of workspaceFileChunks(client, file, first, report ? current : undefined)) {
      await save({ action: "append", id, offset, data });
    }
    if (report && !current()) return;
    const savedName = await save({ action: "finish", id });
    completed = true;
    return { id, name: savedName };
  } finally {
    if (!completed) await save({ action: "cancel", id }).catch(() => {});
  }
}
