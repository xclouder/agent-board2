import { serverFingerprint } from "@agentboard2/providers";
import { createHash, randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, isAbsolute } from "node:path";
import { createReadStream, existsSync, mkdirSync } from "node:fs";
import { link, lstat, open, readdir, readFile } from "node:fs/promises";
import { parse as yaml } from "yaml";
import { parse as toml } from "smol-toml";
import semver from "semver";
import {
  accountCatalog,
  sourceConfig,
  mcpDefinition,
  type Artifact,
  type Source,
  type SourceConfig,
} from "@agentboard2/protocol";

export type Install = { root: string; reusable?: Map<string, string> };
type Contents = {
  digest: string;
  hashes: Record<string, string>;
  sizes: Record<string, number>;
  executables: string[];
};
export interface Registry {
  scan(): Promise<Source>;
  fetch(pkg: Artifact, install?: Install): Promise<Contents>;
}
type Blob = { size: number; executable: boolean; stream: AsyncIterable<Buffer> };
// Stop buffering a SKILL.md after its YAML front matter. Remaining bytes are only hashed.
export class SkillHeader {
  private chunks: Buffer[] = [];
  private done = false;
  private tail = "";
  push(chunk: Buffer) {
    if (this.done) return;
    this.chunks.push(chunk);
    const text = this.tail + chunk.toString("latin1");
    if ((this.chunks.length === 1 && text.length >= 5 && !/^---\r?\n/.test(text)) || text.includes("\n---"))
      this.done = true;
    this.tail = text.slice(-4);
  }
  get text() {
    return Buffer.concat(this.chunks).toString("utf8");
  }
  get complete() {
    return this.done;
  }
}

const hashText = (value: string) => createHash("sha256").update(value).digest("hex");

const execute = promisify(execFile);
const ignored = new Set([".git", "node_modules", "__pycache__", ".venv", "dist", "build", ".cache", ".idea"]);
export const clean = (name: string) => {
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
    const walk = async (dir: string, depth: number) => {
      if (depth > 16) throw new Error("目录层级过深，请缩小扫描范围");
      for (const item of await readdir(join(this.root, dir), { withFileTypes: true })) {
        if (ignored.has(item.name) || item.isSymbolicLink()) continue;
        const name = dir ? dir + "/" + item.name : item.name;
        if (item.isDirectory()) await walk(name, depth + 1);
        else if (item.isFile()) files.push(name);
      }
    };
    await walk("", 0);
    return files;
  }
  protected async blob(path: string): Promise<Blob> {
    let file = this.root;
    if ((await lstat(file)).isSymbolicLink()) throw Error("能力源目录不能是符号链接");
    for (const part of clean(path).split("/")) {
      file = join(file, part);
      if ((await lstat(file)).isSymbolicLink()) throw Error("不支持符号链接 " + path);
    }
    const stat = await lstat(file);
    if (!stat.isFile()) throw Error("无效文件 " + path);
    return {
      size: stat.size,
      executable: process.platform !== "win32" && !!(stat.mode & 0o111),
      stream: (async function* () {
        yield* createReadStream(file);
      })(),
    };
  }
  // Only descriptors need parsing. Never buffer companion tools or assets.
  protected async read(path: string) {
    const { stream } = await this.blob(path);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
  }
  private async descriptor(path: string) {
    const { stream } = await this.blob(path);
    const header = new SkillHeader(),
      hash = createHash("sha256");
    for await (const data of stream) {
      hash.update(data);
      header.push(data);
    }
    return { raw: header.text, hash: hash.digest("hex") };
  }
  async fetch(pkg: Artifact, install?: Install): Promise<Contents> {
    this.commit = pkg.commit;
    const overall = createHash("sha256");
    const hashes: Record<string, string> = Object.create(null),
      sizes: Record<string, number> = Object.create(null);
    const executables: string[] = [];
    for (const name of [...pkg.files].sort()) {
      const path = clean(pkg.path ? pkg.path + "/" + clean(name) : name);
      const { size, executable, stream } = await this.blob(path);
      const hash = createHash("sha256");
      overall.update(JSON.stringify([name, size]));
      let count = 0;
      const dest = install && join(install.root, name);
      let output;
      try {
        if (install && dest) {
          mkdirSync(dirname(dest), { recursive: true });
          const candidate = install.reusable?.get((executable ? "x:" : "-:") + pkg.hashes?.[name]);
          let linked = false;
          if (candidate) {
            try {
              await link(candidate, dest);
              linked = true;
            } catch {
              /* Filesystem may not support hard links. */
            }
          }
          if (!linked) output = await open(dest, "wx", executable ? 0o755 : 0o644);
        }
        for await (const data of stream) {
          count += data.length;
          hash.update(data);
          overall.update(data);
          if (output) await output.writeFile(data);
        }
      } finally {
        await output?.close();
      }
      if (count !== size) throw new Error("来源文件长度已变化 " + path);
      hashes[name] = hash.digest("hex");
      sizes[name] = size;
      if (executable) executables.push(name);
      if (install && dest) install.reusable?.set((executable ? "x:" : "-:") + hashes[name], dest);
    }
    return { hashes, sizes, executables, digest: overall.digest("hex") };
  }
  async scan(singleSkill = false): Promise<Source> {
    const names = (await this.list()).filter(
      (n) => !n.split("/").some((p) => ignored.has(p) || /^\.env($|\.)|\.pem$|^id_rsa$/i.test(p)),
    );
    const packages: Artifact[] = [];
    const anonymous = new Set<Artifact>();
    const manifest = !singleSkill && names.includes("agentboard.yaml") ? parse(String(await this.read("agentboard.yaml"))) : {};
    const portable = !singleSkill && (this.source.kind === "git" || this.source.kind === "local");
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
    const entries = (list: unknown) => (Array.isArray(list) ? list.map(plain) : []);
    const skills = entries(manifest.skills),
      servers = entries(manifest.mcp);
    const skillRoots = names
      .filter((n) => n === "SKILL.md" || n.endsWith("/SKILL.md"))
      .map((n) => (dirname(n) === "." ? "" : dirname(n) + "/"));
    for (const entry of names.filter((n) => /(^|\/)(SKILL\.md|mcp\.(yaml|json))$/.test(n))) {
      if (singleSkill && entry !== "SKILL.md") continue;
      const dir = dirname(entry) === "." ? "" : dirname(entry);
      const skill = entry.endsWith("SKILL.md");
      const declared = (skill ? skills : servers).find((e) => e.path === (dir || "."));
      if ((skills.length || servers.length) && !declared) continue;
      // Nested client configs are part of their enclosing skill. Explicit entries opt in.
      if (
        !skill &&
        !declared &&
        skillRoots.some((prefix) => entry.startsWith(prefix) && entry.slice(prefix.length).includes("/"))
      )
        continue;
      const descriptor = skill ? await this.descriptor(entry) : undefined;
      const raw = descriptor?.raw ?? String(await this.read(entry));
      const info = (dir ? dir + "/" : "") + "skill.json";
      const front = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      const infoText = skill && names.includes(info) ? String(await this.read(info)) : undefined;
      const metadata = skill ? (front ? parse(front[1]) : {}) : parse(raw);
      if (
        !skill &&
        !declared &&
        names.includes((dir ? dir + "/" : "") + "SKILL.md") &&
        !metadata.command &&
        !metadata.url
      )
        continue;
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
        content.hashes[basename(entry)] !== (descriptor?.hash ?? hashText(raw)) ||
        (infoText !== undefined && content.hashes["skill.json"] !== hashText(infoText))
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
      Object.assign(pkg, content);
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

// FETCH_HEAD belongs to the bare repository. Resolve it while still holding the fetch queue.
export type GitDefinitions = { commit: string; catalog: ReturnType<typeof accountCatalog.parse> };
const fetching = new Map<string, Promise<void>>();
export class GitRegistry extends DirectoryRegistry {
  async definitions(pinned?: string, previous?: GitDefinitions): Promise<GitDefinitions> {
    try {
      await this.resolveCommit(pinned);
      if (previous && previous.commit === this.commit) return previous;
      const names = await this.tree(this.commit!);
      const files = names.filter((n) => /^(roles|teams)\/[^/]+\.json$/.test(n));
      const roles: unknown[] = [],
        rosters: unknown[] = [];
      if (files.length > 512) throw Error("角色和团队文件过多");
      let remaining = 4 * 1024 * 1024;
      const descriptor = async (path: string) => {
        const { size, stream } = await this.blob(path);
        if ((remaining -= size) < 0) throw Error("角色和团队描述超过 4 MiB");
        const parts: Buffer[] = [];
        for await (const part of stream) parts.push(part);
        return Buffer.concat(parts).toString("utf8");
      };
      if (files.length) {
        if (!names.includes("agentboard.yaml")) throw Error("请在 agentboard.yaml 声明 namespace");
        const manifest = parse(await descriptor("agentboard.yaml"));
        if ((manifest.namespace ?? manifest.scope) !== this.source.scope) throw Error("Git 命名空间已变更");
        for (const path of files) {
          const raw = await descriptor(path);
          try {
            const role = path.startsWith("roles/");
            const schema = role ? accountCatalog.shape.roles.element : accountCatalog.shape.rosters.element;
            (role ? roles : rosters).push(schema.strict().parse(JSON.parse(raw)));
          } catch {
            throw Error(path + " 配置无效，请检查 JSON、UUID 和必填字段");
          }
        }
      }
      const catalog = accountCatalog.parse({ roles, rosters });
      const all = [...catalog.roles, ...catalog.rosters];
      if (new Set(all.map((v) => v.id)).size !== all.length) throw Error("Git 角色或团队 ID 重复");
      for (const team of catalog.rosters)
        team.members.forEach((m, i) => {
          if (m.roleId && !catalog.roles.some((r) => r.id === m.roleId && r.providerId === m.providerId))
            throw Error(team.name + " 引用了无效角色或执行器");
          if (m.needs.some((n) => n >= i)) throw Error(team.name + " 的依赖必须指向前置任务");
        });
      return { catalog, commit: this.commit! };
    } finally {
      await this.closeBatch();
    }
  }
  private process?: ReturnType<typeof spawn>;
  private modes = new Set<string>();
  private scanning = false;
  async scan() {
    this.scanning = true;
    try {
      return await super.scan();
    } finally {
      this.scanning = false;
      await this.closeBatch();
    }
  }
  async fetch(pkg: Artifact, install?: Install) {
    if (!this.scanning)
      this.modes = new Set((pkg.executables ?? []).map((name) => (pkg.path ? pkg.path + "/" + name : name)));
    try {
      return await super.fetch(pkg, install);
    } finally {
      if (!this.scanning) await this.closeBatch();
    }
  }
  private async closeBatch() {
    const child = this.process;
    this.process = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    const closed = new Promise<void>((done) => child.once("close", () => done()));
    child.stdout?.resume();
    child.stdin?.end();
    await closed;
  }
  private async git(...args: string[]) {
    const result = await execute("git", ["-c", "core.hooksPath=" + join(this.root, "disabled-hooks"), ...args], {
      cwd: this.root,
      windowsHide: true,
      timeout: 60000,
      maxBuffer: Infinity,
      encoding: "buffer",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https:ssh:file" },
    });
    return result.stdout;
  }
  protected async list() {
    await this.resolveCommit();
    return this.tree(this.commit!);
  }
  private async resolveCommit(pinned?: string) {
    if (pinned) {
      if (!/^[a-f0-9]{40,64}$/.test(pinned)) throw Error("无效 Git 提交");
      this.commit = pinned;
    } else {
      const work = (fetching.get(this.root) ?? Promise.resolve()).catch(() => {}).then(() => this.updateCommit());
      fetching.set(this.root, work);
      try {
        await work;
      } finally {
        if (fetching.get(this.root) === work) fetching.delete(this.root);
      }
    }
  }
  private async updateCommit() {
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
  }
  private async tree(commit: string) {
    this.modes.clear();
    const names: string[] = [];
    for (const row of String(await this.git("ls-tree", "-rz", commit)).split("\0")) {
      if (!/^100(644|755) blob /.test(row)) continue;
      const name = row.slice(row.indexOf("\t") + 1);
      if (row.startsWith("100755")) this.modes.add(name);
      names.push(name);
    }
    return names;
  }
  // One sequential cat-file process per scan/install. Requests never overlap.
  protected async blob(path: string): Promise<Blob> {
    if (!this.commit || !/^[a-f0-9]{40,64}$/.test(this.commit)) throw Error("缺少锁定的 Git 提交");
    clean(path);
    if (!this.process) {
      const child = spawn("git", ["cat-file", "--batch"], {
        cwd: this.root,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      });
      child.stderr.resume();
      child.once("error", (err) => child.stdout.destroy(err));
      child.stdin.on("error", () => child.stdout.destroy());
      this.process = child;
    }
    const child = this.process;
    const reader = child.stdout!.iterator({ destroyOnReturn: false });
    child.stdin!.write(this.commit + ":" + path + "\n");
    let head: Buffer = Buffer.alloc(0);
    while (!head.includes(10)) {
      const chunk = await reader.next();
      if (chunk.done || head.length > 8192) throw Error("无法读取 Git 对象 " + path);
      head = Buffer.concat([head, chunk.value]);
    }
    const end = head.indexOf(10);
    const header = /^[a-f0-9]+ blob (\d+)$/.exec(head.subarray(0, end).toString());
    if (!header) throw Error("无效 Git 文件 " + path);
    const size = Number(header[1]);
    async function* data() {
      let remaining = size;
      let chunk = head.subarray(end + 1);
      try {
        for (;;) {
          if (chunk.length > remaining) {
            if (chunk.length !== remaining + 1 || chunk[remaining] !== 10) throw Error("Git 数据长度异常");
            if (remaining) yield chunk.subarray(0, remaining);
            return;
          }
          if (chunk.length) yield chunk;
          remaining -= chunk.length;
          const next = await reader.next();
          if (next.done) throw Error("Git 文件读取中断 " + path);
          chunk = next.value;
        }
      } finally {
        await reader.return?.();
      }
    }
    return { size, executable: this.modes.has(path), stream: data() };
  }
}

export function registry(home: string, input: SourceConfig, project?: string): Registry {
  const source = { ...input, id: input.id ?? randomUUID() };
  if (source.kind === "git") return new GitRegistry(source, join(home, "repositories", source.id));
  if (source.kind === "local") return new DirectoryRegistry(source, source.location);
  if (source.kind === "project" && !project) throw new Error("请选择项目");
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
          if (source.scope && source.scope !== scope) throw Error("项目命名空间已变化，请检查原订阅");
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
    async fetch(pkg, install) {
      return new DirectoryRegistry(source, roots[Number(pkg.path[0])]).fetch(
        { ...pkg, path: pkg.path.slice(2) },
        install,
      );
    },
  };
}
