import { createHash } from "node:crypto";
import { parseGitHubLink, type GitHubLinkItem, type GitHubLinkPreviewResult, type GitHubLinkRepository,
  type GitHubLinkTarget } from "@agentboard2/protocol";
import { fetchLinkPreviewResource } from "./link-preview/link-preview-page-fetch.js";
import { git } from "./workspace-inspection.js";
import { ghToken, githubPath, isGitHubCloudTenant, readGitHub } from "./workspace-pull-request.js";

type Remote = GitHubLinkRepository & { remote: string };
type WorkItem = {
  number: number;
  title: string;
  state: "open" | "closed";
  html_url?: string;
  merged?: boolean;
  draft?: boolean;
  user?: { login?: string; avatar_url?: string } | null;
  updated_at?: string;
  labels?: Array<{ name?: string } | string>;
  comments?: number;
  additions?: number;
  deletions?: number;
  pull_request?: unknown;
};

const unavailable: GitHubLinkPreviewResult = { kind: "unavailable" };
const avatars = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
const freshFor = 60_000;
const maxQueries = 8;

function remoteRepository(raw: string): GitHubLinkRepository | undefined {
  let url: URL;
  try {
    const scp = /^[^@/:]+@([\w.-]+):([^?#]+)$/u.exec(raw);
    url = new URL(scp ? `ssh://${scp[1]}/${scp[2]}` : raw);
  } catch { return; }
  if (!["http:", "https:", "ssh:", "git:"].includes(url.protocol) || url.search || url.hash ||
      !/^\/[^/]+\/[^/]+\/?$/u.test(url.pathname)) return;
  const path = url.pathname.replace(/\/$/u, "").replace(/\.git$/iu, "");
  return parseGitHubLink(`https://${url.host}${path}/issues/1`)?.repository;
}

async function githubRemotes(cwd: string, timeout = 2500): Promise<Remote[]> {
  try {
    const text = await git(cwd, ["remote", "-v"], [], false, undefined, timeout);
    return text.split(/\r?\n/u).flatMap((line) => {
      const row = /^(\S+)\s+(\S+)\s+\(fetch\)$/u.exec(line);
      if (!row) return [];
      const repo = remoteRepository(row[2]);
      return repo ? [{ ...repo, remote: row[1] }] : [];
    });
  } catch { return []; }
}

function sameRepository(a: GitHubLinkRepository, b: GitHubLinkRepository): boolean {
  return a.host === b.host && a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();
}

export async function githubReference(cwd: string): Promise<GitHubLinkRepository | null> {
  const repos = await githubRemotes(cwd);
  const repo = repos.find(({ remote }) => remote === "upstream") ?? repos.find(({ remote }) => remote === "origin") ?? repos[0];
  return repo?.host === "github.com" ? { host: repo.host, owner: repo.owner, name: repo.name } : null;
}

async function hasHostRoute(host: string, workspace: string, projects: readonly string[]) {
  const paths = [...new Set(projects)].filter((path) => path !== workspace);
  const deadline = Date.now() + 2500;
  for (let index = 0; index < paths.length; index += 6) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const remotes = await Promise.all(paths.slice(index, index + 6).map((path) => githubRemotes(path, remaining)));
    if (remotes.some((repos) => repos.some((repo) => repo.host === host))) return true;
  }
  return false;
}

function nonnegative(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

async function avatar(url?: string): Promise<string | undefined> {
  if (!url) return;
  try {
    const source = new URL(url);
    if (source.protocol !== "https:" || source.host !== "avatars.githubusercontent.com") return;
    source.searchParams.set("s", "40");
    const image = await fetchLinkPreviewResource(source.href, {
      kind: "image", mimeTypes: avatars, maxBytes: 64 * 1024, signal: AbortSignal.timeout(1600),
    });
    if (image?.body.length) return `data:${image.mimeType};base64,${image.body.toString("base64")}`;
  } catch { /* Optional image. */ }
}

/** Use the chat host's login and pin the API to an authority registered on that host. */
async function loadItem(target: GitHubLinkTarget, token: string | undefined): Promise<GitHubLinkItem | undefined> {
  const { repository, number } = target;
  const host = repository.host;
  const api = host === "github.com" ? undefined : isGitHubCloudTenant(host)
    ? `https://api.${host}` : `https://${host}/api/v3`;
  const path = githubPath(repository);
  const options = { apiRoot: api, maxBytes: 512 * 1024, signal: AbortSignal.timeout(8500) };
  async function read(kind: "issues" | "pulls") {
    const query = `${path}/${kind}/${number}`;
    return (await readGitHub<WorkItem>(query, token, [401, 403, 404, 410, 429], undefined, options))?.data;
  }
  let type = target.type;
  let row = await read(type === "issue" ? "issues" : "pulls");
  if (type === "issue" && row?.pull_request) {
    type = "pr";
    row = await read("pulls");
  }
  const answered = parseGitHubLink(row?.html_url ?? "");
  if (!row || row.number !== number || typeof row.title !== "string" || !answered ||
      !sameRepository(answered.repository, repository) || answered.number !== number || answered.type !== type ||
      (row.state !== "open" && row.state !== "closed")) return;
  const state = type === "pr" && row.merged ? "merged" : row.state === "closed" ? "closed" : row.draft && type === "pr" ? "draft" : "open";
  return {
    target: answered, title: row.title.slice(0, 300), state, author: row.user?.login?.slice(0, 100),
    avatarDataUrl: await avatar(row.user?.avatar_url),
    updatedAt: typeof row.updated_at === "string" && row.updated_at.length <= 40 && Number.isFinite(Date.parse(row.updated_at))
      ? row.updated_at : undefined,
    labels: type === "issue" && Array.isArray(row.labels) ? row.labels.slice(0, 4)
      .map((label) => typeof label === "string" ? label : label?.name)
      .filter((label): label is string => typeof label === "string").map((label) => label.slice(0, 100)) : [],
    ...(type === "issue" ? { comments: nonnegative(row.comments) }
      : { additions: nonnegative(row.additions), deletions: nonnegative(row.deletions) }),
  };
}

export class GitHubLinkPreviews {
  private active = 0;
  private readonly items = new Map<string, { expires: number; item: Promise<GitHubLinkItem | undefined> }>();

  async read(cwd: string, projects: readonly string[], rawUrl: string): Promise<GitHubLinkPreviewResult> {
    const target = parseGitHubLink(rawUrl);
    if (!target) return unavailable;
    if (this.active >= maxQueries) return unavailable;
    this.active++;
    try {
      const repo = target.repository;
      if (/(^|\.)localhost(?::\d+)?$/u.test(repo.host)) return unavailable;
      const sourceRemotes = await githubRemotes(cwd);
      const own = sourceRemotes.some((remote) => sameRepository(repo, remote));
      if (!sourceRemotes.some(({ host }) => host === repo.host) && !await hasHostRoute(repo.host, cwd, projects)) {
        return unavailable;
      }
      const failure: GitHubLinkPreviewResult = own ? { kind: "github-unavailable", target } : unavailable;
      const token = await ghToken(repo.host);
      if (!token && repo.host !== "github.com") return failure;
      const key = JSON.stringify([repo.host, repo.owner.toLowerCase(), repo.name.toLowerCase(), target.number,
        target.type, token && createHash("sha256").update(token).digest("hex")]);
      const saved = this.items.get(key);
      if (saved && saved.expires > Date.now()) {
        const item = await saved.item;
        return item ? { kind: "github", item } : failure;
      }
      const pending = { expires: Number.POSITIVE_INFINITY, item: loadItem(target, token).catch(() => undefined) };
      this.items.delete(key);
      this.items.set(key, pending);
      while (this.items.size > 160) {
        const oldest = this.items.keys().next().value;
        if (oldest === undefined) break;
        this.items.delete(oldest);
      }
      const item = await pending.item;
      if (!item && this.items.get(key) === pending) this.items.delete(key);
      pending.expires = Date.now() + freshFor;
      return item ? { kind: "github", item } : failure;
    } finally { this.active--; }
  }
}
