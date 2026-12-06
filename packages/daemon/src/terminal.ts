import type { IPty } from "node-pty";
import { resolveExecutable } from "@agentboard2/providers";

const maxTranscriptLength = 40_000;

function plainText(value: string): string {
  return value
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/gu, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, "")
    .replace(/\r\n/gu, "\n")
    .replace(/\r/gu, "\n");
}

interface TerminalSession {
  active: boolean;
  transcript: string;
  process?: IPty;
  exited: Promise<void>;
  startedAt: number;
  update?: ReturnType<typeof setTimeout>;
}

export class TerminalSessions {
  private readonly sessions = new Map<string, TerminalSession>();

  constructor(private readonly changed: (id: string) => void) {}

  get active(): boolean {
    return [...this.sessions.values()].some((session) => session.active);
  }

  state(id: string): { active: boolean; transcript: string } | undefined {
    const session = this.sessions.get(id);
    if (session) return { active: session.active, transcript: session.transcript };
    return undefined;
  }

  startedAt(id: string) { return this.sessions.get(id)?.startedAt; }

  async open(id: string, command: string, args: string[], cwd: string, env: Record<string, string>): Promise<void> {
    if (this.sessions.get(id)?.active) return;
    const library = await import("node-pty");
    if (this.sessions.get(id)?.active) return;
    const file = resolveExecutable(command, env, cwd);
    if (!file) throw new Error(`主机上未找到 CLI：${command}`);
    const shim = process.platform === "win32" && /\.(?:cmd|bat)$/iu.test(file);
    if (shim && [file, ...args].some((value) => /["%!\r\n]/u.test(value))) {
      throw new Error("CLI 脚本路径或参数包含无法传递给 Windows shell 的字符");
    }
    const executable = shim ? process.env.ComSpec ?? "cmd.exe" : file;
    const parameters = shim ? `/d /s /v:off /c "${[file, ...args].map((arg) => `"${arg}"`).join(" ")}"` : args;
    const pty = library.spawn(executable, parameters, {
      cwd, env: { ...process.env, ...env }, cols: 110, rows: 30, name: "xterm-256color",
      ...(process.platform === "win32" && { useConpty: true, useConptyDll: true }),
    });
    const exit = Promise.withResolvers<void>();
    const terminal: TerminalSession = { active: true, transcript: "", process: pty, exited: exit.promise, startedAt: Date.now() };
    this.sessions.set(id, terminal);
    pty.onData((data) => {
      if (this.sessions.get(id) !== terminal) return;
      terminal.transcript = (terminal.transcript + plainText(data)).slice(-maxTranscriptLength);
      terminal.update ??= setTimeout(() => {
        terminal.update = undefined;
        this.changed(id);
      }, 120);
    });
    pty.onExit(() => {
      exit.resolve();
      if (this.sessions.get(id) !== terminal) return;
      clearTimeout(terminal.update);
      terminal.active = false;
      terminal.process = undefined;
      this.changed(id);
    });
    this.changed(id);
  }

  write(id: string, text: string): void {
    const terminal = this.sessions.get(id);
    if (!terminal?.process || !terminal.active) throw new Error("CLI 会话未运行");
    terminal.process.write(text);
  }

  async close(id: string): Promise<void> {
    const terminal = this.sessions.get(id);
    if (!terminal?.process) return;
    clearTimeout(terminal.update);
    terminal.update = undefined;
    const process = terminal.process;
    process.kill();
    let timeout;
    try {
      await Promise.race([terminal.exited, new Promise<void>((_done, reject) => {
        timeout = setTimeout(() => reject(new Error("Agent CLI 尚未退出，请稍后再试")), 6_000);
      })]);
    } finally { clearTimeout(timeout); }
  }

  async closeAll(): Promise<void> {
    await Promise.allSettled([...this.sessions.keys()].map((id) => this.close(id)));
  }
}
