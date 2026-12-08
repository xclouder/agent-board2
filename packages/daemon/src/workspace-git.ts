import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, relative, resolve, sep } from "node:path";
import { validWorkspaceBranchName } from "@agentboard2/protocol";
import type { Params, Results, WorkspaceBranchChange, WorkspaceGitActions, WorkspaceGitDestination } from "@agentboard2/protocol";
import { git, gitFilters, inspectionPath, withVerifiedBranch, withWorkspaceGitWrite, worktreeRoot } from "./workspace-inspection.js";

const heads = "refs/heads/";
const remoteRefs = "refs/remotes/";
const originHead = "refs/remotes/origin/HEAD";
const baseRefs = ["refs/remotes/origin/main", "refs/remotes/origin/master", heads + "main", heads + "master"];
const diffFlags = ["--no-ext-diff", "--no-textconv", "--relative", "--find-renames", "--ignore-submodules=none", "--submodule=short"];
const fileOrder = new Intl.Collator("en", { numeric: true });
const mutationTimeout = 30_000;
type Checkout = { branch?: string; head?: string };
type RemotePlan = { destination: WorkspaceGitDestination; ahead: number; behind: number;
  url: string; fetchSpecs: string[]; hasUpstream: boolean };
class GitPushConfigurationError extends Error {}

async function checkout(root: string): Promise<Checkout> {
  const [ref, head] = await Promise.all([
    git(root, ["symbolic-ref", "--quiet", "HEAD"], [], true),
    git(root, ["rev-parse", "--verify", "--quiet", "HEAD"], [], true),
  ]);
  return { branch: ref.startsWith(heads) ? ref.trim().slice(heads.length) : undefined, head: head.trim() || undefined };
}

function scopePrefix(root: string, cwd: string) {
  const inner = relative(root, cwd).split(sep).join("/");
  return inner ? inner + "/" : "";
}

async function hasPendingOperation(root: string) {
  const markers = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-apply", "rebase-merge", "sequencer", "BISECT_START"];
  const paths = await git(root, ["rev-parse", ...markers.flatMap((marker) => ["--git-path", marker])]);
  return paths.trimEnd().split(/\r?\n/u).some((path) => existsSync(resolve(root, path)));
}

async function staged(root: string, cwd: string): Promise<Pick<WorkspaceGitActions, "stagedCount" | "stagedTree" | "blocked">> {
  const prefix = scopePrefix(root, cwd);
  const paths = (await git(root, ["diff", "--cached", "--name-only", "--no-renames", "-z", "--"])).split("\0").filter(Boolean);
  const stagedCount = paths.filter((path) => path.startsWith(prefix)).length;
  if (!stagedCount) return { stagedCount };
  if (stagedCount !== paths.length) return { stagedCount, blocked: "仓库还有其他目录已暂存的文件，请先在电脑上处理" };
  if (await hasPendingOperation(root)) return { stagedCount, blocked: "请先在电脑上完成当前 Git 操作" };
  try {
    return { stagedCount, stagedTree: (await git(root, ["write-tree"])).trim() };
  } catch {
    return { stagedCount, blocked: "暂存区包含未解决的冲突或无法读取，请先检查仓库" };
  }
}

async function remotePlan(root: string, { branch, head }: Checkout): Promise<RemotePlan | undefined> {
  if (!branch || !head) return;
  const [refs, remotes, branchPushSetting, defaultPushSetting] = await Promise.all([
    git(root, ["for-each-ref", "--format=%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(push)%00%(push:remotename)%00%(push:remoteref)", heads + branch]),
    git(root, ["remote"]),
    git(root, ["config", "--get", `branch.${branch}.pushRemote`], [], true),
    git(root, ["config", "--get", "remote.pushDefault"], [], true),
  ]);
  const names = remotes.trim().split(/\r?\n/u).filter(Boolean);
  if (!names.length) return;
  const [upstreamRef, upstreamRemote, upstreamTarget, pushRef, pushRemote, pushTarget] = refs.trimEnd().split("\0");
  const remote = branchPushSetting.trim() || defaultPushSetting.trim() || [upstreamRemote, "origin"].find((name) => names.includes(name))
    || (names.length === 1 ? names[0] : "");
  if (!remote || !names.includes(remote) || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/u.test(remote)) {
    throw new GitPushConfigurationError("请先在电脑上为当前分支配置推送远端");
  }
  const target = remote === pushRemote && pushTarget?.startsWith(heads) ? pushTarget
    : remote === upstreamRemote && upstreamTarget?.startsWith(heads) ? upstreamTarget : heads + branch;
  const remoteBranch = target.slice(heads.length);
  const trackingRef = remote === pushRemote && target === pushTarget && pushRef ? pushRef
    : remote === upstreamRemote && target === upstreamTarget && upstreamRef ? upstreamRef : `refs/remotes/${remote}/${remoteBranch}`;
  const [urls, upstreamHead, fetch] = await Promise.all([
    git(root, ["remote", "get-url", "--push", "--all", remote]),
    git(root, ["rev-parse", "--verify", "--quiet", trackingRef], [], true),
    git(root, ["config", "--get-all", `remote.${remote}.fetch`], [], true),
  ]);
  const pushUrls = urls.trimEnd().split(/\r?\n/u);
  if (pushUrls.length !== 1 || !pushUrls[0]) throw new GitPushConfigurationError("此远端有多个推送地址，请在电脑上选择目标");
  const [url] = pushUrls;
  const fetchSpecs = fetch.trimEnd().split(/\r?\n/u).filter(Boolean);
  const upstreamId = upstreamHead.trim();
  const counts = upstreamId ? (await git(root, ["rev-list", "--left-right", "--count", head + "..." + upstreamId])).trim().split(/\s+/u) : [];
  return {
    destination: { remote, branch: remoteBranch, tracking: Boolean(upstreamId),
      token: createHash("sha256").update(JSON.stringify([remote, target, url, fetchSpecs])).digest("hex") },
    ahead: Number(counts[0]) || 0, behind: Number(counts[1]) || 0,
    url, fetchSpecs, hasUpstream: Boolean(upstreamRef),
  };
}

export async function workspaceGitActions(cwd: string): Promise<WorkspaceGitActions> {
  const root = await worktreeRoot(cwd);
  const [current, index] = await Promise.all([checkout(root), staged(root, cwd)]);
  const state = { ...current, ...index, ahead: 0, behind: 0 };
  try {
    const remote = await remotePlan(root, current);
    return remote ? { ...state, ahead: remote.ahead, behind: remote.behind, destination: remote.destination } : state;
  } catch (error) {
    if (error instanceof GitPushConfigurationError) return { ...state, remoteIssue: error.message };
    throw error;
  }
}

export async function workspaceCommit(cwd: string, input: Params<"chat.workspace.commit">): Promise<Results["chat.workspace.commit"]> {
  return withWorkspaceGitWrite(cwd, async (root) => {
    const { branch, head } = await checkout(root);
    if (!branch || branch !== input.branch || head !== input.head) throw new Error("分支已变化，请刷新后再提交");
    if (await hasPendingOperation(root)) throw new Error("请先在电脑上完成当前 Git 操作");
    const tree = (await git(root, ["write-tree"], [], false, undefined, mutationTimeout, "commit")).trim();
    if (tree !== input.tree) throw new Error("暂存内容已变化，请刷新后再提交");
    const paths = (head
      ? await git(root, ["diff-tree", "--no-commit-id", "--name-only", "--no-renames", "-r", "-z", head, tree])
      : await git(root, ["ls-tree", "-r", "--name-only", "-z", tree])).split("\0").filter(Boolean);
    if (!paths.length) throw new Error("没有可以提交的暂存文件");
    if (paths.some((path) => !path.startsWith(scopePrefix(root, cwd)))) throw new Error("仓库还有其他目录已暂存的文件，请先在电脑上处理");
    const sign = (await git(root, ["config", "--type=bool", "--get", "commit.gpgSign"], [], true)).trim() === "true";
    const id = (await git(root, ["commit-tree", tree, ...(head ? ["-p", head] : []), ...(sign ? ["-S"] : []), "-F", "-"],
      [], false, input.message + "\n", mutationTimeout, "commit")).trim();
    const beforeWrite = await checkout(root);
    if (beforeWrite.branch !== branch || beforeWrite.head !== head) throw new Error("分支已变化，请刷新后再提交");
    await git(root, ["update-ref", "-m", "commit: " + input.message.split("\n", 1)[0].slice(0, 150), heads + branch, id, head ?? ""],
      [], false, undefined, mutationTimeout, "commit");
    return { id };
  });
}

export async function workspacePush(cwd: string, input: Params<"chat.workspace.push">): Promise<Results["chat.workspace.push"]> {
  return withWorkspaceGitWrite(cwd, async (root) => {
    const { branch, head } = await checkout(root);
    if (!branch || branch !== input.branch || head !== input.head) throw new Error("分支已变化，请刷新后再推送");
    const plan = await remotePlan(root, { branch, head });
    if (!plan || plan.destination.token !== input.destination) throw new Error("推送目标已变化，请刷新后再推送");
    if (plan.behind) throw new Error("远端分支已更新，请在电脑上同步后再推送");
    const { remote, branch: remoteBranch } = plan.destination;
    const alias = `agentboard2-${randomUUID()}`;
    // Pin the push URL and use the original fetch mappings to record the pushed ref locally.
    const config = ["-c", `remote.${alias}.url=${plan.url}`, "-c", `remote.${alias}.pushurl=${plan.url}`,
      ...plan.fetchSpecs.flatMap((spec) => ["-c", `remote.${alias}.fetch=${spec}`])];
    await git(root, ["push", "--porcelain", "--no-verify", "--no-follow-tags", "--no-recurse-submodules", "--",
      alias, head + ":" + heads + remoteBranch], config, false, undefined, 120_000, "push");
    if (plan.hasUpstream) return { tracking: true };
    try {
      await git(root, ["branch", `--set-upstream-to=${remote}/${remoteBranch}`, "--", branch]);
      return { tracking: true };
    } catch { return { tracking: false }; }
  });
}

export async function workspaceHistory(cwd: string): Promise<Results["chat.workspace.history"]> {
  const root = await worktreeRoot(cwd);
  const { head } = await checkout(root);
  if (!head) return [];
  const fields = (await git(root, ["log", "-z", "--max-count=30", "--format=%H%x00%s%x00%an%x00%aI", head, "--"])).split("\0");
  const commits: Results["chat.workspace.history"] = [];
  for (let index = 0; index + 3 < fields.length; index += 4) {
    const [id, subject, author, date] = fields.slice(index, index + 4);
    commits.push({ id, subject: subject.slice(0, 300), author: author.slice(0, 160), date });
  }
  return commits;
}

async function localBranches(root: string, details = false): Promise<Results["chat.workspace.branches"]["branches"]> {
  const format = "%(refname:lstrip=2)%00%(objectname)" + (details ? "%00%(worktreepath)%00%(committerdate:unix)" : "");
  const output = await git(root, ["for-each-ref", `--format=${format}`, "--sort=refname", heads]);
  return output.split(/\r?\n/u).filter(Boolean).map((row) => {
    const [name, head, path, date] = row.split("\0");
    return { name, head, ...(path && relative(root, path) ? { occupiedPath: path } : {}), ...(Number(date) > 0 ? { committedAt: Number(date) * 1000 } : {}) };
  });
}

async function workspaceRemoteBranches(root: string) {
  const [output, configured] = await Promise.all([
    git(root, ["for-each-ref", "--format=%(refname:lstrip=2)%00%(objectname)%00%(symref)", "--sort=refname", remoteRefs]),
    git(root, ["remote"]),
  ]);
  const names = configured.split(/\r?\n/u).filter(Boolean).sort((a, b) => b.length - a.length);
  return output.split(/\r?\n/u).flatMap((row) => {
    const [name, head, symbolic] = row.split("\0");
    const remote = head && !symbolic && names.find((remote) => name.startsWith(`${remote}/`));
    const localName = remote ? name.slice(remote.length + 1) : "";
    return validWorkspaceBranchName(localName) && validWorkspaceBranchName(name) ? [{ name, localName, head }] : [];
  });
}

export async function workspaceIdentity(cwd: string): Promise<Results["chat.workspace.identity"]> {
  const root = await worktreeRoot(cwd).catch((error: unknown) => {
    if (error instanceof Error && error.message === "当前目录没有 Git 仓库") return undefined;
    throw error;
  });
  if (!root) return { kind: "folder", path: cwd, name: basename(cwd) || cwd };
  const [current, metadata] = await Promise.all([
    checkout(root), git(root, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"]),
  ]);
  const [local, shared] = metadata.trimEnd().split(/\r?\n/u);
  return { kind: relative(resolve(root, local), resolve(root, shared)) ? "worktree" : "main", path: root, name: basename(root) || root, ...current };
}

export async function workspaceBranches(cwd: string, details = false): Promise<Results["chat.workspace.branches"]> {
  const root = await worktreeRoot(cwd);
  const [current, branches] = await Promise.all([checkout(root), localBranches(root, details)]);
  const blocked = relative(root, cwd) ? "请从仓库根目录对应的项目切换分支" : undefined;
  if (!details) return { current, branches, blocked };
  const { config } = await gitFilters(root);
  const [status, inProgress, remotes] = await Promise.all([
    git(root, switchStatus, config), hasPendingOperation(root), workspaceRemoteBranches(root),
  ]);
  return { current, branches,
    blocked: blocked ?? (inProgress ? "请先完成或终止正在进行的 Git 操作" : !current.head ? "请先完成当前分支的首次提交" : undefined),
    details: { dirty: Boolean(status), remotes } };
}

const switchStatus = ["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=none"];

async function checkSwitchFiles(root: string, from: string, to: string, drivers: ReadonlySet<string>) {
  if (from === to) return;
  const fields = (await git(root, ["diff", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none",
    "--raw", "--no-renames", "-z", from, to, "--"])).split("\0");
  const paths: string[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [oldMode, newMode] = fields[index].slice(1).split(" ");
    const path = fields[index + 1];
    if ((oldMode === "160000" || newMode === "160000") && existsSync(resolve(root, path, ".git"))) {
      throw new Error("目标分支变更了已检出的子模块，请在电脑上切换");
    }
    paths.push(path);
  }
  if (!drivers.size || !paths.length) return;
  if (paths.some((path) => path === ".gitattributes" || path.endsWith("/.gitattributes"))) {
    // Attribute edits can affect untouched paths in either revision.
    const names = await Promise.all([from, to].map((id) => git(root, ["ls-tree", "-r", "-z", "--name-only", id])));
    for (const files of names) {
      for (const path of files.split("\0")) if (path) paths.push(path);
    }
  }
  const input = [...new Set(paths)].join("\0") + "\0";
  const read = (source: string[]) => git(root, ["check-attr", ...source, "-z", "--stdin", "filter"], [], false, input);
  let attributes: string[];
  try { attributes = await Promise.all([read([]), read([`--source=${to}`])]); }
  catch { throw new Error("无法确认目标分支的 Git 文件转换设置，请在电脑上切换"); }
  for (const output of attributes) {
    const values = output.split("\0");
    for (let index = 2; index < values.length; index += 3) {
      if (drivers.has(values[index])) throw new Error("目标分支有文件依赖 Git 转换过滤器，请在电脑上切换");
    }
  }
}

async function switchedState(root: string, current: Checkout, targetHead: string, config: string[], expectClean = true) {
  const changes = await git(root, switchStatus, config).catch(() => null);
  const warning = current.head !== targetHead ? "分支已切换，目标提交同时发生变化"
    : changes === null ? "分支已切换，暂时无法确认文件状态"
    : changes && expectClean ? "分支已切换，工作区还有改动，请在电脑上检查" : undefined;
  return { branch: current.branch!, head: current.head, warning };
}

export async function workspaceSwitchBranch(cwd: string, input: Params<"chat.workspace.switchBranch">): Promise<Results["chat.workspace.switchBranch"]> {
  return withWorkspaceGitWrite(cwd, async (root) => {
    if (relative(root, cwd)) throw new Error("请从仓库根目录对应的项目切换分支");
    const [current, branches] = await Promise.all([checkout(root), localBranches(root)]);
    const existing = branches.find(({ name }) => name === input.branch);
    const source = input.source;
    const remote = source?.kind === "remote" ? (await workspaceRemoteBranches(root)).find(({ name }) => name === source.name) : undefined;
    const reference = source?.kind === "new" ? "HEAD" : remote ? remoteRefs + remote.name : heads + input.branch;
    if (source && !validWorkspaceBranchName(input.branch)) throw new Error("分支名称不符合 Git 命名规则");
    if (!source && existing?.head !== input.targetHead || source?.kind === "remote" &&
        (remote?.localName !== input.branch || remote.head !== input.targetHead)) throw new Error("目标分支已变化，请重新打开分支列表");
    const { drivers, config } = await gitFilters(root);
    if (current.branch === input.branch && current.head === input.targetHead) {
      return switchedState(root, current, input.targetHead, config, source?.kind !== "new");
    }
    if (current.branch !== input.current.branch || current.head !== input.current.head) {
      throw new Error("当前分支已变化，请重新打开分支列表");
    }
    if (!current.head) throw new Error("请在当前分支完成首次提交后再切换");
    if (source && existing) throw new Error("分支已存在，请重新打开分支列表");
    if (source?.kind === "new" && current.head !== input.targetHead) throw new Error("当前提交已变化，请重新打开分支列表");
    if (await hasPendingOperation(root)) throw new Error("请先完成或终止正在进行的 Git 操作");
    if (source?.kind !== "new" && !current.branch && (await git(root, ["rev-list", "-n1", current.head, "--not", "--branches", "--remotes", "--tags"])).trim()) {
      throw new Error("当前检出的提交尚未被分支或标签引用，请先在电脑上保留此提交");
    }
    if (source?.kind !== "new" && await git(root, switchStatus, config)) throw new Error("工作区有未提交的改动，请先提交或处理后再切换分支");
    await checkSwitchFiles(root, current.head, input.targetHead, drivers);
    const [before, target] = await Promise.all([checkout(root),
      git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", reference], [], true)]);
    if (before.branch !== current.branch || before.head !== current.head) {
      throw new Error("当前分支已变化，请重新打开分支列表");
    }
    if (target.trim() !== input.targetHead) throw new Error("目标分支已变化，请重新打开分支列表");
    try {
      const destination = source ? ["--no-track", "-c", input.branch, "--", input.targetHead] : ["--", input.branch];
      const change = () => git(root, ["switch", "--no-guess", "--no-overwrite-ignore", "--no-recurse-submodules", ...destination],
        config, false, undefined, mutationTimeout, "switch");
      if (source) await change();
      else await withVerifiedBranch(root, reference, input.targetHead, change);
    } catch (error) {
      const observed = await checkout(root).catch(() => undefined);
      if (observed?.branch !== input.branch) throw error;
      return { branch: input.branch, head: observed.head, warning: "分支已切换，Git 报告部分文件未更新，请在电脑上检查" };
    }
    const after = await checkout(root);
    if (after.branch !== input.branch) throw new Error("当前分支已变化，请刷新工作区");
    const result = await switchedState(root, after, input.targetHead, config, source?.kind !== "new");
    if (remote) {
      try { await git(root, ["branch", `--set-upstream-to=${reference}`, "--", input.branch]); }
      catch { return { ...result, warning: result.warning ?? "分支已切换，未能关联远端跟踪分支" }; }
    }
    return result;
  }, { checkout: true });
}

async function comparisonRevisions(cwd: string) {
  const root = await worktreeRoot(cwd);
  const [{ head }, output] = await Promise.all([
    checkout(root),
    git(root, ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)", originHead, ...baseRefs]),
  ]);
  if (!head) return null;
  const refs = new Map(output.trimEnd().split(/\r?\n/u).filter(Boolean).map((row) => {
    const [ref, oid, target] = row.split("\0");
    return [ref, { oid, target }] as const;
  }));
  const origin = refs.get(originHead);
  const originTarget = origin?.target.startsWith("refs/remotes/") ? origin.target : undefined;
  const ref = originTarget ?? baseRefs.find((candidate) => refs.has(candidate));
  const base = originTarget ? origin : ref ? refs.get(ref) : undefined;
  if (!ref || !base) return null;
  const mergeBase = (await git(root, ["merge-base", base.oid, head], [], true)).trim();
  if (!mergeBase) throw new Error("当前分支和基准分支没有共同提交");
  return { base: ref.replace(/^refs\/(?:remotes|heads)\//u, ""), mergeBase, head };
}

export async function workspaceBranchCompare(cwd: string): Promise<Results["chat.workspace.branchCompare"]> {
  const revisions = await comparisonRevisions(cwd);
  if (!revisions) return null;
  const { mergeBase, head } = revisions;
  const fields = (await git(cwd, ["diff", ...diffFlags, "--raw", "--numstat", "-z", mergeBase, head, "--", "."])).split("\0");
  const files = new Map<string, WorkspaceBranchChange>();
  let offset = 0;
  while (fields[offset]?.startsWith(":")) {
    const status = fields[offset++].split(" ").at(-1)?.[0] ?? "M";
    const source = fields[offset++];
    const renamed = status === "R" || status === "C";
    const path = renamed ? fields[offset++] : source;
    if (!path) continue;
    files.set(path, { path, status, previousPath: renamed ? source : undefined });
  }
  while (fields[offset]) {
    const [, added, removed, pathField] = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/u.exec(fields[offset++]) ?? [];
    if (pathField === undefined) break;
    if (!pathField) offset++; // A renamed file has its old and new names in separate NUL fields.
    const path = pathField || fields[offset++];
    const file = files.get(path);
    if (file && added !== "-" && removed !== "-") {
      file.added = Number(added);
      file.removed = Number(removed);
    }
  }
  const sorted = [...files.values()].sort((a, b) => fileOrder.compare(a.path, b.path));
  return { ...revisions, files: sorted.slice(0, 300), total: files.size };
}

export async function workspaceBranchDiff(cwd: string, input: Params<"chat.workspace.branchDiff">): Promise<Results["chat.workspace.branchDiff"]> {
  inspectionPath(cwd, input.path);
  if (input.previousPath) inspectionPath(cwd, input.previousPath);
  const revisions = await comparisonRevisions(cwd);
  if (revisions?.mergeBase !== input.mergeBase || revisions.head !== input.head) throw new Error("分支已变化，请刷新后再查看差异");
  const paths = input.previousPath ? [input.previousPath, input.path] : [input.path];
  const text = await git(cwd, ["diff", ...diffFlags, revisions.mergeBase, revisions.head, "--", ...paths]);
  return { text: text.slice(0, 120_000), truncated: text.length > 120_000 };
}
