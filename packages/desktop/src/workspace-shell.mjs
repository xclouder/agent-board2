import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, normalize, relative, sep } from "node:path";
import { withWindowsWorkspaceHandles } from "./windows-workspace-handles.mjs";

const launchable = new Set([
  "exe com scr pif bat cmd hta cpl msc msi msp mst msix msixbundle appx appxbundle appref-ms application gadget xbap jar",
  "js jse vb vbe vbs vbscript wsf wsh ws wsc sct shb shs ps1 ps1xml ps2 ps2xml psc1 psc2 psd1 psm1 msh msh1 msh2 mshxml msh1xml msh2xml",
  "scf lnk url website reg inf ins isp chm hlp dll ocx sys drv xll xnk settingcontent-ms library-ms search-ms searchconnector-ms diagcab mof",
  "py pyc pyo pyw pyz pyzw theme themepack deskthemepack msu iso img vhd vhdx",
  "app command tool terminal action workflow scpt scptd applescript fileloc webloc inetloc mobileconfig pkg mpkg dmg kext prefpane osax",
  "sh bash csh ksh zsh desktop run deb rpm appimage mjs cjs ts mts cts rb pl pm fish lua php tcl",
].join(" ").split(" "));
const archives = new Set("zip tar gz tgz bz2 tbz tbz2 xz txz zst lz lzma z 7z rar cab war ear apk ipa xpi crx vsix nupkg".split(" "));
const documents = new Set([
  "txt md markdown rst log csv tsv json jsonc toml xml yaml yml ini conf config cfg sql diff patch",
  "pdf rtf doc docx odt xls xlsx ods ppt pptx odp epub html htm",
  "png jpg jpeg webp gif bmp tiff tif ico avif heic svg flac mp3 m4a aac ogg wav mp4 m4v mkv webm mov",
  "c h cpp hpp cc java kt css less scss go rs swift",
].join(" ").split(" "));
const executableSignatures = [
  [0x4d, 0x5a], [0x7f, 0x45, 0x4c, 0x46],
  [0xfe, 0xed, 0xfa, 0xce], [0xfe, 0xed, 0xfa, 0xcf], [0xce, 0xfa, 0xed, 0xfe], [0xcf, 0xfa, 0xed, 0xfe],
  [0xca, 0xfe, 0xba, 0xbe], [0xca, 0xfe, 0xba, 0xbf], [0xbe, 0xba, 0xfe, 0xca], [0xbf, 0xba, 0xfe, 0xca],
];
export function linkedFileAction({ names, info, head }, platform = process.platform, pathExt = process.env.PATHEXT) {
  const windows = platform === "win32";
  const extensions = names.map((name) => {
    const last = name.split(windows ? /[/\\]/u : "/").at(-1);
    return extname(windows ? last.split(":")[0].replace(/[. ]+$/u, "") : last).slice(1).toLowerCase();
  });
  const extra = windows ? (pathExt ?? "").toLowerCase().split(";").map((entry) => entry.trim().replace(/^\./u, "")) : [];
  const hasMagic = (signature) => signature.every((byte, index) => head[index] === byte);
  const couldLaunch = extensions.some((ext) => ext && (launchable.has(ext) || extra.includes(ext)));
  if (info.isDirectory()) return couldLaunch ? "reveal" : "open";
  if (!info.isFile() || extensions.some((ext) => archives.has(ext)) ||
      executableSignatures.some(hasMagic)) return "reveal";
  const hasShebang = head[0] === 0x23 && head[1] === 0x21;
  const executableWithoutType = !windows && (Number(info.mode) & 0o111) !== 0 && extensions.some((ext) => !ext);
  return couldLaunch || hasShebang || executableWithoutType || !extensions.every((ext) => documents.has(ext)) ? "reveal" : "open";
}

function assertInWorkspace(cwd, path) {
  if (typeof cwd !== "string" || typeof path !== "string" || !isAbsolute(cwd) || !isAbsolute(path)) {
    throw new Error("工作区文件路径无效");
  }
  const inner = relative(cwd, path);
  if (isAbsolute(inner) || inner === ".." || inner.startsWith(`..${sep}`) ||
    inner.split(sep).some((part) => part.toLowerCase() === ".git")) {
    throw new Error("请选择当前工作区内的路径");
  }
  if (process.platform === "win32") {
    const workspaceName = (name) => normalize(name).replace(/^[a-z]:/iu, (drive) => drive.toUpperCase()).replace(/\\+$/u, "");
    const base = workspaceName(cwd);
    const target = workspaceName(path);
    if (target !== base && !target.startsWith(base + sep)) throw new Error("请选择当前工作区内的路径");
    if (inner.split(sep).some((part) => /[<>|?*":]|[. ]$/u.test(part))) throw new Error("工作区文件路径无效");
    if (/\.\{[a-f0-9-]{36}\}(?:[\\/]|$)/iu.test(path)) throw new Error("无法用系统应用打开此文件夹类型");
  }
}

export async function withWorkspaceShellTarget(source, requested, action, run) {
  assertInWorkspace(source.cwd, source.path);
  const dispatch = async (path) => run(await inspectWorkspaceShellTarget({ ...source, path }, requested, action));
  return process.platform === "win32"
    ? withWindowsWorkspaceHandles(source.path, dispatch, action === "open", (path, linkPoint) => {
      assertInWorkspace(source.cwd, path);
      if (linkPoint && relative(source.cwd, path) === "") throw new Error("工作区位置已变化，请重新打开");
    })
    : dispatch(source.path);
}

async function inspectWorkspaceShellTarget({ cwd, path }, requested, action) {
  assertInWorkspace(cwd, path);
  const resolved = await realpath(path);
  assertInWorkspace(cwd, resolved);
  if (relative(path, resolved) !== "") throw new Error("文件位置已变化，请重新打开");
  const info = await lstat(resolved, { bigint: true });
  if (!info.isFile() && !info.isDirectory()) throw new Error("此路径不是文件或文件夹");
  if (action === "copy") {
    if (!info.isFile()) throw new Error("只能复制文件，无法复制文件夹");
    return { path: resolved, action };
  }
  if (action === "reveal") return { path: resolved, action: "reveal" };
  if (action === "prefer-editor" && info.isFile()) return { path: resolved, action: "editor" };
  let head = Buffer.alloc(0);
  if (info.isFile()) {
    const fd = await open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const actual = await fd.stat({ bigint: true });
      const changed = process.platform !== "win32" && (actual.ino !== info.ino || actual.dev !== info.dev);
      if (!actual.isFile() || changed) throw new Error("文件位置已变化，请重新打开");
      const buffer = Buffer.alloc(4096);
      const { bytesRead } = await fd.read(buffer, 0, buffer.length, 0);
      head = buffer.subarray(0, bytesRead);
    } finally { await fd.close(); }
  }
  return { path: resolved, action: linkedFileAction({ names: [requested || basename(cwd), resolved], info, head }) };
}
