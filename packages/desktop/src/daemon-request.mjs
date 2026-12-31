import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// A saved PID can be reused after a crash. Check the OS lock on probe
// failure before deciding whether the desktop may launch a replacement.
async function hasDaemonOwner(home) {
  const marker = await lstat(join(home, "daemon.lock"));
  if (marker.isDirectory()) return true; // Legacy daemon with a live PID.
  const guard = new DatabaseSync(join(home, "daemon.guard"), { readOnly: true });
  try {
    guard.exec("PRAGMA schema_version");
    return false;
  } catch (error) {
    if (error.errcode === 5) return true; // SQLITE_BUSY
    throw error;
  } finally {
    guard.close();
  }
}

export async function findDaemon(home) {
  try {
    const saved = JSON.parse(await readFile(join(home, "connection.json"), "utf8"));
    if (!Number.isSafeInteger(saved.pid) || saved.pid <= 0 || !saved.direct) return undefined;
    process.kill(saved.pid, 0);
    try {
      const snapshot = await daemonRequest(saved.direct);
      if (!snapshot?.host?.id) throw new Error("本机 daemon 响应无效");
      return { ...saved, snapshot };
    } catch (error) {
      // Let the client's normal reconnect loop retry a busy daemon.
      process.kill(saved.pid, 0);
      if (await hasDaemonOwner(home)) throw error;
    }
  } catch (error) {
    if (!["ENOENT", "ESRCH"].includes(error.code)) throw error;
  }
  return undefined;
}

export function daemonRequest({ url, token }, method, params = {}, expectedHostId) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== "ws:" || endpoint.hostname !== "127.0.0.1" || endpoint.pathname !== "/ws") {
    return Promise.reject(new Error("本机 daemon 地址无效"));
  }
  return new Promise((done, fail) => {
    const socket = new WebSocket(url);
    const timeout = setTimeout(() => finish(undefined, new Error("本机 daemon 无响应")), 15_000);
    function finish(result, error) {
      clearTimeout(timeout);
      if (socket.readyState < 2) socket.close();
      if (error) fail(error);
      else done(result);
    }
    socket.onopen = () => socket.send(JSON.stringify({ id: 0, method: "auth", params: { token, metadataOnly: true, rpc: { min: 1, max: 2 } } }));
    socket.onmessage = ({ data }) => {
      try {
        const reply = JSON.parse(data);
        if (reply.error) finish(undefined, new Error(reply.error));
        else if (reply.id === 0 && expectedHostId && reply.result?.host?.id !== expectedHostId) {
          finish(undefined, new Error("当前个人空间无法访问该文件"));
        } else if (reply.id === 0 && reply.result?.host?.id && method) socket.send(JSON.stringify({ id: 1, method, params }));
        else if (reply.id === (method ? 1 : 0)) finish(reply.result);
      } catch (error) { finish(undefined, error); }
    };
    socket.onerror = socket.onclose = () => finish(undefined, new Error("无法连接本机 daemon"));
  });
}
