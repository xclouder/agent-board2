import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { startDaemon } from "@agentboard2/daemon";
import { findDaemon } from "../packages/desktop/src/daemon-request.mjs";

test("a stalled daemon keeps its lock until process exit, even with an old timestamp", async () => {
  const home = mkdtempSync(join(tmpdir(), "ab2-stall-"));
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { startDaemon } from "@agentboard2/daemon";
    const daemon = await startDaemon({ home: process.argv[1], port: 0 });
    process.send(daemon.connection);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
  `, home], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  const exited = once(child, "exit");
  try {
    const [saved] = await once(child, "message", { signal: AbortSignal.timeout(15_000) });
    const past = new Date(Date.now() - 600_000);
    utimesSync(join(home, "daemon.lock"), past, past);
    await expect(startDaemon({ home, port: 0 })).rejects.toThrow("already using");

    // Isolate the desktop probe deadline from the WebSocket handshake timer.
    vi.stubGlobal("WebSocket", class { readyState = 0; close() {} });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const probe = expect(findDaemon(home)).rejects.toThrow("本机 daemon 无响应");
      await vi.waitUntil(() => vi.getTimerCount() > 0, { timeout: 5000 });
      await vi.advanceTimersByTimeAsync(15_000);
      await probe;
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
    child.kill("SIGKILL");
    await exited;
    expect(await findDaemon(home)).toBeUndefined();

    // A recycled PID must not prevent recovery when the OS lock is gone.
    writeFileSync(join(home, "connection.json"), JSON.stringify({ ...saved, pid: process.pid }));
    expect(await findDaemon(home)).toBeUndefined();
    const next = await startDaemon({ home, port: 0 });
    try {
      expect((await findDaemon(home)).pid).toBe(process.pid);
    } finally {
      await next.close();
    }
    expect(existsSync(join(home, "daemon.lock"))).toBe(false);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    rmSync(home, { recursive: true, force: true });
  }
});

test("migration protects an unresponsive legacy owner and recovers an abandoned directory", async () => {
  const home = mkdtempSync(join(tmpdir(), "ab2-legacy-lock-"));
  const marker = join(home, "daemon.lock");
  const connection = join(home, "connection.json");
  try {
    mkdirSync(marker);
    await expect(startDaemon({ home, port: 0 })).rejects.toThrow("already using");
    const past = new Date(Date.now() - 600_000);
    utimesSync(marker, past, past);
    writeFileSync(connection, JSON.stringify({ pid: process.pid, direct: { url: "ws://127.0.0.1/invalid" } }));
    await expect(findDaemon(home)).rejects.toThrow("本机 daemon 地址无效");
    await expect(startDaemon({ home, port: 0 })).rejects.toThrow("already using");
    rmSync(connection);
    const daemon = await startDaemon({ home, port: 0 });
    await daemon.close();
    expect(existsSync(marker)).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
