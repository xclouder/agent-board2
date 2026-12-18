import type { TeamMember } from "@agentboard2/protocol";

const lines = (s?: string) => s?.split(/\r?\n/).map(x => x.trim()).filter(Boolean) ?? [];
const normalize = (value: string) => {
  const path = value.replace(/^\.\//, "").replace(/\/(?:\*\*)?$/, "");
  return process.platform === "win32" ? path.toLowerCase() : path;
};
const unsafePath = (path: string) => /[:\\\0]/.test(path) ||
  path.split("/").some(part => !part || part === "." || part === ".." || /[ .]$/.test(part));
const inside = (path: string, root: string) => {
  const base = normalize(root);
  return base === "." || path === base || path.startsWith(base + "/");
};

export function validateContract(m: TeamMember) {
  if (!m.kind || m.kind === "work") return;
  for (const root of [...lines(m.scope), ...lines(m.exclude)]) {
    if (normalize(root) !== "." && (unsafePath(normalize(root)) || normalize(root).includes("*")))
      throw new Error("范围应为相对路径或目录，例如 src/**");
  }
  if (!lines(m.acceptance).length) throw new Error(m.title + " 缺少验收标准");
  if (["implementation", "repair"].includes(m.kind) && (!m.write || !m.scope || !m.verify))
    throw new Error(m.title + " 需要允许写入并指定范围和验证命令");
  if (["verification", "review", "requirements"].includes(m.kind) && m.write)
    throw new Error("验证和审查必须由只读成员执行");
}

export function contractPrompt(m: TeamMember) {
  if (!m.kind || m.kind === "work") return "";
  return [
    "交付类型 " + m.kind + "。逐条验收并提供证据。验收标准：\n" + m.acceptance,
    "覆盖的目标：" + (m.coverage || m.acceptance) + "。禁止修改 .git 和 .env 系列文件。",
    "允许修改：" + (m.scope || "无") + "。禁止修改：" + (m.exclude || "无"),
    "验证命令（逐行，必须原样记录）：\n" + (m.verify || "无"),
    "提交标记前单独一行输出 [TEAM_RESULT] 后跟单行 JSON。verdict 可选 pass、needs_revision、reject。" +
      "checks 按验收顺序逐条填写。commands 为已通过的完整命令，paths 为全部修改文件的相对路径。失败必须写 findings。",
    '[TEAM_RESULT] {"verdict":"pass","checks":[{"pass":true,"evidence":"具体证据"}],"commands":[],"paths":[],"findings":[]}',
  ].join("\n");
}

export function assess(m: TeamMember, text: string) {
  if (!m.kind || m.kind === "work") return { pass: true };
  const invalid = (reason: string) => ({ pass: false, reason, verdict: "invalid" });
  const match = /^\[TEAM_RESULT\]\s+(.+)$/mu.exec(text);
  if (!match) return invalid("缺少 TEAM_RESULT 验收报告");
  try {
    const report = JSON.parse(match[1]);
    const { verdict, checks, paths, commands, findings } = report;
    const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every(s => typeof s === "string" && s.trim());
    if (!strings(findings) || !strings(paths) || !strings(commands)) return invalid("报告字段格式错误");
    const unsafe = paths.find(raw => {
      const path = normalize(raw);
      return !m.write || /(^|\/)(\.git|\.env(?:\.[^/]*)?)(\/|$)/i.test(path) || unsafePath(path) || raw.includes("*") ||
        !lines(m.scope).some(p => inside(path, p)) || lines(m.exclude).some(p => inside(path, p));
    });
    if (unsafe) return invalid("超出修改范围：" + unsafe);
    if (verdict === "needs_revision" || verdict === "reject") {
      if (!findings.length) return invalid("审查未通过，缺少问题清单");
      return { pass: false, verdict, reason: findings.join("\n").slice(0, 2000) };
    }
    if (verdict !== "pass" || findings.length || !Array.isArray(checks) || checks.length !== lines(m.acceptance).length ||
        !checks.every(c => c?.pass === true && typeof c.evidence === "string" && c.evidence.trim()))
      return invalid("尚有未通过的验收项、缺少证据或存在未解决问题");
    if (!lines(m.verify).every(cmd => commands.includes(cmd))) return invalid("缺少通过的验证命令");
    return { pass: true, verdict: "pass" };
  } catch { return invalid("验收报告不是有效 JSON"); }
}
