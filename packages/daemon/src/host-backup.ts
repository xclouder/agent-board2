import {
  openSync,
  closeSync,
  readSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  lstatSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join, resolve, dirname, basename } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { writeJson } from "./store.js";

function digest(file: string) {
  const hasher = createHash("sha256");
  const bytes = Buffer.allocUnsafe(1024 * 1024);
  const fd = openSync(file, "r");
  try {
    let n: number;
    while ((n = readSync(fd, bytes)) > 0) hasher.update(bytes.subarray(0, n));
    return hasher.digest("hex");
  } finally {
    closeSync(fd);
  }
}
function manifest(root: string, sub = ""): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  for (const name of readdirSync(join(root, sub))) {
    const path = join(sub, name);
    if (path === "backup-manifest.json") continue;
    const file = join(root, path);
    const info = lstatSync(file);
    if (info.isSymbolicLink()) throw Error("备份目录中包含链接 " + path);
    if (info.isDirectory()) Object.assign(result, manifest(root, path));
    else if (info.isFile()) result[path] = digest(file);
    else throw Error("不支持的备份文件 " + path);
  }
  return result;
}
function verify(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok") throw Error("备份数据库检查失败");
    db.prepare("SELECT data FROM board").get();
  } finally {
    db.close();
  }
}
export function backupHost(home: string) {
  const dest = join(dirname(resolve(home)), basename(home) + "-backups", Date.now() + "-" + randomUUID());
  mkdirSync(dest, { recursive: true, mode: 0o700 });
  const file = join(dest, "board.db");
  const db = new DatabaseSync(join(home, "board.db"), { readOnly: true });
  try {
    db.prepare("VACUUM INTO ?").run(file);
  } finally {
    db.close();
  }
  verify(file);
  for (const name of readdirSync(home)) {
    if (
      /^(board\.db($|-)|daemon\.lock$|daemon\.guard($|-)|connection\.json$|diagnostics$|daemon\.log|account-host\.json|backup-manifest\.json)/.test(
        name,
      )
    )
      continue;
    cpSync(join(home, name), join(dest, name), {
      recursive: true,
      force: false,
      errorOnExist: true,
      verbatimSymlinks: true,
    });
  }
  const files = manifest(dest);
  writeJson(join(dest, "backup-manifest.json"), files);
  return dest;
}
// Never overwrite a running host or its newer data.
export function restoreHost(source: string, target: string) {
  if (
    existsSync(target) ||
    resolve(target).startsWith(resolve(source) + "/") ||
    resolve(target).startsWith(resolve(source) + "\\")
  )
    throw Error("请选择备份目录外、尚不存在的恢复目录");
  const files = JSON.parse(readFileSync(join(source, "backup-manifest.json"), "utf8"));
  const check = (dir: string) => {
    const actual = manifest(dir);
    if (
      Object.keys(files).length !== Object.keys(actual).length ||
      Object.keys(files).some((k) => actual[k] !== files[k]) ||
      !files["identity.json"] ||
      !files["board.db"]
    )
      throw Error("备份校验失败");
  };
  check(source);
  mkdirSync(target, { mode: 0o700 });
  for (const name of readdirSync(source))
    if (name !== "backup-manifest.json")
      cpSync(join(source, name), join(target, name), { recursive: true, force: false, errorOnExist: true });
  check(target);
  verify(join(target, "board.db"));
  return target;
}
