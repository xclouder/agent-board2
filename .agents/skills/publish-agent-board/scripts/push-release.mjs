import { execFileSync } from "node:child_process";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const [phase, sha] = process.argv.slice(2);
if (!["tags", "final"].includes(phase) || sha !== git("rev-parse", "HEAD")) {
  throw new Error("Expected push-release.mjs <tags|final> <full release SHA at HEAD>");
}
const versionAt = (rev) => JSON.parse(git("show", rev + ":package.json")).version;
const version = versionAt(sha);
if (!/^\d+\.\d+\.\d+$/.test(version) || version === versionAt(sha + "^")) {
  throw new Error("Expected a dedicated release version commit");
}

const tags = ["v" + version, "android-v" + version];
const refs = tags.map((tag) => "refs/tags/" + tag);
const main = "refs/heads/main";
function remoteRefs() {
  const lines = git("ls-remote", "origin", main, ...refs.flatMap((ref) => [ref, ref + "^{}"]));
  return new Map(lines.split("\n").filter(Boolean).map((line) => line.split("\t").reverse()));
}
const before = remoteRefs();
for (const tag of tags) {
  const ref = "refs/tags/" + tag;
  const remote = before.get(ref + "^{}") ?? before.get(ref);
  if (remote && remote !== sha) throw new Error("Conflicting remote tag " + ref);
  const local = git("tag", "--list", tag);
  if (local && git("rev-parse", ref + "^{}") !== sha) throw new Error("Conflicting local tag " + ref);
  if (local && remote && git("rev-parse", ref) !== before.get(ref)) {
    throw new Error("Different local and remote tag objects for " + ref);
  }
}
for (const tag of tags) {
  const ref = "refs/tags/" + tag;
  if (git("tag", "--list", tag)) continue;
  if (before.has(ref)) git("fetch", "--no-tags", "origin", ref + ":" + ref);
  else git("tag", "--no-sign", tag, sha);
}

const push = refs.map((ref) => ref + ":" + ref);
if (phase === "final") push.unshift(sha + ":" + main);
git("push", "--atomic", "origin", ...push);
const after = remoteRefs();
for (const ref of phase === "final" ? [main, ...refs] : refs) {
  if ((after.get(ref + "^{}") ?? after.get(ref)) !== sha) throw new Error("Verification failed for " + ref);
  console.log(ref, sha);
}
