import { spawn } from "cross-spawn";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, extname, isAbsolute, resolve } from "node:path";
import { JsonRpcProcess, launchEnvironment, record, stopProviderProcess, type Launch } from "./rpc.js";
import type { ProviderInfo } from "@agentboard2/protocol";

export function resolveExecutable(command: string, environment: Record<string, string> = {}, cwd = process.cwd()): string | undefined {
  const windows = process.platform === "win32";
  const pathEntry = Object.entries(environment).find(([key]) => key.toUpperCase() === "PATH")?.[1];
  const path = pathEntry ?? process.env.PATH ?? process.env.Path ?? "";
  const extensions = windows && !extname(command) ? [".exe", ".cmd", ".bat", ".com", ""] : [""];
  const directories = isAbsolute(command) || /[/\\]/u.test(command)
    ? [cwd] : path.split(delimiter).map((entry) => entry.replace(/^"|"$/gu, "")).filter(Boolean);
  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = resolve(directory, command + extension);
      try {
        if (!statSync(candidate).isFile()) continue;
        accessSync(candidate, windows ? constants.F_OK : constants.X_OK);
        return candidate;
      } catch { /* Continue searching the host PATH. */ }
    }
  }
  return undefined;
}

function versionFor(command: string, launch: Launch, signal?: AbortSignal): Promise<string | undefined> {
  return new Promise((done) => {
    const child = spawn(command, ["--version"], {
      cwd: launch.cwd, env: launchEnvironment(launch), windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    child.stdout?.on("data", (data) => { output = (output + String(data)).slice(0, 1024); });
    const finish = (value?: string) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      done(value);
    };
    const stop = () => { stopProviderProcess(child); finish(); };
    const timer = setTimeout(stop, 9000);
    signal?.addEventListener("abort", stop, { once: true });
    child.once("error", () => finish());
    child.once("close", (code) => {
      finish(code === 0 ? output.trim().split(/\r?\n/u)[0]?.slice(0, 128) || undefined : undefined);
    });
  });
}

export async function probeProvider(
  launch: Launch, native?: "codex" | "acp", terminalCommand?: string, signal?: AbortSignal,
  chatPrerequisite?: (launch: Launch) => string | undefined,
): Promise<NonNullable<ProviderInfo["detection"]>> {
  signal?.throwIfAborted();
  const path = resolveExecutable(launch.command, launch.env, launch.cwd);
  const terminal = terminalCommand && resolveExecutable(terminalCommand, launch.env, launch.cwd);
  if (!path) {
    return terminal
      ? { installed: true, path: terminal, chat: false, detail: "已安装 CLI，需要安装或配置 ACP 接口" }
      : { installed: false, chat: false, detail: "主机上未找到可执行文件" };
  }
  const missing = chatPrerequisite?.(launch);
  if (missing) return { installed: Boolean(terminal), path: terminal, chat: false, detail: missing };
  const version = versionFor(path, launch, signal);
  if (!native) return { installed: true, path, version: await version, chat: true };
  const deadline = AbortSignal.timeout(30_000);
  const rpc = new JsonRpcProcess({ ...launch, command: path }, native === "acp", signal ? AbortSignal.any([signal, deadline]) : deadline);
  let chat = false;
  let detail: string | undefined;
  let reportedVersion: string | undefined;
  try {
    const init = record(await rpc.request("initialize", {
      ...(native === "acp" && { protocolVersion: 1, clientCapabilities: {} }),
      clientInfo: { name: "agentboard2", title: "AgentBoard2", version: "0.0.31" },
    }, 28_000));
    chat = native === "codex" || init.protocolVersion === 1;
    const agentVersion = record(init.agentInfo).version;
    if (chat && typeof agentVersion === "string") reportedVersion = agentVersion.trim().slice(0, 128) || undefined;
    if (!chat) detail = "ACP 协议版本不兼容";
  } catch {
    detail = "CLI 已安装，未能完成聊天协议握手";
  } finally { await rpc.close(); }
  return { installed: true, path, version: (await version) ?? reportedVersion, chat, detail };
}
