import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import spawn from "cross-spawn";
import type { AntigravityChatAccount, Params } from "@agentboard2/protocol";
import { launchEnvironment, stopProviderProcess, type Launch } from "@agentboard2/providers";
import type { Store } from "./store.js";

const oauthCallback = "https://antigravity.google/oauth-callback";
const oauthPaths = new Set(["/o/oauth2/auth", "/o/oauth2/v2/auth"]);
const inheritedAuthOverride = /^(?:AGY_ADC_AUTH|AGY_ACCOUNT|AGY_LLM_GATEWAY_.*|GEMINI_API_KEY|AGY_CLI_DISABLE_AUTO_UPDATE)$/u;
const defaultAuth = { method: "oauth-personal" } as const;
type Flow = NonNullable<AntigravityChatAccount["flow"]>;

function loginLink(line: string): string | undefined {
  const value = line.trim();
  if (!value || value.length > 16_384 || /\s/u.test(value) || !URL.canParse(value)) return;
  const url = new URL(value);
  const one = (key: string) => url.searchParams.getAll(key).length === 1 ? url.searchParams.get(key) : "";
  if (url.origin === "https://accounts.google.com" && oauthPaths.has(url.pathname) && !url.username &&
      !url.password && !url.hash && one("response_type") === "code" && one("redirect_uri") === oauthCallback &&
      /^\S{1,512}$/u.test(one("state") ?? "")) return url.href;
}

function loginAnswer(value: string): string | undefined {
  if (!value || /[\s\x00-\x1f\x7f]/u.test(value)) return;
  if (!URL.canParse(value)) return /^[A-Za-z0-9_./-]+$/u.test(value) ? value : undefined;
  const url = new URL(value);
  return url.origin + url.pathname === oauthCallback && url.searchParams.getAll("code").length === 1 &&
    url.searchParams.get("code") && !url.username && !url.password && !url.hash ? url.href : undefined;
}

function pickEnv(env: NodeJS.ProcessEnv, key: string): string | undefined {
  if (process.platform !== "win32") return env[key]?.trim() || undefined;
  return Object.entries(env).find(([name, value]) => name.toUpperCase() === key && value?.trim())?.[1]?.trim();
}

function isolatedEnvironment(launch: Launch): Launch {
  const omitEnv = Object.keys(launchEnvironment(launch)).filter((key) => inheritedAuthOverride.test(key.toUpperCase()));
  const env = Object.fromEntries(Object.entries(launch.env).filter(([key]) => !omitEnv.includes(key)));
  return { ...launch, omitEnv, env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" } };
}

async function cloudProject(env: NodeJS.ProcessEnv): Promise<{ project?: string; adc?: string }> {
  const config = pickEnv(env, "CLOUDSDK_CONFIG");
  const appData = pickEnv(env, "APPDATA");
  const root = config ?? (process.platform === "win32" && appData
    ? join(appData, "gcloud") : join(pickEnv(env, "HOME") ?? homedir(), ".config", "gcloud"));
  const adc = pickEnv(env, "GOOGLE_APPLICATION_CREDENTIALS");
  const file = adc ?? join(root, "application_default_credentials.json");
  const [credential, active] = await Promise.all([
    readFile(file, "utf8").then((text) => JSON.parse(text) as { quota_project_id?: string; project_id?: string }, () => undefined)
      .catch(() => undefined),
    readFile(join(root, "active_config"), "utf8").catch(() => ""),
  ]);
  let project = pickEnv(env, "GOOGLE_CLOUD_PROJECT") ?? credential?.quota_project_id ?? credential?.project_id ??
    pickEnv(env, "CLOUDSDK_CORE_PROJECT");
  const name = pickEnv(env, "CLOUDSDK_ACTIVE_CONFIG_NAME") ?? (active.trim() || "default");
  if (!project && /^[A-Za-z0-9_-]+$/u.test(name)) {
    const ini = await readFile(join(root, "configurations", `config_${name}`), "utf8").catch(() => "");
    const core = /(?:^|\n)\[core\]\s*\r?\n([^[]*)/u.exec(ini)?.[1] ?? "";
    project = /^\s*project\s*=\s*(\S+)\s*$/mu.exec(core)?.[1];
  }
  return { project, adc: !adc && config && await stat(file).then((entry) => entry.isFile(), () => false) ? file : undefined };
}

export class AntigravityAccount {
  private current?: {
    owner: string; state: Flow; child: ReturnType<typeof spawn>; timer?: ReturnType<typeof setTimeout>; exited: boolean;
  };
  revision = 0;

  constructor(private readonly store: Store, private readonly home: string, private readonly onAuthChange?: () => void) {}

  get busy(): boolean { return this.current?.exited === false; }

  get authority(): string {
    const auth = this.store.state.antigravityChat?.auth ?? defaultAuth;
    return JSON.stringify(auth);
  }

  get usesHostLogin(): boolean {
    const method = this.store.state.antigravityChat?.auth.method ?? defaultAuth.method;
    return method === "oauth-personal" || method === "oauth-business";
  }

  status(owner: string): AntigravityChatAccount {
    const saved = this.store.state.antigravityChat;
    const env = { ...process.env, ...this.store.state.providers.antigravity?.env };
    const view = this.current;
    return {
      auth: saved?.auth ?? defaultAuth, savedKey: Boolean(saved?.apiKey),
      environmentKey: Boolean(pickEnv(env, "GEMINI_API_KEY")),
      flow: view ? view.owner === owner ? view.state : { phase: view.state.phase } : undefined,
    };
  }

  configure(owner: string, { auth, apiKey }: Params<"provider.antigravity.configure">): AntigravityChatAccount {
    if (this.busy) throw new Error("请先完成或取消正在进行的 Google 登录");
    this.store.update((state) => {
      state.antigravityChat = {
        auth,
        apiKey: apiKey === undefined ? state.antigravityChat?.apiKey : apiKey ? this.encrypt(apiKey) : undefined,
      };
    });
    this.revision++;
    this.onAuthChange?.();
    return this.status(owner);
  }

  async prepare(launch: Launch): Promise<Launch> {
    const saved = this.store.state.antigravityChat;
    if (!saved) return launch;
    const inherited = launchEnvironment(launch);
    const isolated = isolatedEnvironment(launch);
    isolated.authMethod = saved.auth.method;
    if (saved.auth.method === "oauth-personal") return isolated;
    if (saved.auth.method === "gemini-api-key") {
      const value = saved.apiKey ? this.decrypt(saved.apiKey) : pickEnv(inherited, "GEMINI_API_KEY");
      if (!value) throw new Error("请在 Antigravity 的 Chat 账号里填写 Gemini API Key");
      isolated.env.GEMINI_API_KEY = value;
      isolated.hiddenValues = [value];
      return isolated;
    }
    const config = saved.auth.method === "agent-platform" ? await cloudProject(inherited) : undefined;
    const project = saved.auth.gcpProject || config?.project;
    if (!project) throw new Error("请填写 Google Cloud 项目，或在 Agent 主机配置 gcloud 项目");
    isolated.env.GOOGLE_CLOUD_PROJECT = project;
    isolated.env.GOOGLE_CLOUD_LOCATION = saved.auth.gcpLocation || pickEnv(inherited, "GOOGLE_CLOUD_LOCATION") || "global";
    if (config?.adc) isolated.env.GOOGLE_APPLICATION_CREDENTIALS = config.adc;
    return isolated;
  }

  start(owner: string, launch: Launch): AntigravityChatAccount {
    if (this.busy) {
      if (this.current?.owner === owner) return this.status(owner);
      throw new Error("另一客户端正在进行 Google 登录");
    }
    const state: Flow = { id: randomUUID(), phase: "starting" };
    const args = [...launch.args.filter((arg) => arg !== "--login"), "--login"];
    const child = spawn(launch.command, args, {
      cwd: launch.cwd, env: launchEnvironment(isolatedEnvironment(launch)),
      stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    });
    const ended = (phase: Flow["phase"], error?: string) => {
      const flow = this.current;
      if (flow?.state !== state || !flow.timer) return;
      clearTimeout(flow.timer);
      flow.state = { id: state.id, phase, error };
      flow.timer = undefined;
    };
    const stop = () => {
      stopProviderProcess(child);
      ended("expired", "Google 登录已超时，请重试");
    };
    this.current = { owner, state, child, timer: setTimeout(stop, 300_000), exited: false };
    const collect = () => {
      let partial = "";
      return (chunk: Buffer) => {
        const lines = (partial + String(chunk)).split(/\r?\n/u);
        partial = (lines.pop() ?? "").slice(-16_384);
        for (const line of lines) {
          const url = loginLink(line);
          if (!url || this.current?.state !== state) continue;
          if (!state.url) {
            state.url = url;
            state.phase = "waiting";
          } else if (url !== state.url) {
            stopProviderProcess(child);
            ended("failed", "Antigravity 发起了多个 Google 登录请求，请重试");
          }
        }
      };
    };
    child.stdout?.on("data", collect());
    child.stderr?.on("data", collect());
    child.stdin?.on("error", () => {
      ended("failed", "无法向 Antigravity 发送登录验证码");
      stopProviderProcess(child);
    });
    child.once("error", () => ended("failed", "无法启动主机上的 Antigravity 登录"));
    child.once("close", (code) => {
      if (this.current?.child === child) this.current.exited = true;
      if (code === 0 && this.current?.state === state) {
        this.revision++;
        this.onAuthChange?.();
        ended("signedIn");
      }
      else ended("failed", "Google 登录未完成，请重试");
    });
    return this.status(owner);
  }

  answer(owner: string, id: string, value: string): AntigravityChatAccount {
    const flow = this.owned(owner, id);
    if (flow.state.phase !== "waiting") throw new Error("请等待 Google 登录页面，验证码只能提交一次");
    const answer = loginAnswer(value);
    if (!answer) throw new Error("请输入 Google 显示的验证码或回调页地址");
    flow.state.phase = "verifying";
    delete flow.state.url;
    flow.child.stdin?.end(answer + "\n");
    return this.status(owner);
  }

  cancel(owner: string, id: string): AntigravityChatAccount {
    this.owned(owner, id);
    this.close();
    return this.status(owner);
  }

  disconnect(owner: string): void {
    if (this.current?.owner === owner && this.busy) this.close();
  }

  close(): void {
    const flow = this.current;
    if (!flow?.timer) return;
    clearTimeout(flow.timer);
    flow.state = { id: flow.state.id, phase: "cancelled" };
    flow.timer = undefined;
    stopProviderProcess(flow.child);
  }

  private owned(owner: string, id: string) {
    const flow = this.current;
    if (!flow?.timer || flow.owner !== owner || flow.state.id !== id) throw new Error("Antigravity 登录已结束或不属于当前客户端");
    return flow;
  }

  private key(create: boolean): Buffer {
    const path = join(this.home, ".antigravity-chat-key");
    try { return readFileSync(path); }
    catch (error) {
      if (!create || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const key = randomBytes(32);
      writeFileSync(path, key, { flag: "wx", mode: 0o600, flush: true });
      return key;
    }
  }

  private encrypt(text: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key(true), iv);
    const encrypted = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
  }

  private decrypt(value: string): string {
    try {
      const data = Buffer.from(value, "base64url");
      const cipher = createDecipheriv("aes-256-gcm", this.key(false), data.subarray(0, 12));
      cipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString("utf8");
    } catch { throw new Error("主机无法读取已保存的 Gemini API Key，请重新保存"); }
  }
}
