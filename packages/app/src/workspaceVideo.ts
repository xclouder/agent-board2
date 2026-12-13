import type { BoardClient } from "@agentboard2/client";

export type VideoRead = { id: string; request: string; offset: number };
export interface VideoBridge {
  open(id: string, size: number, mime: string): Promise<string>;
  close(id: string): void;
  reply(id: string, request: string, data: string): void;
  addListener(event: "read", handle: (event: VideoRead) => void): { remove(): void };
}

// Pin a single revision and keep only the initial probe and a few recent reads for seeks.
export async function openWorkspaceVideo(client: BoardClient, file: { taskId: string; path: string },
  mime: string, bridge: VideoBridge, id: string, signal: AbortSignal, fail: (error: unknown) => void) {
  // Older daemons ignore this hint and still return their default chunk size.
  const request = { ...file, stream: true };
  const first = await client.call("chat.workspace.download", { ...request, offset: 0 });
  if (signal.aborted) return;
  const { size, revision } = first;
  if (!size) throw new Error("视频文件为空");
  const cache = new Map<number, Promise<typeof first>>();
  function read(offset: number) {
    if (!offset) return Promise.resolve(first);
    const existing = cache.get(offset);
    if (existing) return existing;
    const next = client.call("chat.workspace.download", { ...request, offset, revision });
    if (cache.size >= 3) cache.delete(cache.keys().next().value!);
    cache.set(offset, next);
    return next;
  }
  let closed = false;
  const subscription = bridge.addListener("read", async (event) => {
    if (event.id !== id || closed) return;
    const { request, offset } = event;
    try {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= size) throw new Error("视频位置无效");
      const current = read(offset);
      // Overlap one more request with the current read on high-latency relay connections.
      const ahead = offset + first.bytes;
      if (ahead > offset && ahead < size) {
        const next = read(ahead);
        void next.catch(() => { if (cache.get(ahead) === next) cache.delete(ahead); });
      }
      const chunk = await current;
      if (closed) return;
      if (chunk.revision !== revision || chunk.size !== size || chunk.offset !== offset ||
          !Number.isSafeInteger(chunk.bytes) || chunk.bytes <= 0 || offset + chunk.bytes > size ||
          chunk.data.length !== Math.ceil(chunk.bytes / 3) * 4) throw new Error("视频内容已变化或数据不完整");
      bridge.reply(id, request, chunk.data);
    } catch (error) {
      if (!closed) {
        bridge.reply(id, request, "");
        close();
        fail(error);
      }
    }
  });
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    subscription.remove();
    bridge.close(id);
  }
  signal.addEventListener("abort", close, { once: true });
  try {
    const uri = await bridge.open(id, size, mime);
    if (signal.aborted) { bridge.close(id); return; }
    return uri;
  } catch (error) {
    close();
    throw error;
  }
}
