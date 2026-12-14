import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { verifiedMacAssets } from "../../../../scripts/macos/assets.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const remote = git("remote", "get-url", "origin");
const repository = /(?:github\.com[:/])([\w.-]+\/[\w.-]+?)(?:\.git)?$/iu.exec(remote)?.[1];
if (!repository) throw new Error("Expected a GitHub origin");
const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
if (!token) throw new Error("Set GH_TOKEN or GITHUB_TOKEN for publishing");

const appVersion = JSON.parse(readFileSync("package.json", "utf8")).version;
const relayVersion = JSON.parse(readFileSync("relay/npm/package.json", "utf8")).version;
// A dedicated version commit makes the artifact list reproducible on retries.
const previous = (path) => JSON.parse(git("show", `HEAD^:${path}`)).version;
if (previous("package.json") === appVersion) throw new Error("Expected a dedicated release version commit");
const includeRelay = previous("relay/npm/package.json") !== relayVersion;
const relayNote = includeRelay ? ` Includes the Linux x64 Relay ${relayVersion} npm tarball.` : "";
const installer = `AgentBoard2-${appVersion}-x64-setup.exe`;
const desktopDir = join("packages", "desktop", "release", appVersion);
const head = git("rev-parse", "HEAD");
const releases = [
  {
    tag: `v${appVersion}`,
    name: `AgentBoard2 ${appVersion}`,
    prerelease: false,
    body: `Windows x64 installer and update metadata.${relayNote}\n\nStandalone macOS daemon (Apple Silicon and Intel). [Installation and Relay pairing](https://github.com/${repository}/blob/v${appVersion}/README.md#macos-daemon).\n\nAndroid installers are published under android-v${appVersion}.`,
    paths: [join(desktopDir, installer), join(desktopDir, `${installer}.blockmap`), join(desktopDir, "latest.yml"),
      ...verifiedMacAssets(),
      ...(includeRelay ? [join("artifacts", `agentboard2-relay-${relayVersion}.tgz`)] : [])],
  },
  {
    tag: `android-v${appVersion}`,
    name: `AgentBoard2 Android ${appVersion}`,
    prerelease: true,
    body: "Signed APK for arm64-v8a and x86_64.",
    paths: [join("artifacts", `AgentBoard2-android-${appVersion}.apk`)],
  },
];

const api = `https://api.github.com/repos/${repository}`;
async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(options.duplex ? 600_000 : 30_000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "publish-agent-board",
      ...options.headers,
    },
  });
  const result = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}: ${result?.message ?? response.statusText}`);
  return result;
}

function jsonRequest(url, method, body) {
  return request(url, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
}

async function fileAsset(path) {
  const size = statSync(path).size;
  if (!size) throw new Error(`Empty release asset: ${path}`);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { name: basename(path), size, path, digest: `sha256:${hash.digest("hex")}` };
}

function verify(asset, file) {
  if (asset.size !== file.size || asset.state !== "uploaded" || (asset.digest && asset.digest !== file.digest)) {
    throw new Error(`Remote asset ${file.name} differs from the verified build`);
  }
}

const tags = git("ls-remote", "--tags", "origin", ...releases.flatMap(({ tag }) => [`refs/tags/${tag}`, `refs/tags/${tag}^{}`]));
const remoteTags = new Map(tags.split("\n").filter(Boolean).map((line) => line.split("\t").reverse()));
for (const item of releases) {
  const reference = `refs/tags/${item.tag}`;
  if ((remoteTags.get(`${reference}^{}`) ?? remoteTags.get(reference)) !== head) {
    throw new Error(`Remote tag ${item.tag} must point to the checked-out release commit`);
  }
  item.files = await Promise.all(item.paths.map(fileAsset));
}

const existing = await request(`${api}/releases?per_page=100`);
for (const { tag, name, prerelease, body, files } of releases) {
  let release = existing.find(({ tag_name }) => tag_name === tag);
  if (release && release.prerelease !== prerelease) throw new Error(`Unexpected release type for ${tag}`);
  if (!release) release = await jsonRequest(`${api}/releases`, "POST", {
    tag_name: tag, name, body, draft: true, prerelease,
  });

  const upload = new URL(release.upload_url.replace(/\{[^}]+\}$/u, ""));
  if (upload.origin !== "https://uploads.github.com") throw new Error("Unexpected GitHub upload host");
  for (const file of files) {
    const asset = release.assets.find(({ name }) => name === file.name);
    if (asset?.state === "starter" && release.draft) {
      await request(`${api}/releases/assets/${asset.id}`, { method: "DELETE" });
    } else if (asset) {
      verify(asset, file);
      continue;
    }
    if (!release.draft) throw new Error(`Published release ${tag} is missing ${file.name}`);
    upload.searchParams.set("name", file.name);
    console.log(`Uploading ${tag}/${file.name}`);
    const uploaded = await request(upload, {
      method: "POST",
      body: createReadStream(file.path),
      duplex: "half",
      headers: { "Content-Type": "application/octet-stream", "Content-Length": String(file.size) },
    });
    verify(uploaded, file);
  }
  const refreshed = await request(`${api}/releases/${release.id}`);
  for (const file of files) {
    const asset = refreshed.assets.find(({ name }) => name === file.name);
    if (!asset) throw new Error(`Missing verified asset: ${file.name}`);
    verify(asset, file);
  }
  const item = releases.find((entry) => entry.tag === tag);
  item.release = refreshed;
}

for (const item of releases) {
  const { release, prerelease } = item;
  const published = release.draft ? await jsonRequest(`${api}/releases/${release.id}`, "PATCH", {
    draft: false, make_latest: prerelease ? "false" : "true",
  }) : release;
  console.log(JSON.stringify({ tag: published.tag_name, url: published.html_url, assets: published.assets.map(({ name }) => name) }));
}
