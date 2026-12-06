import { createReadStream, realpathSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { compactHistory, sameWorkspace, type NativeMessage } from "./history.js";
import { launchEnvironment, record, type Launch } from "./rpc.js";
import type { NativeConversation } from "@agentboard2/protocol";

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

async function readCandidate(cwd: string, path: string, includeMessages: boolean, start = 0, end = 256 * 1024 - 1) {
  const stream = createReadStream(path, { encoding: "utf8", start, end });
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  let witnessed = false;
  let title = "";
  let firstUser = "";
  const history: NativeMessage[] = [];
  const id = basename(path, ".jsonl");
  let partialLine = start > 0;
  try {
    for await (const line of reader) {
      if (partialLine) {
        partialLine = false;
        continue;
      }
      if (!line || line.length > 1024 * 1024) continue;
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
      if (role !== "user" && role !== "assistant" || record(row.providerData).skipRun === true || row.isMeta === true) continue;
      const text = textBlocks(row.content ?? nested.content).trim();
      if (!text) continue;
      if (role === "user" && !firstUser) firstUser = text.slice(0, 180);
      if (includeMessages) {
        history.push({ role, text: text.slice(0, 16_000) });
        if (history.length > 100) history.shift();
      }
    }
    if (witnessed || start > 0) return { title: title || firstUser || id, history: compactHistory(history) };
  } catch { /* A provider may move or remove a transcript while listing it. */ }
  finally { reader.close(); stream.destroy(); }
  return undefined;
}

export async function fileConversations(launch: Launch, provider: string, selectedId?: string): Promise<{
  conversations: NativeConversation[];
  history?: NativeMessage[];
}> {
  const env = launchEnvironment(launch);
  const claude = provider === "claude";
  const home = (claude ? env.CLAUDE_CONFIG_DIR : env.CODEBUDDY_CONFIG_DIR) ??
    join(homedir(), claude ? ".claude" : ".codebuddy");
  const root = join(home, "projects");
  const names = [launch.cwd, launch.cwd.normalize("NFC")].map((cwd) => bucketName(cwd, provider).toLowerCase());
  const folders = (await readdir(root, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory() && names.some((name) => entry.name.toLowerCase().startsWith(name))).slice(0, 80);
  const files = (await Promise.all(folders.map(async (folder) => {
    const directory = join(root, folder.name);
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    return entries.filter((entry) => entry.isFile() && /^[a-z0-9][a-z0-9_-]{0,255}\.jsonl$/iu.test(entry.name) &&
      (selectedId === undefined || entry.name === selectedId + ".jsonl"))
      .map((entry) => join(directory, entry.name));
  }))).flat();
  const candidates = await Promise.all(files.slice(0, 600).map(async (path) => ({ path, info: await stat(path).catch(() => undefined) })));
  const conversations: NativeConversation[] = [];
  let history: NativeMessage[] | undefined;
  for (const { path, info } of candidates.sort((a, b) => (b.info?.mtimeMs ?? 0) - (a.info?.mtimeMs ?? 0))) {
    if (!info?.isFile()) continue;
    try {
      const local = relative(realpathSync(root), realpathSync(path));
      if (!local || isAbsolute(local) || /^\.\.(?:$|[/\\])/u.test(local)) continue;
    } catch { continue; }
    const candidate = await readCandidate(launch.cwd, path, false);
    if (!candidate) continue;
    const id = basename(path, ".jsonl");
    if (conversations.some((item) => item.id === id)) continue;
    conversations.push({ id, title: candidate.title, updatedAt: info.mtime.toISOString() });
    if (selectedId) {
      const start = Math.max(0, info.size - 12 * 1024 * 1024);
      const transcript = await readCandidate(launch.cwd, path, true, start, info.size - 1);
      if (transcript) history = transcript.history;
      else conversations.pop();
      break;
    }
    if (conversations.length === 50) break;
  }
  return { conversations, history };
}
