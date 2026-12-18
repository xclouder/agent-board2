import { spawn } from "node:child_process";
import { skillCommand, type RoleLock } from "@agentboard2/protocol";
import { stopProviderProcess } from "@agentboard2/providers";

export function roleChecks(lock?: RoleLock) {
  return (lock?.role.skills ?? [])
    .filter((ref) => ref.invocation === "verify")
    .map((ref) => ({
      name: ref.name,
      args: skillCommand(ref.check),
    }));
}

export async function runCheck(args: string[], cwd: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const child = spawn(args[0], args.slice(1), {
    cwd,
    windowsHide: true,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  let tail = "";
  const append = (text: string) => {
    tail = (tail + text).slice(-1500);
  };
  child.stdout.setEncoding("utf8").on("data", append);
  child.stderr.setEncoding("utf8").on("data", append);
  const stop = () => {
    if (process.platform !== "win32" && child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
        return;
      } catch {
        /* already exited */
      }
    }
    stopProviderProcess(child, true);
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    signal.throwIfAborted();
    if (code !== 0) throw Error("退出码 " + (code ?? "未知") + "\n" + tail.trim());
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
