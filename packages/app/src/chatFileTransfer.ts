import type { BoardClient } from "@agentboard2/client";
import { workspaceFileChunks } from "./downloadChatWorkspaceFile";

export type FileBridge = {
  partial(key: string): Promise<{ revision: string; offset: number } | null>;
  reset(key: string): Promise<void>;
  append(key: string, revision: string, offset: number, bytes: number, data: string): Promise<void>;
  save(key: string, revision: string, size: number, name: string): Promise<string>;
  preparePreview(): Promise<void>;
  preview(key: string, revision: string, size: number, name: string): Promise<void>;
};

export async function transferChatFile(client: BoardClient, disk: FileBridge, file: { taskId: string; path: string },
  key: string, current: () => boolean, progress: (offset: number, size: number) => void) {
  const part = await disk.partial(key);
  if (!current()) return;
  const offset = part?.offset ?? 0;
  const first = await client.call("chat.workspace.download", { ...file, offset, revision: part?.revision });
  if (!current()) return;
  const { name, size, revision } = first;
  if (part && revision !== part.revision) throw new Error("远程文件已变化，请重新下载");
  progress(offset, size);
  for await (const chunk of workspaceFileChunks(client, file, first, current, offset)) {
    await disk.append(key, revision, chunk.offset, chunk.bytes, chunk.data);
    if (current()) progress(chunk.offset + chunk.bytes, size);
  }
  if (!current()) return;
  if (!size && !part) await disk.append(key, revision, 0, 0, "");
  return { name, size, revision };
}
