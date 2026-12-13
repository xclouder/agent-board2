import { expect, test, vi } from "vitest";
import updaterPackage from "electron-updater";
import { checkAndroidUpdate } from "../packages/app/src/updates";
// @ts-expect-error The Electron main process is authored in JavaScript.
import { desktopUpdates, findWindowsUpdate } from "../packages/desktop/src/updates.mjs";

vi.mock("electron-updater", async () => {
  const { EventEmitter } = await import("node:events");
  const events = new EventEmitter();
  const downloadUpdate = vi.fn(async () => {
    events.emit("download-progress", { percent: 57 });
    events.emit("update-downloaded", { version: "0.0.2" });
    return [];
  });
  const updater = Object.assign(events, {
    autoDownload: false,
    setFeedURL: vi.fn(),
    downloadUpdate,
    quitAndInstall: vi.fn(),
  });
  return { default: { autoUpdater: Object.assign(updater, {
    checkForUpdates: vi.fn(async () => {
      updater.emit("update-available", { version: "0.0.2" });
      return { downloadPromise: updater.autoDownload ? downloadUpdate() : null };
    }),
  }) } };
});

test("Android selects the newest published Android tag with an APK", async () => {
  const routes = new Map<string, unknown>([
    ["git/matching-refs/tags/android-v", [
      { ref: "refs/tags/v9.0.0" }, { ref: "refs/tags/android-v0.0.1" },
      { ref: "refs/tags/android-v0.0.10" }, { ref: "refs/tags/android-v0.0.2" },
    ]],
    ["releases/tags/android-v0.0.2", { draft: false, assets: [
      { name: "AgentBoard2-android.apk", size: 64 },
      { name: "AgentBoard2-android-0.0.2.apk", size: 96 },
    ] }],
  ]);
  const fetcher: typeof fetch = async (input) => {
    const key = String(input).split("/agent-board2/")[1];
    return routes.has(key) ? Response.json(routes.get(key)) : new Response(null, { status: 404 });
  };
  await expect(checkAndroidUpdate("0.0.1", fetcher)).resolves.toMatchObject({ kind: "available", version: "0.0.2",
    apk: { url: "https://github.com/xclouder/agent-board2/releases/download/android-v0.0.2/AgentBoard2-android-0.0.2.apk", size: 96 } });
  routes.set("releases/tags/android-v0.0.2", { draft: false, assets: [{ name: "AgentBoard2-android.apk" }] });
  await expect(checkAndroidUpdate("0.0.1", fetcher)).resolves.toMatchObject({ apk: {
    url: "https://github.com/xclouder/agent-board2/releases/download/android-v0.0.2/AgentBoard2-android.apk",
  } });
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
  const assetUrls: string[] = [];
  const legacyFetcher: typeof fetch = async (input, options) => {
    const url = String(input);
    if (options?.method !== "HEAD") return fetcher(input, options);
    assetUrls.push(url);
    return new Response(null, { status: url.endsWith("AgentBoard2-android.apk") ? 200 : 404 });
  };
  await expect(checkAndroidUpdate("0.0.1", legacyFetcher)).resolves.toMatchObject({
    apk: { url: expect.stringMatching(/android-v0\.0\.3\/AgentBoard2-android\.apk$/u) },
  });
  expect(assetUrls.map((url) => url.split("/").at(-1))).toEqual(["AgentBoard2-android-0.0.3.apk", "AgentBoard2-android.apk"]);
});

test.runIf(process.platform === "win32")("Windows downloads a newer stable release and waits for the daemon before installing", async () => {
  vi.stubGlobal("fetch", async () => Response.json([{
    tag_name: "v0.0.2", draft: false, prerelease: false,
    assets: [{ name: "latest.yml" }, { name: "AgentBoard2-0.0.2-x64-setup.exe" }],
  }]));
  const beforeInstall = vi.fn().mockRejectedValueOnce(new Error("daemon busy")).mockResolvedValueOnce(undefined);
  const publish = vi.fn();
  const updater = updaterPackage.autoUpdater;
  const download = Promise.withResolvers<string[]>();
  vi.mocked(updater.downloadUpdate).mockRejectedValueOnce(new Error("network interrupted"))
    .mockReturnValueOnce(download.promise);
  try {
    const updates = desktopUpdates({ isPackaged: true, getVersion: () => "0.0.1" }, publish, beforeInstall);
    await expect(updates.check()).resolves.toMatchObject({ kind: "error", message: "network interrupted" });
    const check = updates.check();
    await vi.waitFor(() => expect(updater.downloadUpdate).toHaveBeenCalledTimes(2));
    expect(updater.setFeedURL).toHaveBeenCalledWith({
      provider: "generic", url: "https://github.com/xclouder/agent-board2/releases/download/v0.0.2/",
    });
    await expect(updates.check()).resolves.toMatchObject({ kind: "downloading", version: "0.0.2" });
    await updates.install();
    expect(beforeInstall).not.toHaveBeenCalled();
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(2);
    expect(publish.mock.calls.map(([state]) => state.kind)).toEqual([
      "checking", "downloading", "error", "checking", "downloading",
    ]);
    updater.emit("download-progress", { percent: 57 });
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ kind: "downloading", percent: 57 }));
    updater.emit("update-downloaded", { version: "0.0.2" });
    download.resolve([]);
    await expect(check).resolves.toMatchObject({ kind: "downloaded", version: "0.0.2" });
    await expect(updates.install()).resolves.toMatchObject({ kind: "downloaded", message: "daemon busy" });
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    await updates.install();
    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true);
  } finally {
    vi.unstubAllGlobals();
    updater.removeAllListeners();
  }
});
