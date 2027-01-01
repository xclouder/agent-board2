import { rename, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

// Windows can briefly hold a module open while a watcher imports it.
// Never delete the working version or expose an incomplete replacement.
export async function publishModule(path, contents) {
  const temp = path + ".tmp";
  try {
    await writeFile(temp, contents);
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temp, path);
        return;
      } catch (error) {
        if (process.platform !== "win32" || attempt >= 6 || !["EBUSY", "EACCES", "EPERM"].includes(error.code)) throw error;
        await delay(15 * 2 ** attempt);
      }
    }
  } finally {
    await rm(temp, { force: true });
  }
}
