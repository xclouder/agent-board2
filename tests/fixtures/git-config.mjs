import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export function gitConfig(root) {
  const dir = join(root, "git-fixture");
  mkdirSync(dir);
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
      { cwd: dir, windowsHide: true, stdio: "pipe" },
    );
  git("init", "-b", "main");
  const source = { kind: "git", scope: "team", location: "https://example.invalid/dev/tools.git", ref: "main" };
  const env = {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "url." + pathToFileURL(dir).href + ".insteadOf",
    GIT_CONFIG_VALUE_0: source.location,
  };
  const role = {
    id: randomUUID(),
    name: "客户端开发",
    skills: [],
    servers: [],
    providerId: "codex",
    persona: "org policy",
    manual: false,
    mode: "inherit",
  };
  const team = {
    id: randomUUID(),
    name: "客户端交付组",
    captain: { providerId: "codex" },
    maxParallel: 1,
    maxRepairs: 1,
    members: [
      { roleId: role.id, providerId: "codex", title: "实现功能", instruction: "build", needs: [], write: false },
    ],
  };
  mkdirSync(join(dir, "roles"));
  mkdirSync(join(dir, "teams"));
  writeFileSync(join(dir, "agentboard.yaml"), "namespace: team\n");
  function commit() {
    writeFileSync(join(dir, "roles", "client.json"), JSON.stringify(role));
    writeFileSync(join(dir, "teams", "delivery.json"), JSON.stringify(team));
    git("add", ".");
    git("commit", "-m", "fixture");
  }
  commit();
  return { source, role, team, env, commit };
}
