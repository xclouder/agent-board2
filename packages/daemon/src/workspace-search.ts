import { spawn } from "node:child_process";
import { binPathFor } from "@vscode/ripgrep-universal";
import type { Results, WorkspaceSearchHit } from "@agentboard2/protocol";

const binary = binPathFor({ os: process.platform, arch: process.arch });
const base = ["--no-config", "--hidden", "--glob", "!.git"];

function records(cwd: string, args: string[], delimiter: string, signal: AbortSignal, accept: (record: string) => boolean) {
  return new Promise<boolean>((done, fail) => {
    const child = spawn(binary, [...base, ...args], { cwd, windowsHide: true, signal, stdio: ["ignore", "pipe", "ignore"] });
    let remainder = "";
    let limited = false;
    const timeout = setTimeout(() => {
      child.kill();
      fail(new Error("工作区搜索超时"));
    }, 12_000);
    timeout.unref();
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (limited) return;
      const lines = (remainder + chunk).split(delimiter);
      remainder = lines.pop() ?? "";
      for (const line of lines) {
        if (accept(line)) {
          limited = true;
          child.kill();
          break;
        }
      }
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      fail(signal.aborted ? signal.reason : new Error("无法启动文件搜索", { cause: error }));
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (signal.aborted) fail(signal.reason);
      else if (limited || code === 0 || code === 1) done(limited);
      else fail(new Error("无法搜索工作区文件"));
    });
  });
}

function relativePath(path: string) {
  return (process.platform === "win32" ? path.replaceAll("\\", "/") : path).replace(/^\.\//u, "");
}

const inventoryArgs = ["--files", "--null", "--no-ignore", "--threads", "2", "."];
type Inventory = { files: Set<string>; partial: boolean };
type InventoryEntry = { read: Promise<Inventory>; fresh: boolean; expires?: number };
const inventories = new Map<string, InventoryEntry>();

function trimFileInventories() {
  if (inventories.size <= 4) return;
  for (const [path, entry] of inventories) {
    if (entry.expires === undefined) continue;
    inventories.delete(path);
    if (inventories.size <= 4) break;
  }
}

function fileInventory(cwd: string, fresh: boolean): Promise<Inventory> {
  const cached = inventories.get(cwd);
  if (cached && cached.expires === undefined) {
    if (!fresh || cached.fresh) return cached.read;
    const next = () => fileInventory(cwd, true);
    return cached.read.then(next, next);
  }
  if (!fresh && cached?.expires && cached.expires > Date.now()) return cached.read;
  const files = new Set<string>();
  let size = 0;
  // The walk is shared by all peers looking at this worktree; records owns its timeout.
  const read = records(cwd, inventoryArgs, "\0", new AbortController().signal, (name) => {
    files.add(relativePath(name));
    size += name.length;
    return files.size >= 65_536 || size >= 2_000_000;
  }).then((partial) => {
    entry.expires = Date.now() + 1200;
    trimFileInventories();
    return { files, partial };
  }, (error: unknown) => {
    if (inventories.get(cwd) === entry) inventories.delete(cwd);
    throw error;
  });
  const entry: InventoryEntry = { read, fresh };
  inventories.delete(cwd);
  inventories.set(cwd, entry);
  trimFileInventories();
  return read;
}

/** Resolve transcript candidates against the workspace inventory, without using them as filesystem paths. */
export async function workspaceFileLinks(cwd: string, paths: string[], signal: AbortSignal, fresh = false): Promise<Results["chat.workspace.fileLinks"]> {
  const requested = new Set(paths.filter((path) => !/[\\:\x00-\x1f\x7f]/u.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== ".." && !/^\.git[. ]*$/iu.test(part))));
  if (!requested.size) return { files: [] };
  signal.throwIfAborted();
  const { files, partial } = await fileInventory(cwd, fresh);
  signal.throwIfAborted();
  const confirmed = new Set([...requested].filter((path) => files.has(path)));
  if (partial && confirmed.size < requested.size) {
    await records(cwd, inventoryArgs, "\0", signal, (name) => {
      const path = relativePath(name);
      if (requested.has(path)) confirmed.add(path);
      return confirmed.size === requested.size;
    });
  }
  return { files: [...requested].filter((path) => confirmed.has(path)) };
}

type MatchRecord = { type: string; data?: { path?: { text?: string }; lines?: { text?: string }; line_number?: number;
  submatches?: Array<{ start: number; end: number }> } };

export async function searchWorkspace(cwd: string, query: string, signal: AbortSignal): Promise<Results["chat.workspace.search"]> {
  const paths: string[] = [];
  const files = new Map<string, WorkspaceSearchHit[]>();
  const lower = query.toLowerCase();
  let hits = 0;
  const [pathLimit, contentLimit] = await Promise.all([
    records(cwd, ["--files", "--null", "."], "\0", signal, (name) => {
      const path = relativePath(name);
      if (!path.toLowerCase().includes(lower)) return false;
      paths.push(path);
      return paths.length >= 40;
    }),
    records(cwd, ["--json", "--line-number", "--ignore-case", "--fixed-strings", "--max-count", "4",
      "--max-filesize", "100000", "--max-columns", "800", "--", query, "."], "\n", signal, (line) => {
      let row: MatchRecord;
      try { row = JSON.parse(line) as MatchRecord; }
      catch { return false; }
      const { data } = row;
      const key = data?.path?.text;
      const source = data?.lines?.text;
      const at = data?.submatches?.[0];
      if (row.type !== "match" || !data?.line_number || !key || !source || !at) return false;
      const path = relativePath(key);
      const bytes = Buffer.from(source);
      const column = bytes.subarray(0, at.start).toString("utf8").length;
      const length = bytes.subarray(at.start, at.end).toString("utf8").length;
      const snippetStart = Math.max(0, column - 48);
      const text = source.replace(/\r?\n$/u, "");
      const group = files.get(path) ?? [];
      group.push({ line: data.line_number, column, length, text: text.slice(snippetStart, snippetStart + 300),
        ...(snippetStart ? { snippetStart } : {}) });
      files.set(path, group);
      return ++hits >= 60;
    }),
  ]);
  return { paths, files: Array.from(files, ([path, hits]) => ({ path, hits })), truncated: pathLimit || contentLimit };
}
