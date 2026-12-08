import type { BoardClient } from "@agentboard2/client";
import type { WorkspaceDownload } from "./connectionStorage";

export async function downloadChatWorkspaceFile(client: BoardClient, save: WorkspaceDownload,
  file: { taskId: string; path: string }, openAfter: boolean, current: () => boolean) {
  const first = await client.call("chat.workspace.download", { ...file, offset: 0 });
  const { name, size, revision } = first;
  if (!current()) return;
  const id = await save({ action: "start", name, size, openAfter });
  if (!id) return;
  let completed = false;
  try {
    let offset = 0;
    let chunk = first;
    for (;;) {
      const { bytes, data } = chunk;
      if (chunk.offset !== offset || chunk.revision !== revision || chunk.size !== size ||
          !Number.isSafeInteger(bytes) || bytes < 0 || offset + bytes > size || (!bytes && size !== 0)) {
        throw new Error("下载数据不完整");
      }
      if (bytes) await save({ action: "append", id, offset, data });
      offset += bytes;
      if (offset === size) {
        const savedName = await save({ action: "finish", id });
        completed = true;
        return { id, name: savedName };
      }
      chunk = await client.call("chat.workspace.download", { ...file, offset, revision });
    }
  } finally {
    if (!completed) await save({ action: "cancel", id }).catch(() => {});
  }
}
