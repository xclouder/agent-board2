import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

// Pinned against https://nodejs.org/dist/v24.23.0/SHASUMS256.txt
const nodeVersion = "24.23.0";
const hashes = {
  arm64: "fceeebf57c1f4f18aa6aa92114e60e3a55fa8a31210fffac52a2886b24a957c6",
  x64: "fea7684ed898b204119a840a8283e7062eb61c5a185c1965996d2ebfc36ef666",
};
const cache = "artifacts/mac-runtime";
const lock = JSON.parse(readFileSync("package-lock.json", "utf8")).packages;

function download(url, digest, algorithm = "sha256", encoding = "hex") {
  mkdirSync(cache, { recursive: true });
  const path = join(cache, basename(url));
  const valid = file => createHash(algorithm).update(readFileSync(file)).digest(encoding) === digest;
  if (existsSync(path) && valid(path)) return path;
  const tmp = path + "." + process.pid;
  try {
    console.log("Downloading", basename(url));
    execFileSync("curl", ["-fsSL", "--proto", "=https", "--retry", "2", "--max-time", "300", "-o", tmp, url],
      { stdio: "inherit", windowsHide: true });
    if (!valid(tmp)) throw new Error("Checksum mismatch for " + path);
    renameSync(tmp, path);
    return path;
  } finally { rmSync(tmp, { force: true }); }
}

export function runtime(arch) {
  const prefix = `node-v${nodeVersion}-darwin-${arch}`;
  const node = download(`https://nodejs.org/dist/v${nodeVersion}/${prefix}.tar.gz`, hashes[arch]);
  const modules = [`@koromix/koffi-darwin-${arch}`, "@transcribe-cpp/darwin-" +
    (arch === "arm64" ? "arm64-metal" : "x64-cpu")].map(name => {
    const { integrity, version } = lock["node_modules/" + name];
    if (!integrity.startsWith("sha512-")) throw new Error("Missing SHA-512 for " + name);
    const url = `https://registry.npmjs.org/${name}/-/${basename(name)}-${version}.tgz`;
    return { name, path: download(url, integrity.slice(7), "sha512", "base64") };
  });
  return { prefix, node, modules };
}
