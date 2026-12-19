import { expect, test, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerSkills, skillInput } from "../packages/providers/src/role-skills.js";
import { JsonRpcProcess, type Launch } from "../packages/providers/src/rpc.js";
import { initializeCodex } from "../packages/providers/src/history.js";
import { runCheck } from "../packages/daemon/src/role-checks.js";
import { roleConfig } from "@agentboard2/protocol";

const item = { name: "role-demo", path: join(tmpdir(), "demo", "SKILL.md"), digest: "abc", first: true };
const launch: Launch = {
  command: "codex",
  args: [],
  env: {},
  cwd: tmpdir(),
  roleSkills: { items: [item], matches: (_path, d) => d === "abc" },
};
function fixture(existing: unknown[], effective: unknown[]) {
  let registered = false;
  const request = vi.fn(async (method: string) => {
    if (method === "skills/extraRoots/set") {
      registered = true;
      return {};
    }
    return { data: [{ skills: registered ? effective : existing }] };
  });
  return { request } as unknown as JsonRpcProcess;
}
test("role skill registration checks effective paths, enabled state, digest and unsupported servers", async () => {
  const rpc = fixture([], [item]);
  const registered = await registerSkills(launch, rpc);
  expect(registered?.first).toEqual([{ name: item.name, path: item.path, type: "skill" }]);
  const inputs = skillInput("/role-demo test", "persona", registered!.first, item);
  expect(inputs).toHaveLength(2);
  expect(inputs[0].text).toBe("persona\n\n$role-demo test");
  expect(skillInput("test", "persona", [])).toHaveLength(1);
  await expect(registerSkills(launch, fixture([], []))).rejects.toThrow("未加载");
  await expect(registerSkills(launch, fixture([{ ...item, enabled: false }], []))).rejects.toThrow("同名");
  await expect(
    registerSkills({ ...launch, roleSkills: { items: [item], matches: () => false } }, fixture([item], [])),
  ).rejects.toThrow(/同名.*冲突路径/);
  await expect(
    registerSkills(
      { ...launch, roleSkills: { ...launch.roleSkills!, items: [item, { ...item, digest: "xyz" }] } },
      rpc,
    ),
  ).rejects.toThrow("同名");
  const unsupported = fixture([], []);
  vi.mocked(unsupported.request)
    .mockResolvedValueOnce({ data: [{ skills: [] }] })
    .mockRejectedValueOnce(Error("unknown method"));
  await expect(registerSkills(launch, unsupported)).rejects.toThrow("升级");
});
test("same content reuses existing skill and duplicate specs emit just one native input", async () => {
  const existing = [{ ...item, path: join(tmpdir(), "native", "SKILL.md") }];
  const rpc = fixture(existing, []);
  const result = await registerSkills(
    { ...launch, roleSkills: { ...launch.roleSkills!, items: [item, { ...item, first: false }] } },
    rpc,
  );
  expect(result?.first).toEqual([{ type: "skill", name: item.name, path: existing[0].path }]);
  expect(rpc.request).not.toHaveBeenCalledWith("skills/extraRoots/set", expect.anything());
});
test("mandatory checks cannot be optional or plain command strings", () => {
  const role = { name: "Dev", persona: "", manual: true, providerId: "codex", mode: "inherit", servers: [] };
  const valid = (optional: boolean, check: string) =>
    roleConfig.safeParse({
      ...role,
      skills: [{ name: "@pc/demo", optional, range: "latest", invocation: "verify", check }],
    }).success;
  expect(valid(false, '["node","check.js"]')).toBe(true);
  expect(valid(true, '["node","check.js"]')).toBe(false);
  expect(valid(false, "node check.js")).toBe(false);
});
test("an altered snapshot stops subsequent turns and cancelling stops a running check", async () => {
  const policy = { items: [item], matches: vi.fn(() => true) };
  const mounted = await registerSkills({ ...launch, roleSkills: policy }, fixture([], [item]));
  policy.matches.mockReturnValue(false);
  await expect(mounted!.verify()).rejects.toThrow("同名");
  const ctl = new AbortController();
  const check = runCheck([process.execPath, "-e", "setInterval(()=>{},1000)"], tmpdir(), ctl.signal);
  ctl.abort();
  await expect(check).rejects.toThrow();
});
if (process.env.AB2_REAL_CODEX)
  test("real Codex process isolation without requesting a model turn", async () => {
    const base = mkdtempSync(join(tmpdir(), "ab2-skill-test-"));
    const cwd = join(base, "project"),
      home = join(base, "home"),
      dir = join(base, "snapshot");
    for (const path of [cwd, home, dir]) mkdirSync(path);
    const path = join(dir, "SKILL.md");
    writeFileSync(path, "---\nname: role-demo\ndescription: Real isolated skill test\n---\nHello");
    const real = {
      ...launch,
      command: process.env.AB2_REAL_CODEX!,
      args: ["app-server"],
      cwd,
      env: { CODEX_HOME: home },
      roleSkills: { ...launch.roleSkills!, items: [{ ...item, path }] },
    };
    const a = new JsonRpcProcess(real, false),
      b = new JsonRpcProcess(real, false);
    try {
      await Promise.all([initializeCodex(a), initializeCodex(b)]);
      const result = await registerSkills(real, a);
      expect(result!.first[0].path).toBe(path);
      expect(JSON.stringify(await b.request("skills/list", { cwds: [cwd], forceReload: true }))).not.toContain(
        "role-demo",
      );
      await result!.verify();
    } finally {
      await Promise.all([a.close(), b.close()]);
      rmSync(base, { recursive: true, force: true, maxRetries: 5 });
    }
  }, 20000);
