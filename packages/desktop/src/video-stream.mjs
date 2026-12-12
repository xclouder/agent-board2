import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export async function videoServer(size, mime, read) {
  if (!Number.isSafeInteger(size) || size <= 0 || !["video/mp4", "video/quicktime", "video/webm"].includes(mime)) {
    throw new Error("Invalid video");
  }
  const path = "/" + randomUUID();
  const server = createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    if (req.url !== path || !["GET", "HEAD"].includes(req.method)) return res.writeHead(404).end();
    const range = req.headers.range;
    let start = 0, end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
      const invalid = () => res.writeHead(416, { "Content-Range": "bytes */" + size }).end();
      if (!match || (!match[1] && !match[2])) return invalid();
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      if (match[1] && match[2]) end = Math.min(end, Number(match[2]));
      if (start > end) return invalid();
      res.setHeader("Content-Range", 'bytes ' + start + '-' + end + '/' + size);
    }
    res.writeHead(range ? 206 : 200, { "Content-Type": mime, "Accept-Ranges": "bytes", "Cache-Control": "no-store",
      "Content-Length": end - start + 1, "X-Content-Type-Options": "nosniff" });
    if (req.method === "HEAD") return res.end();
    async function* chunks() {
      for (let offset = start; offset <= end && !res.destroyed;) {
        const data = await read(offset);
        if (!data.length || offset + data.length > size) throw new Error("Invalid video data");
        yield data.subarray(0, end - offset + 1);
        offset += data.length;
      }
    }
    try { await pipeline(Readable.from(chunks()), res); }
    catch { res.destroy(); }
  });
  server.maxConnections = 8;
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return { uri: "http://127.0.0.1:" + server.address().port + path,
    close() { server.close(); server.closeAllConnections(); } };
}

export function installVideoStreams(ipc, assertRenderer) {
  const sessions = new Map();
  ipc.handle("agentboard2:video-open", async (event, id, size, mime) => {
    assertRenderer(event);
    const { sender } = event;
    if (sessions.has(id)) throw new Error("Duplicate stream");
    const pending = new Map();
    const stream = await videoServer(size, mime, (offset) => new Promise((resolve) => {
      const request = randomUUID();
      const timer = setTimeout(() => finish(""), 45000);
      function finish(data) {
        clearTimeout(timer);
        pending.delete(request);
        resolve(Buffer.from(data, "base64"));
      }
      pending.set(request, finish);
      sender.send("agentboard2:video-read", { id, request, offset });
    }));
    function close() {
      sessions.delete(id);
      stream.close();
      sender.removeListener("destroyed", close);
      sender.removeListener("render-process-gone", close);
      sender.removeListener("did-start-navigation", navigate);
      for (const finish of pending.values()) finish("");
    }
    function navigate(event) { if (event.isMainFrame && !event.isSameDocument) close(); }
    if (sender.isDestroyed()) { stream.close(); throw new Error("Window closed"); }
    sender.once("destroyed", close);
    sender.once("render-process-gone", close);
    sender.on("did-start-navigation", navigate);
    sessions.set(id, { sender, pending, close });
    return stream.uri;
  });
  ipc.on("agentboard2:video-reply", (event, id, request, data) => {
    const session = sessions.get(id);
    if (session?.sender === event.sender && typeof data === "string") session.pending.get(request)?.(data);
  });
  ipc.on("agentboard2:video-close", (event, id) => {
    const session = sessions.get(id);
    if (session?.sender === event.sender) session.close();
  });
}
