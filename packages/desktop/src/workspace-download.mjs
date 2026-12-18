import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, lstat, open, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { withWorkspaceShellTarget } from "./workspace-shell.mjs";

const chunkBytes = 384 * 1024;
const idleTimeout = 5 * 60_000;
const noHardLinks = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV", "EMLINK"]);
const originMark = "[ZoneTransfer]\r\nZoneId=3\r\n";

function downloadName(value) {
  if (typeof value !== "string" || !value || value.length > 4096) throw new Error("下载文件名无效");
  const name = value.slice(0, 255).replace(/[<>:"/\\|?*\x00-\x1f\x7f]/gu, "_").replace(/[. ]+$/u, "");
  const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu;
  return !name || reserved.test(name) ? "download" : name;
}

async function fileAt(path, hash = false) {
  let handle;
  try {
    if (!(await lstat(path)).isFile()) throw new Error("请选择普通文件作为保存位置");
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const info = await handle.stat({ bigint: true });
    if (!info.isFile()) throw new Error("请选择普通文件作为保存位置");
    if (hash) {
      const digest = createHash("sha256");
      for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
      if (!sameFile(info, await handle.stat({ bigint: true }))) throw new Error("保存位置已变化");
      return { info, digest: digest.digest("hex") };
    }
    return info;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  } finally { await handle?.close(); }
}

function sameContents(left, right) {
  if (!left || !right) return left === right;
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.mtimeNs === right.mtimeNs;
}

function sameFile(left, right) {
  return sameContents(left, right) && left?.ctimeNs === right?.ctimeNs;
}

async function publishWithoutReplacing(source, target) {
  try { await link(source, target); }
  catch (error) {
    if (!noHardLinks.has(error.code)) throw error;
    await copyFile(source, target, constants.COPYFILE_EXCL);
  }
}

async function publishDownload(state, staged) {
  const { temp, destination, directory, before } = state;
  if (await realpath(directory) !== directory || !sameFile(await fileAt(temp), staged) ||
      !sameFile(await fileAt(destination), before)) throw new Error("保存位置已变化，请重新下载");
  if (state.canceled) return;
  const backup = join(directory, `.agentboard2-${state.id}.backup`);
  let backedUp = false;
  try {
    if (before) {
      // Reserve a new backup name before moving anything, keeping an unrelated file out of the overwrite.
      await (await open(backup, "wx", 0o600)).close();
      try { await rename(destination, backup); }
      catch (error) { await rm(backup, { force: true }); throw error; }
      backedUp = true;
      if (!sameContents(await fileAt(backup), before)) throw new Error("保存位置已变化，请重新下载");
    }
    await publishWithoutReplacing(temp, destination);
    const result = await fileAt(destination, true);
    if (!result || result.digest !== state.digest.digest("hex")) throw new Error("保存位置已变化，请重新下载");
    if (backedUp) await rm(backup, { force: true }).catch(() => {});
    return result;
  } catch (error) {
    if (backedUp) {
      try { await publishWithoutReplacing(backup, destination); await rm(backup, { force: true }); }
      catch { throw new Error(`保存位置已变化。原文件保存在 ${backup}`, { cause: error }); }
    }
    throw error;
  }
}

async function hasWindowsDownloadMark(path) {
  if (process.platform !== "win32") return true;
  return (await readFile(path + ":Zone.Identifier", "utf8").catch(() => "")) === originMark;
}

export function workspaceDownloadHandler({ assertRenderer, saveDialog, shell, previewReport }) {
  const pending = new WeakMap();
  const saved = new WeakMap();

  async function discard(state) {
    clearTimeout(state.timer);
    state.owner.removeListener("destroyed", state.cancel);
    state.owner.removeListener("render-process-gone", state.cancel);
    state.owner.removeListener("did-start-navigation", state.navigation);
    if (pending.get(state.owner) === state) pending.delete(state.owner);
    const handle = state.handle;
    state.handle = undefined;
    await handle?.close().catch(() => {});
    if (state.temp) await rm(state.temp, { force: true }).catch(() => {});
  }

  function touch(state) {
    clearTimeout(state.timer);
    state.timer = setTimeout(state.cancel, idleTimeout);
    state.timer.unref();
  }

  async function begin(event, { name, size, openAfter, report }) {
    const suggested = downloadName(name);
    if (report && (!previewReport || !/\.html?$/iu.test(suggested) || openAfter)) throw new Error("请选择 HTML 报告");
    if (!Number.isSafeInteger(size) || size < 0 || typeof openAfter !== "boolean") throw new Error("下载参数无效");
    const owner = event.sender;
    if (pending.has(owner)) throw new Error("请等待当前文件下载完成");
    const state = { owner, id: randomUUID(), suggested, size, openAfter, received: 0, busy: true, digest: createHash("sha256") };
    pending.set(owner, state);
    state.cancel = () => {
      state.canceled = true;
      if (!state.busy) void discard(state);
    };
    state.navigation = (event) => {
      if (event.isMainFrame && !event.isSameDocument) state.cancel();
    };
    owner.once("destroyed", state.cancel);
    owner.once("render-process-gone", state.cancel);
    owner.on("did-start-navigation", state.navigation);
    try {
      state.report = report === true;
      const choice = state.report ? { filePath: join(tmpdir(), state.id + ".html") }
        : await saveDialog(owner, { defaultPath: suggested });
      if (choice.canceled || !choice.filePath || state.canceled) { await discard(state); return null; }
      assertRenderer(event);
      const location = choice.filePath;
      const name = basename(location);
      if (!isAbsolute(location) || downloadName(name) !== name) throw new Error("保存位置无效");
      state.directory = await realpath(dirname(location));
      state.destination = join(state.directory, name);
      state.before = await fileAt(state.destination);
      state.temp = join(state.directory, `.agentboard2-${state.id}.download`);
      state.handle = await open(state.temp, "wx", 0o600);
      if (state.canceled) { await discard(state); return null; }
      state.busy = false;
      touch(state);
      return state.id;
    } catch (error) { await discard(state); throw error; }
  }

  async function openSaved(event, receipt) {
    const source = { cwd: receipt.directory, path: receipt.destination };
    await withWorkspaceShellTarget(source, receipt.suggested, "open", async (target) => {
      assertRenderer(event);
      const actual = await fileAt(target.path, true);
      if (!actual || !sameContents(actual.info, receipt.info) || actual.digest !== receipt.digest) throw new Error("下载的文件已变化");
      if (target.action === "reveal" || !await hasWindowsDownloadMark(target.path)) shell.showItemInFolder(target.path);
      else if (await shell.openPath(target.path)) throw new Error("文件已下载，无法用默认应用打开");
    });
  }

  return async (event, request) => {
    assertRenderer(event);
    if (request?.action === "start") return begin(event, request);
    if (request?.action === "open") {
      const receipt = saved.get(event.sender);
      if (!receipt || receipt.id !== request.id) throw new Error("下载记录已失效");
      return openSaved(event, receipt);
    }
    const state = pending.get(event.sender);
    if (!state || state.id !== request?.id) {
      if (request?.action === "cancel") return;
      throw new Error("下载已结束");
    }
    if (request.action === "cancel") { state.cancel(); return; }
    if (!state.handle || state.busy || state.canceled) throw new Error("下载状态无效");
    state.busy = true;
    try {
      if (request.action === "append") {
        const { data, offset } = request;
        if (typeof data !== "string" || !data || data.length > chunkBytes / 3 * 4 || offset !== state.received ||
            data.length % 4 !== 0) throw new Error("下载数据无效");
        const bytes = Buffer.from(data, "base64");
        if (!bytes.length || bytes.length > chunkBytes || bytes.length + state.received > state.size ||
            bytes.toString("base64") !== data) throw new Error("下载数据无效");
        for (let written = 0; written < bytes.length;) {
          const { bytesWritten } = await state.handle.write(bytes, written, bytes.length - written, offset + written);
          if (!bytesWritten) throw new Error("无法写入下载文件");
          written += bytesWritten;
        }
        state.digest.update(bytes);
        state.received += bytes.length;
        touch(state);
        return;
      }
      if (request.action !== "finish" || state.received !== state.size) throw new Error("下载数据不完整");
      if (process.platform === "win32") {
        await writeFile(state.temp + ":Zone.Identifier", originMark).catch(() => {});
      }
      const staged = await state.handle.stat({ bigint: true });
      if (Number(staged.size) !== state.size) throw new Error("下载数据不完整");
      await state.handle.sync();
      await state.handle.close();
      state.handle = undefined;
      if (state.report) {
        assertRenderer(event);
        if (!state.canceled) await previewReport(state.owner, state.temp, state.suggested);
        return state.suggested;
      }
      const published = await publishDownload(state, staged);
      if (!published) return;
      const receipt = { id: state.id, directory: state.directory, destination: state.destination, suggested: state.suggested, ...published };
      if (!state.canceled) {
        saved.set(event.sender, receipt);
        if (state.openAfter) await openSaved(event, receipt);
      }
      return basename(state.destination);
    } catch (error) {
      state.canceled = true;
      throw error;
    } finally {
      state.busy = false;
      if (state.canceled || request.action === "finish") await discard(state);
    }
  };
}
