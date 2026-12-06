import { expect, test } from "vitest";
import { checkAndroidUpdate } from "../packages/app/src/updates";
// @ts-expect-error The Electron main process is authored in JavaScript.
import { findWindowsUpdate } from "../packages/desktop/src/updates.mjs";

test("Android selects the newest published Android tag with an APK", async () => {
  const routes = new Map<string, unknown>([
    ["git/matching-refs/tags/android-v", [
      { ref: "refs/tags/v9.0.0" }, { ref: "refs/tags/android-v0.0.1" },
      { ref: "refs/tags/android-v0.0.10" }, { ref: "refs/tags/android-v0.0.2" },
    ]],
    ["releases/tags/android-v0.0.2", { draft: false, assets: [{ name: "AgentBoard2-android.apk" }] }],
  ]);
  const fetcher: typeof fetch = async (input) => {
    const key = String(input).split("/agent-board2/")[1];
    return routes.has(key) ? Response.json(routes.get(key)) : new Response(null, { status: 404 });
  };
  await expect(checkAndroidUpdate("0.0.1", fetcher)).resolves.toMatchObject({ kind: "available", version: "0.0.2" });
  await expect(checkAndroidUpdate("0.0.10", fetcher)).resolves.toMatchObject({ kind: "current" });
});

test("Windows selects the latest stable desktop manifest independently of Android releases", async () => {
  const release = (tag: string, match = true, prerelease = false) => ({
    tag_name: tag, draft: false, prerelease, assets: [
      { name: "latest.yml" }, { name: match ? `AgentBoard2-${tag.slice(1)}-x64-setup.exe` : "AgentBoard2-android.apk" },
    ],
  });
  await expect(findWindowsUpdate(async () => Response.json([
    release("android-v9.2.0", false), release("v2.0.0", false), release("v1.0.0", true, true),
    release("v0.0.2"), release("v0.0.10"),
  ]))).resolves.toBe("v0.0.10");
  await expect(findWindowsUpdate(async () => new Response(null, { status: 404 }))).resolves.toBeUndefined();
});

test("both clients check published assets when the GitHub API is rate limited", async () => {
  const fetcher: typeof fetch = async (input, options) => {
    const url = String(input);
    if (url.includes("api.github.com")) return new Response(null, { status: 403 });
    if (url.endsWith(".atom")) return new Response(`
      <link href="https://github.com/xclouder/agent-board2/releases/tag/android-v0.0.3"/>
      <link href="https://github.com/xclouder/agent-board2/releases/tag/v0.0.2"/>
    `);
    expect(options?.method).toBe("HEAD");
    return new Response(null, { status: 200 });
  };
  await expect(findWindowsUpdate(fetcher)).resolves.toBe("v0.0.2");
  await expect(checkAndroidUpdate("0.0.1", fetcher)).resolves.toMatchObject({ kind: "available", version: "0.0.3" });
});
