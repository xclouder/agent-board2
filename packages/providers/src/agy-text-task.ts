import { createHash } from "node:crypto";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { isAbsolute, resolve } from "node:path";
import spawn from "cross-spawn";
import { launchEnvironment, record, stopProviderProcess, type Launch } from "./rpc.js";

type Recipient = { label: string; fingerprint: string };
type Request = { message: string; authorized(): boolean };

function agyEnvironment(launch: Launch) {
  const env = launchEnvironment(launch);
  return process.platform === "win32"
    ? Object.fromEntries(Object.entries(env).map(([key, value]) => [key.toUpperCase(), value]))
    : env;
}

function agyTextRecipient(launch: Launch): Recipient {
  const env = agyEnvironment(launch);
  if (launch.authMethod !== "gemini-api-key" || !env.GEMINI_API_KEY) throw new Error("请为 Antigravity 修订配置 Gemini API Key");
  const url = endpoint(env.GOOGLE_GEMINI_BASE_URL ?? "https://generativelanguage.googleapis.com");
  return { label: url.origin, fingerprint: digest(["agy-gemini", url.href, env.GEMINI_API_KEY]) };
}

function endpoint(value: string) {
  const url = new URL(value);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (!(url.protocol === "https:" || url.protocol === "http:" && loopback) || url.username || url.password) {
    throw new Error("无法确认 Antigravity 服务地址");
  }
  return url;
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function commandPrefix({ args }: Launch) {
  if (args.length === 1 && args[0] === "acp") return [];
  if (args.length === 2 && isAbsolute(args[0]) && /\.[cm]?js$/iu.test(args[0]) && args[1] === "acp") return [args[0]];
  throw new Error("无法将此 Antigravity 命令转换为独立文本修订");
}

function isolatedLaunch(launch: Launch): Launch {
  const root = launch.cwd;
  const preserved = new Set(["GEMINI_API_KEY", "GOOGLE_GEMINI_BASE_URL"]);
  const removable = (key: string) => !preserved.has(key.toUpperCase()) && /^(?:AGY_|ANTIGRAVITY_|GEMINI_|GOOGLE_)/iu.test(key);
  const rootKeys = new Set(["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"]);
  const omit = (key: string) => removable(key) || rootKeys.has(key.toUpperCase());
  return { ...launch, omitEnv: [...(launch.omitEnv ?? []), ...Object.keys(process.env).filter(omit)], env: {
    ...Object.fromEntries(Object.entries(launch.env).filter(([key]) => !omit(key))),
    HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, XDG_CONFIG_HOME: root, XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  } };
}

// Both stages are bounded by the caller's deadline. Wait for process close before releasing its slot.
function execute(launch: Launch, args: string[], signal: AbortSignal, request?: Request) {
  signal.throwIfAborted();
  return new Promise<string | undefined>((done, reject) => {
    const detached = process.platform !== "win32";
    const child = spawn(launch.command, [...commandPrefix(launch), ...args], {
      cwd: launch.cwd,
      env: { ...agyEnvironment(launch), AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached,
    }) as ChildProcessWithoutNullStreams;
    let output = "";
    let bytes = 0;
    let reply: string | undefined;
    let conversationId: string | undefined;
    let skipped = false;
    let failure: Error | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const kill = (signal: NodeJS.Signals) => {
      if (detached && child.pid) {
        try { process.kill(-child.pid, signal); return; } catch { /* The process group has exited. */ }
      }
      if (signal === "SIGTERM") stopProviderProcess(child, true);
      else child.kill(signal);
    };
    const stop = () => {
      if (deadline) return;
      deadline = setTimeout(() => {
        kill("SIGKILL");
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        finish(null);
      }, 2000);
      kill("SIGTERM");
    };
    const fail = (error: Error) => { failure = error; stop(); };
    const finish = (code: number | null) => {
      clearTimeout(deadline);
      signal.removeEventListener("abort", stop);
      if (signal.aborted) reject(signal.reason);
      else if (skipped) done(undefined);
      else if (failure || code !== 0 || request && !reply) reject(new Error("Antigravity 未完成文本修订"));
      else done(request ? reply : output);
    };
    const line = (data: string) => {
      if (!request || skipped || !data.trimStart().startsWith("{")) return;
      const event = record(JSON.parse(data));
      if (event.event === "init") {
        const init = record(event.init);
        const cwd = typeof init.cwd === "string" ? resolve(init.cwd) : "";
        const expected = resolve(launch.cwd);
        const inScope = process.platform === "win32" ? cwd.toLowerCase() === expected.toLowerCase() : cwd === expected;
        if (conversationId || typeof event.conversation_id !== "string" || !event.conversation_id || !inScope ||
            init.permission_mode !== "strict" || !Array.isArray(init.tools)) throw new Error("Antigravity 未启用独立修订权限");
        if (!request.authorized()) { skipped = true; stop(); return; }
        conversationId = event.conversation_id;
        child.stdin.write(request.message, "utf8");
      } else if (event.event === "step_update") {
        const step = record(event.step_update);
        if (!conversationId || step.conversation_id !== conversationId ||
            step.step_type === "tool" || step.tool_name || step.tool_info || step.subagent_info) {
          throw new Error("Antigravity 修订尝试使用工具");
        }
      } else if (event.event === "result") {
        const result = record(event.result);
        if (!conversationId || result.conversation_id !== conversationId || result.status !== "SUCCESS" ||
            typeof result.response !== "string" || reply !== undefined) throw new Error("Antigravity 未完成文本修订");
        reply = result.response.trim();
        child.stdin.end();
      } else {
        throw new Error("收到意外的 Antigravity 修订事件");
      }
    };
    const collect = (chunk: string) => {
      if (failure || skipped || signal.aborted) return;
      bytes += chunk.length;
      if (bytes > 1_048_576) { fail(new Error("Antigravity 修订输出过长")); return; }
      output += chunk;
      if (!request) return;
      const lines = output.split(/\r?\n/u);
      output = lines.pop() ?? "";
      try { for (const frame of lines) line(frame); } catch (error) { fail(error as Error); }
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", request ? () => {} : collect);
    child.once("error", fail);
    child.stdin.on("error", () => {});
    child.once("close", (code) => {
      if (request && output && !failure && !skipped && !signal.aborted) {
        try { line(output); } catch (error) { failure = error as Error; }
      }
      finish(code);
    });
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    else if (!request) child.stdin.end();
  });
}

async function isolatedSettings(launch: Launch, signal: AbortSignal, gemini = false) {
  const help = await execute(isolatedLaunch(launch), ["--help"], signal);
  if (!help) throw new Error("无法读取 Antigravity 修订命令");
  const has = (flag: string) => new RegExp(`^\\s*--${flag}(?:[= \\t]|$)`, "mu").test(help);
  if (!["settings", "print", "sandbox", "input-format", "output-format", "disable-slash-commands"].every(has)) {
    throw new Error("Antigravity CLI 缺少独立文本修订所需的选项");
  }
  return JSON.stringify({
    ...(has("mode") && { agentMode: "" }),
    ...(gemini && { modelProvider: "gemini" }),
    toolPermission: "strict",
    allowNonWorkspaceAccess: false,
    disableSlashCommands: true,
    permissions: { allow: [], ask: [], deny: [
      "read_file(*)", "write_file(*)", "command(*)", "mcp(*)", "read_url(*)", "execute_url(*)", "unsandboxed(*)",
    ] },
  });
}

export async function inspectAgyTextTarget(launch: Launch, signal: AbortSignal) {
  const recipient = agyTextRecipient(launch);
  await isolatedSettings(launch, signal);
  return recipient;
}

export async function listAgyGeminiModelCatalog(launch: Launch, signal: AbortSignal) {
  agyTextRecipient(launch);
  const models = await execute(isolatedLaunch(launch), ["--settings", JSON.stringify({ modelProvider: "gemini" }), "models"], signal);
  if (!models) throw new Error("Antigravity 未返回模型列表");
  return models;
}

export async function runAgyTextTask(launch: Launch, input: { prompt: string; model?: string },
  authorized: (fingerprint: string) => boolean, signal: AbortSignal) {
  const target = agyTextRecipient(launch);
  if (!authorized(target.fingerprint)) return undefined;
  const settings = await isolatedSettings(launch, signal, launch.authMethod === "gemini-api-key");
  const message = JSON.stringify({ event: "user", message: { content: input.prompt } }) + "\n";
  const text = await execute(isolatedLaunch(launch), [
    "--print=", "--input-format=stream-json", "--output-format=stream-json", "--sandbox", "--disable-slash-commands",
    "--settings", settings, ...(input.model && input.model !== "default" ? [`--model=${input.model}`] : []),
  ], signal, { message, authorized: () => authorized(target.fingerprint) });
  if (text && text.length > 20_000) throw new Error("Antigravity 未返回有效修订文本");
  return text;
}
