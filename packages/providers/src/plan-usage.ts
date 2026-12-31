import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { PlanUsage, PlanWindow } from "@agentboard2/protocol";
import { initializeCodex } from "./history.js";
import { JsonRpcProcess, launchEnvironment, record, type Launch } from "./rpc.js";

function label(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 72) : undefined;
}

function window(name: string, raw: unknown, reset: unknown): PlanWindow[] {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return [];
  const seconds = typeof reset === "number" ? reset > 1e12 ? reset / 1000 : reset
    : typeof reset === "string" ? Date.parse(reset) / 1000 : NaN;
  const resetsAt = seconds > 0 && seconds < 8640000000000 ? Math.floor(seconds) : undefined;
  return [{ label: name, usedPercent: Math.round(raw * 10) / 10, resetsAt }];
}

function duration(minutes: unknown, fallback: string) {
  if (typeof minutes !== "number" || minutes <= 0) return fallback;
  if (minutes === 10080) return "每周";
  if (minutes === 1440) return "每日";
  return minutes % 60 === 0 ? minutes / 60 + " 小时" : minutes + " 分钟";
}

export function codexPlan(result: unknown): PlanUsage {
  const source = record(result);
  const main = record(source.rateLimits);
  const limits = Object.entries(record(source.rateLimitsByLimitId));
  const group = (data: Record<string, unknown>, prefix = "") => ["primary", "secondary"].flatMap((key, index) => {
    const item = record(data[key]);
    return window(prefix + duration(item.windowDurationMins, index ? "次要限额" : "主要限额"), item.usedPercent, item.resetsAt);
  });
  const windows = group(main);
  const hasMain = windows.length > 0;
  for (const [id, value] of limits) {
    const limit = record(value);
    if (hasMain && id === (main.limitId ?? "codex")) continue;
    windows.push(...group(limit, (label(limit.limitName) ?? id.slice(0, 48)) + " · "));
  }
  return { plan: label(main.planType), windows: windows.slice(0, 32) };
}

export function claudePlan(value: unknown): PlanWindow[] {
  const data = record(value);
  const periods: Record<string, string> = { five_hour: "5 小时", seven_day: "每周", seven_day_opus: "Opus · 每周",
    seven_day_sonnet: "Sonnet · 每周", seven_day_fable: "Fable · 每周", seven_day_oauth_apps: "OAuth · 每周" };
  return Object.entries(periods).flatMap(([key, name]) => {
    const item = record(data[key]);
    return window(name, item.utilization ?? item.used_percentage, item.resets_at);
  });
}

export function agyPlan(result: unknown): PlanWindow[] {
  const command = record(record(result).command);
  if (command.name !== "usage" || record(result).status && record(result).status !== "SUCCESS") return [];
  const data = record(command.data);
  const groups = Array.isArray(data.groups) ? data.groups : [data];
  return groups.flatMap(raw => {
    const group = record(raw);
    if (!Array.isArray(group.buckets)) return [];
    return group.buckets.flatMap(raw => {
      const b = record(raw);
      if (b.disabled || typeof b.remaining_fraction !== "number" || b.remaining_fraction < 0 || b.remaining_fraction > 1) return [];
      const period = b.window === "weekly" ? "每周" : b.window === "daily" ? "每日"
        : b.window === "5h" || b.window === "five_hour" ? "5 小时" : label(b.window) ?? label(b.name);
      return window([label(group.name), period].filter(Boolean).join(" · ") || "套餐", (1 - b.remaining_fraction) * 100, b.reset_time);
    });
  }).slice(0, 32);
}

export function cursorPlan(result: unknown): PlanUsage {
  const data = record(result);
  const individual = record(data.individualUsage);
  const pool = record(individual.plan ?? individual.overall);
  const percent = pool.totalPercentUsed ?? (typeof pool.used === "number" && typeof pool.limit === "number" && pool.limit > 0
    ? 100 * pool.used / pool.limit : undefined);
  const windows = [["本期", percent], ["Auto", pool.autoPercentUsed], ["API", pool.apiPercentUsed]].flatMap(([name, raw]) =>
    window(String(name), typeof raw === "string" && raw.trim() ? Number(raw) : raw, data.billingCycleEnd));
  return { plan: label(data.membershipType), windows, detail: data.isUnlimited === true ? "不限量" : undefined };
}

export function glmPlan(value: unknown): PlanWindow[] {
  const source = record(value);
  const limits = record(source.data).limits;
  if (source.success !== true || !Array.isArray(limits)) return [];
  const minutes = new Map([[1, 1440], [3, 60], [5, 1], [6, 10080]]);
  return limits.flatMap(raw => {
    const limit = record(raw);
    if (limit.type !== "TOKENS_LIMIT" && limit.type !== "CREDIT_LIMIT") return [];
    const { usage, currentValue, remaining, unit, number } = limit;
    const spent = typeof usage === "number" && usage > 0
      ? typeof currentValue === "number" ? 100 * currentValue / usage
        : typeof remaining === "number" ? 100 * (1 - remaining / usage) : undefined
      : undefined;
    const period = (minutes.get(Number(unit)) ?? 0) * Number(number);
    const name = limit.type === "CREDIT_LIMIT" ? "积分" : "Token";
    return window(Number.isFinite(period) && period > 0 ? name + " · " + duration(period, "") : name,
      spent ?? limit.percentage, limit.nextResetTime);
  }).slice(0, 32);
}

export function miniMaxPlan(value: unknown): PlanWindow[] {
  const source = record(value);
  const models = source.model_remains;
  if (!Array.isArray(models) || record(source.base_resp).status_code) return [];
  return models.flatMap(raw => {
    const m = record(raw);
    const name = label(m.model_name);
    if (!name) return [];
    const used = (n: unknown) => typeof n === "number" && n >= 0 && n <= 100 ? 100 - n : undefined;
    return [
      ...window(name + " · 当前周期", used(m.current_interval_remaining_percent), m.end_time),
      ...window(name + " · 每周", used(m.current_weekly_remaining_percent),
        typeof m.weekly_remains_time === "number" ? Date.now() + m.weekly_remains_time : undefined),
    ];
  }).slice(0, 32);
}

// Route a configured Claude-compatible plan only when both the endpoint and key come from the same settings.
async function compatiblePlan(env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<PlanUsage | undefined> {
  const key = env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY;
  if (!key || !env.ANTHROPIC_BASE_URL) return;
  const { origin } = new URL(env.ANTHROPIC_BASE_URL);
  if (["https://api.z.ai", "https://open.bigmodel.cn", "https://dev.bigmodel.cn"].includes(origin)) {
    const response = await fetch(origin + "/api/monitor/usage/quota/limit", {
      signal, redirect: "error", headers: { Authorization: key },
    });
    if (!response.ok) throw new Error("GLM usage unavailable");
    return { plan: "GLM Coding Plan", windows: glmPlan(await response.json()) };
  }
  const endpoint = origin === "https://api.minimaxi.com" ? "https://www.minimaxi.com"
    : origin === "https://api.minimax.io" ? "https://platform.minimax.io" : undefined;
  if (endpoint) {
    const response = await fetch(endpoint + "/v1/api/openplatform/coding_plan/remains", {
      signal, redirect: "error", headers: { Authorization: "Bearer " + key },
    });
    if (!response.ok) throw new Error("MiniMax usage unavailable");
    return { plan: "MiniMax Coding Plan", windows: miniMaxPlan(await response.json()) };
  }
}

async function cliJson(path: string) {
  try { return record(JSON.parse(await readFile(path, "utf8"))); }
  catch { return {}; }
}

export async function readPlanUsage(provider: string, launch: Launch, signal: AbortSignal): Promise<PlanUsage> {
  if (provider === "codex") {
    const rpc = new JsonRpcProcess(launch, false, signal);
    try {
      await initializeCodex(rpc);
      return codexPlan(await rpc.request("account/rateLimits/read", {}, 8000));
    } finally { await rpc.close(); }
  }
  const env = launchEnvironment(launch);
  if (provider === "antigravity") {
    if (launch.authMethod && launch.authMethod !== "oauth-personal" || env.GEMINI_API_KEY || env.GOOGLE_API_KEY) {
      return { windows: [], detail: "仅支持个人 Google 登录" };
    }
    // Older agy versions can treat /usage as a billable model prompt. Only use the native print command.
    const run = (args: string[]) => promisify(execFile)(launch.command, args, {
      encoding: "utf8", cwd: launch.cwd, signal, windowsHide: true, maxBuffer: 512 * 1024,
      env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    });
    const version = (await run(["--version"])).stdout.match(/\bv?(\d+)\.(\d+)\.(\d+)\b/u);
    if (!version || !(+version[1] > 1 || +version[1] === 1 && (+version[2] > 1 || +version[2] === 1 && +version[3] >= 11))) {
      return { windows: [], detail: "需要 agy 1.1.11 或更新版本" };
    }
    const { stdout } = await run(["-p", "/usage", "--output-format", "json", "--print-timeout", "10s"]);
    return { windows: agyPlan(JSON.parse(stdout)) };
  }
  // Use only the provider's own login with its fixed HTTPS endpoint. Never forward a redirect or raw response.
  if (provider === "claude") {
    if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_BASE_URL) {
      const custom = launch.env.ANTHROPIC_BASE_URL || launch.env.ANTHROPIC_API_KEY || launch.env.ANTHROPIC_AUTH_TOKEN;
      return await compatiblePlan(custom ? launch.env : env, signal) ?? { windows: [], detail: "自定义 API 未提供套餐信息" };
    }
    const auth = await cliJson(join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), ".credentials.json"));
    const oauth = record(auth.claudeAiOauth);
    const token = env.CLAUDE_CODE_OAUTH_TOKEN || oauth.accessToken;
    if (!token || typeof token !== "string") return { windows: [], detail: "未找到可用的 Claude Code OAuth 登录" };
    const response = await fetch("https://api.anthropic.com/api/oauth/usage", {
      signal, redirect: "error", headers: { Authorization: "Bearer " + token, "anthropic-beta": "oauth-2025-04-20" },
    });
    if (!response.ok) throw new Error("Claude usage unavailable");
    return { plan: env.CLAUDE_CODE_OAUTH_TOKEN ? undefined : label(oauth.subscriptionType), windows: claudePlan(await response.json()) };
  }
  if (provider === "cursor") {
    const root = env.CURSOR_CONFIG_DIR || (process.platform === "win32"
      ? join(env.APPDATA || join(homedir(), "AppData", "Roaming"), "Cursor")
      : process.platform === "darwin" ? join(homedir(), ".cursor") : join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "cursor"));
    const { accessToken } = await cliJson(join(root, "auth.json"));
    if (env.CURSOR_API_KEY || typeof accessToken !== "string" || !/^[\w-]+\.[\w-]+\.[\w-]+$/u.test(accessToken)) {
      return { windows: [], detail: "未找到可用的 Cursor CLI 文件登录" };
    }
    const { sub } = record(JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString("utf8")));
    if (typeof sub !== "string" || !sub) throw new Error("Cursor account unavailable");
    const response = await fetch("https://cursor.com/api/usage-summary", { signal, redirect: "error", headers: {
      Cookie: "WorkosCursorSessionToken=" + encodeURIComponent(sub + "::" + accessToken),
      Origin: "https://cursor.com", Referer: "https://cursor.com/dashboard", Accept: "application/json",
    } });
    if (!response.ok) throw new Error("Cursor usage unavailable");
    return cursorPlan(await response.json());
  }
  return { windows: [], detail: "暂不支持查询套餐额度" };
}
