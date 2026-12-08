export type GitHubLinkRepository = { host: string; owner: string; name: string };
export type GitHubLinkTarget = { repository: GitHubLinkRepository; number: number; type: "issue" | "pr" };

export type GitHubLinkItem = {
  target: GitHubLinkTarget;
  title: string;
  state: "open" | "closed" | "merged" | "draft";
  author?: string;
  avatarDataUrl?: string;
  updatedAt?: string;
  labels: string[];
  comments?: number;
  additions?: number;
  deletions?: number;
};

export type GitHubLinkPreviewResult =
  | { kind: "github"; item: GitHubLinkItem }
  | { kind: "github-unavailable"; target: GitHubLinkTarget }
  | { kind: "unavailable" };

const repositoryPath = /^\/([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]{1,100})(?:\/|$)/iu;
const itemPath = /^\/(issues|pull)\/([1-9][0-9]*)(?:\/|$)/iu;

export function parseGitHubLink(raw: string): GitHubLinkTarget | null {
  if (!raw || raw.length > 8192) return null;
  let url: URL;
  try { url = new URL(raw); }
  catch { return null; }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password ||
      !/^[a-z\d][a-z\d.-]*[a-z\d](?::\d+)?$/iu.test(url.host)) return null;
  const path = repositoryPath.exec(url.pathname);
  if (!path || path[2] === "." || path[2] === "..") return null;
  const item = itemPath.exec(url.pathname.slice(path[1].length + path[2].length + 2));
  if (!item) return null;
  const number = Number(item[2]);
  if (!Number.isSafeInteger(number) || number > 2_147_483_647) return null;
  return { repository: { host: url.host, owner: path[1], name: path[2] }, number, type: item[1].toLowerCase() === "pull" ? "pr" : "issue" };
}
