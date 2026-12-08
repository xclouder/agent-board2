import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isAbsolute, join } from "node:path";
import type { ChatBrowserRequest, ChatBrowserResult } from "@agentboard2/protocol";

export type BrowserRuntime = { executable: string; appPath: string; development?: boolean };

export function managedBrowserRuntime(): BrowserRuntime | undefined {
  const appPath = process.env.AGENTBOARD2_BROWSER_APP_PATH;
  if (!process.versions.electron || process.env.AGENTBOARD2_MANAGED_DAEMON !== "1" || !appPath || !isAbsolute(appPath)) return;
  return { executable: process.execPath, appPath, development: process.env.AGENTBOARD2_BROWSER_DEVELOPMENT === "1" };
}

type WorkerRequest = Exclude<ChatBrowserRequest, { action: "open" }> |
  (Extract<ChatBrowserRequest, { action: "open" }> & { pageId: string; owner: string });
type WorkerReply =
  { ready: true } | { id: string; value?: ChatBrowserResult; error?: string };

export class ChatBrowserHost {
  private child: ChildProcess | undefined;
  private ready: Promise<void> | undefined;
  private pages = new Map<string, string>();
  private idle: ReturnType<typeof setTimeout> | undefined;
  private requests = new Map<string, {
    resolve(value: ChatBrowserResult): void; reject(error: Error): void; timeout: ReturnType<typeof setTimeout>;
  }>();

  constructor(private readonly runtime: BrowserRuntime, private readonly home: string, private readonly daemonPort: () => number | undefined) {}

  private start() {
    if (this.ready) return this.ready;
    const { executable, appPath, development } = this.runtime;
    const env: NodeJS.ProcessEnv = { ...process.env, AGENTBOARD2_BROWSER_DAEMON_PORT: String(this.daemonPort() ?? "") };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = this.child = spawn(executable, [
      ...(development ? [appPath] : []), "--agentboard2-browser-worker",
      "--user-data-dir=" + join(this.home, "browser-worker"),
    ], { env, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    this.ready = new Promise<void>((resolve, reject) => {
      const terminated = () => {
        clearTimeout(timeout);
        if (this.child !== child) return;
        this.child = undefined;
        this.ready = undefined;
        this.pages.clear();
        const failure = new Error("主机浏览器进程已关闭");
        reject(failure);
        for (const pending of this.requests.values()) { clearTimeout(pending.timeout); pending.reject(failure); }
        this.requests.clear();
      };
      const timeout = setTimeout(() => { terminated(); child.kill(); }, 12_000);
      child.once("exit", terminated);
      child.once("error", terminated);
      child.on("message", (reply: WorkerReply) => {
        if (this.child !== child) return;
        if ("ready" in reply) { clearTimeout(timeout); resolve(); return; }
        const pending = this.requests.get(reply.id);
        if (!pending) return;
        clearTimeout(pending.timeout);
        this.requests.delete(reply.id);
        if (reply.error) pending.reject(new Error(reply.error));
        else pending.resolve(reply.value ?? {});
      });
    });
    return this.ready;
  }

  private async send(input: WorkerRequest): Promise<ChatBrowserResult> {
    await this.start();
    const child = this.child;
    if (!child?.connected) throw new Error("主机浏览器进程已关闭");
    if (input.action !== "close" && this.requests.size >= 64) throw new Error("主机浏览器请求过多，请稍后重试");
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const fail = (error: Error) => {
        clearTimeout(timeout);
        this.requests.delete(id);
        reject(error);
      };
      const timeout = setTimeout(() => fail(new Error("主机浏览器无响应")), 10_000);
      this.requests.set(id, { resolve, reject, timeout });
      child.send({ id, input }, (error) => { if (error) fail(error); });
    });
  }

  async request(owner: string, command: ChatBrowserRequest): Promise<ChatBrowserResult> {
    if (command.action === "open") {
      if (this.pages.size >= 16 || [...this.pages.values()].filter((value) => value === owner).length >= 8) {
        throw new Error("主机浏览器标签页已满");
      }
      clearTimeout(this.idle);
      const pageId = randomUUID();
      this.pages.set(pageId, owner);
      try {
        await this.send({ ...command, pageId, owner });
        if (this.pages.get(pageId) !== owner) throw new Error("主机浏览器标签页已关闭");
        return { pageId };
      } catch (error) {
        this.drop(pageId);
        throw error;
      }
    }
    if (this.pages.get(command.pageId) !== owner) {
      if (command.action === "close") return {};
      throw new Error("主机浏览器标签页已关闭");
    }
    if (command.action === "close") { this.drop(command.pageId); return {}; }
    return this.send(command);
  }

  private drop(pageId: string) {
    if (!this.pages.delete(pageId)) return;
    if (this.ready) {
      const child = this.child;
      void this.send({ action: "close", pageId }).catch(() => { if (this.child === child) this.close(); });
    }
    if (this.pages.size === 0) {
      clearTimeout(this.idle);
      this.idle = setTimeout(() => { if (!this.pages.size) this.close(); }, 30_000);
      this.idle.unref();
    }
  }

  disconnect(owner: string) {
    for (const [id, current] of this.pages) if (current === owner) this.drop(id);
  }

  close() {
    clearTimeout(this.idle);
    this.pages.clear();
    const child = this.child;
    if (child?.connected) child.disconnect();
    if (child) {
      const timer = setTimeout(() => { if (child.exitCode === null) child.kill(); }, 3000);
      timer.unref();
    }
  }
}
