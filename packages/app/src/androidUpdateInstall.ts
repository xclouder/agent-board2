import { Directory, File, FileMode, Paths } from "expo-file-system";
import { androidApkName, type UpdateState } from "./updates";

function validateApk(file: File | null, size?: number): asserts file is File {
  if (!file?.exists || !file.size || (size !== undefined && file.size !== size)) {
    throw new Error("安装包下载不完整，请重试");
  }
  const handle = file.open(FileMode.ReadOnly);
  try {
    const header = handle.readBytes(4);
    if (header[0] !== 80 || header[1] !== 75 || header[2] !== 3 || header[3] !== 4) {
      throw new Error("下载的文件不是有效的 Android 安装包");
    }
  } finally { handle.close(); }
}

export async function downloadAndroidApk(update: UpdateState, signal: AbortSignal, progress: (percent: number) => void): Promise<File> {
  if (!update.version || !update.apk) throw new Error("此版本缺少 Android 安装包");
  const directory = new Directory(Paths.cache, "agentboard2-updates");
  directory.create({ idempotent: true, intermediates: true });
  const name = androidApkName(update.version);
  const complete = new File(directory, name);
  for (const entry of directory.list()) {
    if (entry instanceof File && entry.name !== name && /^AgentBoard2-android-[0-9.]+\.apk(?:\.part)?$/u.test(entry.name)) {
      try { entry.delete(); } catch { /* A previous installer may still be reading this file. */ }
    }
  }
  if (complete.exists) {
    try {
      validateApk(complete, update.apk.size);
      return complete;
    } catch { complete.delete(); }
  }
  const target = new File(directory, name + ".part");
  if (target.exists) target.delete();
  try {
    const download = File.createDownloadTask(update.apk.url, target, {
      signal,
      onProgress: ({ bytesWritten, totalBytes }) => {
        if (totalBytes > 0) progress(Math.min(100, Math.floor(bytesWritten / totalBytes * 100)));
      },
    });
    const file = await download.downloadAsync();
    validateApk(file, update.apk.size);
    file.move(complete);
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
