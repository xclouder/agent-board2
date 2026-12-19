import { dirname, resolve } from "node:path";
import { record, type JsonRpcProcess, type Launch } from "./rpc.js";

type Item = { name: string; path: string; digest: string; first: boolean };
export interface RoleSkills {
  items: Item[];
  matches(path: string, digest: string): boolean;
}
type Rpc = Pick<JsonRpcProcess, "request">;
const key = (path: string) => (process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path));

async function list(rpc: Rpc, cwd: string) {
  const result = record(await rpc.request("skills/list", { cwds: [cwd], forceReload: true }));
  const folder = record(Array.isArray(result.data) && result.data[0]);
  if (!Array.isArray(folder.skills)) throw Error("无法读取 Codex 技能清单");
  return folder.skills.map(record);
}

export async function registerSkills(launch: Launch, rpc: Rpc) {
  const policy = launch.roleSkills;
  if (!policy?.items.length) return;
  const conflict = (name: string, detail?: string) =>
    new Error(
      "技能同名但内容或启用状态不同，请在角色或 Codex 配置中只保留一个版本：" +
        name +
        (detail ? "（" + detail + "）" : ""),
    );
  const unique = new Map<string, Item>();
  for (const item of policy.items) {
    const prior = unique.get(item.name);
    if (prior && prior.digest !== item.digest) throw conflict(item.name);
    unique.set(item.name, { ...item, first: item.first || !!prior?.first });
  }
  const current = await list(rpc, launch.cwd);
  const roots = new Set<string>();
  for (const item of unique.values()) {
    const existing = current.filter((s) => s.name === item.name);
    if (!existing.length) roots.add(dirname(item.path));
    else {
      for (const s of existing) {
        if (s.enabled === false) throw conflict(item.name, "Codex 中已禁用：" + String(s.path ?? ""));
        if (typeof s.path !== "string" || !policy.matches(s.path, item.digest))
          throw conflict(item.name, "冲突路径：" + String(s.path ?? "未知") + "，角色版本：" + item.path);
      }
      item.path = String(existing[0].path);
    }
  }
  if (roots.size) {
    try {
      await rpc.request("skills/extraRoots/set", { extraRoots: [...roots] });
    } catch {
      throw Error("Codex 注册技能目录失败，请升级 Codex 或在角色中明确选择提示词模式");
    }
  }
  const verify = async () => {
    const effective = await list(rpc, launch.cwd);
    for (const item of unique.values()) {
      const found = effective.filter((s) => s.name === item.name);
      if (!found.some((s) => s.enabled !== false && typeof s.path === "string" && key(s.path) === key(item.path)))
        throw Error("Codex 未加载指定技能，请检查 SKILL.md、禁用设置及版本：" + item.name);
      for (const s of found) {
        if (s.enabled === false) throw conflict(item.name, "Codex 中已禁用：" + String(s.path ?? ""));
        if (typeof s.path !== "string" || !policy.matches(s.path, item.digest))
          throw conflict(item.name, "冲突路径：" + String(s.path ?? "未知") + "，角色版本：" + item.path);
      }
    }
  };
  await verify();
  return {
    verify,
    first: [...unique.values()]
      .filter((i) => i.first)
      .map(({ name, path }) => ({ type: "skill" as const, name, path })),
  };
}

export function skillInput(
  prompt: string,
  context: string | undefined,
  first: { type: "skill"; name: string; path: string }[],
  manual?: { name: string; path: string },
) {
  const items = [...first];
  if (manual && !items.some((i) => i.name === manual.name)) items.push({ type: "skill", ...manual });
  const text = [
    context,
    first
      .filter((i) => i.name !== manual?.name)
      .map((i) => "$" + i.name)
      .join(" "),
    manual ? "$" + prompt.slice(1) : prompt,
  ]
    .filter(Boolean)
    .join("\n\n");
  return [{ type: "text", text, text_elements: [] }, ...items];
}
