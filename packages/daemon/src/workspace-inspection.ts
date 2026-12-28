import { execFile } from "node:child_process";
import { lstat, mkdir, readdir, realpath, writeFile } from "node:fs/promises";
import { devNull } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { Results, WorkspaceChange, WorkspaceEntry } from "@agentboard2/protocol";

const run = promisify(execFile);
const gitReadTimeout = process.platform === "win32" ? 12_000 : 5000;
const localGitVariables = new Set([
  "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_GRAFT_FILE", "GIT_NAMESPACE", "GIT_PREFIX", "GIT_SHALLOW_FILE",
  "GIT_NO_REPLACE_OBJECTS", "GIT_REPLACE_REF_BASE", "GIT_CONFIG", "GIT_CONFIG_PARAMETERS",
]);

function isInside(relativePath: string) {
  return relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath);
}

export function inspectionPath(cwd: string, value: string) {
  if (isAbsolute(value) || value.includes("\0") || value.split(/[/\\]/u).some((name) => name.toLowerCase() === ".git")) {
    throw new Error("请选择当前工作区内的路径");
  }
  const path = resolve(cwd, value);
  if (!isInside(relative(cwd, path))) throw new Error("请选择当前工作区内的路径");
  return path;
}

export async function workspaceEntries(cwd: string, folder: string): Promise<Results["chat.workspace.entries"]> {
  const path = await realpath(inspectionPath(cwd, folder));
  inspectionPath(cwd, relative(cwd, path));
  const entries = (await readdir(path, { withFileTypes: true })).flatMap((entry): WorkspaceEntry[] => {
    if (entry.name.toLowerCase() === ".git" || !(entry.isDirectory() || entry.isFile())) return [];
    return [{ name: entry.name, path: relative(cwd, resolve(path, entry.name)).split(sep).join("/"), kind: entry.isDirectory() ? "directory" : "file" }];
  }).sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.kind === "directory" ? -1 : 1));
  return { entries: entries.slice(0, 300), truncated: entries.length > 300 };
}

export async function createWorkspaceEntry(cwd: string, folder: string, name: string, kind: WorkspaceEntry["kind"]): Promise<WorkspaceEntry> {
  if (!name || /[\u0000-\u001f<>:"/\\|?*]|[. ]$/u.test(name) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name)) {
    throw new Error("请输入有效的文件名或文件夹名");
  }
  const parent = await realpath(inspectionPath(cwd, folder));
  inspectionPath(cwd, relative(cwd, parent));
  const path = resolve(parent, name);
  const inner = relative(cwd, path);
  inspectionPath(cwd, inner);
  try {
    if (kind === "directory") await mkdir(path);
    else await writeFile(path, "", { flag: "wx" });
  } catch (error) {
    if (typeof error === "object" && error && "code" in error && error.code === "EEXIST") throw new Error("同名文件或文件夹已存在");
    throw error;
  }
  return { name, path: inner.split(sep).join("/"), kind };
}

type GitOperation = "commit" | "push" | "switch" | "remote-read";

function startGit(cwd: string, args: string[], config: string[], timeout: number, operation?: GitOperation) {
  return run("git", ["--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", `core.hooksPath=${devNull}`, ...config, ...args], {
      cwd, encoding: "utf8", timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => {
        const name = key.toUpperCase();
        return !localGitVariables.has(name) && !/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/u.test(name);
      })), GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C", ...((operation === "push" || operation === "switch" || operation === "remote-read") && {
        GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never",
      }), ...(operation === "remote-read" && { GIT_ALLOW_PROTOCOL: "http:https:ssh" }), ...(operation === "push" && { GIT_ALLOW_PROTOCOL: "file:git:http:https:ssh" }) },
  });
}

export async function git(cwd: string, args: string[], config: string[] = [], emptyMatches = false, input?: string, timeout = gitReadTimeout,
  operation?: GitOperation): Promise<string> {
  try {
    const command = startGit(cwd, args, config, timeout, operation);
    if (input !== undefined && command.child.stdin) {
      command.child.stdin.on("error", () => {});
      command.child.stdin.end(input);
    }
    const result = await command;
    return result.stdout;
  } catch (error) {
    if (emptyMatches && typeof error === "object" && error && "code" in error && error.code === 1) return "";
    if (typeof error === "object" && error && "stderr" in error && /not a git repository/u.test(String(error.stderr))) {
      throw new Error("当前目录没有 Git 仓库");
    }
    const stderr = typeof error === "object" && error && "stderr" in error ? String(error.stderr) : "";
    const stdout = typeof error === "object" && error && "stdout" in error ? String(error.stdout) : "";
    if (operation === "commit") {
      if (/identity unknown|unable to auto-detect email|empty ident/i.test(stderr)) throw new Error("请先在电脑上配置 Git 用户名和邮箱");
      if (/failed to sign|gpg failed/i.test(stderr)) throw new Error("Git 提交签名失败，请检查电脑上的签名设置");
      if (/cannot lock ref|is at .* but expected|verifying symref/i.test(stderr)) throw new Error("电脑上的分支已变化，请刷新后再提交");
      throw new Error("无法提交暂存的文件，请在电脑上检查仓库状态");
    }
    if (operation === "push") {
      if (/non-fast-forward|fetch first|rejected.*stale/i.test(stdout + "\n" + stderr)) throw new Error("远端分支已更新，请先同步再推送");
      if (/authentication failed|permission denied|could not read username|terminal prompts disabled|repository not found/i.test(stderr)) {
        throw new Error("当前电脑的 Git 凭据无法访问此远端");
      }
      if (typeof error === "object" && error && "killed" in error && error.killed) throw new Error("推送超时，结果未确认。请先刷新远端状态");
      throw new Error("Git 推送失败，请刷新状态并检查远端连接");
    }
    if (operation === "switch") {
      if (/already (?:checked out|used by worktree)/iu.test(stderr)) throw new Error("目标分支已在另一个工作树检出");
      if (/would be overwritten|please commit your changes|unmerged files/iu.test(stderr)) {
        throw new Error("本地文件会被覆盖，请先处理工作区改动");
      }
      if (/index\.lock|unable to create .*\.lock/iu.test(stderr)) throw new Error("电脑上正有另一项 Git 操作，请稍后再试");
      if (typeof error === "object" && error && "killed" in error && error.killed) throw new Error("切换分支超时，请刷新工作区状态");
      throw new Error("无法切换分支，请在电脑上检查 Git 状态");
    }
    if (typeof error === "object" && error && "killed" in error && error.killed) throw new Error("Git 操作超时，请刷新工作区状态");
    throw new Error("无法读取工作区的 Git 状态或差异");
  }
}

export async function withVerifiedBranch<T>(cwd: string, ref: string, head: string, work: () => Promise<T>): Promise<T> {
  const command = startGit(cwd, ["update-ref", "--stdin"], [], gitReadTimeout + 45000, "switch");
  const input = command.child.stdin!;
  input.on("error", () => {});
  const ended = command.then(() => undefined, () => undefined);
  const prepared = new Promise<boolean>((resolve) => {
    let received = "";
    command.child.stdout?.on("data", (chunk: Buffer | string) => {
      received += chunk.toString();
      if (/prepare: ok\r?\n/u.test(received)) resolve(true);
    });
  });
  // Prepare locks the ref even though the transaction only verifies it. Abort releases it without writing.
  input.write(`start\noption no-deref\nverify ${ref} ${head}\nprepare\n`);
  try {
    if (!await Promise.race([prepared, ended.then(() => false)])) throw new Error("目标分支已变化，请重新打开分支列表");
    return await work();
  } finally {
    input.end("abort\n");
    await ended;
  }
}

export async function gitFilters(cwd: string) {
  const matches = await git(cwd, ["config", "--null", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|smudge|process|required)$"], [], true);
  const keys = [...new Set(matches.split("\0").filter(Boolean))];
  const drivers = new Set(keys.map((key) => key.slice("filter.".length, key.lastIndexOf("."))));
  const config = keys.flatMap((key) =>
    ["-c", `${key}=${key.endsWith(".required") ? "false" : ""}`]);
  return { drivers, config };
}

async function readOnlyGitConfig(cwd: string) {
  return (await gitFilters(cwd)).config;
}

export async function worktreeRoot(cwd: string) {
  const root = await realpath((await git(cwd, ["rev-parse", "--show-toplevel"])).replace(/\r?\n$/u, ""));
  if (!isInside(relative(root, cwd))) throw new Error("此仓库的工作树不包含当前目录");
  return root;
}

const busyGitRoots = new Set<string>();
const busyBranchStores = new Set<string>();

export async function withWorkspaceGitWrite<T>(cwd: string, work: (root: string) => Promise<T>, options?: { checkout?: boolean }): Promise<T> {
  const root = await worktreeRoot(cwd);
  const keyFor = (path: string) => process.platform === "win32" ? path.toLowerCase() : path;
  const key = keyFor(root);
  const common = options?.checkout ? keyFor(await realpath((await git(root,
    ["rev-parse", "--path-format=absolute", "--git-common-dir"])).replace(/\r?\n$/u, ""))) : undefined;
  if (busyGitRoots.has(key)) throw new Error("该工作区正在处理另一项 Git 操作");
  if (common && busyBranchStores.has(common)) throw new Error("此仓库的另一个工作树正在切换分支");
  busyGitRoots.add(key);
  if (common) busyBranchStores.add(common);
  try { return await work(root); }
  finally { busyGitRoots.delete(key); if (common) busyBranchStores.delete(common); }
}

async function readWorkspaceStatus(cwd: string, knownRoot?: string) {
  const [root, config] = await Promise.all([knownRoot ?? worktreeRoot(cwd), readOnlyGitConfig(cwd)]);
  const scope = relative(root, cwd).split(sep).join("/");
  const prefix = scope ? `${scope}/` : "";
  const [branchLine, ...records] = (await git(cwd, ["status", "--porcelain=v1", "--branch", "-z", "--untracked-files=all", "--", "."], config)).split("\0");
  const branch = branchLine.slice(3).replace(/^No commits yet on /u, "").split("...")[0];
  const changes: WorkspaceChange[] = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    const [index, worktree] = record;
    const path = record.slice(3);
    const previous = /[RC]/u.test(index + worktree) ? records[++i] : undefined;
    if (!path.startsWith(prefix)) continue;
    changes.push({ path: path.slice(prefix.length), index, worktree,
      previousPath: previous?.startsWith(prefix) ? previous.slice(prefix.length) : undefined });
  }
  return { branch, changes, root, prefix, config, unborn: branchLine.startsWith("## No commits yet on ") };
}

export async function workspaceStatus(cwd: string): Promise<Results["chat.workspace.status"]> {
  const { branch, changes } = await readWorkspaceStatus(cwd);
  return { branch, changes: changes.slice(0, 300), truncated: changes.length > 300 };
}

export async function workspaceDiff(cwd: string, path: string, staged: boolean, previousPath?: string): Promise<Results["chat.workspace.diff"]> {
  inspectionPath(cwd, path);
  if (previousPath) inspectionPath(cwd, previousPath);
  await worktreeRoot(cwd);
  const config = await readOnlyGitConfig(cwd);
  const paths = previousPath ? [previousPath, path] : [path];
  const text = await git(cwd, ["diff", "--no-ext-diff", "--no-textconv", "--relative", ...(staged ? ["--cached"] : []), "--", ...paths], config);
  return { text: text.slice(0, 120_000), truncated: text.length > 120_000 };
}

export async function workspaceStage(cwd: string, action: "stage" | "unstage", path?: string): Promise<Results["chat.workspace.stage"]> {
  return withWorkspaceGitWrite(cwd, (root) => stageWorkspace(cwd, root, action, path));
}

async function stageWorkspace(cwd: string, knownRoot: string, action: "stage" | "unstage", path?: string): Promise<Results["chat.workspace.stage"]> {
  if (path) inspectionPath(cwd, path);
  const { changes, unborn, root, prefix, config } = await readWorkspaceStatus(cwd, knownRoot);
  const selected = changes.filter((row) => (!path || row.path === path) && !/^(?:DD|AU|UD|UA|DU|AA|UU)$/u.test(row.index + row.worktree) &&
    (action === "stage" ? row.worktree !== " " : row.index !== " " && row.index !== "?"));
  if (!selected.length) return { updated: false };
  const paths = [...new Set(selected.flatMap((row) => row.previousPath && (action === "stage" ? row.worktree === "R" : row.index === "R")
    ? [row.path, row.previousPath] : [row.path]))];
  for (const name of paths) {
    const file = inspectionPath(cwd, name);
    // Git reports removed paths too, so check their nearest existing parent.
    let parent = resolve(file, "..");
    while (true) {
      try { inspectionPath(cwd, relative(cwd, await realpath(parent))); break; }
      catch (error) {
        if (!(typeof error === "object" && error && "code" in error && error.code === "ENOENT")) throw error;
        if (parent === cwd) throw error;
        parent = resolve(parent, "..");
      }
    }
    if (action === "stage") {
      const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
      if (stat && !stat.isFile() && !stat.isSymbolicLink()) throw new Error("请在电脑上处理仓库中的目录或子模块更改");
    }
  }

  const input = paths.map((name) => prefix + name).join("\0") + "\0";
  if (action === "stage") {
    const attributes = (await git(root, ["check-attr", "--stdin", "-z", "filter"], [], false, input)).split("\0");
    for (let i = 2; i < attributes.length; i += 3) {
      if (!["unspecified", "unset"].includes(attributes[i])) throw new Error("这些文件需要 Git 转换过滤器，请在电脑上暂存");
    }
  }
  const command = action === "stage" ? ["add", "-A"] : unborn ? ["rm", "--cached", "-f"] : ["restore", "--staged"];
  await git(root, [...command, "--pathspec-from-file=-", "--pathspec-file-nul"], config, false, input, 30_000);
  return { updated: true };
}
