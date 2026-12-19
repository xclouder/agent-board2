import { expect, test, afterEach } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  statSync,
  readFileSync,
  symlinkSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { registry } from "../packages/daemon/src/registry.js";
import { LibraryService, roleSkills } from "../packages/daemon/src/library.js";
import type { Store } from "../packages/daemon/src/store.js";
import type { LibraryChange } from "@agentboard2/protocol";
const roots: string[] = [];
function scratch() {
  const root = mkdtempSync(join(tmpdir(), "ab2-large-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 4 });
});
const descriptor = (name: string) => "---\nname: " + name + "\ndescription: Example\n---\nBody";
test("large tools stream, deduplicate, survive cleanup and detect changes", async () => {
  const home = scratch(),
    location = scratch();
  writeFileSync(join(location, "agentboard.yaml"), "namespace: test\n");
  for (const name of ["a", "b"]) {
    const dir = join(location, name);
    mkdirSync(join(dir, ".client"), { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), descriptor(name));
    writeFileSync(join(dir, ".client", "mcp.json"), '{"mcpServers":{}}');
    writeFileSync(join(dir, "binary"), Buffer.alloc(33 * 1024 * 1024, 9));
  }
  const state = { tasks: [] } as unknown as Store["state"];
  const svc = new LibraryService(home, {
    state,
    update: (fn: (s: typeof state) => void) => fn(state),
  } as unknown as Store);
  const change = (change: LibraryChange) => svc.manage({ revision: state.library?.revision ?? 0, change });
  let db = await change({ op: "sync", source: { kind: "local", location } });
  const root = join(home, "capability-store");
  expect(existsSync(root)).toBe(true);
  expect(db.sources[0].packages.map((p) => p.kind)).toEqual(["skill", "skill"]);
  expect(db.releases.map((p) => p.name).sort()).toEqual(["@test/a", "@test/b"]);
  const snap = (name: string) => {
    const pkg = db.sources[0].packages.find((p) => p.name === name)!;
    expect(pkg.files).toContain(".client/mcp.json");
    return join(root, pkg.digest, "binary");
  };
  const a = snap("@test/a"),
    b = snap("@test/b");
  expect(statSync(a, { bigint: true }).ino).toBe(statSync(b, { bigint: true }).ino);
  expect(db.storage.bytes).toBeLessThan(34 * 1024 * 1024);
  db = await change({ op: "remove", name: "@test/a" });
  expect(db.storage.unused).toBe(Buffer.byteLength(descriptor("a")));
  db = await change({ op: "clean" });
  expect(existsSync(a)).toBe(false);
  expect(statSync(b).size).toBe(33 * 1024 * 1024);
  const lock = svc.preview({
    role: {
      name: "QA",
      providerId: "codex",
      manual: false,
      persona: "",
      skills: [{ name: "@test/b", range: "latest", optional: false }],
      mode: "inherit",
      servers: [],
    },
  });
  expect(roleSkills(home, lock)?.items[0].name).toBe("b");
  writeFileSync(b, "tampered");
  expect(() => roleSkills(home, lock)).toThrow("缓存已修改");
  // Simulate upgrading from a legacy state where a source was synced before auto-activation.
  state.library!.releases = [];
  state.library!.removed = undefined;
  await svc.ensureSynced();
  expect(svc.list().releases.map((p) => p.name).sort()).toEqual(["@test/a", "@test/b"]);
  // Unsubscribing a source with no role/binding references cleans up its auto-activated releases.
  db = await change({ op: "forget", id: db.sources[0].id });
  expect(db.sources).toEqual([]);
  expect(db.releases).toEqual([]);
}, 60000);

test("Git and directory hashes agree above 512 files and 8 MiB including a standalone MCP", async () => {
  const location = scratch(),
    home = scratch();
  const dir = join(location, "demo");
  mkdirSync(dir);
  writeFileSync(join(location, "agentboard.yaml"), "namespace: demo\n");
  writeFileSync(join(location, "mcp.yaml"), "name: logs\ncommand: node\n");
  writeFileSync(join(dir, "SKILL.md"), descriptor("demo"));
  writeFileSync(join(dir, "tool"), Buffer.alloc(9 * 1024 * 1024, 11));
  for (let i = 0; i < 514; i++) writeFileSync(join(dir, "part" + i), String(i));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd: location, stdio: "pipe" });
  git("init", "-b", "main");
  git("add", ".");
  git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-m", "example");
  const local = registry(home, { kind: "local", scope: "", location });
  const remote = registry(home, { kind: "git", scope: "", location });
  const pkg = (await local.scan()).packages.find((p) => p.kind === "skill")!;
  const found = await remote.scan();
  expect(found.packages).toHaveLength(2);
  const gitPkg = found.packages.find((p) => p.kind === "skill")!;
  expect(gitPkg.digest).toBe(pkg.digest);
  const old = createHash("sha256");
  for (const f of [...pkg.files].sort()) {
    const buf = readFileSync(join(dir, f));
    old.update(JSON.stringify([f, buf.length])).update(buf);
  }
  expect(pkg.digest).toBe(old.digest("hex"));
  const root = join(home, "install");
  expect((await remote.fetch(gitPkg, { root, reusable: new Map() })).digest).toBe(pkg.digest);
  expect(statSync(join(root, "tool")).size).toBe(9 * 1024 * 1024);
  await expect(local.fetch({ ...pkg, files: ["../bad"] })).rejects.toThrow("不支持");
  const target = scratch();
  symlinkSync(target, join(dir, "link"), "junction");
  await expect(local.fetch({ ...pkg, files: ["link/bad"] })).rejects.toThrow("符号链接");
}, 60000);
