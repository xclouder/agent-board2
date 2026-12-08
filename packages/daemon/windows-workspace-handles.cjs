const { createRequire } = require("node:module");
const { readlink } = require("node:fs/promises");
const { join, win32 } = require("node:path");
const { promisify } = require("node:util");

let windowsFiles;

function fileApi() {
  if (windowsFiles) return windowsFiles;
  let koffi;
  try { koffi = require("koffi"); }
  catch (error) {
    if (error.code !== "MODULE_NOT_FOUND" || !process.resourcesPath) throw error;
    koffi = createRequire(join(process.resourcesPath, "package.json"))("koffi");
  }
  const kernel = koffi.load("kernel32.dll");
  const create = kernel.func("intptr_t __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *security, uint32_t disposition, uint32_t flags, intptr_t template)");
  windowsFiles = {
    open: promisify(create.async),
    attributes: kernel.func("int __stdcall GetFileInformationByHandleEx(intptr_t handle, int query, void *data, uint32_t length)"),
    close: kernel.func("int __stdcall CloseHandle(intptr_t handle)"),
  };
  return windowsFiles;
}

const readDataAndAttributes = 0x81;
const shareRead = 1;
const shareWrite = 2;
const openExisting = 3;
const openDirectoryWithoutFollowingLinks = 0x02200000;
const attributeTagInfo = 9;
const directory = 0x10;
const reparsePoint = 0x400;

// Prevent writes to the selected file and deletion or replacement of its path during native dispatch.
exports.withWindowsWorkspaceHandles = async function withWindowsWorkspaceHandles(path, run, pinFileContents, checkLink) {
  const api = fileApi();
  const handles = new Map();
  let hops = 0;
  try {
    while (true) {
      const root = win32.parse(path).root;
      const parts = path.slice(root.length).split("\\").filter(Boolean);
      let current = root;
      let next;
      for (const [index, part] of ["", ...parts].entries()) {
        if (part) current = win32.join(current, part);
        const parent = index < parts.length;
        let pinned = handles.get(current);
        if (!pinned) {
          const share = parent || !pinFileContents ? shareRead | shareWrite : shareRead;
          const handle = await api.open(win32.toNamespacedPath(current), readDataAndAttributes, share, null,
            openExisting, openDirectoryWithoutFollowingLinks, 0);
          if (handle === -1 || handle === -1n) throw new Error("无法锁定此文件路径，请稍后重试");
          pinned = { handle, attributes: 0 };
          handles.set(current, pinned);
          const info = Buffer.alloc(8);
          if (!api.attributes(handle, attributeTagInfo, info, info.length)) throw new Error("无法核验此文件路径");
          pinned.attributes = info.readUInt32LE(0);
        }
        const { attributes } = pinned;
        if (attributes & reparsePoint) {
          checkLink(current, true);
          if (++hops > 32) throw new Error("文件链接包含循环");
          const link = (await readlink(current)).replace(/^\\\\\?\\UNC\\/iu, "\\\\").replace(/^\\\\\?\\(?=[a-z]:)/iu, "");
          const target = win32.resolve(win32.dirname(current), link);
          checkLink(target);
          next = win32.join(target, ...parts.slice(index));
          checkLink(next);
          break;
        }
        if (parent && !(attributes & directory)) throw new Error("此路径不是文件夹");
      }
      if (!next) return await run(current);
      path = next;
    }
  } finally {
    for (const { handle } of [...handles.values()].reverse()) api.close(handle);
  }
};
