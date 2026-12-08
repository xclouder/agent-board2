import { createReadStream } from "node:fs";
import { lstat, open, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { NativeConversation, NativeResumeSearchHit, ResumeSearchExcerpt } from "@agentboard2/protocol";
import { conversationLogIdentity, createConversationPreview, historyTimestamp, sameConversationLog, sameWorkspace, type NativeHistorySelection, type NativeMessage, type NativeSearchLine } from "./history.js";
import { launchEnvironment, record, type Launch } from "./rpc.js";

export type AcpTranscriptProvider = "cursor" | "antigravity";
export function isAcpTranscriptProvider(provider: string): provider is AcpTranscriptProvider {
  return provider === "cursor" || provider === "antigravity";
}

type Transcript = { id: string; files: string[]; workspaceVerified: boolean };
const safeId = /^[a-z0-9][a-z0-9_-]{0,255}$/iu;
const uuidSuffix = /[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu;
const chunkOrder = new Intl.Collator("en", { numeric: true });
const maxLineLength = 4 * 1024 * 1024;

async function containedPath(root: string, path: string) {
  const target = await realpath(path).catch(() => undefined);
  if (!target) return;
  const offset = relative(root, target);
  if (!offset || offset === ".." || offset.startsWith(".." + sep) || isAbsolute(offset)) return;
  return target;
}

async function transcriptFile(root: string, path: string) {
  const canonical = await containedPath(root, path);
  if (!canonical) return;
  const info = await stat(canonical).catch(() => undefined);
  return info?.isFile() && info.size > 0 ? canonical : undefined;
}

async function directoryEntries(root: string, path: string) {
  const canonical = await containedPath(root, path);
  return canonical ? readdir(canonical, { withFileTypes: true }).catch(() => []) : [];
}

async function readMetadata(root: string, path: string): Promise<Record<string, unknown> | null | undefined> {
  const metadata = await transcriptFile(root, path);
  if (!metadata) {
    try { await lstat(path); return null; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null; }
  }
  const file = await open(metadata, "r").catch(() => undefined);
  if (!file) return null;
  try {
    const bytes = Buffer.alloc(64 * 1024);
    const { bytesRead } = await file.read(bytes, 0, bytes.length);
    if (bytesRead === bytes.length) return null;
    return record(JSON.parse(bytes.subarray(0, bytesRead).toString("utf8")));
  } catch { return null; }
  finally { await file.close(); }
}

async function recordedWorkspace(root: string, path: string, cwd: string) {
  const metadata = await readMetadata(root, path);
  if (metadata === null) return false;
  const recorded = metadata?.cwd;
  return recorded === undefined ? undefined : typeof recorded === "string" && isAbsolute(recorded) && sameWorkspace(recorded, cwd);
}

function cursorRoot(launch: Launch) {
  return realpath(resolve(launch.cwd, launchEnvironment(launch).CURSOR_CONFIG_DIR || join(homedir(), ".cursor")))
    .catch(() => undefined);
}

async function cursorSources(launch: Launch, ids: Set<string>, signal: AbortSignal): Promise<Transcript[]> {
  if (!ids.size) return [];
  const root = await cursorRoot(launch);
  if (!root) return [];
  const byId = new Map<string, Set<string>>();
  for (const bucket of await directoryEntries(root, join(root, "projects"))) {
    signal.throwIfAborted();
    if (!bucket.isDirectory()) continue;
    const base = join(root, "projects", bucket.name, "agent-transcripts");
    for (const entry of await directoryEntries(root, base)) {
      const stem = entry.isFile() && /\.jsonl$/iu.test(entry.name) ? entry.name.slice(0, -6) : "";
      const id = entry.isDirectory() ? entry.name : ids.has(stem) ? stem : uuidSuffix.exec(stem)?.[0];
      if (!id || !ids.has(id)) continue;
      const candidates = entry.isDirectory()
        ? (await directoryEntries(root, join(base, id)))
          .filter((child) => child.isFile() && /\.jsonl$/iu.test(child.name) &&
            (child.name.slice(0, -6) === id || uuidSuffix.exec(child.name.slice(0, -6))?.[0] === id))
          .map((child) => join(base, id, child.name))
        : [join(base, entry.name)];
      const paths = byId.get(id) ?? new Set<string>();
      for (const path of candidates) {
        const file = await transcriptFile(root, path);
        if (file) paths.add(file);
      }
      if (paths.size) byId.set(id, paths);
    }
  }
  const chatBuckets = (await directoryEntries(root, join(root, "chats"))).filter((entry) => entry.isDirectory());
  const result: Transcript[] = [];
  for (const [id, paths] of byId) {
    signal.throwIfAborted();
    // A duplicate transcript ID in two buckets has ambiguous file ownership.
    if (paths.size !== 1) continue;
    let matches = true;
    let workspaceVerified = false;
    for (const bucket of chatBuckets) {
      signal.throwIfAborted();
      const proof = await recordedWorkspace(root, join(root, "chats", bucket.name, id, "meta.json"), launch.cwd);
      if (proof === false) {
        matches = false;
        break;
      }
      workspaceVerified ||= proof === true;
    }
    if (matches) result.push({ id, files: [...paths], workspaceVerified });
  }
  return result;
}

export async function listCursorTerminalConversations(launch: Launch, signal: AbortSignal,
  selectedIds?: readonly string[], selection?: NativeHistorySelection): Promise<NativeConversation[]> {
  const root = await cursorRoot(launch);
  if (!root) return [];
  const requested = selectedIds ? new Set(selectedIds) : undefined;
  const metadata = new Map<string, NativeConversation>();
  const duplicates = new Set<string>();
  const chats = join(root, "chats");
  for (const bucket of await directoryEntries(root, chats)) {
    signal.throwIfAborted();
    if (!bucket.isDirectory()) continue;
    const directory = join(chats, bucket.name);
    for (const entry of await directoryEntries(root, directory)) {
      signal.throwIfAborted();
      const id = entry.name;
      if (!entry.isDirectory() || !safeId.test(id) || selection?.exclude?.has(id) || (requested && !requested.has(id))) continue;
      const folder = join(directory, id);
      const store = await transcriptFile(root, join(folder, "store.db"));
      if (!store) continue;
      if (metadata.has(id)) duplicates.add(id);
      const row = await readMetadata(root, join(folder, "meta.json"));
      if (!row || typeof row.cwd !== "string" || !isAbsolute(row.cwd) || !sameWorkspace(row.cwd, launch.cwd)) {
        duplicates.add(id);
        continue;
      }
      const info = await stat(store).catch(() => undefined);
      if (!info) continue;
      const stamp = typeof row.updatedAtMs === "number" ? new Date(row.updatedAtMs) : info.mtime;
      const createdAt = typeof row.createdAtMs === "number" ? historyTimestamp(row.createdAtMs / 1000) : undefined;
      metadata.set(id, {
        id, title: typeof row.title === "string" && row.title.trim() ? row.title.trim().slice(0, 180) : "Cursor CLI 会话",
        ...(createdAt && { createdAt }),
        updatedAt: Number.isFinite(stamp.getTime()) ? stamp.toISOString() : info.mtime.toISOString(),
      });
    }
  }
  return [...metadata.values()].filter(({ id }) => !duplicates.has(id))
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")).slice(0, selection?.limit ?? (requested?.size ?? 50));
}

function argumentValue(args: readonly string[], name: string): string | undefined {
  const position = args.findLastIndex((arg) => arg.split("=", 1)[0].replaceAll("_", "-") === name);
  if (position < 0) return;
  const equals = args[position].indexOf("=");
  const value = equals < 0 ? args[position + 1] : args[position].slice(equals + 1);
  return value && !value.startsWith("--") ? value : undefined;
}

async function antigravityLogs(root: string, logs: string) {
  for (const name of ["transcript_full", "transcript"]) {
    const path = await transcriptFile(root, join(logs, name + ".jsonl"));
    if (path) return [path];
  }
  for (const name of ["transcript_full", "transcript"]) {
    const chunks = join(logs, "chunks", name);
    const names = (await directoryEntries(root, chunks)).filter((entry) => entry.isFile() && /.+\.jsonl$/iu.test(entry.name))
      .map(({ name }) => name).sort((left, right) => chunkOrder.compare(left, right) || left.localeCompare(right));
    const files: string[] = [];
    for (const name of names) {
      const path = await transcriptFile(root, join(chunks, name));
      if (path) files.push(path);
    }
    if (files.length) return files;
  }
  return [];
}

async function antigravitySources(launch: Launch, ids: Set<string>, signal: AbortSignal): Promise<Transcript[]> {
  const base = await realpath(resolve(launch.cwd, argumentValue(launch.args, "--gemini-dir") ||
    launchEnvironment(launch).GEMINI_HOME || join(homedir(), ".gemini"))).catch(() => undefined);
  if (!base) return [];
  const appDirectory = argumentValue(launch.args, "--app-data-dir");
  const roots = appDirectory && isAbsolute(appDirectory)
    ? [await realpath(appDirectory).catch(() => undefined)]
    : await Promise.all((appDirectory ? [appDirectory] : ["antigravity-cli", "antigravity-acp"])
      .map((folder) => containedPath(base, resolve(base, folder))));
  const result: Transcript[] = [];
  for (const id of ids) {
    signal.throwIfAborted();
    const candidates: string[][] = [];
    for (const root of roots) {
      if (!root || await recordedWorkspace(root, join(root, "conversations", id + ".meta"), launch.cwd) === false) continue;
      const files = await antigravityLogs(root, join(root, "brain", id, ".system_generated", "logs"));
      if (files.length) candidates.push(files);
    }
    if (candidates.length === 1) result.push({ id, files: candidates[0], workspaceVerified: true });
  }
  return result;
}

function transcriptMessage(provider: AcpTranscriptProvider, row: Record<string, unknown>): NativeMessage | undefined {
  if (provider === "cursor") {
    const { role } = row;
    if (role !== "user" && role !== "assistant") return;
    const content = record(row.message).content ?? row.content;
    const text = Array.isArray(content) ? content.map(record).filter(({ type, text }) => type === "text" && typeof text === "string")
      .map(({ text }) => String(text)).join("\n") : content;
    if (typeof text === "string" && text.trim()) return { role, text, at: timestamp(row.timestamp) };
    return;
  }
  const { source, type, content } = row;
  if (typeof content !== "string" || !content.trim()) return;
  if (source === "MODEL" && type === "PLANNER_RESPONSE") return { role: "assistant", text: content, at: timestamp(row.created_at) };
  if ((source === "USER_EXPLICIT" || source === "USER") && (type === "USER_INPUT" || type === "REQUEST")) {
    const body = content.indexOf("<USER_REQUEST>");
    const start = body < 0 ? 0 : body + "<USER_REQUEST>".length;
    const end = body < 0 ? -1 : content.indexOf("</USER_REQUEST>", start);
    const text = content.slice(start, end < 0 ? undefined : end).trim();
    if (text) return { role: "user", text, at: timestamp(row.created_at) };
  }
}

function timestamp(value: unknown) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined;
}

async function* transcriptRows(path: string, signal: AbortSignal) {
  const stream = createReadStream(path, { encoding: "utf8", signal });
  let line = "";
  let oversized = false;
  for await (const chunk of stream) {
    const pieces = String(chunk).split("\n");
    for (let index = 0; index < pieces.length; index++) {
      const piece = pieces[index];
      if (!oversized) {
        oversized = line.length + piece.length > maxLineLength;
        line = oversized ? "" : line + piece;
      }
      if (index === pieces.length - 1) break;
      if (!oversized && line) yield line;
      line = "";
      oversized = false;
    }
  }
  if (!oversized && line) yield line;
}

async function readTranscript(launch: Launch, provider: AcpTranscriptProvider, source: Transcript, signal: AbortSignal,
  visit: (message: NativeMessage) => void): Promise<boolean> {
  let workspaceVerified = source.workspaceVerified;
  for (const file of source.files) {
    try {
      for await (const line of transcriptRows(file, signal)) {
        let row: Record<string, unknown>;
        try { row = record(JSON.parse(line)); } catch { continue; }
        if (typeof row.cwd === "string") {
          if (!isAbsolute(row.cwd) || !sameWorkspace(row.cwd, launch.cwd)) return false;
          workspaceVerified = true;
        }
        if (typeof row.sessionId === "string" && row.sessionId !== source.id) return false;
        const message = transcriptMessage(provider, row);
        if (message) visit(message);
      }
    } catch { return false; }
  }
  return !signal.aborted && workspaceVerified;
}

async function transcriptSources(launch: Launch, provider: AcpTranscriptProvider, listedSessionIds: readonly string[], signal: AbortSignal) {
  // Callers pass only IDs just validated by the provider's scoped session/list.
  const ids = new Set(listedSessionIds.filter((id) => safeId.test(id)));
  return provider === "cursor" ? cursorSources(launch, ids, signal) : antigravitySources(launch, ids, signal);
}

export async function searchAcpTranscriptFiles(launch: Launch, provider: AcpTranscriptProvider, listedSessionIds: readonly string[],
  signal: AbortSignal, matchLine: (line: NativeSearchLine) => ResumeSearchExcerpt | undefined): Promise<NativeResumeSearchHit[]> {
  const hits: NativeResumeSearchHit[] = [];
  const sources = await transcriptSources(launch, provider, listedSessionIds, signal);
  for (const source of sources) {
    if (signal.aborted) break;
    let hit: ResumeSearchExcerpt | undefined;
    const ok = await readTranscript(launch, provider, source, signal, ({ role, text }) => {
      if (role !== "system") hit = matchLine({ role, text }) ?? hit;
    });
    if (ok && hit) hits.push({ id: source.id, ...hit });
  }
  return hits;
}

export async function readAcpTranscriptHistory(launch: Launch, provider: AcpTranscriptProvider, id: string, signal: AbortSignal): Promise<NativeMessage[]> {
  const [source] = await transcriptSources(launch, provider, [id], signal);
  if (!source) return [];
  const messages: NativeMessage[] = [];
  let size = 0;
  let first = 0;
  let discarded = 0;
  const ok = await readTranscript(launch, provider, source, signal, (message) => {
    messages.push(message);
    size += message.text.length * 2 + 128;
    while (size > 12 * 1024 * 1024) {
      const bytes = messages[first++].text.length * 2 + 128;
      size -= bytes;
      discarded += bytes;
    }
    if (first >= 256 || discarded >= 2 * 1024 * 1024) {
      messages.splice(0, first);
      first = 0;
      discarded = 0;
    }
  });
  return ok ? messages.slice(first) : [];
}

export async function readAcpConversationPreview(launch: Launch, provider: AcpTranscriptProvider, id: string, signal: AbortSignal, fullPrompt = false) {
  const [source] = await transcriptSources(launch, provider, [id], signal);
  if (!source) return { recent: [] };
  const preview = createConversationPreview("", fullPrompt);
  const ok = await readTranscript(launch, provider, source, signal, (message) => preview.add(message));
  return ok ? preview.result : { recent: [] };
}

export async function findAcpConversationLogs(launch: Launch, provider: AcpTranscriptProvider, id: string, signal: AbortSignal) {
  const [source] = await transcriptSources(launch, provider, [id], signal);
  if (!source) return [];
  const logs = (await Promise.all(source.files.map(conversationLogIdentity))).filter((log) => log !== undefined);
  if (logs.length !== source.files.length || !await readTranscript(launch, provider, source, signal, () => {})) return [];
  const current = await Promise.all(source.files.map(conversationLogIdentity));
  return logs.every((log, index) => sameConversationLog(log, current[index])) ? logs : [];
}

export function reconcileAcpTranscriptHistory(transcript: NativeMessage[], replay: NativeMessage[]): NativeMessage[] {
  if (!transcript.length) return replay;
  const visible = replay.filter(({ role, timeline }) => !timeline && (role === "user" || role === "assistant"));
  if (!visible.length) return transcript;
  const matches = (left: NativeMessage, right: NativeMessage) => left.role === right.role && left.text.trim() === right.text.trim();
  const start = transcript.findIndex((row) => matches(row, visible[0]));
  if (start <= 0 || transcript.findLastIndex((row) => matches(row, visible[0])) !== start) return replay;
  // Keep ACP metadata and tools when the local file supplies a provable earlier prefix.
  const shared = transcript.slice(start);
  return shared.length <= visible.length && shared.every((row, index) => matches(row, visible[index]))
    ? [...transcript.slice(0, start), ...replay] : replay;
}
