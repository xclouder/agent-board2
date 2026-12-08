import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { WebSocket } from "ws";
import { BoardClient } from "../packages/client/src/index.js";
import { startDaemon } from "../packages/daemon/src/index.js";
import { addWorkspacePrLineComment, githubRemote, readWorkspacePrFileContext, readWorkspacePrFileViews, readWorkspacePrSection, readWorkspacePullRequest, updateWorkspacePrDiscussion,
  updateWorkspacePrFileViewed, verifyWorkspacePrLink, workspacePrReviewPrompt } from "../packages/daemon/src/workspace-pull-request.js";

const repository = { owner: "upstream", name: "project" };
const branch = "feature/android";
const headOid = "a".repeat(40);
const context = { branch, head: headOid, repositories: [repository], bases: [repository], headOwner: "fork", headRef: branch };
const target = { repository, number: 28 };
const pull = {
  number: 28, state: "open", title: "Android PR", body: "Description", user: { login: "reviewer" },
  base: { ref: "main" }, head: { ref: branch, sha: headOid }, additions: 4, deletions: 2, changed_files: 1,
  comments: 1, review_comments: 2, requested_reviewers: [{ login: "engineer" }],
};

function fakeGitHub(respond: (url: URL, init?: RequestInit) => Response) {
  vi.stubEnv("GH_TOKEN", "fixture-token");
  const request = vi.fn(async (value: string, init?: RequestInit) => {
    const url = new URL(value);
    expect(url.origin).toBe("https://api.github.com");
    expect(init?.redirect).toBe("error");
    return respond(url, init);
  });
  vi.stubGlobal("fetch", request);
  return request;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("matches only public GitHub remote URL structures, without exposing embedded login information", () => {
  expect(githubRemote("git@github.com:upstream/project.git")).toEqual(repository);
  expect(githubRemote("ssh://git@github.com/upstream/project")).toEqual(repository);
  expect(githubRemote("https://placeholder@github.com/upstream/project.git")).toEqual(repository);
  expect(githubRemote("https://github.com@elsewhere.invalid/upstream/project")).toBeUndefined();
  expect(githubRemote("https://github.com/upstream/project/issues/1")).toBeUndefined();
  expect(githubRemote("/tmp/local")).toBeUndefined();
});

test("finds a fork PR by owner and branch, and confines manually linked PRs to workspace remotes", async () => {
  const calls = fakeGitHub((url) => {
    if (url.pathname === "/repos/upstream/project/pulls") {
      expect(url.searchParams.get("head")).toBe("fork:feature/android");
      return Response.json([{ ...pull, state: "closed", number: 30 }, pull]);
    }
    expect(url.pathname).toBe("/repos/upstream/project/pulls/28");
    return Response.json(pull);
  });
  expect((await readWorkspacePullRequest(context)).pullRequest).toMatchObject({
    ...target, reviewers: ["engineer"], changedFiles: 1, comments: 1, lineComments: 2,
  });
  expect(await verifyWorkspacePrLink(context, { ...target, repository: { owner: "UPSTREAM", name: "Project" } })).toEqual(target);
  expect((await readWorkspacePullRequest(context, target)).linked).toEqual(target);
  const before = calls.mock.calls.length;
  await expect(verifyWorkspacePrLink(context, { ...target, repository: { owner: "different", name: "project" } })).rejects.toThrow();
  expect(calls.mock.calls).toHaveLength(before);
});

test("reads paginated checks, review threads and file patches for the requested pull request", async () => {
  fakeGitHub((url) => {
    const path = url.pathname;
    if (path.endsWith("/pulls/28")) return Response.json(pull);
    if (path.endsWith("/check-runs")) return Response.json({ check_runs: [
      { id: 1, name: "CI", status: "completed", conclusion: "success" },
      { id: 3, name: "Optional", status: "completed", conclusion: "skipped" },
      { id: 4, name: "Notice", status: "completed", conclusion: "neutral" },
      { id: 5, name: "Approval", status: "completed", conclusion: "action_required" },
    ] });
    if (path.endsWith("/status")) return Response.json({ statuses: [{ id: 2, context: "Lint", state: "failure" }] });
    if (path.endsWith("/issues/28/comments")) return Response.json([{ id: 5, body: "Overview", user: { login: "owner" } }]);
    if (path.endsWith("/reviews")) return Response.json([{ id: 9, state: "APPROVED", user: { login: "reviewer" } }]);
    if (path.endsWith("/pulls/28/comments")) return Response.json([{ id: 20, body: "Line note", path: "a.ts", line: 11 },
      { id: 21, body: "Reply", in_reply_to_id: 20, path: "a.ts", line: 11 }], { headers: { Link: '<https://api.github.com/next>; rel="next"' } });
    if (path.endsWith("/files")) return Response.json([{ filename: "a.ts", status: "modified", additions: 1, deletions: 1, patch: "@@ -11 +11 @@\n-a\n+b" }]);
    throw new Error("Unexpected GitHub route");
  });
  const input = { taskId: "fixture", target, page: 1, headOid };
  expect(await readWorkspacePrSection(context, { ...input, section: "checks" })).toMatchObject({ checks: [
    { name: "CI", outcome: "passed" }, { name: "Optional", outcome: "skipped" }, { name: "Notice", outcome: "neutral" },
    { name: "Approval", outcome: "running" }, { name: "Lint", outcome: "failed" },
  ] });
  expect(await readWorkspacePrSection(context, { ...input, section: "comments" })).toMatchObject({ more: true, comments: expect.arrayContaining([
    expect.objectContaining({ kind: "review", reviewState: "APPROVED" }),
    expect.objectContaining({ replyTo: "line:20", line: 11, path: "a.ts" }),
  ]) });
  expect(await readWorkspacePrSection(context, { ...input, section: "files" })).toMatchObject({ files: [{ path: "a.ts", patch: "@@ -11 +11 @@\n-a\n+b" }] });
  await expect(readWorkspacePrSection(context, { ...input, section: "checks", headOid: "b".repeat(40) })).rejects.toThrow("最新提交");
});

test("separates a missing PR from GitHub authentication failure", async () => {
  fakeGitHub((url) => url.pathname.includes("/commits/") ? Response.json({}, { status: 422 }) : Response.json([]));
  expect((await readWorkspacePullRequest(context)).pullRequest).toBeUndefined();
  fakeGitHub(() => Response.json({}, { status: 401 }));
  await expect(readWorkspacePullRequest(context)).rejects.toThrow("GitHub 拒绝访问");
});

test("loads expanded PR context from the verified fork and immutable head for a file on the requested page", async () => {
  const text = "first\nnew\nlast\n";
  const path = "src/a b#.ts";
  const file = { filename: path, status: "modified", additions: 1, deletions: 1, patch: "@@ -2 +2 @@\n-old\n+new" };
  const request = fakeGitHub((url) => {
    if (url.pathname === "/repos/upstream/project/pulls/28") return Response.json({
      ...pull, head: { ...pull.head, repo: { name: "different-fork", owner: { login: "fork" } } },
    });
    if (url.pathname.endsWith("/files")) {
      expect(url.searchParams.get("page")).toBe("2");
      return Response.json([file]);
    }
    expect(url.pathname).toBe("/repos/fork/different-fork/contents/src/a%20b%23.ts");
    expect(url.searchParams.get("ref")).toBe(headOid);
    return Response.json({ type: "file", encoding: "base64", size: Buffer.byteLength(text), content: Buffer.from(text).toString("base64") });
  });
  const input = { taskId: "fixture", target, headOid, page: 2, path };
  expect(await readWorkspacePrFileContext(context, input)).toEqual({ text });
  await expect(readWorkspacePrFileContext(context, { ...input, path: "other.ts" })).rejects.toThrow("此文件不在");
  expect(request.mock.calls.filter(([url]) => url.includes("/contents/"))).toHaveLength(1);
});

test("writes only verified right-side PR lines and submits single and multi-line comments with the correct revision", async () => {
  const path = "src/current.ts";
  const verify = vi.fn(async () => () => {});
  const posted: unknown[] = [];
  fakeGitHub((url, init) => {
    if (url.pathname.endsWith("/pulls/28")) return Response.json(pull);
    if (url.pathname.endsWith("/files")) return Response.json([{ filename: path, previous_filename: "src/old.ts", status: "renamed",
      patch: "@@ -1,2 +1,2 @@\n existing\n-old\n+new\n@@ -7 +7 @@\n-another\n+updated" }]);
    if (url.pathname.endsWith("/pulls/28/comments") && init?.method === "POST") {
      const payload = JSON.parse(String(init.body));
      posted.push(payload);
      return Response.json({ id: posted.length, body: payload.body, side: "RIGHT", path, line: payload.line });
    }
    throw new Error("Unexpected GitHub route");
  });
  const args = { taskId: "fixture", branch, target, headOid, page: 1, path, body: "Review", startLine: 1, line: 2 };
  await expect(addWorkspacePrLineComment(context, args, verify)).resolves.toMatchObject({ comment: { kind: "line", line: 2, side: "new" } });
  await addWorkspacePrLineComment(context, { ...args, startLine: 2 }, verify);
  await expect(addWorkspacePrLineComment(context, { ...args, line: 7 }, verify)).rejects.toThrow("超出");
  await expect(addWorkspacePrLineComment(context, { ...args, headOid: "b".repeat(40) }, verify)).rejects.toThrow("最新提交");
  await expect(addWorkspacePrLineComment(context, args, async () => () => { throw new Error("Stale association"); })).rejects.toThrow("Stale association");
  expect(verify).toHaveBeenCalledTimes(2);
  expect(posted).toEqual([
    { body: "Review", commit_id: headOid, path, line: 2, side: "RIGHT", start_line: 1, start_side: "RIGHT" },
    { body: "Review", commit_id: headOid, path, line: 2, side: "RIGHT" },
  ]);
});

test("rechecks the PR after resolving the association and reports uncertain line-comment writes without retrying", async () => {
  const path = "src/current.ts";
  let revision = headOid;
  let writes = 0;
  fakeGitHub((url, init) => {
    if (url.pathname.endsWith("/pulls/28")) return Response.json({ ...pull, head: { ...pull.head, sha: revision } });
    if (url.pathname.endsWith("/files")) return Response.json([{ filename: path, patch: "@@ -1 +1 @@\n-old\n+new" }]);
    if (init?.method === "POST") {
      writes++;
      return new Response("{", { status: 201 });
    }
    throw new Error("Unexpected GitHub route");
  });
  const input = { taskId: "fixture", branch, target, headOid, page: 1, path, body: "Review", startLine: 1, line: 1 };
  await expect(addWorkspacePrLineComment(context, input, async () => {
    revision = "b".repeat(40);
    return () => {};
  })).rejects.toThrow("最新提交");
  expect(writes).toBe(0);
  revision = headOid;
  await expect(addWorkspacePrLineComment(context, input, async () => () => {})).rejects.toThrow("发送结果未确认");
  expect(writes).toBe(1);
});

test("does not associate another open branch merely because it points to the same commit", async () => {
  fakeGitHub((url) => url.pathname.includes("/commits/") ? Response.json([
    { ...pull, head: { sha: headOid, ref: "unrelated", label: "fork:unrelated" } },
    { ...pull, head: { sha: headOid, ref: branch, label: "unrelated:feature/android" } },
  ]) : Response.json([]));
  expect((await readWorkspacePullRequest(context)).pullRequest).toBeUndefined();
});

test("rejects a page of file changes when the base moves during the request", async () => {
  const baseOid = "b".repeat(40);
  let receivedFiles = false;
  fakeGitHub((url) => {
    if (url.pathname.endsWith("/files")) {
      receivedFiles = true;
      return Response.json([]);
    }
    return Response.json({ ...pull, base: { ...pull.base, sha: receivedFiles ? "c".repeat(40) : baseOid } });
  });
  await expect(readWorkspacePrSection(context, { taskId: "fixture", target, section: "files", page: 2, headOid, baseOid }))
    .rejects.toThrow("最新提交");
  expect(receivedFiles).toBe(true);
});

test("shows readable commit statuses when the account cannot access check runs", async () => {
  fakeGitHub((url) => {
    if (url.pathname.endsWith("/check-runs")) return Response.json({}, { status: 403 });
    if (url.pathname.endsWith("/status")) return Response.json({ statuses: [{ id: 2, context: "Lint", state: "pending" }] });
    return Response.json(pull);
  });
  expect(await readWorkspacePrSection(context, { taskId: "fixture", target, section: "checks", page: 1, headOid })).toMatchObject({
    checks: [{ name: "Lint", outcome: "running" }], warning: expect.stringContaining("部分内容"),
  });
});

const reviewThread = { id: "PRRT_28", isResolved: false, viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true };
const discussionInput = { taskId: "fixture", branch, target };

test("reads account-specific PR file progress with cursors and keeps changed files unreviewed", async () => {
  const baseOid = "b".repeat(40);
  fakeGitHub((url, init) => {
    expect(url.pathname).toBe("/graphql");
    const { variables } = JSON.parse(String(init?.body));
    expect(variables).toMatchObject({ ...repository, number: 28 });
    const second = variables.after === "next";
    return Response.json({ data: { repository: { pullRequest: { id: "PR_28", headRefOid: headOid, baseRefOid: baseOid, files: {
      totalCount: 3, pageInfo: { endCursor: second ? null : "next", hasNextPage: !second },
      nodes: second ? [{ path: "c.ts", viewerViewedState: "UNVIEWED" }] : [{ path: "a.ts", viewerViewedState: "VIEWED" },
        { path: "b.ts", viewerViewedState: "DISMISSED" }],
    } } } } });
  });
  const input = { taskId: "fixture", target, headOid, baseOid };
  expect(await readWorkspacePrFileViews(context, input)).toEqual({ total: 3, nextCursor: "next",
    files: [{ path: "a.ts", state: "viewed" }, { path: "b.ts", state: "changed" }] });
  expect(await readWorkspacePrFileViews(context, { ...input, cursor: "next" })).toMatchObject({ total: 3, files: [{ path: "c.ts", state: "unviewed" }] });
  await expect(readWorkspacePrFileViews(context, { ...input, baseOid: "c".repeat(40) })).rejects.toThrow("最新提交已变化");
});

test("scopes file-view mutations to the verified PR revision and rejects a stale association", async () => {
  const baseOid = "b".repeat(40);
  const mutations: string[] = [];
  let replyHead = headOid;
  fakeGitHub((url, init) => {
    expect(url.pathname).toBe("/graphql");
    const { query, variables } = JSON.parse(String(init?.body));
    const pr = { id: "PR_28", headRefOid: headOid, baseRefOid: baseOid };
    if (query.startsWith("query ViewedFileTarget")) return Response.json({ data: { repository: { pullRequest: pr } } });
    const operation = /\b(markFileAsViewed|unmarkFileAsViewed)\(/u.exec(query)?.[1];
    expect(operation).toBeDefined();
    expect(variables).toEqual({ id: pr.id, path: "src/path with space.ts" });
    mutations.push(operation!);
    return Response.json({ data: { [operation!]: { pullRequest: { ...pr, headRefOid: replyHead } } } });
  });
  const input = { ...discussionInput, path: "src/path with space.ts", headOid, baseOid, viewed: true };
  await expect(updateWorkspacePrFileViewed(context, { ...input, headOid: "c".repeat(40) }, async () => {})).rejects.toThrow("最新提交已变化");
  await expect(updateWorkspacePrFileViewed(context, input, async () => { throw new Error("PR 关联已变化"); })).rejects.toThrow("PR 关联已变化");
  expect(mutations).toEqual([]);
  expect(await updateWorkspacePrFileViewed(context, input, async () => {})).toEqual({ path: input.path, state: "viewed" });
  expect(await updateWorkspacePrFileViewed(context, { ...input, viewed: false }, async () => {})).toEqual({ path: input.path, state: "unviewed" });
  replyHead = "d".repeat(40);
  await expect(updateWorkspacePrFileViewed(context, input, async () => {})).rejects.toThrow("查看状态可能已更新");
  expect(mutations).toEqual(["markFileAsViewed", "unmarkFileAsViewed", "markFileAsViewed"]);
});

test("annotates review roots with GitHub thread status and permissions across GraphQL pages", async () => {
  const cursors: Array<string | null> = [];
  fakeGitHub((url, init) => {
    if (url.pathname === "/graphql") {
      const { variables } = JSON.parse(String(init?.body));
      cursors.push(variables.after);
      return Response.json({ data: { repository: { pullRequest: { state: "OPEN", locked: false, reviewThreads: variables.after ? {
        nodes: [{ ...reviewThread, comments: { nodes: [{ id: "new-format", fullDatabaseId: "4000000012" }] } }],
        pageInfo: { endCursor: null, hasNextPage: false },
      } : { nodes: [], pageInfo: { endCursor: "next", hasNextPage: true } } } } } });
    }
    if (url.pathname.endsWith("/pulls/28/comments")) return Response.json([
      { id: 4000000012, node_id: "legacy-id", path: "a.ts", line: 11, user: { login: "review[bot]", type: "Bot" } },
      { id: 4000000013, in_reply_to_id: 4000000012 },
    ]);
    return Response.json([]);
  });
  expect(await readWorkspacePrSection(context, { taskId: "fixture", target, page: 1, section: "comments" })).toMatchObject({
    canComment: true, comments: [
      { id: "line:4000000012", bot: true, thread: { id: reviewThread.id, resolved: false, canResolve: true, canReopen: false } },
      { id: "line:4000000013", replyTo: "line:4000000012" },
    ],
  });
  expect(cursors).toEqual([null, "next"]);
});

test("posts and replies in the chosen PR and resolves only after checking ownership and permission", async () => {
  let owner = "upstream/project";
  let resolved = false;
  let canResolve = true;
  let mutations = 0;
  fakeGitHub((url, init) => {
    if (url.pathname.endsWith("/pulls/28")) return Response.json(pull);
    const body = JSON.parse(String(init?.body));
    expect(init?.method).toBe("POST");
    if (url.pathname.endsWith("/issues/28/comments")) return Response.json({ id: 11, body: body.body });
    if (body.query.startsWith("query ReviewThread")) return Response.json({ data: { node: {
      ...reviewThread, isResolved: resolved, viewerCanResolve: canResolve, viewerCanUnresolve: resolved,
      path: "a.ts", line: 11, pullRequest: { number: 28, title: "Android PR", url: "https://github.com/upstream/project/pull/28",
        repository: { nameWithOwner: owner } }, comments: { nodes: [{ body: "Check the narrow layout", author: { login: "reviewer" } }] },
    } } });
    mutations++;
    expect(body.variables.id).toBe(reviewThread.id);
    if (body.query.includes("addPullRequestReviewThreadReply")) {
      return Response.json({ data: { addPullRequestReviewThreadReply: { comment: { fullDatabaseId: "31", body: body.variables.body } } } });
    }
    resolved = true;
    return Response.json({ data: { resolveReviewThread: { thread: { ...reviewThread, isResolved: true,
      viewerCanResolve: false, viewerCanUnresolve: true } } } });
  });
  const threadId = reviewThread.id;
  const update = (action: Parameters<typeof updateWorkspacePrDiscussion>[1]["action"], verify = async () => {}) =>
    updateWorkspacePrDiscussion(context, { ...discussionInput, action }, verify);
  expect(await update({ kind: "comment", body: "Discussion" }))
    .toMatchObject({ ok: true, comment: { id: "discussion:11", body: "Discussion" } });
  expect(await update({ kind: "reply", threadId, body: "Reply" }))
    .toMatchObject({ ok: true, comment: { id: "line:31", body: "Reply" } });
  const action = { kind: "resolve" as const, threadId, resolved: true };
  const prompt = await workspacePrReviewPrompt(context, { ...discussionInput, threadId, requestId: "fixture-launch" });
  expect(prompt).toContain("外部");
  expect(prompt).toContain("a.ts:11");
  expect(prompt).toContain("Check the narrow layout");
  owner = "elsewhere/project";
  await expect(update(action)).rejects.toThrow("不属于当前");
  owner = "upstream/project";
  canResolve = false;
  await expect(update(action)).rejects.toThrow("无法更改");
  canResolve = true;
  await expect(update(action, async () => { throw new Error("PR 关联已变化"); })).rejects.toThrow("PR 关联已变化");
  expect(await update(action)).toMatchObject({ thread: { resolved: true, canReopen: true } });
  await update(action);
  expect(mutations).toBe(2);
});

test("over RPC, rejects stale PR writes and starts only one Agent session for a repeated launch", async () => {
  const home = mkdtempSync(join(tmpdir(), "agentboard2-pr-launch-"));
  let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
  let client: BoardClient | undefined;
  let mutationCount = 0;
  fakeGitHub((url, init) => {
    if (url.pathname.endsWith("/pulls/91")) return Response.json({ ...pull, number: 91 });
    if (url.pathname.endsWith("/pulls/28")) return Response.json(pull);
    const query = JSON.parse(String(init?.body)).query as string;
    if (query.startsWith("mutation")) mutationCount++;
    return Response.json({ data: { node: { ...reviewThread, path: "a.ts", line: 11,
      pullRequest: { number: 28, title: "Android PR", url: "https://github.com/upstream/project/pull/28",
        repository: { nameWithOwner: "upstream/project" } }, comments: { nodes: [{ body: "Check Android" }] },
    } } });
  });
  try {
    execFileSync("git", ["init", "-q", "-b", branch], { cwd: home });
    execFileSync("git", ["remote", "add", "origin", "https://github.com/upstream/project.git"], { cwd: home });
    writeFileSync(join(home, "settings.json"), JSON.stringify({ plugins: ["fixture.mjs"] }));
    writeFileSync(join(home, "fixture.mjs"), `export default {
      id: "pr-fixture", name: "PR fixture", command: "unused", args: [],
      async open() { return { id: "fixture", closed: false,
        async run(input) { if (!input.includes("Check Android")) throw new Error("Missing review context"); return "Review received"; },
        close() {} }; }
    };`);
    daemon = await startDaemon({ home, port: 0 });
    client = new BoardClient(daemon.connection.direct, {}, (url) => new WebSocket(url) as unknown as globalThis.WebSocket);
    await client.connect();
    const conn = client;
    const project = await conn.call("project.add", { path: home });
    const task = await conn.call("chat.create", { projectId: project.id, providerId: "pr-fixture" });
    const input = { taskId: task.id, branch, target };
    const other = { ...target, number: 91 };
    await conn.call("chat.workspace.pr.link", { ...input, expected: null, target: other });
    await expect(conn.call("chat.workspace.pr.discussion", { ...input, action: { kind: "reply", threadId: reviewThread.id, body: "Reply" } }))
      .rejects.toThrow("当前关联");
    const launch = { ...input, threadId: reviewThread.id, requestId: randomUUID() };
    await expect(conn.call("chat.workspace.pr.ask", launch)).rejects.toThrow("当前关联");
    await conn.call("chat.workspace.pr.link", { ...input, expected: other });
    const first = conn.call("chat.workspace.pr.ask", launch);
    const second = conn.call("chat.workspace.pr.ask", launch);
    expect(await Promise.all([first, second])).toEqual([{ taskId: launch.requestId }, { taskId: launch.requestId }]);
    await expect.poll(async () => (await conn.call("task.get", { taskId: launch.requestId })).messages.at(-1)?.text).toBe("Review received");
    expect(mutationCount).toBe(0);
  } finally {
    client?.close();
    await daemon?.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 95_000);
