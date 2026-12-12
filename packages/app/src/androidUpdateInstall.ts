import { Directory, File, FileMode, Paths } from "expo-file-system";
import { androidApkName, type UpdateState } from "./updates";

export async function downloadAndroidApk(update: UpdateState, signal: AbortSignal, progress: (percent: number) => void): Promise<File> {
  if (!update.version || !update.apk) throw new Error("此版本缺少 Android 安装包");
  const directory = new Directory(Paths.cache, "agentboard2-updates");
  directory.create({ idempotent: true, intermediates: true });
  const target = new File(directory, androidApkName(update.version));
  if (target.exists) target.delete();
  try {
    const download = File.createDownloadTask(update.apk.url, target, {
      signal,
      onProgress: ({ bytesWritten, totalBytes }) => {
        if (totalBytes > 0) progress(Math.min(100, Math.floor(bytesWritten / totalBytes * 100)));
      },
    });
    const file = await download.downloadAsync();
    if (!file?.exists || !file.size || (update.apk.size !== undefined && file.size !== update.apk.size)) {
      throw new Error("安装包下载不完整，请重试");
    }
    const handle = file.open(FileMode.ReadOnly);
    try {
      const header = handle.readBytes(4);
      if (header[0] !== 80 || header[1] !== 75 || header[2] !== 3 || header[3] !== 4) {
        throw new Error("下载的文件不是有效的 Android 安装包");
      }
    } finally { handle.close(); }
    return file;
  } catch (error) {
    try { if (target.exists) target.delete(); } catch { /* The cache may have been cleared. */ }
    throw error;
  }
}

export async function installAndroidApk(file: File): Promise<void> {
  const { startActivityAsync } = await import("expo-intent-launcher");
  await startActivityAsync("android.intent.action.VIEW", {
    data: file.contentUri,
    type: "application/vnd.android.package-archive",
    flags: 1, // FLAG_GRANT_READ_URI_PERMISSION
  });
}
