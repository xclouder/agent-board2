import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { parseGitHubLink } from "../packages/protocol/src/github-link-preview.js";
import { GitHubLinkPreviews, githubReference } from "../packages/daemon/src/github-link-preview.js";
import { ghToken } from "../packages/daemon/src/workspace-pull-request.js";
import { githubReferencesInText } from "../packages/app/src/desktopChatGitHubReferences.js";

const origin = { host: "github.com", owner: "example", name: "upstream" };

vi.mock("node:child_process", async (original) => {
  const child = await original<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  const exec = vi.fn(child.execFile);
  Object.defineProperty(exec, promisify.custom, {
    value: (command: string, args: string[], options: { env: NodeJS.ProcessEnv }) =>
      new Promise((resolve, reject) => exec(command, args, options,
        (error, stdout, stderr) => error ? reject(error) : resolve({ stdout, stderr }))),
  });
  return { ...child, execFile: exec };
});

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

test("recognizes precise GitHub paths and ignores references embedded in other tokens", () => {
  expect(parseGitHubLink("https://github.com/Example/upstream/pull/28/files#diff")).toEqual({
    repository: { ...origin, owner: "Example" }, number: 28, type: "pr",
  });
  expect(parseGitHubLink("https://github.example.test:4430/example/upstream/issues/28")).toMatchObject({
    repository: { host: "github.example.test:4430" },
  });
  for (const bad of ["https://user:pass@github.com/a/b/issues/1", "https://github.com/a/b/issues/2oops",
    "https://github.com/a/b/issues/2147483648", "https://github.com/a/b/actions/1", "file:///a/b/issues/1"]) {
    expect(parseGitHubLink(bad)).toBeNull();
  }
  const references = [...githubReferencesInText("See #28 and other/project#5 but ignore nested/path/tag#8 and word#3", origin)];
  expect(references.map(({ label, url }) => ({ label, url }))).toEqual([
    { label: "#28", url: "https://github.com/example/upstream/issues/28" },
    { label: "other/project#5", url: "https://github.com/other/project/issues/5" },
  ]);
});

test("selects upstream, resolves PR shorthand and routes other repositories through the registered host", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "agentboard2-github-links-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });
    git("init");
    git("remote", "add", "origin", "git@github.com:example/fork.git");
    git("remote", "add", "upstream", "https://github.com/example/upstream.git");
    const folder = mkdtempSync(join(tmpdir(), "agentboard2-folder-links-"));
    try {
      vi.stubEnv("GH_TOKEN", "fixture-token");
      vi.stubEnv("GH_HOST", "github.com");
      const read = vi.fn(async (value: string, init?: RequestInit) => {
        const url = new URL(value);
        expect(url.host).toBe("api.github.com");
        expect(init?.redirect).toBe("error");
        expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer fixture-token");
        if (url.pathname === "/repos/example/upstream/issues/28") return Response.json({ pull_request: {} });
        if (url.pathname === "/repos/example/upstream/pulls/28") return Response.json({
          number: 28, title: "Merged change", state: "closed", merged: true, html_url: "https://github.com/example/upstream/pull/28",
          additions: 4, deletions: 2,
        });
        if (url.pathname === "/repos/other/project/issues/5") return Response.json({
          number: 5, title: "Routed issue", state: "open", html_url: "https://github.com/other/project/issues/5",
          comments: 3, labels: [{ name: "feature" }], user: { login: "tester" },
        });
        if (url.pathname === "/repos/example/upstream/issues/512") return new Response(" ".repeat(513 * 1024) + "{}");
        return new Response("", { status: 404 });
      });
      vi.stubGlobal("fetch", read);
      const previews = new GitHubLinkPreviews();
      expect(await githubReference(cwd)).toEqual(origin);
      const alias = "https://github.com/example/upstream/issues/28";
      expect(await previews.read(cwd, [], alias)).toMatchObject({
        kind: "github", item: { state: "merged", target: { type: "pr", number: 28 }, additions: 4, deletions: 2 },
      });
      expect((await previews.read(cwd, [], alias)).kind).toBe("github");
      expect(read).toHaveBeenCalledTimes(2);
      expect(await previews.read(cwd, [], "https://unconfigured.example/test/project/issues/5")).toEqual({ kind: "unavailable" });
      expect(read).toHaveBeenCalledTimes(2);
      expect(await previews.read(folder, [cwd], "https://github.com/other/project/issues/5")).toMatchObject({
        kind: "github", item: { state: "open", title: "Routed issue", author: "tester", labels: ["feature"], comments: 3 },
      });
      expect((await previews.read(cwd, [], "https://github.com/example/upstream/issues/99")).kind).toBe("github-unavailable");
      expect((await previews.read(cwd, [], "https://github.com/example/upstream/issues/512")).kind).toBe("github-unavailable");
      git("remote", "set-url", "upstream", "https://acme.ghe.com/example/upstream.git");
      expect(await githubReference(cwd)).toBeNull();
      vi.stubEnv("GH_HOST", "acme.ghe.com");
      vi.stubEnv("GH_TOKEN", "enterprise-token");
      const enterprise = vi.fn(async (value: string, init?: RequestInit) => {
        expect(value).toBe("https://api.acme.ghe.com/repos/example/upstream/issues/28");
        expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer enterprise-token");
        return Response.json({ number: 28, title: "Enterprise issue", state: "open",
          html_url: "https://acme.ghe.com/example/upstream/issues/28", updated_at: { untrusted: true } });
      });
      vi.stubGlobal("fetch", enterprise);
      expect(await previews.read(cwd, [], "https://acme.ghe.com/example/upstream/issues/28")).toMatchObject({
        kind: "github", item: { title: "Enterprise issue", updatedAt: undefined },
      });
      expect(enterprise).toHaveBeenCalledOnce();
      git("remote", "remove", "origin");
      git("remote", "remove", "upstream");
      expect(await previews.read(cwd, [], alias)).toEqual({ kind: "unavailable" });
    } finally { rmSync(folder, { recursive: true, force: true }); }
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test("does not let the GitHub CLI reuse GitHub.com or another tenant's environment token", async () => {
  vi.stubEnv("GH_HOST", "other.ghe.com");
  vi.stubEnv("GH_TOKEN", "default-token");
  vi.stubEnv("github_token", "mixed-case-default");
  vi.stubEnv("GITHUB_TOKEN", "default-token-fallback");
  vi.stubEnv("GH_ENTERPRISE_TOKEN", "other-tenant-token");
  vi.stubEnv("GITHUB_ENTERPRISE_TOKEN", "other-tenant-fallback");
  const savedLogin = ((...args: unknown[]) => {
    const options = args[2] as { env: NodeJS.ProcessEnv };
    expect(options.env.GH_TOKEN).toBeUndefined();
    expect(options.env.GITHUB_TOKEN).toBeUndefined();
    expect(options.env.GH_ENTERPRISE_TOKEN).toBeUndefined();
    expect(options.env.GITHUB_ENTERPRISE_TOKEN).toBeUndefined();
    expect(Object.keys(options.env).map((key) => key.toUpperCase())).not.toContain("GITHUB_TOKEN");
    (args[3] as (error: null, stdout: string, stderr: string) => void)(null, "host-scoped-fixture\n", "");
    return {} as ReturnType<typeof execFile>;
  }) as typeof execFile;
  vi.mocked(execFile).mockImplementationOnce(savedLogin).mockImplementationOnce(savedLogin);
  expect(await ghToken("acme.ghe.com")).toBe("host-scoped-fixture");
  expect(await ghToken("github.com")).toBe("host-scoped-fixture");
  expect(await ghToken("other.ghe.com")).toBe("default-token");
  expect(execFile).toHaveBeenCalledWith("gh", ["auth", "token", "--hostname", "acme.ghe.com"], expect.any(Object), expect.any(Function));
  expect(execFile).toHaveBeenCalledWith("gh", ["auth", "token", "--hostname", "github.com"], expect.any(Object), expect.any(Function));
});
