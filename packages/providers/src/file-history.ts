import { createReadStream, realpathSync, type Stats } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { AcpHistory } from "./acp-history.js";
import { conversationLogIdentity, createConversationPreview, historyTimestamp, sameConversationLog, sameWorkspace, type NativeHistoryRow, type NativeHistorySelection, type NativeMessage, type NativeSearchLine } from "./history.js";
import { launchEnvironment, record, type Launch } from "./rpc.js";
import type { NativeResumeSearchHit, ResumeSearchExcerpt } from "@agentboard2/protocol";

function bucketName(cwd: string, provider: string): string {
  if (provider === "claude") return cwd.replace(/[^a-zA-Z0-9-]/gu, "-");
  const encoded = cwd.replace(/[/\\:]+/gu, "-").replace(/-+/gu, "-").replace(/^-|-$/gu, "");
  let prefix = "";
  for (const character of encoded) {
    if (Buffer.byteLength(prefix + character) > 180) break;
    prefix += character;
  }
  return prefix;
}

function textBlocks(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.map(record)
    .filter((part) => ["text", "input_text", "output_text"].includes(String(part.type)) && typeof part.text === "string")
    .map(({ text }) => String(text)).join("\n") : "";
}

function readTranscriptRow(history: AcpHistory, row: Record<string, unknown>, role: "user" | "assistant", content: unknown) {
  const timestamp = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : undefined;
  const meta = { _meta: { agentTimestampMs: timestamp } };
  const messageId = typeof row.uuid === "string" ? row.uuid : undefined;
  const add = (update: Record<string, unknown>) => history.observe(meta, update);
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content.map(record) : [];
  for (const block of blocks) {
    if (block.type === "tool_use" && role === "assistant" && typeof block.id === "string" && typeof block.name === "string") {
      const input = record(block.input);
      const path = input.file_path ?? input.path;
      const oldText = input.old_string ?? input.oldText;
      const newText = input.new_string ?? input.newText;
      const diff = typeof path === "string" && typeof oldText === "string" && typeof newText === "string"
        ? [{ type: "diff", path, oldText, newText }] : undefined;
      const execute = typeof input.command === "string" || /^(?:Bash|PowerShell|Shell)$/iu.test(block.name);
      add({ sessionUpdate: "tool_call", toolCallId: block.id, title: block.name, rawInput: input,
        kind: execute ? "execute" : diff ? "edit" : "other", status: "in_progress", content: diff });
    } else if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
      const output = textBlocks(block.content) || (row.toolUseResult ?? block.content);
      add({ sessionUpdate: "tool_call_update", toolCallId: block.tool_use_id,
        status: block.is_error === true ? "failed" : "completed", rawOutput: output,
        exitCode: record(row.toolUseResult).exitCode });
    } else if (block.type === "thinking" && typeof block.thinking === "string") {
      add({ sessionUpdate: "agent_thought_chunk", messageId, content: { type: "text", text: block.thinking } });
    } else if (["text", "input_text", "output_text"].includes(String(block.type)) && typeof block.text === "string") {
      add({ sessionUpdate: role === "user" ? "user_message_chunk" : "agent_message_chunk", messageId,
        content: { type: "text", text: block.text } });
    } else if (role === "user" && block.type === "image") {
      const source = record(block.source);
      if (source.type === "base64") add({ sessionUpdate: "user_message_chunk", messageId,
        content: { type: "image", mimeType: source.media_type, data: source.data } });
    }
  }
}

async function readCandidate(cwd: string, path: string, includeMessages: boolean, start = 0, end = 256 * 1024 - 1,
  search?: { signal: AbortSignal; observe(line: NativeSearchLine): void }) {
  const stream = createReadStream(path, { encoding: "utf8", start, end, signal: search?.signal });
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  let witnessed = false;
  let title = "";
  let firstUser = "";
  let createdAt: string | undefined;
  const history = includeMessages ? new AcpHistory() : undefined;
  const id = basename(path, ".jsonl");
  let partialLine = start > 0;
  try {
    for await (const line of reader) {
      if (partialLine) {
        partialLine = false;
        continue;
      }
      if (!line || line.length > (includeMessages || search ? 4 : 1) * 1024 * 1024) continue;
      let row;
      try { row = record(JSON.parse(line)); } catch { continue; }
      if (typeof row.sessionId === "string" && row.sessionId !== id) continue;
      if (typeof row.cwd === "string" && isAbsolute(row.cwd)) {
        if (!sameWorkspace(row.cwd, cwd)) return undefined;
        witnessed = true;
      }
      if (row.type === "summary" || row.type === "ai-title") {
        const text = row.summary ?? row.aiTitle;
        if (typeof text === "string") title = text.trim().slice(0, 180);
      }
      const nested = record(row.message);
      const role = row.role ?? nested.role ?? row.type;
      if (role !== "user" && role !== "assistant" || record(row.providerData).skipRun === true || row.isMeta === true || row.isSidechain === true) continue;
      const content = row.content ?? nested.content;
      const text = textBlocks(content).trim();
      if (search && text) search.observe({ role, text });
      if (role === "user" && !firstUser && text) {
        firstUser = text.slice(0, 400);
        createdAt = historyTimestamp(row.timestamp);
      }
      if (history) readTranscriptRow(history, row, role, content);
    }
    if (witnessed || start > 0) return { title: title || firstUser.slice(0, 180) || id, titleFromPreview: !title && !!firstUser,
      preview: firstUser || undefined, createdAt, history: history?.messages() };
  } catch { /* A provider may move or remove a transcript while listing it. */ }
  finally { reader.close(); stream.destroy(); }
  return undefined;
}

async function transcriptCandidates(launch: Launch, provider: string, selection?: NativeHistorySelection) {
  const { ids, exclude, signal } = selection ?? {};
  const env = launchEnvironment(launch);
  const claude = provider === "claude";
  const home = (claude ? env.CLAUDE_CONFIG_DIR : env.CODEBUDDY_CONFIG_DIR) ??
    join(homedir(), claude ? ".claude" : ".codebuddy");
  const root = await realpath(join(home, "projects")).catch(() => undefined);
  if (!root) return [];
  const names = [launch.cwd, launch.cwd.normalize("NFC")].map((cwd) => bucketName(cwd, provider).toLowerCase());
  const folders = (await readdir(root, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory() && names.some((name) => entry.name.toLowerCase().startsWith(name)));
  const candidates: { path: string; info: Stats; id: string }[] = [];
  let inspected = 0;
  for (const folder of selection ? folders : folders.slice(0, 80)) {
    signal?.throwIfAborted();
    const directory = join(root, folder.name);
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    const names = entries.flatMap((entry) => {
      if (!entry.isFile() || !/^[a-z0-9][a-z0-9_-]{0,255}\.jsonl$/iu.test(entry.name)) return [];
      const id = basename(entry.name, ".jsonl");
      return (!ids || ids.has(id)) && !exclude?.has(id) ? [{ id, name: entry.name }] : [];
    });
    for (let offset = 0; offset < names.length && (selection || inspected < 600); offset += 24) {
      signal?.throwIfAborted();
      const batch = names.slice(offset, offset + (selection ? 24 : Math.min(24, 600 - inspected)));
      inspected += batch.length;
      await Promise.all(batch.map(async ({ id, name }) => {
        try {
          const path = realpathSync(join(directory, name));
          const local = relative(root, path);
          if (!local || isAbsolute(local) || /^\.\.(?:$|[/\\])/u.test(local)) return;
          const info = await stat(path);
          if (info.isFile()) candidates.push({ path, info, id });
        } catch { /* The transcript is no longer available. */ }
      }));
    }
  }
  return candidates.sort((a, b) => b.info.mtimeMs - a.info.mtimeMs || a.path.localeCompare(b.path));
}

export async function fileConversations(launch: Launch, provider: string, selectedId?: string, includePreview = false,
  selection?: NativeHistorySelection): Promise<{
  conversations: NativeHistoryRow[];
  history?: NativeMessage[];
}> {
  const candidates = await transcriptCandidates(launch, provider, selectedId ? { ...selection, ids: new Set([selectedId]) } : selection);
  const conversations: NativeHistoryRow[] = [];
  const seen = new Set<string>();
  let history: NativeMessage[] | undefined;
  for (const { path, info, id } of candidates) {
    if (selection?.signal?.aborted && selection.onPartial && conversations.length) {
      selection.onPartial(selection.signal.reason);
      break;
    }
    selection?.signal?.throwIfAborted();
    if (seen.has(id)) continue;
    const candidate = await readCandidate(launch.cwd, path, false);
    if (!candidate) continue;
    seen.add(id);
    conversations.push({ id, title: candidate.title, updatedAt: info.mtime.toISOString(),
      ...(candidate.titleFromPreview && { titleFromPreview: true }),
      ...(candidate.createdAt && { createdAt: candidate.createdAt }),
      ...(includePreview && candidate.preview && { preview: candidate.preview }) });
    if (selectedId) {
      const start = Math.max(0, info.size - 12 * 1024 * 1024);
      const transcript = await readCandidate(launch.cwd, path, true, start, info.size - 1);
      if (transcript) history = transcript.history;
      else conversations.pop();
      break;
    }
    if (conversations.length >= (selection?.limit ?? 50)) break;
  }
  return { conversations, history };
}

export async function searchFileConversations(launch: Launch, provider: string, ids: readonly string[], signal: AbortSignal,
  matchLine: (line: NativeSearchLine) => ResumeSearchExcerpt | undefined): Promise<NativeResumeSearchHit[]> {
  const candidates = await transcriptCandidates(launch, provider, { ids: new Set(ids), signal });
  const seen = new Set<string>();
  const hits: NativeResumeSearchHit[] = [];
  for (const { path, info, id } of candidates) {
    if (signal.aborted) break;
    if (seen.has(id) || info.size === 0) continue;
    let hit: ResumeSearchExcerpt | undefined;
    const match = await readCandidate(launch.cwd, path, false, 0, info.size - 1, {
      signal,
      observe: (line) => { hit = matchLine(line) ?? hit; },
    });
    if (match && !signal.aborted) {
      seen.add(id);
      if (hit) hits.push({ id, ...hit });
    }
  }
  return hits;
}

export async function readFileConversationPreview(launch: Launch, provider: string, id: string, signal: AbortSignal, fullPrompt = false) {
  for (const { path, info } of await transcriptCandidates(launch, provider, { ids: new Set([id]), signal })) {
    if (signal.aborted) break;
    if (!info.size) continue;
    const preview = createConversationPreview("", fullPrompt);
    const row = await readCandidate(launch.cwd, path, false, 0, info.size - 1, {
      signal, observe: (message) => preview.add(message),
    });
    if (row && !signal.aborted) return preview.result;
  }
  return { recent: [] };
}

export async function findFileConversationLog(launch: Launch, provider: string, id: string, signal: AbortSignal) {
  const matches = [];
  for (const { path } of await transcriptCandidates(launch, provider, { ids: new Set([id]), signal })) {
    signal.throwIfAborted();
    const log = await conversationLogIdentity(path);
    if (log && await readCandidate(launch.cwd, path, false) &&
        sameConversationLog(log, await conversationLogIdentity(path))) matches.push(log);
    if (matches.length > 1) return [];
  }
  return matches;
}
