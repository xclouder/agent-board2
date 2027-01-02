import { validateCanvas, splitTeamPlan, matchesGitSource, portableGitSource } from "@agentboard2/protocol";
import { parse as yaml } from "yaml";
import type { Launch } from "@agentboard2/providers";
import { AsyncLocalStorage } from "node:async_hooks";
import { organizationReferences, authorizedSource, type DefinitionCache, type Lookup } from "./organization-references.js";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  lstatSync,
  readdirSync,
  renameSync,
  rmSync,
  openSync,
  closeSync,
  readSync,
  fstatSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import semver from "semver";
import type {
  Catalog,
  SharedCatalog,
  Params,
  Release,
  RoleConfig,
  RoleLock,
  SourceConfig,
  TeamMember,
} from "@agentboard2/protocol";
import { readJson, writeJson, type Store } from "./store.js";
import { mkdtemp, rm } from "node:fs/promises";
import { agentFiles, directory, existingSkills, LocalCopies, overlaps, scanSkills } from "./local-skills.js";
import { registry, SkillHeader } from "./registry.js";

export type LibraryState = Omit<Catalog, "storage">;
const initial = (): LibraryState => ({
  revision: 0,
  sources: [],
  releases: [],
  history: [],
  rosters: [],
  roles: [],
  bindings: [],
});

function folder(home: string, hash: string) {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("无效包摘要");
  return join(home, "capability-store", hash);
}

const CR = Buffer.from([0x0d]);
const LF = Buffer.from([0x0a]);
const ignoredRuntimeEntries = new Set(["__pycache__", ".pytest_cache", ".DS_Store", "Thumbs.db"]);

function listFiles(root: string, skipRuntime = false) {
  const names: string[] = [];
  function walk(dir: string) {
    const path = join(root, dir);
    if (lstatSync(path).isSymbolicLink()) throw Error("缓存含符号链接");
    for (const item of readdirSync(path, { withFileTypes: true })) {
      if (skipRuntime && ignoredRuntimeEntries.has(item.name)) continue;
      const file = dir ? dir + "/" + item.name : item.name;
      if (item.isDirectory()) walk(file);
      else if (item.isFile()) names.push(file);
      else throw Error("缓存文件不受支持");
    }
  }
  walk("");
  return names.sort();
}

function rawFileDigest(file: string) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(256 * 1024);
  const fd = openSync(file, "r");
  try {
    const { size } = fstatSync(fd);
    let count = 0;
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      count += n;
      hash.update(buffer.subarray(0, n));
    }
    if (count !== size) throw Error("校验期间文件已修改");
    return { size, digest: hash.digest("hex") };
  } finally {
    closeSync(fd);
  }
}

function normalizedTextDigest(file: string): string | undefined {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(256 * 1024);
  const fd = openSync(file, "r");
  let pendingCr = false;
  try {
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      const chunk = buffer.subarray(0, n);
      if (chunk.includes(0)) return undefined;
      let start = 0;
      if (pendingCr) {
        if (chunk[0] === 0x0a) {
          hash.update(LF);
          start = 1;
        } else {
          hash.update(CR);
        }
        pendingCr = false;
      }
      let segmentStart = start;
      for (let i = start; i < n; i++) {
        if (chunk[i] !== 0x0d) continue;
        if (i + 1 < n) {
          if (chunk[i + 1] === 0x0a) {
            if (i > segmentStart) hash.update(chunk.subarray(segmentStart, i));
            hash.update(LF);
            i++;
            segmentStart = i + 1;
          }
        } else {
          if (i > segmentStart) hash.update(chunk.subarray(segmentStart, i));
          pendingCr = true;
          segmentStart = n;
        }
      }
      if (segmentStart < n) hash.update(chunk.subarray(segmentStart, n));
    }
    if (pendingCr) hash.update(CR);
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

function sameFileContent(a: string, b: string) {
  const rawA = rawFileDigest(a);
  const rawB = rawFileDigest(b);
  if (rawA.size === rawB.size && rawA.digest === rawB.digest) return true;
  const textA = normalizedTextDigest(a);
  if (!textA) return false;
  const textB = normalizedTextDigest(b);
  return textB !== undefined && textA === textB;
}

function samePath(a: string, b: string) {
  return process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
}

// Preserve the original sorted [path,length] + bytes digest for existing snapshots.
function snapshotDigest(root: string) {
  const names = listFiles(root);
  const hash = createHash("sha256"),
    buffer = Buffer.allocUnsafe(256 * 1024);
  for (const name of names) {
    const fd = openSync(join(root, name), "r");
    try {
      const { size } = fstatSync(fd);
      hash.update(JSON.stringify([name, size]));
      let count = 0;
      for (;;) {
        const n = readSync(fd, buffer, 0, buffer.length, null);
        if (!n) break;
        count += n;
        hash.update(buffer.subarray(0, n));
      }
      if (count !== size) throw Error("校验期间文件已修改");
    } finally {
      closeSync(fd);
    }
  }
  return hash.digest("hex");
}

function matchesSnapshot(home: string, candidateDir: string, hash: string) {
  if (snapshotDigest(candidateDir) === hash) return true;
  const snapDir = folder(home, hash);
  // Managed capability-store snapshots must match strictly byte-for-byte.
  if (samePath(candidateDir, snapDir) || !existsSync(snapDir) || snapshotDigest(snapDir) !== hash) return false;
  const snapFiles = listFiles(snapDir, true);
  const candFiles = listFiles(candidateDir, true);
  if (snapFiles.length !== candFiles.length) return false;
  for (let i = 0; i < snapFiles.length; i++) {
    if (snapFiles[i] !== candFiles[i]) return false;
    if (!sameFileContent(join(snapDir, snapFiles[i]), join(candidateDir, candFiles[i]))) return false;
  }
  return true;
}

function skillName(dir: string, pkg: string): string {
  const path = join(dir, "SKILL.md");
  const stat = lstatSync(path);
  if (!stat.isFile() || lstatSync(dir).isSymbolicLink()) throw Error(pkg + " 无效的技能文件");
  const header = new SkillHeader();
  const fd = openSync(path, "r");
  try {
    while (!header.complete) {
      const chunk = Buffer.allocUnsafe(16384);
      const n = readSync(fd, chunk, 0, chunk.length, null);
      if (!n) break;
      header.push(chunk.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  const front = header.text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const meta = front && yaml(front[1], { maxAliasCount: 0, schema: "core" });
  if (
    typeof meta?.name !== "string" ||
    !meta.name.trim() ||
    typeof meta.description !== "string" ||
    !meta.description.trim()
  )
    throw Error(pkg + " 需要 SKILL.md 中的 name 和 description 才能原生加载，请修复或选择提示词模式");
  return meta.name.trim();
}

function nativeDelivery(lock: RoleLock) {
  return lock.role.providerId === "codex" && lock.role.skillDelivery !== "prompt";
}

export function roleSkills(home: string, lock: RoleLock): Launch["roleSkills"] {
  if (!nativeDelivery(lock)) return;
  const items = lock.packages
    .filter((p) => p.kind === "skill")
    .map((p) => {
      const dir = folder(home, p.digest);
      if (snapshotDigest(dir) !== p.digest) throw Error(p.name + " 缓存已修改，请重新获取");
      const name = skillName(dir, p.name);
      if (p.nativeName && name !== p.nativeName) throw Error(p.name + " 技能名称已变化");
      const ref = lock.role.skills.find((r) => r.name === p.name);
      return {
        name,
        path: join(dir, "SKILL.md"),
        digest: p.digest,
        first: ref?.invocation === "first" || ref?.invocation === "verify",
      };
    });
  return {
    items,
    matches(path, hash) {
      try {
        return matchesSnapshot(home, dirname(path), hash);
      } catch {
        return false;
      }
    },
  };
}

export function rolePrompt(home: string, lock: RoleLock) {
  const skills = lock.packages
    .filter((p) => p.kind === "skill" && !nativeDelivery(lock))
    .map((p) => {
      const dir = folder(home, p.digest);
      if (!existsSync(dir) || snapshotDigest(dir) !== p.digest)
        throw new Error(p.name + " 缓存缺失或内容已修改，请重新获取");
      return p.name + "@" + p.version + " → " + join(dir, "SKILL.md");
    });
  return [
    "当前专业角色：" + lock.role.name,
    lock.role.persona,
    skills.length
      ? "执行前按需读取以下已锁定技能，使用其目录中的配套文件，勿修改技能目录。若无法读取请说明原因。\n" +
        skills.join("\n")
      : "",
    ...lock.role.skills
      .filter((r) => r.invocation === "verify")
      .map((r) => "提交时主机将独立验收 " + r.name + "。无需代替主机执行该验收步骤。"),
    ...lock.warnings,
  ]
    .filter(Boolean)
    .join("\n");
}

class PersonalConflict extends Error {}

type PersonalProfile = {
  supportsPersonalGit?: boolean;
  conflict?: string;
  host: string;
  name: string;
  revision: number;
  config: SharedCatalog;
  publish(config: SharedCatalog): Promise<unknown>;
};

export class LibraryService {
  constructor(
    readonly home: string,
    private store: Store,
    private profile?: string,
  ) {
    if (profile) this.catalog = readJson(join(home, "library.json"), initial);
  }
  private catalog?: LibraryState;
  private get db() {
    return this.catalog ?? this.store.state.library ?? initial();
  }
  private adapter(source: SourceConfig) {
    const project =
      source.kind === "project" ? this.store.state.projects.find((p) => p.id === source.projectId)?.path : undefined;
    return registry(this.home, source, project);
  }
  private storage(clean = false) {
    let bytes = 0,
      unused = 0;
    const root = join(this.home, "capability-store");
    const db = this.db;
    const keep = new Set([...db.releases, ...db.history].map((p) => p.digest));
    for (const task of this.store.state.tasks) task.roleLock?.packages.forEach((p) => keep.add(p.digest));
    for (const team of this.store.state.teams ?? []) {
      if (team.status !== "running" && team.status !== "paused") continue;
      for (const lock of this.store.state.teamLocks?.[team.id] ?? []) lock.packages.forEach((p) => keep.add(p.digest));
    }
    const seen = new Set<string>();
    // Count retained snapshots first. A link in an obsolete package frees no space while another link survives.
    if (existsSync(root))
      for (const hash of readdirSync(root).sort((a, b) => Number(keep.has(b)) - Number(keep.has(a)))) {
        if (!/^[a-f0-9]{64}$/.test(hash)) continue;
        const dir = folder(this.home, hash);
        if (lstatSync(dir).isSymbolicLink()) continue;
        if (!keep.has(hash) && clean) {
          rmSync(dir, { recursive: true });
          continue;
        }
        for (const item of readdirSync(dir, { recursive: true, withFileTypes: true })) {
          if (!item.isFile()) continue;
          const stat = lstatSync(join(item.parentPath, item.name), { bigint: true });
          if (stat.nlink > 1n) {
            const identity = stat.dev + ":" + stat.ino;
            if (seen.has(identity)) continue;
            seen.add(identity);
          }
          const size = Number(stat.size);
          bytes += size;
          if (!keep.has(hash)) unused += size;
        }
      }
    return { bytes, unused };
  }
  private context = new AsyncLocalStorage<Awaited<ReturnType<typeof organizationReferences>>>();
  private readonly definitions: DefinitionCache = new Map();
  async withReferences<T>(input: unknown, fn: () => T, lookup: Lookup) {
    const refs = await organizationReferences(input, this.home, this.db.sources, this.definitions, lookup);
    return this.context.run(refs, fn);
  }
  private get refs() {
    return this.context.getStore();
  }
  versions(ids: (string | undefined)[], provided?: Record<string, number>) {
    const result: Record<string, number> = {};
    for (const id of ids) {
      if (!id?.startsWith("org:")) continue;
      const ref = this.refs?.references[id];
      if (!ref) throw Error("Git 配置不可用、已移除或无权访问，请检查能力源并刷新");
      if (provided?.[ref.id] !== ref.revision) throw Error("Git 配置已更新，请刷新后重新选择并确认权限");
      result[ref.id] = ref.revision;
    }
    return Object.keys(result).length ? result : undefined;
  }
  roster(id?: string) {
    return this.db.rosters.find((r) => r.id === id) ?? this.refs?.rosters.find((r) => r.id === id);
  }
  private reusable(db: LibraryState = this.db) {
    const paths = new Map<string, string>();
    for (const pkg of [...db.releases, ...db.history]) {
      if (pkg.kind !== "skill" || !pkg.hashes) continue;
      const root = folder(this.home, pkg.digest);
      if (!existsSync(root) || lstatSync(root).isSymbolicLink()) continue;
      const exec = new Set(pkg.executables);
      for (const name of pkg.files) {
        const file = join(root, name);
        const key = (exec.has(name) ? "x:" : "-:") + pkg.hashes[name];
        if (!paths.has(key) && existsSync(file) && lstatSync(file).isFile()) paths.set(key, file);
      }
    }
    return paths;
  }
  private localInfo() {
    const defaultLocation = resolve(this.home, "local-skills");
    const prior = this.db.localLibrary;
    if (prior) return { ...prior, defaultLocation };
    let scope = "local";
    for (let n = 1; this.db.sources.some((s) => s.scope === scope); n++) scope = "local-" + n;
    return { location: defaultLocation, defaultLocation, scope, sourceId: undefined };
  }

  private writingLocal = false;
  private async localWrite<T>(action: () => Promise<T>) {
    if (this.writingLocal) throw Error("本地能力库正在更新，请稍后重试");
    this.writingLocal = true;
    try {
      return await action();
    } finally {
      this.writingLocal = false;
    }
  }

  async createSkill(args: unknown, active: () => boolean = () => true) {
    return this.localWrite(async () => {
      const local = this.localInfo();
      const root = await directory(local.location, true);
      const stage = await mkdtemp(join(root, ".agent-"));
      try {
        const { dest: location, count } = await agentFiles(stage, args);
        const db = structuredClone(this.db);
        const { source } = this.localSource(db);
        const [candidate] = await scanSkills(location, source);
        if (!candidate?.pkg) throw Error(candidate?.error ?? "无效 Skill");
        if (candidate.pkg.files.length !== count) throw Error("包含不支持的附带文件");
        await this.updateLocal(
          db,
          { op: "importSkills", location, items: [{ path: "", digest: candidate.pkg.digest }] },
          active,
        );
        const pkg = db.releases.find((r) => r.name === candidate.name)!;
        return {
          name: pkg.name,
          version: pkg.version,
          files: pkg.files,
          location: join(db.localLibrary!.location, pkg.path),
        };
      } finally {
        await rm(stage, { recursive: true, force: true });
      }
    });
  }

  private localSource(db: LibraryState) {
    const info = this.localInfo();
    const source: Catalog["sources"][number] = db.sources.find((s) => s.id === info.sourceId) ?? {
      id: randomUUID(),
      kind: "local",
      scope: info.scope,
      scopeOrigin: "builtin",
      location: info.location,
      packages: [],
      updatedAt: new Date().toISOString(),
    };
    return { info, source };
  }

  private async updateLocal(
    db: LibraryState,
    action: Extract<
      Params<"team.manage">["change"],
      { op: "previewSkills" | "importSkills" | "localDirectory" | "refreshLocal" }
    >,
    active?: () => boolean,
  ): Promise<Catalog> {
    const { info, source } = this.localSource(db);
    const check = () => {
      if (db.revision !== this.db.revision) throw Error("能力库已更新，请刷新后重试");
      if (active && !active()) throw Error("执行轮次已结束");
    };
    const moving = action.op === "localDirectory";
    const old = await directory(info.location, true);
    const target = moving ? await directory(action.location, false, true) : old;
    if (moving) {
      if (overlaps(old, target) || overlaps(target, old)) throw Error("新旧目录不能相同或相互包含");
      for (const reserved of ["capability-store", "repositories"])
        if (overlaps(resolve(this.home, reserved), target)) throw Error("请选择缓存以外的目录");
      if (db.sources.some((s) => s.id !== source.id && s.kind === "local" && samePath(s.location, target)))
        throw Error("此目录已作为能力源订阅");
    }
    // Creation must not silently activate edits to unrelated skills.
    const prior = moving || action.op === "refreshLocal" ? await existingSkills(source) : [...source.packages];
    source.location = target;
    const packages = moving ? (existsSync(target) ? await existingSkills(source) : []) : prior;
    const byName = new Map(packages.map((p) => [p.name, p]));
    const copies = new LocalCopies(source);
    let committed = false;
    try {
      if (moving) {
        const needed = prior.filter((pkg) => {
          const other = byName.get(pkg.name);
          if (other && (other.digest !== pkg.digest || !isDeepStrictEqual(other.executables, pkg.executables)))
            throw Error("同名 Skill 内容冲突：" + pkg.name);
          if (!other && existsSync(join(target, pkg.name.split("/")[1]))) throw Error("目标目录冲突：" + pkg.name);
          return !other;
        });
        if (action.preview) {
          check();
          return this.list();
        }
        await directory(target, true, true);
        for (const pkg of needed) packages.push(await copies.copy(old, pkg, pkg.localOrigin));
      } else if (action.op === "previewSkills" || action.op === "importSkills") {
        const candidates = await scanSkills(action.location, source);
        for (const row of candidates) {
          if (
            row.pkg &&
            (byName.has(row.name) ||
              db.releases.some((r) => r.name === row.name) ||
              existsSync(join(target, row.name.split("/")[1])))
          )
            row.error = "已存在，跳过";
        }
        if (action.op === "previewSkills") {
          check();
          return { ...this.list(), localPreview: candidates.map(({ pkg, ...row }) => row) };
        }
        for (const item of action.items) {
          const row = candidates.find((r) => r.path === item.path);
          if (!row?.pkg || row.error || row.digest !== item.digest)
            throw Error(row?.error ?? "目录内容已变化，请重新扫描");
          packages.push(await copies.copy(action.location, row.pkg, active ? "agent" : "import"));
          db.removed = db.removed?.filter((name) => name !== row.name);
        }
      }
      if (packages.length > 500) throw Error("本地能力库最多 500 个 Skill");
      check();
      await copies.publish();
      source.packages = packages;
      source.updatedAt = new Date().toISOString();
      db.localLibrary = { ...info, location: target, sourceId: source.id };
      if (!db.sources.includes(source)) db.sources.push(source);
      for (const pkg of packages) {
        if (db.removed?.includes(pkg.name)) continue;
        if (action.op === "importSkills" && byName.has(pkg.name)) continue;
        const priorRelease = db.releases.find((p) => p.name === pkg.name);
        if (priorRelease?.digest === pkg.digest && priorRelease.path === pkg.path && !priorRelease.missing) continue;
        await this.activate(db, source, pkg);
      }
      for (const pkg of db.releases.filter((p) => p.sourceId === source.id))
        pkg.missing = !packages.some((p) => p.name === pkg.name);
      check();
      db.revision++;
      this.persist(db);
      committed = true;
      return this.list();
    } finally {
      await copies.cleanup(committed);
    }
  }

  list(): Catalog {
    const db = this.db,
      refs = this.refs;
    const reusable = this.reusable();
    const localLibrary = this.localInfo();
    if (!localLibrary.sourceId) mkdirSync(localLibrary.location, { recursive: true, mode: 0o700 });
    return {
      ...db,
      localLibrary,
      ...(this.personal.getStore()?.conflict && { syncIssue: this.personal.getStore()?.conflict }),
      sources: db.sources.map((source) => ({
        ...source,
        packages: source.packages.map((pkg) => {
          if (pkg.kind !== "skill" || !pkg.sizes || !pkg.hashes) return pkg;
          const counted = new Set<string>(),
            exec = new Set(pkg.executables);
          let additionalBytes = 0;
          for (const name of pkg.files) {
            const key = (exec.has(name) ? "x:" : "-:") + pkg.hashes[name];
            if (!reusable.has(key) && !counted.has(key)) additionalBytes += pkg.sizes[name];
            counted.add(key);
          }
          return { ...pkg, additionalBytes };
        }),
      })),
      storage: this.storage(),
      ...(refs && {
        references: refs.references,
        organizationSources: refs.sources,
        gitIssues: refs.issues,
        roles: [...db.roles, ...refs.roles],
        rosters: [...db.rosters, ...refs.rosters],
      }),
    };
  }
  private async cache(pkg: Release, source?: SourceConfig, db: LibraryState = this.db, force = false) {
    if (pkg.native || pkg.kind === "mcp") return;
    const dir = folder(this.home, pkg.digest);
    if (!force && existsSync(dir) && snapshotDigest(dir) === pkg.digest) return;
    const tmp = dir + "-" + randomUUID();
    const owner = source ?? db.sources.find((s) => s.id === pkg.sourceId);
    if (!owner) throw Error("来源不存在");
    const adapter = this.adapter(owner);
    try {
      const result = await adapter.fetch(pkg, { root: tmp, reusable: this.reusable(db) });
      if (result.digest !== pkg.digest) throw Error("来源内容已变化，请重新同步后检查");
      if (snapshotDigest(tmp) !== pkg.digest) {
        // An existing link target may have been damaged. Restore from the pinned source.
        rmSync(tmp, { recursive: true, force: true });
        const retry = await adapter.fetch(pkg, { root: tmp, reusable: new Map() });
        if (retry.digest !== pkg.digest || snapshotDigest(tmp) !== pkg.digest) throw Error("技能快照校验失败");
      }
      if (existsSync(dir)) {
        if (force) rmSync(dir, { recursive: true, force: true });
        else renameSync(dir, dir + "-corrupt-" + randomUUID());
      }
      renameSync(tmp, dir);
    } finally {
      if (existsSync(tmp)) rmSync(tmp, { recursive: true });
    }
  }
  private async activate(
    db: LibraryState,
    source: Catalog["sources"][number],
    pkg: Catalog["sources"][number]["packages"][number],
    force = false,
  ) {
    const old = db.releases.find((p) => p.name === pkg.name);
    if (old && old.kind !== pkg.kind) throw new Error("能力类型发生变化");
    const next: Release = { ...pkg, sourceId: source.id, deprecated: old?.deprecated, missing: false };
    if (
      force &&
      [...db.history, ...db.releases].some(
        (p) => p.name === pkg.name && p.version === pkg.version && p.digest !== pkg.digest,
      )
    )
      throw new Error("同版本内容发生变化，请提升版本号");
    await this.cache(next, source, db, force);
    db.history = db.history.filter(
      (p) => p.name !== pkg.name || (p.digest !== pkg.digest && (force || p.version !== pkg.version)),
    );
    if (old && old.digest !== pkg.digest && (force || old.version !== pkg.version)) db.history.push(old);
    db.releases = [...db.releases.filter((p) => p.name !== pkg.name), next];
    if (db.removed?.length) {
      db.removed = db.removed.filter((name) => name !== pkg.name);
      if (!db.removed.length) delete db.removed;
    }
  }
  private persist(db: LibraryState) {
    if (this.profile) {
      writeJson(join(this.home, "library.json"), db);
      this.catalog = db;
    } else {
      this.store.update((state) => { state.library = db; });
    }
  }
  private syncing?: Promise<void>;
  async ensureSynced() {
    const pending = () => {
      const removed = new Set(this.db.removed ?? []);
      return this.db.sources
        .filter((source) => authorizedSource(this.refs, source))
        .flatMap((source) =>
          source.packages
            .filter((pkg) => !removed.has(pkg.name) && !this.db.releases.some((r) => r.name === pkg.name))
            .map((pkg) => ({ source, pkg })),
        );
    };
    if (!pending().length) return;
    if (this.syncing) return this.syncing;
    const run = (async () => {
      const items = pending();
      if (!items.length) return;
      const revision = this.db.revision;
      const db = structuredClone(this.db);
      let changed = false;
      for (const { source, pkg } of items) {
        const currentSource = db.sources.find((s) => s.id === source.id);
        if (!currentSource) continue;
        try {
          await this.activate(db, currentSource, pkg, false);
          changed = true;
        } catch {
          /* Skip unreachable legacy sources; explicit sync will report details. */
        }
      }
      if (changed && this.db.revision === revision) {
        db.revision++;
        this.persist(db);
      }
    })();
    this.syncing = run;
    try {
      await run;
    } finally {
      if (this.syncing === run) this.syncing = undefined;
    }
  }

  shared() {
    return {
      roles: this.db.roles.filter((r) => r.shared),
      rosters: this.db.rosters.filter((t) => t.shared),
    };
  }

  private readonly personal = new AsyncLocalStorage<PersonalProfile>();
  private applied?: { remote: number; local: number };
  async withPersonal<T>(profile: PersonalProfile, invoke: () => T) {
    // Each LibraryService is scoped to a single workspace. Do not replay a delayed reply.
    if (this.applied && profile.revision < this.applied.remote) throw Error("账号配置已变更，请刷新");
    if (profile.revision !== this.applied?.remote || this.db.revision !== this.applied.local) {
      try {
        await this.manage({
          revision: this.db.revision,
          change: {
            op: "accountSync",
            host: profile.host,
            name: profile.name,
            config: profile.config,
            mirror: true,
          },
        });
        this.applied = { remote: profile.revision, local: this.db.revision };
      } catch (error) {
        if (!(error instanceof PersonalConflict)) throw error;
        // Keep the local library readable so the user can resolve legacy edits.
        profile.conflict = error.message;
      }
    }
    return this.personal.run(profile, invoke);
  }

  async manage({
    revision,
    change: c,
  }:
    | Params<"team.manage">
    | {
        revision: number;
        change: {
          op: "accountSync";
          mirror?: boolean;
          host: string;
          name: string;
          config: import("@agentboard2/protocol").SharedCatalog;
        };
      }) {
    const check = () => {
      if (this.db.revision !== revision) throw new Error("能力库已更新，请刷新后重试");
    };
    check();
    const db = structuredClone(this.db);
    if (c.op === "previewSkills" || c.op === "localDirectory" || c.op === "importSkills" || c.op === "refreshLocal")
      return this.localWrite(() => this.updateLocal(db, c));
    if (
      db.localLibrary?.sourceId &&
      ((c.op === "forget" && c.id === db.localLibrary.sourceId) ||
        (c.op === "sync" && c.source.id === db.localLibrary.sourceId))
    )
      throw Error("请通过本地能力库管理此目录");
    const personal = this.personal.getStore();
    let edited: string | undefined;
    let scannedSource: Catalog["sources"][number] | undefined;
    const saveRole = (input: RoleConfig) => {
      const role = { ...input, id: input.id ?? randomUUID() };
      const old = db.roles.find((r) => r.id === role.id);
      if (db.roles.some((r) => r.id !== role.id && r.name === role.name)) throw new Error("角色名已存在");
      for (const ref of [...role.skills, ...role.servers]) {
        if (
          db.releases.find((p) => p.name === ref.name)?.deprecated &&
          ![...(old?.skills ?? []), ...(old?.servers ?? [])].some((r) => r.name === ref.name)
        )
          throw new Error("已弃用 " + ref.name);
      }
      if (role.skills.some((s) => s.range !== "latest" && !semver.validRange(s.range)))
        throw new Error("请输入有效语义版本范围");
      if (new Set(role.servers.map((s) => s.alias)).size !== role.servers.length) throw new Error("MCP 别名冲突");
      db.roles = [...db.roles.filter((r) => r.id !== role.id), role];
      if (!role.shared && db.rosters.some((t) => t.shared && t.members.some((m) => m.roleId === role.id)))
        throw new Error("请先取消相关团队的共享");
      return role.id;
    };
    const saveRoster = (input: Omit<Catalog["rosters"][number], "id"> & { id?: string }) => {
      const roster = { ...input, id: input.id ?? randomUUID() };
      splitTeamPlan(roster.mode,roster.members);
      if(roster.canvas){
        if(roster.workflow || roster.mode!=="fixed") throw Error("画布团队不能混用旧版流程");
        validateCanvas(roster.canvas,roster.members);
      }
      if (db.rosters.some((r) => r.id !== roster.id && r.name === roster.name)) throw new Error("团队名称已存在");
      if (
        roster.members.some(
          (m, i) =>
            m.needs.some((n) => n >= i) ||
            (m.roleId &&
              !db.roles.some((r) => r.id === m.roleId) &&
              !this.refs?.roles.some((r) => r.id === m.roleId) &&
              !(c.op === "accountSync" && m.roleId.startsWith("org:"))),
        )
      )
        throw new Error("请检查团队角色和前置任务");
      db.rosters = [...db.rosters.filter((r) => r.id !== roster.id), roster];
      if (roster.shared && roster.members.some((m) => m.roleId && !db.roles.some((r) => r.id === m.roleId && r.shared)))
        throw new Error("请先共享团队引用的所有角色");
      return roster.id;
    };
    if ((c.op === "deleteRole" || c.op === "deleteRoster") && c.id.startsWith("org:")) throw Error("组织配置只读");
    if (c.op === "accountSync") {
      const { roles, rosters } = c.config;
      const ids = new Set(roles.map((r) => r.id));
      if (
        new Set([...roles, ...rosters].map((r) => r.id)).size !== roles.length + rosters.length ||
        rosters.some((t) => t.members.some((m) => m.roleId && !ids.has(m.roleId) && !m.roleId.startsWith("org:")))
      )
        throw Error("账号配置依赖不完整");
      db.origins ??= {};
      let changed = false;
      if (c.mirror) {
        // Only prune records we received from this account. Preserve unrelated local edits.
        const live = new Set([...roles, ...rosters].map((item) => item.id));
        const removed = (id: string) => db.origins?.[id]?.host === c.host && !live.has(id);
        db.rosters = db.rosters.filter((t) => !removed(t.id));
        db.roles = db.roles.filter(
          (r) => !removed(r.id) || db.rosters.some((t) => !live.has(t.id) && t.members.some((m) => m.roleId === r.id)),
        );
        for (const id of Object.keys(db.origins))
          if (removed(id)) {
            delete db.origins[id];
            changed = true;
          }
      }
      for (const item of [...roles, ...rosters]) {
        const old = [...db.roles, ...db.rosters].find((v) => v.id === item.id);
        const incoming = { ...item, shared: old?.shared ?? false };
        if (
          old &&
          isDeepStrictEqual(
            JSON.parse(JSON.stringify({ ...old, shared: old.shared ?? false })),
            JSON.parse(JSON.stringify(incoming)),
          )
        ) {
          if (c.mirror && !db.origins[item.id]) {
            db.origins[item.id] = { host: c.host, name: c.name };
            changed = true;
          }
          continue;
        }
        if (old && db.origins[item.id]?.host !== c.host)
          throw new PersonalConflict("本机已编辑，未覆盖 " + item.name + "。请在个人配置中预览并确认合并。");
        const peers = "members" in incoming ? db.rosters : db.roles;
        if (peers.some((p) => p.id !== item.id && p.name === item.name))
          throw new PersonalConflict("本机已有同名配置，请改名后同步：" + item.name);
        if ("members" in incoming) saveRoster(incoming);
        else saveRole(incoming);
        db.origins[item.id] = { host: c.host, name: c.name };
        changed = true;
      }
      if (!changed) return this.list();
    } else if (c.op === "importShared") {
      if (c.host.startsWith("org:")) throw Error("请直接引用组织配置");
      const { roles, roster } = c.config;
      const ids = new Set(roles.map((r) => r.id));
      const required = new Set(roster?.members.flatMap((m) => (m.roleId ? [m.roleId] : [])));
      if (
        ids.size !== roles.length ||
        (roster
          ? !roster.shared ||
            ids.has(roster.id) ||
            ids.size !== required.size ||
            [...required].some((id) => !ids.has(id))
          : roles.length !== 1)
      )
        throw new Error("共享配置不完整");
      db.origins ??= {};
      for (const item of [...roles, ...(roster ? [roster] : [])]) {
        if (!item.shared) throw new Error("未共享的配置");
        if ([...db.roles, ...db.rosters].some((r) => r.id === item.id) && db.origins[item.id]?.host !== c.host)
          throw new Error("与本机配置冲突，未覆盖 " + item.name);
        db.origins[item.id] = { host: c.host, name: c.name };
      }
      for (const role of roles) saveRole({ ...role, shared: false });
      if (roster) saveRoster({ ...roster, shared: false });
    } else if (c.op === "sync") {
      const existing = db.sources.find((s) => s.id === c.source.id);
      if (!existing && c.source.kind === "local" && samePath(c.source.location, this.localInfo().location))
        throw Error("此目录是本地能力库，请直接重新扫描");
      if (!existing && c.source.kind !== "local" && c.source.kind !== "git")
        throw new Error("新增能力源仅支持本地目录和 Git 仓库");
      const declared = c.source.organizationId
        ? this.refs?.sources.find(
            (s) =>
              s.organization.id === c.source.organizationId &&
              s.location === c.source.location &&
              s.ref === c.source.ref,
          )?.scope
        : c.source.scope;
      const input = { ...c.source, scope: declared ?? existing?.scope ?? "" };
      if (!authorizedSource(this.refs, input)) throw Error("组织来源已失效，请刷新");
      if (c.source.id && !existing) throw new Error("来源不存在");
      if (
        existing &&
        (existing.scope !== input.scope ||
          existing.organizationId !== c.source.organizationId ||
          existing.kind !== c.source.kind ||
          existing.location !== c.source.location ||
          existing.projectId !== c.source.projectId)
      )
        throw new Error("不能替换已有来源的身份");
      // Preserve the source UUID used by references in synced personal teams.
      const subscribed = input.organizationId
        ? undefined
        : personal?.config.gitSources?.find((repo) => matchesGitSource(repo, input));
      const cacheId = input.kind === "git" && !existing ? (subscribed?.id ?? randomUUID()) : undefined;
      if (cacheId && db.sources.some((s) => s.id === cacheId)) throw Error("本机已有相同标识的来源，请先检查 Git 订阅");
      const fresh = cacheId && !existsSync(join(this.home, "repositories", cacheId));
      const source = await (async () => {
        try {
          const scanned = await this.adapter(cacheId ? { ...input, id: cacheId } : input).scan();
          check();
          if (db.sources.some((s) => s.scope === scanned.scope && s.id !== scanned.id))
            throw new Error("命名空间 @" + scanned.scope + " 已被其他来源使用，请检查原订阅");
          if (
            (existing?.scopeOrigin === "manifest" || existing?.scopeOrigin === "package") &&
            scanned.scopeOrigin !== "manifest" &&
            scanned.scopeOrigin !== "package"
          )
            throw new Error("能力源已移除命名空间声明，请恢复 @" + existing.scope + " 后再同步");
          return scanned;
        } catch (error) {
          if (cacheId && fresh) rmSync(join(this.home, "repositories", cacheId), { recursive: true, force: true });
          throw error;
        }
      })();
      scannedSource = source;
      db.sources = [...db.sources.filter((s) => s.id !== source.id), source];
      if (!existing && db.removed?.length) {
        const names = new Set(source.packages.map((p) => p.name));
        db.removed = db.removed.filter((name) => !names.has(name));
        if (!db.removed.length) delete db.removed;
      }
      const removed = new Set(db.removed ?? []);
      for (const pkg of source.packages) {
        if (removed.has(pkg.name)) continue;
        await this.activate(db, source, pkg, false);
      }
      for (const pkg of db.releases.filter((p) => p.sourceId === source.id))
        pkg.missing = !source.packages.some((p) => p.name === pkg.name && p.kind === pkg.kind);
    } else if (c.op === "forget") {
      const owned = db.releases.filter((p) => p.sourceId === c.id);
      const blocked = owned.filter(
        (pkg) =>
          db.roles.some((r) => [...r.skills, ...r.servers].some((s) => s.name === pkg.name)) ||
          db.bindings.some((b) => b.name === pkg.name) ||
          db.releases.some((r) => r.sourceId !== c.id && Object.hasOwn(r.dependencies, pkg.name)),
      );
      if (blocked.length)
        throw new Error("请先处理此来源中仍被引用的包：" + blocked.map((p) => p.name).join("、"));
      const removedNames = new Set(
        db.sources.find((s) => s.id === c.id)?.packages.map((p) => p.name) ?? owned.map((p) => p.name),
      );
      db.sources = db.sources.filter((s) => s.id !== c.id);
      db.releases = db.releases.filter((p) => p.sourceId !== c.id);
      db.history = db.history.filter((p) => p.sourceId !== c.id);
      if (db.removed?.length) {
        db.removed = db.removed.filter((name) => !removedNames.has(name));
        if (!db.removed.length) delete db.removed;
      }
    } else if (c.op === "select") {
      const source = db.sources.find((s) => s.id === c.sourceId);
      const pkg = [...(source?.packages ?? []), ...db.history.filter((p) => p.sourceId === c.sourceId)].find(
        (p) => p.digest === c.digest && p.name === c.name,
      );
      if (!pkg || !source) throw new Error("版本已变更，请刷新");
      if (!authorizedSource(this.refs, source)) throw Error("组织来源已失效，请刷新");
      const fromHistory = db.history.some((p) => p.sourceId === c.sourceId && p.digest === c.digest && p.name === c.name);
      await this.activate(db, source, pkg, !fromHistory);
    } else if (c.op === "deprecate") {
      const pkg = db.releases.find((p) => p.name === c.name);
      if (pkg) pkg.deprecated = c.value;
    } else if (c.op === "remove") {
      const users = db.roles.filter((r) => [...r.skills, ...r.servers].some((s) => s.name === c.name));
      const bindings = db.bindings.filter((b) => b.name === c.name);
      const deps = db.releases.filter((p) => Object.hasOwn(p.dependencies, c.name));
      if (deps.length) throw new Error("请先处理依赖此包的技能：" + deps.map((p) => p.name).join("、"));
      if ((users.length || bindings.length) && !c.force && !c.replacement)
        throw new Error("仍有角色或项目引用：" + users.map((r) => r.name).join("、"));
      if (c.replacement) {
        const pkg = db.releases.find((p) => p.name === c.replacement);
        if (
          !pkg ||
          pkg.deprecated ||
          pkg.name === c.name ||
          pkg.kind !== db.releases.find((p) => p.name === c.name)?.kind
        )
          throw new Error("请选择同类型的有效替代包");
        for (const r of users) {
          if (db.origins) delete db.origins[r.id];
          for (const ref of [...r.skills, ...r.servers])
            if (ref.name === c.name) {
              ref.name = pkg.name;
              ref.organizationId = db.sources.find((s) => s.id === pkg.sourceId)?.organizationId;
            }
        }
        for (const b of bindings) b.name = pkg.name;
      }
      // Preserve dangling requirements so a missing required skill cannot silently become optional.
      db.releases = db.releases.filter((p) => p.name !== c.name);
      db.history = db.history.filter((p) => p.name !== c.name);
      if (db.sources.some((s) => s.packages.some((p) => p.name === c.name))) {
        db.removed = [...new Set([...(db.removed ?? []), c.name])];
      }
    } else if (c.op === "role") {
      const id = saveRole(c.role);
      edited = id;
      if (db.origins) delete db.origins[id];
    } else if (c.op === "deleteRole") {
      if (db.rosters.some((t) => t.members.some((m) => m.roleId === c.id)))
        throw new Error("请先在常驻团队中替换此角色");
      db.roles = db.roles.filter((r) => r.id !== c.id);
    } else if (c.op === "roster") {
      const id = saveRoster(c.roster);
      edited = id;
      if (db.origins) delete db.origins[id];
    } else if (c.op === "deleteRoster") {
      db.rosters = db.rosters.filter((r) => r.id !== c.id);
    } else if (c.op === "bind") {
      db.bindings = db.bindings.filter((b) => b.projectId !== c.projectId || b.alias !== c.alias);
      if (c.name) {
        const pkg = db.releases.find((p) => p.kind === "mcp" && p.name === c.name && !p.deprecated);
        if (!pkg) throw new Error("请选择有效 MCP");
        db.bindings.push({ projectId: c.projectId, alias: c.alias, name: pkg.name });
      }
    } else if (c.op === "dropVersion") {
      const pkg = db.history.find((p) => p.name === c.name && p.digest === c.digest);
      if (!pkg) throw new Error("版本不存在");
      const pinned = (range?: string) => !!range && range !== "latest" && semver.satisfies(pkg.version, range);
      if (
        db.roles.some((r) => r.skills.some((s) => s.name === c.name && pinned(s.range))) ||
        db.releases.some((r) => pinned(r.dependencies[c.name]) || pinned(r.optionalDependencies[c.name]))
      )
        throw new Error("此版本仍匹配角色或技能的版本约束，请调整依赖后再清理");
      db.history = db.history.filter((p) => p !== pkg);
    } else if (c.op === "clean") this.storage(true);
    check();
    if (db.origins && (c.op === "deleteRole" || c.op === "deleteRoster")) delete db.origins[c.id];
    if (personal?.supportsPersonalGit && (c.op === "sync" || c.op === "forget")) {
      const id = c.op === "sync" ? c.source.id : c.id;
      const previous = this.db.sources.find((s) => s.id === id);
      const old = previous && portableGitSource(previous);
      const next = scannedSource && portableGitSource(scannedSource);
      const repos = personal.config.gitSources ?? [];
      // A regular refresh must not re-publish an address removed on another device.
      const changed = !(old && next && matchesGitSource(old, next));
      const retained = repos.filter((repo) => !old || !matchesGitSource(repo, old));
      if (changed && (retained.length !== repos.length || (next && !repos.some((s) => matchesGitSource(s, next))))) {
        if (next && !retained.some((s) => matchesGitSource(s, next))) retained.push(next);
        await personal.publish({ ...personal.config, gitSources: retained });
        check();
        if (!personal.conflict) this.applied = { remote: personal.revision + 1, local: revision + 1 };
      }
    }
    if (personal && (edited || c.op === "deleteRole" || c.op === "deleteRoster")) {
      const id = c.op === "deleteRole" || c.op === "deleteRoster" ? c.id : edited!;
      const config = structuredClone(personal.config);
      if (personal.conflict && [...config.roles, ...config.rosters].some((v) => v.id === id))
        throw Error(personal.conflict);
      const role = db.roles.find((r) => r.id === id);
      const team = db.rosters.find((t) => t.id === id);
      const known = [...config.roles, ...config.rosters].some((item) => item.id === id);
      config.roles = config.roles.filter((r) => r.id !== id);
      config.rosters = config.rosters.filter((t) => t.id !== id);
      if (role) config.roles.push({ ...role, shared: false });
      if (team) {
        if (
          team.members.some(
            (m) => m.roleId && !m.roleId.startsWith("org:") && !config.roles.some((r) => r.id === m.roleId),
          )
        )
          throw Error("团队引用了尚未同步的本机角色，请先在个人配置中确认上传");
        config.rosters.push({ ...team, shared: false });
      }
      if (edited || known) {
        await personal.publish(config);
        check();
        this.applied = { remote: personal.revision + 1, local: revision + 1 };
        if (edited) (db.origins ??= {})[id] = { host: personal.host, name: personal.name };
      }
    }
    db.revision++;
    this.persist(db);
    if(this.refs && (c.op==="sync" || c.op==="forget")) return this.withReferences(this.refs.input,()=>this.list(),"cached");
    return this.list();
  }

  lock(id: string, projectId: string) {
    const role = this.db.roles.find((r) => r.id === id) ?? this.refs?.roles.find((r) => r.id === id);
    if (!role) throw new Error("角色已移除，请重新选择");
    return this.preview({ role, projectId, reference: id });
  }
  preview({ role: config, projectId, reference }: Params<"team.previewRole">): RoleLock {
    const db = this.db;
    if (
      (config.providerId !== "codex" || config.skillDelivery === "prompt") &&
      config.skills.some((r) => r.invocation && r.invocation !== "auto")
    )
      throw Error("默认调用和强制验收需要 Codex 原生技能模式");
    const organization = reference ? this.refs?.references[reference] : undefined;
    if (reference?.startsWith("org:") && !organization) throw Error("组织角色已失效");
    const lock: RoleLock = {
      ...(this.profile && { profile: this.profile }),
      organization,
      role: { ...config, id: reference ?? config.id ?? "" },
      warnings: [],
      packages: [],
      servers: [],
    };
    const active = new Set<string>();
    const resolve = (name: string, range: string, optional: boolean, kind: Release["kind"]) => {
      const start = lock.packages.length;
      try {
        if (active.has(name)) throw new Error("循环依赖 " + name);
        const current = db.releases.find((p) => p.name === name && p.kind === kind);
        if (!current) throw new Error("缺少能力 " + name + "（请先同步对应能力源）");
        const pkg =
          range === "latest"
            ? current
            : [current, ...db.history.filter((p) => p.name === name)].find(
                (p) => semver.satisfies(p.version, range) && (!range.includes("+") || p.version === range),
              );
        if (!pkg) throw new Error("没有可用版本 " + name + " " + range);
        const owner = db.sources.find((s) => s.id === pkg.sourceId);
        if (owner && !authorizedSource(this.refs, owner)) throw Error("组织能力来源已失效 " + name);
        const from =
          organization?.id ?? [...config.skills, ...config.servers].find((r) => r.name === name)?.organizationId;
        if (
          from &&
          !(
            owner?.kind === "git" &&
            (owner.id === from || this.refs?.sources.some(
              (v) =>
                v.organization.id === from &&
                (!v.scope || v.scope === owner.scope) &&
                v.location === owner.location &&
                v.ref === owner.ref,
            ))
          ) &&
          !config.servers.some(
            (s) =>
              s.name === "$project" &&
              db.bindings.some((b) => b.projectId === projectId && b.alias === s.alias && b.name === name),
          )
        )
          throw Error("请先同步对应组织来源的 " + name);
        if (owner?.kind === "project" && owner.projectId !== projectId) throw new Error("仅限所属项目 " + name);
        const prev = lock.packages.find((p) => p.name === name);
        if (prev && prev.digest !== pkg.digest) throw new Error("版本冲突 " + name);
        if (!prev) {
          if (current.missing || current.deprecated) lock.warnings.push(name + " 已下架或弃用，使用当前缓存版本");
          if (kind === "skill" && !existsSync(folder(this.home, pkg.digest))) throw new Error("缺少本机快照 " + name);
          const { version, digest, commit } = pkg;
          const nativeName =
            kind === "skill" && nativeDelivery(lock) ? skillName(folder(this.home, digest), name) : undefined;
          if (nativeName && lock.packages.some((p) => p.nativeName === nativeName && p.digest !== digest))
            throw Error("角色内技能同名且内容不同，请保留一个版本：" + nativeName);
          lock.packages.push({ name, kind, version, digest, commit, nativeName });
          active.add(name);
          try {
            for (const [dep, v] of Object.entries(pkg.dependencies)) resolve(dep, v, false, "skill");
            for (const [dep, v] of Object.entries(pkg.optionalDependencies)) resolve(dep, v, true, "skill");
          } finally {
            active.delete(name);
          }
        }
        return pkg;
      } catch (e) {
        lock.packages.splice(start);
        if (!optional) throw e;
        lock.warnings.push("跳过可选技能：" + (e as Error).message);
      }
    };
    for (const ref of [...config.skills].sort((a, b) => Number(a.optional) - Number(b.optional)))
      resolve(ref.name, ref.range, ref.optional, "skill");
    if (config.mode !== "inherit") {
      if (config.providerId !== "codex") throw new Error("该执行器尚不支持独立 MCP 配置");
      for (const ref of config.servers) {
        const name =
          ref.name === "$project"
            ? db.bindings.find((b) => b.projectId === projectId && b.alias === ref.alias)?.name
            : ref.name;
        if (!name) throw new Error("项目未绑定 MCP " + ref.alias);
        const pkg = resolve(name, "latest", false, "mcp")!;
        if (pkg.native && pkg.native !== ref.alias) throw new Error("原生连接需保留原名 " + pkg.native);
        if (pkg.mcp?.enabled_tools && ref.tools.some((t) => !pkg.mcp!.enabled_tools!.includes(t)))
          throw new Error("超出服务工具白名单");
        lock.servers.push({
          alias: ref.alias,
          tools: ref.tools,
          native: pkg.native,
          config: pkg.mcp,
          digest: pkg.digest,
        });
      }
    }
    if (lock.packages.some((p) => p.kind === "skill") && !nativeDelivery(lock))
      lock.warnings.push("提示词模式仅提供技能文件路径，不保证加载");
    return lock;
  }
  plan(members: TeamMember[], projectId: string) {
    const ids = new Set(members.flatMap((m) => (m.roleId ? [m.roleId] : [])));
    return [...ids].map((id) => this.lock(id, projectId));
  }
}
