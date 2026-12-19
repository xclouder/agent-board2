import { serverFingerprint } from "@agentboard2/providers";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, isAbsolute } from "node:path";
import { existsSync, mkdirSync } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { parse as yaml } from "yaml";
import { parse as toml } from "smol-toml";
import semver from "semver";
import { sourceConfig, mcpDefinition, type Artifact, type Source, type SourceConfig } from "@agentboard2/protocol";

export type Files = Map<string, Buffer>;
export interface Registry {
  scan(): Promise<Source>;
  fetch(pkg: Artifact): Promise<Files>;
}

export function digest(files: Files) {
  const hash = createHash("sha256");
  for (const file of [...files.keys()].sort()) {
    const data = files.get(file)!;
    hash.update(JSON.stringify([file, data.length])).update(data);
  }
  return hash.digest("hex");
}

const execute = promisify(execFile);
const ignored = new Set([".git", "node_modules", "__pycache__", ".venv", "dist", "build", ".cache", ".idea"]);
const clean = (name: string) => {
  if (
    name
      .split("/")
      .some(
        (p) =>
          !p ||
          p === "." ||
          p === ".." ||
          /[\\:\x00-\x1f<>|?*"]|[. ]$/.test(p) ||
          /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p),
      )
  )
    throw new Error("不支持的包路径 " + name);
  return name;
};
const plain = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const parse = (raw: string) => plain(yaml(raw, { maxAliasCount: 0, schema: "core" }));
const namePattern = /^@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;
function requirements(raw: unknown) {
  const items = Object.entries(plain(raw)).map(([name, range]) => {
    if (!namePattern.test(name) || typeof range !== "string" || (range !== "latest" && !semver.validRange(range)))
      throw new Error("无效依赖 " + name);
    return [name, range] as const;
  });
  return Object.fromEntries(items);
}

// Resolve once per source so unqualified packages never depend on scan order.
function declaredScope(value: unknown, file: string) {
  const parsed = sourceConfig.shape.scope.safeParse(value);
  if (!parsed.success)
    throw Error(file + " 的命名空间无效，请使用 1–64 位小写字母、数字、点、下划线或短横线，以字母或数字开头");
  return parsed.data;
}

export class DirectoryRegistry implements Registry {
  protected commit?: string;
  constructor(
    protected source: SourceConfig & { id: string },
    protected root: string,
  ) {}
  protected async list() {
    if (!isAbsolute(this.root)) throw new Error("请选择绝对路径");
    const files: string[] = [];
    let count = 0;
    const walk = async (dir: string, depth: number) => {
      if (depth > 16) throw new Error("目录层级过深，请缩小扫描范围");
      for (const item of await readdir(join(this.root, dir), { withFileTypes: true })) {
        if (++count > 20000) throw new Error("请指定更小的能力目录");
        if (ignored.has(item.name) || item.isSymbolicLink()) continue;
        const name = dir ? dir + "/" + item.name : item.name;
        if (item.isDirectory()) await walk(name, depth + 1);
        else if (item.isFile()) files.push(name);
      }
    };
    await walk("", 0);
    return files;
  }
  protected async read(path: string) {
    let file = this.root;
    for (const part of clean(path).split("/")) {
      file = join(file, part);
      const info = await lstat(file);
      if (info.isSymbolicLink() || info.size > 8 * 1024 * 1024) throw new Error("文件过大或为符号链接 " + path);
    }
    return readFile(file);
  }
  async fetch(pkg: Artifact) {
    this.commit = pkg.commit;
    const files: Files = new Map();
    let bytes = 0;
    if (pkg.files.length > 512) throw new Error("单个能力最多 512 个文件");
    for (const name of pkg.files) {
      const data = await this.read(pkg.path ? pkg.path + "/" + name : name);
      bytes += data.length;
      if (bytes > 32 * 1024 * 1024) throw new Error("单个能力上限 32 MB");
      files.set(name, data);
    }
    return files;
  }
  async scan(): Promise<Source> {
    const names = (await this.list()).filter(
      (n) => !n.split("/").some((p) => ignored.has(p) || /^\.env($|\.)|\.pem$|^id_rsa$/i.test(p)),
    );
    const packages: Artifact[] = [];
    const anonymous = new Set<Artifact>();
    const manifest = names.includes("agentboard.yaml") ? parse(String(await this.read("agentboard.yaml"))) : {};
    const portable = this.source.kind === "git" || this.source.kind === "local";
    let scope = this.source.scope;
    let scopeOrigin: Source["scopeOrigin"] = portable ? "legacy" : "builtin";
    const claim = (value: unknown, file: string, origin: "manifest" | "package") => {
      const next = declaredScope(value, file);
      if (scope && scope !== next)
        throw Error(file + " 声明的命名空间 @" + next + " 与 @" + scope + " 冲突，已停止同步");
      scope = next;
      if (scopeOrigin !== "manifest") scopeOrigin = origin;
    };
    if (portable) {
      for (const key of ["namespace", "scope"])
        if (Object.hasOwn(manifest, key)) claim(manifest[key], "agentboard.yaml", "manifest");
    }
    const entries = [manifest.skills, manifest.mcp].flatMap((list) => (Array.isArray(list) ? list.map(plain) : []));
    for (const entry of names.filter((n) => /(^|\/)(SKILL\.md|mcp\.(yaml|json))$/.test(n))) {
      const dir = dirname(entry) === "." ? "" : dirname(entry);
      const declared = entries.find((e) => e.path === (dir || "."));
      if (entries.length && !declared) continue;
      const skill = entry.endsWith("SKILL.md");
      const raw = String(await this.read(entry));
      const info = (dir ? dir + "/" : "") + "skill.json";
      const front = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      const infoText = skill && names.includes(info) ? String(await this.read(info)) : undefined;
      const metadata = skill ? (front ? parse(front[1]) : {}) : parse(raw);
      const meta = infoText ? { ...metadata, ...plain(JSON.parse(infoText)) } : metadata;
      if (portable) {
        for (const value of [declared?.name, metadata.name, meta.name]) {
          if (typeof value !== "string" || !value.startsWith("@")) continue;
          const match = /^@([^/]+)\/([^/]+)$/.exec(value);
          if (!match) throw Error(entry + " 包名应为 @命名空间/包名");
          claim(match[1], entry, "package");
        }
      }
      const fallback = dir ? basename(dir) : portable ? (skill ? "skill" : "mcp") : basename(this.root);
      const name = String(declared?.name ?? meta.name ?? fallback)
        .replace(/^@[^/]+\//, "")
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-");
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(name)) throw new Error("无效或重复的包名 " + name);
      const version = declared?.version ?? meta.version;
      if (version && !semver.valid(String(version))) throw new Error(name + " 版本需为 x.y.z");
      const prefix = dir ? dir + "/" : "";
      const files = skill
        ? names.filter((n) => n.startsWith(prefix)).map((n) => clean(n.slice(prefix.length)))
        : [basename(entry)];
      const pkg: Artifact = {
        name,
        kind: skill ? "skill" : "mcp",
        path: dir,
        version: "",
        files,
        description: String(meta.description ?? "").slice(0, 400),
        commit: this.commit,
        digest: "",
        dependencies: requirements(meta.dependencies),
        optionalDependencies: requirements(meta.optionalDependencies),
      };
      const content = await this.fetch(pkg);
      if (
        String(content.get(basename(entry))) !== raw ||
        (infoText !== undefined && String(content.get("skill.json")) !== infoText)
      )
        throw new Error("扫描期间文件已修改");
      if (!skill) {
        const { command, args, url, env_vars, bearer_token_env_var, enabled_tools, disabled_tools } = meta;
        if (meta.env || meta.headers || meta.http_headers) throw new Error("请使用环境变量名引用凭据");
        const config = mcpDefinition.parse({
          command,
          args,
          url,
          env_vars,
          bearer_token_env_var,
          enabled_tools,
          disabled_tools,
        });
        if (!!config.command === !!config.url) throw new Error(name + " 请指定 command 或 url");
        if (config.url) {
          const u = new URL(config.url);
          if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search)
            throw new Error("请使用不含凭据和查询参数的 HTTP 地址");
        }
        pkg.mcp = config;
      }
      pkg.hashes = Object.fromEntries(
        [...content].map(([file, bytes]) => [file, createHash("sha256").update(bytes).digest("hex")]),
      );
      pkg.digest = digest(content);
      pkg.version = version ? String(version) : "0.0.0+" + pkg.digest.slice(0, 12);
      if (!dir && !declared?.name && !meta.name) anonymous.add(pkg);
      packages.push(pkg);
      if (packages.length > 500) throw new Error("单个能力源最多 500 个包");
    }
    if (!scope)
      throw Error("能力源未声明命名空间。请在根目录 agentboard.yaml 中添加 namespace: android，或使用 @android/包名");
    const found = new Set<string>();
    for (const pkg of packages) {
      if (scopeOrigin === "legacy" && anonymous.has(pkg))
        pkg.name = basename(this.root)
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, "-");
      pkg.name = "@" + scope + "/" + pkg.name;
      if (!namePattern.test(pkg.name) || pkg.name.length > 120 || found.has(pkg.name))
        throw Error("无效或重复的包名 " + pkg.name);
      found.add(pkg.name);
    }
    return { ...this.source, scope, scopeOrigin, packages, commit: this.commit, updatedAt: new Date().toISOString() };
  }
}

export class GitRegistry extends DirectoryRegistry {
  private async git(...args: string[]) {
    const result = await execute("git", ["-c", "core.hooksPath=" + join(this.root, "disabled-hooks"), ...args], {
      cwd: this.root,
      windowsHide: true,
      timeout: 60000,
      maxBuffer: 8 * 1024 * 1024,
      encoding: "buffer",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https:ssh:file" },
    });
    return result.stdout;
  }
  protected async list() {
    const { location, ref } = this.source;
    if (
      !isAbsolute(location) &&
      !/^https:\/\/[^/@?#]+\/[^?#]+$|^git@[\w.-]+:[\w./-]+$|^ssh:\/\/git@[\w.-]+(:\d+)?\/[\w./-]+$/.test(location)
    )
      throw new Error("使用 HTTPS、SSH 或本机 Git 路径，凭据请交给 Git 管理");
    if (ref && !/^[a-zA-Z0-9_][\w./-]*$/.test(ref)) throw new Error("无效分支或 Tag");
    mkdirSync(this.root, { recursive: true });
    if (!existsSync(join(this.root, "HEAD"))) await this.git("init", "--bare");
    await this.git("fetch", "--no-tags", "--no-recurse-submodules", location, ref || "HEAD");
    this.commit = String(await this.git("rev-parse", "FETCH_HEAD^{commit}")).trim();
    return String(await this.git("ls-tree", "-rz", this.commit))
      .split("\0")
      .filter((v) => /^100(644|755) blob /.test(v))
      .map((v) => v.slice(v.indexOf("\t") + 1));
  }
  protected async read(path: string) {
    return this.git("cat-file", "blob", this.commit + ":" + clean(path));
  }
}

export function registry(home: string, input: SourceConfig, project?: string): Registry {
  const source = { ...input, id: input.id ?? randomUUID() };
  if (source.kind === "git") return new GitRegistry(source, join(home, "repositories", source.id));
  if (source.kind === "local") return new DirectoryRegistry(source, source.location);
  if (source.kind === "project" && !project) throw new Error("请选择工程");
  const base = project || homedir();

  const codex = project ? join(project, ".codex") : resolve(process.env.CODEX_HOME || join(base, ".codex"));
  const roots = [join(base, ".agents", "skills"), join(codex, "skills")];
  return {
    async scan() {
      let scopeOrigin: Source["scopeOrigin"] = "builtin";
      if (project) {
        const path = join(project, "agentboard.yaml");
        const config = existsSync(path) ? parse(String(await readFile(path))) : {};
        if (Object.hasOwn(config, "namespace") || Object.hasOwn(config, "scope")) {
          const scope = declaredScope(config.namespace ?? config.scope, "agentboard.yaml");
          if (source.scope && source.scope !== scope) throw Error("工程命名空间已变化，请检查原订阅");
          source.scope = scope;
          scopeOrigin = "manifest";
        } else if (!source.scope)
          source.scope =
            "project-" +
            basename(project)
              .toLowerCase()
              .replace(/[^a-z0-9._-]+/g, "-")
              .slice(0, 56);
      } else if (!source.scope) source.scope = "codex";
      const packages: Artifact[] = [];
      for (const [i, dir] of roots.entries()) {
        if (!existsSync(dir)) continue;
        const found = await new DirectoryRegistry(source, dir).scan();
        for (const pkg of found.packages) {
          if (packages.some((x) => x.name === pkg.name)) throw new Error("同名技能请分别添加为本地目录 " + pkg.name);
          packages.push({ ...pkg, path: i + "/" + pkg.path });
        }
      }
      const config = join(codex, "config.toml");
      if (existsSync(config)) {
        const servers = plain(toml(await readFile(config, "utf8")).mcp_servers);
        for (const [name, server] of Object.entries(servers)) {
          if (plain(server).enabled === false || !/^[a-zA-Z0-9][\w-]{0,63}$/.test(name)) continue;
          const hash = serverFingerprint(server);
          packages.push({
            name: "@" + source.scope + "/mcp-" + name.toLowerCase(),
            kind: "mcp",
            native: name,
            description: "Codex 原生连接 · " + name,
            path: "",
            files: [],
            digest: hash,
            version: "0.0.0+" + hash.slice(0, 12),
            dependencies: {},
            optionalDependencies: {},
          });
        }
      }
      return { ...source, scopeOrigin, packages, updatedAt: new Date().toISOString() };
    },
    async fetch(pkg) {
      return new DirectoryRegistry(source, roots[Number(pkg.path[0])]).fetch({ ...pkg, path: pkg.path.slice(2) });
    },
  };
}
