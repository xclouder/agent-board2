import { createInterface } from "node:readline";
import { execFile, type ChildProcessWithoutNullStreams } from "node:child_process";
import spawn from "cross-spawn";
import type { ProviderApproval } from "@agentboard2/protocol";

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export interface Launch {
  roleSkills?: import("./role-skills.js").RoleSkills;
  roleMcp?: { mode: "only" | "extend"; servers: import("@agentboard2/protocol").RoleLock["servers"] };
  localSkills?: boolean;
  teamTools?: Array<{ type: "function"; name: string; description: string; inputSchema: unknown }>;
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  approval?: ProviderApproval;
  omitEnv?: string[];
  authMethod?: string;
  captureHistory?: boolean;
  hiddenValues?: string[];
  terminateTree?: boolean;
}

export function launchEnvironment(launch: Pick<Launch, "env" | "omitEnv">): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of launch.omitEnv ?? []) delete env[key];
  return { ...env, ...launch.env };
}

export function stopProviderProcess(child: Pick<ChildProcessWithoutNullStreams, "pid" | "spawnfile" | "kill">, windowsTree = false): void {
  const pid = child.pid;
  if (process.platform === "win32" && pid && (windowsTree || child.spawnfile.toLowerCase().endsWith("cmd.exe"))) {
    execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 2_000 },
      (error) => { if (error) child.kill(); });
  } else {
    child.kill();
  }
}

export class ProviderRequestResolved extends Error {}

export class JsonRpcProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, {
    resolve(result: unknown): void;
    reject(error: Error): void;
    timer: NodeJS.Timeout;
  }>();
  private sequence = 0;
  private stderr = "";
  private failure?: Error;
  private closing = false;
  private readonly stopped = Promise.withResolvers<void>();
  onNotify?: (method: string, params: Record<string, unknown>) => void;
  onRequest?: (method: string, params: Record<string, unknown>, requestId: number | string) => Promise<unknown>;
  onClose?: (error: Error) => void;

  private readonly hidden: readonly string[];
  private readonly terminateTree: boolean;

  constructor(launch: Launch, private readonly jsonrpc: boolean, signal?: AbortSignal) {
    signal?.throwIfAborted();
    this.hidden = launch.hiddenValues?.filter(Boolean) ?? [];
    this.terminateTree = !!launch.terminateTree;
    this.child = spawn(launch.command, launch.args, {
      cwd: launch.cwd,
      env: launchEnvironment(launch),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    }) as ChildProcessWithoutNullStreams;
    createInterface({ input: this.child.stdout }).on("line", (line) => this.read(line));
    this.child.stderr.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-2048);
    });
    this.child.stdin.on("error", (error) => this.fail(error));
    this.child.on("error", (error) => this.fail(error));
    const abort = () => void this.close();
    signal?.addEventListener("abort", abort, { once: true });
    this.child.on("close", (code) => {
      signal?.removeEventListener("abort", abort);
      const detail = this.safe(this.stderr.trim());
      this.fail(new Error(`Provider process exited (${code ?? "signal"})${detail ? `: ${detail}` : ""}`));
      this.stopped.resolve();
    });
  }

  get closed(): boolean { return this.failure !== undefined; }

  request(method: string, params: unknown, timeout = 30_000): Promise<unknown> {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.sequence++;
    const pending = Promise.withResolvers<unknown>();
    const timer = setTimeout(() => {
      this.pending.delete(id);
      pending.reject(new Error(`Provider did not respond to ${method}`));
    }, timeout);
    this.pending.set(id, { ...pending, timer });
    this.write({ id, method, params });
    return pending.promise;
  }

  notify(method: string, params?: unknown): void { this.write({ method, params }); }

  close(): Promise<void> {
    if (this.closing) return this.stopped.promise;
    this.closing = true;
    this.fail(new Error("Provider session closed"));
    if (this.child.exitCode === null && this.child.signalCode === null) {
      stopProviderProcess(this.child, this.terminateTree);
    }
    const deadline = setTimeout(() => {
      if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill("SIGKILL");
      this.child.stdin.destroy();
      this.child.stdout.destroy();
      this.child.stderr.destroy();
      this.child.unref();
      this.stopped.resolve();
    }, 3_000);
    return this.stopped.promise.finally(() => clearTimeout(deadline));
  }

  private write(payload: Record<string, unknown>): void {
    if (this.failure) return;
    this.child.stdin.write(JSON.stringify(this.jsonrpc ? { jsonrpc: "2.0", ...payload } : payload) + "\n");
  }

  private read(line: string): void {
    let msg: Record<string, unknown>;
    try { msg = record(JSON.parse(line)); } catch { return; }
    const { id, method } = msg;
    if (typeof method === "string") {
      if (typeof id === "string" || typeof id === "number") {
        void this.answer(id, method, record(msg.params));
      } else {
        try { this.onNotify?.(method, record(msg.params)); } catch (error) {
          this.fail(error instanceof Error ? error : new Error(String(error)));
        }
      }
      return;
    }
    if (typeof id !== "number") return;
    const pending = this.pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    if (msg.error) {
      const { code, message, data } = record(msg.error);
      const detail = record(data).message;
      const reason = code === -32602 && message === "Invalid params" && typeof detail === "string" && detail.trim()
        ? detail : String(message ?? "Provider error");
      pending.reject(new Error(this.safe(reason)));
    } else pending.resolve(msg.result);
  }

  private async answer(id: number | string, method: string, params: Record<string, unknown>): Promise<void> {
    try {
      if (!this.onRequest) throw new Error(`Unsupported provider request: ${method}`);
      this.write({ id, result: await this.onRequest(method, params, id) });
    } catch (error) {
      if (!(error instanceof ProviderRequestResolved)) {
        this.write({ id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } });
      }
    }
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.onClose?.(error);
  }

  private safe(text: string): string {
    return this.hidden.reduce((message, value) => message.replaceAll(value, "[已隐藏]"), text);
  }
}
