import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const version = JSON.parse(readFileSync("package.json", "utf8")).version;
export const installer = "artifacts/install-agentboard2-daemon.sh";
export const archive = arch => "artifacts/AgentBoard2-daemon-macos-" + arch + "-" + version + ".tgz";

export function renderInstaller() {
  const hash = arch => createHash("sha256").update(readFileSync(archive(arch))).digest("hex");
  return readFileSync("scripts/macos/install.sh", "utf8").replaceAll("\r\n", "\n")
    .replace("@VERSION@", version).replace("@ARM64@", hash("arm64")).replace("@X64@", hash("x64"));
}

export function verifiedMacAssets() {
  if (readFileSync(installer, "utf8") !== renderInstaller()) throw new Error("Mac installer and archives differ");
  return [archive("arm64"), archive("x64"), installer];
}
