import { once } from "node:events";
import { createServer } from "node:net";
import { expect, it } from "vitest";
import { parsePreviewUrl, previewChunkBytes, previewRequest } from "@agentboard2/protocol";
import { PortPreviewHost } from "../packages/daemon/src/port-preview.js";

it("recognizes browser loopback names without looking up arbitrary destinations", () => {
  expect(parsePreviewUrl("http://[::ffff:127.0.0.3]:8080/root#file")).toMatchObject({ host: "127.0.0.3", port: 8080 });
  expect(parsePreviewUrl("http://0.0.0.0:5173")).toMatchObject({ host: "127.0.0.1", port: 5173 });
  expect(parsePreviewUrl("https://workspace.localhost./path")).toMatchObject({ host: "localhost", port: 443 });
  for (const address of ["http://localhost.example", "http://user@localhost", "file:///tmp/x", "http://10.0.0.1"]) {
    expect(parsePreviewUrl(address)).toBeUndefined();
  }
  expect(previewRequest.safeParse({ action: "open", taskId: "chat", host: "127.0.0.1", port: 65_536 }).success).toBe(false);
});

it("isolates simultaneous peers and preserves the bytes of a half-closed TCP stream", async () => {
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const data: Buffer[] = [];
    socket.on("data", (bytes: Buffer) => data.push(bytes));
    socket.on("end", () => socket.end(Buffer.concat(data)));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  const preview = new PortPreviewHost((id) => { if (id !== "chat") throw new Error("workspace unavailable"); }, () => new Set([8765]));
  try {
    await expect(preview.request("owner", { action: "open", taskId: "unknown", host: "127.0.0.1", port })).rejects.toThrow("workspace");
    await expect(preview.request("owner", { action: "open", taskId: "chat", host: "127.0.0.1", port: 8765 })).rejects.toThrow("无法转发");
    const { socketId } = await preview.request("owner", { action: "open", taskId: "chat", host: "localhost", port });
    expect(socketId).toBeTruthy();
    if (!socketId) throw new Error("missing preview socket");
    await expect(preview.request("other", { action: "read", socketId })).rejects.toThrow("连接已关闭");
    await preview.request("other", { action: "close", socketId });
    const first = Buffer.alloc(previewChunkBytes, 0xa5);
    const last = Buffer.from([0, 12, 34, 0xff]);
    await preview.request("owner", { action: "write", socketId, data: first.toString("base64") });
    await preview.request("owner", { action: "write", socketId, data: last.toString("base64"), end: true });
    const reply: Buffer[] = [];
    for (let count = 0; count < 6; count++) {
      const frame = await preview.request("owner", { action: "read", socketId });
      if (frame.data) reply.push(Buffer.from(frame.data, "base64"));
      if (frame.end) break;
    }
    expect(Buffer.concat(reply)).toEqual(Buffer.concat([first, last]));
    preview.disconnect("owner");
    await expect(preview.request("owner", { action: "read", socketId })).rejects.toThrow("连接已关闭");
  } finally {
    preview.close();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
