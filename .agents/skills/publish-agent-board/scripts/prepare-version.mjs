import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [, , appFrom, relayFrom] = process.argv;
function patch(version) {
  if (!/^\d+\.\d+\.\d+$/u.test(version ?? "")) throw new Error("Pass the current app and Relay versions");
  const parts = version.split(".");
  const next = Number(parts[2]) + 1;
  if (!Number.isSafeInteger(next)) throw new Error("Patch number is too large");
  parts[2] = String(next);
  return parts.join(".");
}

const appVersion = patch(appFrom);
const nextRelay = patch(relayFrom);
const baseline = `refs/tags/v${appFrom}`;
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
git("merge-base", "--is-ancestor", baseline, "HEAD");
const relayChanges = git("diff", "--name-only", baseline, "HEAD", "--",
  "relay/lib", "relay/config", "relay/mix.exs", "relay/mix.lock", "relay/Dockerfile",
  "relay/.dockerignore", "relay/.tool-versions", "relay/npm");
const includeRelay = Boolean(relayChanges) || process.argv.includes("--with-relay");
const relayVersion = includeRelay ? nextRelay : relayFrom;
const read = (path) => readFileSync(path, "utf8");
const json = (path) => JSON.parse(read(path));
const writes = new Map();
const queues = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

function replaceField(path, text, key, before, after) {
  const field = new RegExp(`("${key}"\\s*:\\s*)("${before.replaceAll(".", "\\.")}"|"${after.replaceAll(".", "\\.")}")`, "u");
  if (!field.test(text)) throw new Error(`${path} has an unexpected ${key}`);
  return text.replace(field, (_, prefix) => `${prefix}"${after}"`);
}

function assertVersion(value, current, next, path) {
  if (value !== current && value !== next) throw new Error(`${path} version ${value} does not match ${current} or ${next}`);
}

const locations = ["", ...readdirSync("packages", { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name !== "node_modules")
  .map(({ name }) => join("packages", name).replaceAll("\\", "/"))];
const packages = locations.map((location) => {
  const path = join(location, "package.json");
  return { path, location, manifest: json(path) };
});
const localPackages = new Set(packages.map(({ manifest }) => manifest.name));
const lock = json("package-lock.json");

for (const { path, location, manifest } of packages) {
  const entry = lock.packages[location];
  assertVersion(manifest.version, appFrom, appVersion, path);
  assertVersion(entry?.version, appFrom, appVersion, `lock entry ${location || "/"}`);
  let text = replaceField(path, read(path), "version", appFrom, appVersion);
  entry.version = appVersion;
  for (const field of queues) {
    for (const [name, value] of Object.entries(manifest[field] ?? {})) {
      if (!localPackages.has(name)) continue;
      assertVersion(value, appFrom, appVersion, `${path} ${name}`);
      const locked = entry[field]?.[name];
      assertVersion(locked, appFrom, appVersion, `locked ${location} ${name}`);
      text = replaceField(path, text, name, appFrom, appVersion);
      entry[field][name] = appVersion;
    }
  }
  writes.set(path, text);
}
assertVersion(lock.version, appFrom, appVersion, "package-lock.json");
lock.version = appVersion;
writes.set("package-lock.json", JSON.stringify(lock, null, 2) + "\n");

const appConfig = "packages/app/app.json";
const { expo } = json(appConfig);
assertVersion(expo.version, appFrom, appVersion, appConfig);
if (!Number.isSafeInteger(expo.android.versionCode) || expo.android.versionCode < 1) throw new Error("Unexpected Android version code");
const versionCode = expo.android.versionCode + (expo.version === appFrom ? 1 : 0);
writes.set(appConfig, replaceField(appConfig, read(appConfig), "version", appFrom, appVersion)
  .replace(/("versionCode"\s*:\s*)\d+/u, (_, prefix) => prefix + versionCode));

function literal(path, before, after) {
  const text = read(path);
  if (!text.includes(before) && !text.includes(after)) throw new Error(`${path} has an unexpected release literal`);
  writes.set(path, text.replace(before, after));
}

literal("packages/cli/src/index.ts", `.version("${appFrom}")`, `.version("${appVersion}")`);
for (const file of ["history.ts", "probe.ts"]) {
  literal(`packages/providers/src/${file}`, `version: "${appFrom}"`, `version: "${appVersion}"`);
}
literal("packages/app/src/SettingsPanel.tsx", `nativeApplicationVersion ?? "${appFrom}"`, `nativeApplicationVersion ?? "${appVersion}"`);

const relayManifest = "relay/npm/package.json";
assertVersion(json(relayManifest).version, relayFrom, relayVersion, relayManifest);
if (includeRelay) {
  writes.set(relayManifest, replaceField(relayManifest, read(relayManifest), "version", relayFrom, relayVersion));
  literal("relay/mix.exs", `version: "${relayFrom}"`, `version: "${relayVersion}"`);
  literal("relay/README.md", `agentboard2-relay-${relayFrom}.tgz`, `agentboard2-relay-${relayVersion}.tgz`);
}

for (const [path, text] of writes) {
  if (read(path) !== text) writeFileSync(path, text);
}
console.log(JSON.stringify({ appVersion, relayVersion, includeRelay, relayChanges, androidVersionCode: versionCode }));
