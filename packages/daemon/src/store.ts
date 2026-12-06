import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import lockfile from "proper-lockfile";
import { exportPublicKey, exportSecretKey, generateKeyPair } from "@agentboard2/relay-wire/e2ee";
import type { AntigravityChatAuth, Message, Project, ProviderAccount, ProviderConfig, ProviderDefaults, QueuedMessage, Task } from "@agentboard2/protocol";

export interface StoredTask {
  task: Task;
  messages: Message[];
  queued?: QueuedMessage[];
  accepted?: string[];
  queuePaused?: boolean;
  epoch?: number;
  pendingRewind?: { target: string; originalTail: string; retainedTail: string | null };
  sessionId?: string;
  sessionFromHistory?: true;
  sessionOpenedEpoch?: number;
  sessionContextUntil?: number;
  sessionContextPending?: true;
  sessionAccountId?: string;
  sessionAuthority?: string;
}

export interface State {
  version: 1;
  projects: Project[];
  tasks: StoredTask[];
  providers: Record<string, ProviderConfig>;
  defaultProvider?: string;
  providerDefaults?: ProviderDefaults;
  providerAccounts?: Record<string, { selected?: string; accounts: ProviderAccount[] }>;
  antigravityChat?: { auth: AntigravityChatAuth; apiKey?: string };
}

export interface Identity {
  id: string;
  name: string;
  token: string;
  publicKey: string;
  secretKey: string;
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

export function writeJson(file: string, value: unknown): void {
  const next = file + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(next, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx", flush: true });
    renameSync(next, file);
  } finally {
    rmSync(next, { force: true });
  }
}

export function lockHome(home: string): () => void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  try {
    return lockfile.lockSync(home, { lockfilePath: join(home, "daemon.lock"), stale: 15_000 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ELOCKED") throw error;
    throw new Error("A daemon is already using this data directory", { cause: error });
  }
}

export function loadIdentity(home: string, name?: string): Identity {
  const path = join(home, "identity.json");
  const saved = readJson<Identity | undefined>(path, () => undefined);
  if (saved) {
    if (name && name !== saved.name) {
      const next = { ...saved, name };
      writeJson(path, next);
      return next;
    }
    return saved;
  }
  const keys = generateKeyPair();
  const next = {
    id: randomUUID(),
    name: name ?? hostname(),
    token: randomBytes(32).toString("base64url"),
    publicKey: exportPublicKey(keys.publicKey),
    secretKey: exportSecretKey(keys.secretKey),
  };
  writeJson(path, next);
  return next;
}

export class Store {
  state: State;
  private readonly db: DatabaseSync;

  constructor(home: string) {
    const file = join(home, "board.db");
    closeSync(openSync(file, "a", 0o600));
    this.db = new DatabaseSync(file);
    try {
      this.db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA busy_timeout = 5000;
        CREATE TABLE IF NOT EXISTS board (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          data TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS messages (
          task_id TEXT NOT NULL,
          sequence INTEGER NOT NULL,
          data TEXT NOT NULL,
          PRIMARY KEY (task_id, sequence)
        );
      `);
      const saved = this.db.prepare("SELECT data FROM board WHERE id = 1").get();
      if (saved) {
        const state = JSON.parse(String(saved.data)) as Omit<State, "tasks"> & {
          tasks: Array<Omit<StoredTask, "messages">>;
        };
        const messages = this.db.prepare("SELECT data FROM messages WHERE task_id = ? ORDER BY sequence");
        this.state = {
          ...state,
          tasks: state.tasks.map((entry) => ({
            ...entry, messages: messages.all(entry.task.id).map((row) => JSON.parse(String(row.data)) as Message),
          })),
        };
      } else {
        this.state = readJson<State>(join(home, "board.json"), () => ({ version: 1, projects: [], tasks: [], providers: {} }));
        this.save(this.state, []);
      }
      if (this.state.version !== 1) throw new Error("Unsupported board storage version");
      if (this.state.tasks.some(({ task, queued }) => task.active || queued?.length)) {
        this.update((state) => {
          for (const entry of state.tasks) {
            const { task } = entry;
            if (entry.queued?.length) entry.queuePaused = true;
            if (!task.active) continue;
            task.active = false;
            delete task.permission;
            task.error = "上一次执行因 daemon 关闭而中断。可以沿用原对话继续。";
          }
        });
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  update<T>(mutate: (draft: State) => T): T {
    const draft = structuredClone(this.state);
    const result = mutate(draft);
    this.save(draft, this.state.tasks);
    this.state = draft;
    return result;
  }

  close(): void {
    this.db.close();
  }

  private save(state: State, previous: StoredTask[]): void {
    const oldTasks = new Map(previous.map((entry) => [entry.task.id, entry]));
    const removeMessages = this.db.prepare("DELETE FROM messages WHERE task_id = ?");
    const insertMessage = this.db.prepare("INSERT OR REPLACE INTO messages (task_id, sequence, data) VALUES (?, ?, ?)");
    const saveBoard = this.db.prepare("INSERT OR REPLACE INTO board (id, data) VALUES (1, ?)");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      saveBoard.run(JSON.stringify({
        ...state,
        tasks: state.tasks.map(({ messages: _messages, ...entry }) => entry),
      }));
      // Conversation messages are appended in the same transaction as stage and session changes.
      for (const { task, messages, epoch } of state.tasks) {
        const prior = oldTasks.get(task.id);
        const changedHistory = prior && (epoch !== prior.epoch || messages.length < prior.messages.length);
        if (changedHistory) removeMessages.run(task.id);
        for (let index = changedHistory ? 0 : prior?.messages.length ?? 0; index < messages.length; index++) {
          insertMessage.run(task.id, index, JSON.stringify(messages[index]));
        }
        if (!changedHistory && prior) {
          const index = messages.findLastIndex((row, position) => position < prior.messages.length &&
            row.nativeTurnId !== prior.messages[position].nativeTurnId);
          if (index >= 0) insertMessage.run(task.id, index, JSON.stringify(messages[index]));
        }
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
