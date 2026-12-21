import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import lockfile from "proper-lockfile";
import { exportPublicKey, exportSecretKey, generateKeyPair } from "@agentboard2/relay-wire/e2ee";
import type { AntigravityChatAuth, ChatAttachment, ChatQuickCommand, Message, Project, ProviderAccount, ProviderConfig, ProviderDefaults, QueuedMessage, ResumeSearchHit, Task, WorkspacePullRequestTarget, WorkspaceReviewNote } from "@agentboard2/protocol";

export interface StoredTask {
  roleSkillsStarted?: boolean;
  roleChecksPassed?: boolean;
  roleLock?: import("@agentboard2/protocol").RoleLock;
  teamId?: string;
  teamSummaryIndex?: number;
  task: Task;
  messages: Message[];
  queued?: QueuedMessage[];
  accepted?: string[];
  pullRequestLaunchKey?: string;
  quickCommandLaunchKey?: string;
  queuePaused?: boolean;
  autoChatTitle?: boolean;
  queueEditReceipts?: Array<{ messageId: string; leaseId: string; fingerprint: string }>;
  epoch?: number;
  messageOffset?: number;
  pendingRewind?: { target: string; originalTail: string; retainedTail: string | null };
  rewindReceipts?: Array<{ requestId: string; messageId: string }>;
  sessionId?: string;
  sessionFromHistory?: true;
  sessionTransport?: "cursor-cli";
  sessionOpenedEpoch?: number;
  sessionContextUntil?: number;
  sessionContextPending?: true;
  sessionAccountId?: string;
  sessionAuthority?: string;
}

export interface State {
  teamAccess?: import("@agentboard2/protocol").TeamAccess;
  library?: import("./library.js").LibraryState;
  teamLocks?: Record<string, import("@agentboard2/protocol").RoleLock[]>;
  teams?: import("@agentboard2/protocol").Team[];
  version: 1;
  projects: Project[];
  removedProjectIds?: string[];
  tasks: StoredTask[];
  providers: Record<string, ProviderConfig>;
  projectParent?: string;
  defaultProvider?: string;
  chatReadRestricted?: boolean;
  resumeSearchEnabled?: boolean;
  providerDefaults?: ProviderDefaults;
  providerAccounts?: Record<string, { selected?: string; accounts: ProviderAccount[] }>;
  antigravityChat?: { auth: AntigravityChatAuth; apiKey?: string };
  workspaceReviewNotes?: Record<string, WorkspaceReviewNote[]>;
  workspaceReviewDeleted?: Record<string, Array<{ id: string; revision: string }>>;
  workspacePullRequestLinks?: Record<string, WorkspacePullRequestTarget>;
  chatQuickCommands?: (ChatQuickCommand & { projectId?: string })[];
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

type TaskWrite = { taskId: string; from: number } | { taskId: string; attachments: ChatAttachment[] };

export class Store {
  state: State;
  readonly resumeIndexAvailable: boolean;
  private readonly db: DatabaseSync;

  constructor(home: string) {
    const file = join(home, "board.db");
    closeSync(openSync(file, "a", 0o600));
    this.db = new DatabaseSync(file);
    try {
      this.resumeIndexAvailable = Boolean(this.db.prepare("SELECT name FROM pragma_module_list WHERE name = 'fts5'").get());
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
        CREATE TABLE IF NOT EXISTS task_attachments (
          task_id TEXT PRIMARY KEY,
          data TEXT NOT NULL
        );
      `);
      const saved = this.db.prepare("SELECT data FROM board WHERE id = 1").get();
      if (saved) {
        const state = JSON.parse(String(saved.data)) as Omit<State, "tasks"> & {
          tasks: Array<Omit<StoredTask, "messages">>;
        };
        const messages = this.db.prepare("SELECT data FROM messages WHERE task_id = ? AND sequence >= ? ORDER BY sequence");
        this.state = {
          ...state,
          tasks: state.tasks.map((entry) => ({
            ...entry, messages: messages.all(entry.task.id, entry.messageOffset ?? 0).map((row) => JSON.parse(String(row.data)) as Message),
          })),
        };
      } else {
        this.state = readJson<State>(join(home, "board.json"), () => ({ version: 1, projects: [], tasks: [], providers: {} }));
        this.save(this.state, []);
      }
      if (this.state.version !== 1) throw new Error("Unsupported board storage version");
      if (this.resumeIndexAvailable && this.state.resumeSearchEnabled) this.configureResumeIndex(true);
      if (this.state.tasks.some(({ task, queued }) => task.active || queued?.length)) {
        this.update((state) => {
          for (const entry of state.tasks) {
            const { task } = entry;
            if (entry.queued?.some(({ heldByClear }) => !heldByClear)) entry.queuePaused = true;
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

  draftAttachments(task: Task): ChatAttachment[] {
    if (!task.draftAttachmentCount) return [];
    const row = this.db.prepare("SELECT data FROM task_attachments WHERE task_id = ?").get(task.id);
    const items = row && JSON.parse(String(row.data));
    if (!Array.isArray(items) || items.length !== task.draftAttachmentCount) throw new Error("任务附件读取失败，请重新添加");
    return items;
  }

  update<T>(mutate: (draft: State) => T, write?: TaskWrite): T {
    const draft = structuredClone(this.state);
    const result = mutate(draft);
    this.save(draft, this.state.tasks, write);
    this.state = draft;
    return result;
  }

  close(): void {
    this.db.close();
  }

  searchConversationText(taskIds: readonly string[], terms: readonly string[]): ResumeSearchHit[] {
    if (!this.state.resumeSearchEnabled || !taskIds.length) return [];
    const indexed = terms.filter((term) => Array.from(term).length >= 3);
    const short = terms.filter((term) => Array.from(term).length < 3);
    const match = indexed.map((term) => `"${term.replaceAll('"', '""')}"`).join(" AND ");
    const selected = new Set(taskIds);
    const activeOffsets = Object.fromEntries(this.state.tasks.filter(({ task }) => selected.has(task.id))
      .map(({ task, messageOffset }) => [task.id, messageOffset ?? 0]));
    const rows = this.db.prepare(`
      WITH latest AS (
        SELECT source.task_id, source.role, source.text, max(source.sequence)
        FROM resume_message_index JOIN resume_message_source AS source ON source.rowid = resume_message_index.rowid
        JOIN json_each(?) AS active ON active.key = source.task_id
          AND source.sequence >= CAST(active.value AS INTEGER)
        WHERE NOT EXISTS (
            SELECT 1 FROM json_each(?) AS term WHERE instr(lower(source.text), term.value) = 0
          )
          AND resume_message_index MATCH ?
        GROUP BY source.task_id
      ), context AS (
        SELECT task_id, role, text, max(1, instr(lower(text), ?) - 32) AS first_char FROM latest
      )
      SELECT task_id, role, (CASE WHEN first_char > 1 THEN '…' ELSE '' END)
        || trim(substr(text, first_char, 160))
        || (CASE WHEN first_char + 160 <= length(text) THEN '…' ELSE '' END) AS excerpt
      FROM context
    `).all(JSON.stringify(activeOffsets), JSON.stringify(short), match, terms[0]);
    return rows.map((row) => ({
      taskId: String(row.task_id), role: row.role === "user" ? "user" : "assistant",
      excerpt: String(row.excerpt).replace(/\s+/gu, " "),
    }));
  }

  private configureResumeIndex(enabled: boolean): void {
    if (!enabled) {
      this.db.exec(`
        DROP TRIGGER IF EXISTS resume_index_insert;
        DROP TRIGGER IF EXISTS resume_index_update_old;
        DROP TRIGGER IF EXISTS resume_index_update_new;
        DROP TRIGGER IF EXISTS resume_index_delete;
        DROP TABLE IF EXISTS resume_message_index;
        DROP VIEW IF EXISTS resume_message_source;
      `);
      return;
    }
    const indexRow = `
      INSERT INTO resume_message_index(rowid, text)
      SELECT rowid, text FROM resume_message_source WHERE rowid = new.rowid;
    `;
    const deleteRow = `
      INSERT INTO resume_message_index(resume_message_index, rowid, text)
      SELECT 'delete', rowid, text FROM resume_message_source WHERE rowid = old.rowid;
    `;
    this.db.exec(`
      CREATE TEMP VIEW resume_message_source AS
        SELECT rowid, task_id, sequence, json_extract(data, '$.role') AS role, json_extract(data, '$.text') AS text
        FROM main.messages
        WHERE json_extract(data, '$.role') IN ('user', 'assistant') AND json_extract(data, '$.timeline') IS NULL;
      CREATE VIRTUAL TABLE temp.resume_message_index USING fts5(
        text, content='resume_message_source', content_rowid='rowid', tokenize='trigram'
      );
      INSERT INTO resume_message_index(resume_message_index) VALUES ('rebuild');
      CREATE TEMP TRIGGER resume_index_insert AFTER INSERT ON main.messages BEGIN ${indexRow} END;
      CREATE TEMP TRIGGER resume_index_update_old BEFORE UPDATE OF data ON main.messages BEGIN ${deleteRow} END;
      CREATE TEMP TRIGGER resume_index_update_new AFTER UPDATE OF data ON main.messages BEGIN ${indexRow} END;
      CREATE TEMP TRIGGER resume_index_delete BEFORE DELETE ON main.messages BEGIN ${deleteRow} END;
    `);
  }

  private save(state: State, previous: StoredTask[], write?: TaskWrite): void {
    const oldTasks = new Map(previous.map((entry) => [entry.task.id, entry]));
    const removeMessages = this.db.prepare("DELETE FROM messages WHERE task_id = ? AND sequence >= ?");
    const insertMessage = this.db.prepare(`
      INSERT INTO messages (task_id, sequence, data) VALUES (?, ?, ?)
      ON CONFLICT(task_id, sequence) DO UPDATE SET data = excluded.data
    `);
    const saveBoard = this.db.prepare("INSERT OR REPLACE INTO board (id, data) VALUES (1, ?)");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      saveBoard.run(JSON.stringify({
        ...state,
        tasks: state.tasks.map(({ messages: _messages, ...entry }) => entry),
      }));
      // Keep uploaded bytes out of board snapshots and unrelated board writes.
      const history = write && "from" in write ? write : undefined;
      if (write && "attachments" in write && write.attachments.length) {
        this.db.prepare("INSERT OR REPLACE INTO task_attachments (task_id, data) VALUES (?, ?)")
          .run(write.taskId, JSON.stringify(write.attachments));
      }
      const removeAttachments = this.db.prepare("DELETE FROM task_attachments WHERE task_id = ?");
      // Conversation messages are appended in the same transaction as stage and session changes.
      for (const { task, messages, epoch, messageOffset = 0 } of state.tasks) {
        const prior = oldTasks.get(task.id);
        if (prior?.task.draftAttachmentCount && !task.draftAttachmentCount) removeAttachments.run(task.id);
        oldTasks.delete(task.id);
        const changedHistory = prior && (epoch !== prior.epoch || messageOffset !== (prior.messageOffset ?? 0) || messages.length < prior.messages.length);
        const rewriteFrom = history?.taskId === task.id ? history.from : undefined;
        // A cleared context advances the persisted floor, preserving the earlier journal rows.
        if (changedHistory) removeMessages.run(task.id, messageOffset);
        for (let index = changedHistory ? 0 : rewriteFrom ?? prior?.messages.length ?? 0; index < messages.length; index++) {
          insertMessage.run(task.id, messageOffset + index, JSON.stringify(messages[index]));
        }
        if (!changedHistory && prior && rewriteFrom === undefined) {
          const index = messages.findLastIndex((row, position) => position < prior.messages.length &&
            (row.nativeTurnId !== prior.messages[position].nativeTurnId ||
              row.turnEnd?.endedAt !== prior.messages[position].turnEnd?.endedAt));
          if (index >= 0) insertMessage.run(task.id, messageOffset + index, JSON.stringify(messages[index]));
        }
      }
      for (const id of oldTasks.keys()) {
        removeMessages.run(id, 0);
        removeAttachments.run(id);
      }
      if (this.resumeIndexAvailable && Boolean(state.resumeSearchEnabled) !== Boolean(this.state.resumeSearchEnabled)) {
        this.configureResumeIndex(Boolean(state.resumeSearchEnabled));
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
