export interface WorkspaceGitHubRepository {
  owner: string;
  name: string;
}

export interface WorkspacePullRequestTarget {
  repository: WorkspaceGitHubRepository;
  number: number;
}

export interface WorkspacePullRequest extends WorkspacePullRequestTarget {
  title: string;
  body: string;
  author?: string;
  updatedAt?: string;
  base: string;
  baseOid?: string;
  head: string;
  headOid: string;
  state: "open" | "draft" | "merged" | "closed";
  additions: number;
  deletions: number;
  changedFiles: number;
  comments: number;
  lineComments: number;
  reviewers: string[];
}

export interface WorkspacePullRequestOverview {
  branch?: string;
  repositories: WorkspaceGitHubRepository[];
  defaultRepository?: WorkspaceGitHubRepository;
  linked?: WorkspacePullRequestTarget;
  pullRequest?: WorkspacePullRequest;
  reviewAgent?: { id: string; label: string };
  unavailable?: string;
}

export interface WorkspacePullRequestCheck {
  id: string;
  name: string;
  outcome: "passed" | "failed" | "running" | "skipped" | "neutral" | "cancelled";
  detail?: string;
  url?: string;
}

export interface WorkspacePullRequestComment {
  id: string;
  replyTo?: string;
  kind: "discussion" | "review" | "line";
  author: string;
  body: string;
  date?: string;
  path?: string;
  line?: number;
  oldLine?: number;
  side?: "old" | "new";
  excerpt?: string;
  reviewState?: string;
  url?: string;
  bot?: boolean;
  thread?: WorkspacePullRequestThread;
}

export interface WorkspacePullRequestThread {
  id: string;
  side?: "old" | "new";
  resolved: boolean;
  canResolve: boolean;
  canReopen: boolean;
  canReply: boolean;
}

export interface WorkspacePullRequestDiscussionUpdate {
  ok: true;
  comment?: WorkspacePullRequestComment;
  thread?: WorkspacePullRequestThread;
}

export interface WorkspacePullRequestFile {
  path: string;
  page?: number;
  previousPath?: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
  truncated?: boolean;
}

export function pullRequestHunkHeader(line: string) {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line);
  if (match) return { oldStart: Number(match[1]), oldCount: Number(match[2] ?? 1), start: Number(match[3]), count: Number(match[4] ?? 1) };
}

export function pullRequestRangeIsCommentable(patch: string, start: number, end: number) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) return false;
  let lineNumber = 0;
  let remaining = 0;
  let matched = false;
  for (const line of patch.split(/\r?\n/u)) {
    const hunk = pullRequestHunkHeader(line);
    if (hunk) {
      if (matched) return false;
      lineNumber = hunk.start;
      remaining = hunk.count;
    } else if (remaining && (line.startsWith(" ") || line.startsWith("+"))) {
      if (lineNumber === start) matched = true;
      if (matched && lineNumber === end) return true;
      lineNumber++;
      remaining--;
    }
  }
  return false;
}

export type WorkspacePullRequestFileView = "viewed" | "unviewed" | "changed";

export interface WorkspacePullRequestFileViews {
  files: Array<{ path: string; state: WorkspacePullRequestFileView }>;
  total: number;
  nextCursor?: string;
  unavailable?: string;
}

export type WorkspacePullRequestSection =
  | { kind: "checks"; checks: WorkspacePullRequestCheck[]; more: boolean; warning?: string }
  | { kind: "comments"; comments: WorkspacePullRequestComment[]; more: boolean; warning?: string; canComment?: boolean }
  | { kind: "files"; files: WorkspacePullRequestFile[]; more: boolean };
