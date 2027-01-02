// Keep local discovery usable by short-lived CLI clients without loading the daemon or SQLite.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Connection } from "@agentboard2/protocol";

export interface DaemonConnection {
  pid: number;
  managedByDesktop?: true;
  direct: Extract<Connection, { kind: "direct" }>;
}

export function defaultHome(): string {
  return process.env.AGENTBOARD2_HOME || join(homedir(), ".agentboard2");
}

export function readJson<T>(file: string, fallback: () => T): T {
  try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback();
    throw error;
  }
}

export function readConnection(home = defaultHome()): DaemonConnection {
  return readJson(join(home, "connection.json"), () => { throw new Error("Daemon 尚未启动"); });
}
