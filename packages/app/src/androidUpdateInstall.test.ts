import { beforeEach, expect, test, vi } from "vitest";
import { downloadAndroidApk, installAndroidApk } from "./androidUpdateInstall";

const native = vi.hoisted(() => ({
  download: vi.fn(),
  launch: vi.fn(),
  remove: vi.fn(),
  header: vi.fn(),
  cached: false,
}));
vi.mock("expo-file-system", () => ({
  Paths: { cache: "cache" },
  FileMode: { ReadOnly: "r" },
  Directory: class { create() {} list() { return []; } },
  File: class TestFile {
    exists: boolean;
    constructor(_directory: unknown, name: string) { this.exists = native.cached && name.endsWith(".apk"); }
    move() { native.cached = true; }
    size = 42;
    contentUri = "content://fixture/update.apk";
    static createDownloadTask = native.download;
    delete = native.remove;
    open = () => ({ readBytes: native.header, close() {} });
  },
}));
vi.mock("expo-intent-launcher", () => ({ startActivityAsync: native.launch }));

const update = { kind: "available", installed: "0.0.6", version: "0.0.7",
  apk: { url: "https://example.test/AgentBoard2-android-0.0.7.apk", size: 42 } } as const;

beforeEach(() => {
  vi.clearAllMocks();
  native.cached = false;
  native.header.mockReturnValue([80, 75, 3, 4]);
  native.download.mockImplementation((_url, target, options) => ({
    downloadAsync: async () => {
      options.onProgress({ bytesWritten: 21, totalBytes: 42 });
      target.exists = true;
      return target;
    },
  }));
});

test("downloads the APK with progress and hands it to the Android package installer", async () => {
  const progress = vi.fn();
  const file = await downloadAndroidApk(update, new AbortController().signal, progress);
  expect(progress).toHaveBeenCalledWith(50);
  await installAndroidApk(file);
  expect(native.launch).toHaveBeenCalledWith("android.intent.action.VIEW", {
    data: "content://fixture/update.apk", type: "application/vnd.android.package-archive", flags: 1,
  });
});

test("cleans up a download whose byte count or file header does not match the APK", async () => {
  const signal = new AbortController().signal;
  await expect(downloadAndroidApk({ ...update, apk: { ...update.apk, size: 100 } }, signal, () => {}))
    .rejects.toThrow("下载不完整");
  native.header.mockReturnValue([60, 104, 116, 109]);
  await expect(downloadAndroidApk(update, signal, () => {})).rejects.toThrow("不是有效的 Android 安装包");
  expect(native.remove).toHaveBeenCalledTimes(2);
  expect(native.launch).not.toHaveBeenCalled();
});

test("reuses a completed Android download on the next check without launching the installer", async () => {
  const signal = new AbortController().signal;
  await downloadAndroidApk(update, signal, () => {});
  await downloadAndroidApk(update, signal, () => {});
  expect(native.download).toHaveBeenCalledTimes(1);
  expect(native.header).toHaveBeenCalledTimes(2);
  expect(native.launch).not.toHaveBeenCalled();
});
