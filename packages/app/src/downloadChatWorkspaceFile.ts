import type { BoardClient } from "@agentboard2/client";
import type { Results } from "@agentboard2/protocol";
import type { WorkspaceDownload } from "./connectionStorage";

export async function* workspaceFileChunks(client: BoardClient, file: { taskId: string; path: string },
  first: Results["chat.workspace.download"], current = () => true) {
  const { size, revision } = first;
  let offset = 0;
  let chunk = first;
  while (current()) {
    const { bytes } = chunk;
    if (chunk.offset !== offset || chunk.revision !== revision || chunk.size !== size ||
        !Number.isSafeInteger(bytes) || bytes < 0 || offset + bytes > size || (!bytes && size !== 0)) {
      throw new Error("下载数据不完整");
    }
    if (bytes) yield chunk;
    offset += bytes;
    if (offset === size || !current()) return;
    chunk = await client.call("chat.workspace.download", { ...file, offset, revision });
  }
}

export async function downloadChatWorkspaceFile(client: BoardClient, save: WorkspaceDownload,
  file: { taskId: string; path: string }, openAfter: boolean, current: () => boolean) {
  const first = await client.call("chat.workspace.download", { ...file, offset: 0 });
  const { name, size } = first;
  if (!current()) return;
  const id = await save({ action: "start", name, size, openAfter });
  if (!id) return;
  let completed = false;
  try {
    for await (const { offset, data } of workspaceFileChunks(client, file, first)) {
      await save({ action: "append", id, offset, data });
    }
    const savedName = await save({ action: "finish", id });
    completed = true;
    return { id, name: savedName };
  } finally {
    if (!completed) await save({ action: "cancel", id }).catch(() => {});
  }
}
