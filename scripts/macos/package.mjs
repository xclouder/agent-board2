import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { build } from "esbuild";
import { archive, installer, renderInstaller, verifiedMacAssets, version } from "./assets.mjs";
import { runtime } from "./runtime.mjs";

mkdirSync("artifacts", { recursive: true });
// Keep the standalone smoke test outside the checkout to prevent dependency fallback.
const tmp = mkdtempSync(join(tmpdir(), "agentboard2-mac-build-"));
const common = join(tmp, "common");

async function smoke(cwd) {
  const profile = mkdtempSync(join(tmp, "profile-"));
  const env = { ...process.env, HOME: profile, USERPROFILE: profile, NODE_PATH: "", AGENTBOARD2_HOME: join(profile, ".agentboard2") };
  const cli = join(cwd, "daemon.cjs");
  const run = (...args) => execFileSync(process.execPath, args, { cwd, env, encoding: "utf8", timeout: 12000 }).trim();
  assert.equal(run(cli, "--version"), version);
  const child = spawn(process.execPath, [cli, "daemon", "start", "--port", "0"],
    { cwd, env, stdio: ["ignore", "ignore", "inherit"] });
  const exited = once(child, "exit");
  try {
    for (let i = 0; i < 120 && child.exitCode === null; i++) {
      if (existsSync(join(env.AGENTBOARD2_HOME, "connection.json"))) break;
      await sleep(100);
    }
    const manage = (...args) => run(join(cwd, "manage.cjs"), ...args);
    assert.ok(manage("status").includes("PID " + child.pid + " "));
    assert.equal(JSON.parse(manage("host", "status")).bound, false);
    console.log("Local daemon and unbound account host status verified");
  } finally {
    child.kill();
    await exited;
  }
}

function pack(arch) {
  const stage = join(tmp, arch);
  const { node, prefix, modules } = runtime(arch);
  cpSync(common, stage, { recursive: true });
  const extract = (file, dest, ...paths) => {
    mkdirSync(dest, { recursive: true });
    execFileSync("tar", ["-xzf", file, "-C", dest, "--strip-components", "1", ...paths]);
  };
  extract(node, stage, prefix + "/bin/node", prefix + "/LICENSE");
  for (const mod of modules) extract(mod.path, join(stage, "node_modules", mod.name));
  const platform = "darwin-" + arch;
  const copy = (name, ...files) => {
    for (const file of ["package.json", ...files]) {
      const path = join("node_modules", name, file);
      cpSync(path, join(stage, path), { recursive: true });
    }
  };
  copy("node-pty", "lib", "LICENSE", "prebuilds/" + platform);
  copy("@vscode/ripgrep-universal", "lib", "LICENSE", "bin/" + platform);
  copy("transcribe-cpp", "dist", "LICENSE");
  copy("koffi", "LICENSE.txt", "index.js", "index.cjs", "indirect.js", "indirect.cjs",
    "src/koffi/index.cjs", "src/koffi/indirect.cjs", "src/koffi/src/static.cjs",
    "src/koffi/index.js", "src/koffi/indirect.js", "src/koffi/src/static.js");
  execFileSync("tar", ["-czf", archive(arch), "-C", stage, "."]);
  const check = join(tmp, "check-" + arch);
  extract(archive(arch), check);
  for (const file of ["bin/node", "node_modules/node-pty/prebuilds/" + platform + "/pty.node",
    "node_modules/node-pty/prebuilds/" + platform + "/spawn-helper",
    "node_modules/@vscode/ripgrep-universal/bin/" + platform + "/rg",
    "node_modules/" + modules[0].name + "/darwin_" + arch + "/koffi.node",
    "node_modules/" + modules[1].name + "/libtranscribe.dylib"]) {
    const bytes = readFileSync(join(check, file));
    assert.equal(bytes.readUInt32LE(), 0xfeedfacf, file);
    assert.equal(bytes.readUInt32LE(4), arch === "arm64" ? 0x100000c : 0x1000007, file);
  }
  for (const file of ["daemon.cjs", "panel-worker.cjs", "manage.cjs", "ui-mcp.cjs", "team-mcp.cjs", "agentboard2-daemon"]) {
    assert.deepEqual(readFileSync(join(check, file)), readFileSync(join(common, file)));
  }
  console.log("Verified", archive(arch));
  return check;
}

try {
  await build({
    entryPoints: { daemon: "packages/cli/dist/index.js", "panel-worker": "packages/daemon/dist/panel-worker.js",
      "team-mcp": "packages/cli/dist/team-mcp.js", "ui-mcp": "packages/cli/dist/ui-mcp.js", manage: "scripts/macos/manage.mjs" },
    outdir: common, outExtension: { ".js": ".cjs" }, define: { "import.meta.dirname": "__dirname" },
    bundle: true, platform: "node", format: "cjs", target: "node24", legalComments: "linked",
    external: ["bufferutil", "utf-8-validate", "koffi", "node-pty", "transcribe-cpp", "@vscode/ripgrep-universal"],
  });
  cpSync("THIRD_PARTY.md", join(common, "THIRD_PARTY.md"));
  cpSync("packages/daemon/licenses", join(common, "licenses"), { recursive: true });
  for (const name of ["cordis", "cosmokit"]) {
    cpSync(`node_modules/@deepseek-ai/${name}/LICENSE`, join(common, "licenses", name + "-LICENSE"));
  }
  cpSync("packages/relay-wire/LICENSE", join(common, "licenses/relay-wire-LICENSE"));
  cpSync("packages/app/AGENT-BOARD-LICENSE", join(common, "licenses/AGENT-BOARD-LICENSE"));
  cpSync("node_modules/qrcode/license", join(common, "licenses/qrcode-LICENSE"));
  cpSync("node_modules/immer/LICENSE", join(common, "licenses/immer-LICENSE"));
  cpSync("node_modules/@modelcontextprotocol/sdk/LICENSE", join(common, "licenses/mcp-sdk-LICENSE"));
  writeFileSync(join(common, "agentboard2-daemon"), readFileSync("scripts/macos/launcher.sh", "utf8").replaceAll("\r\n", "\n"));
  writeFileSync(join(common, "release.json"), JSON.stringify({ version }));
  for (const arch of ["arm64", "x64"]) await smoke(pack(arch));
  writeFileSync(installer, renderInstaller());
  console.log(verifiedMacAssets());
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}
