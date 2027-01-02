import { existsSync } from "node:fs";
import { access, constants, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createLocalSkill, type Artifact, type LocalCandidate, type Source } from "@agentboard2/protocol";
import { clean, DirectoryRegistry } from "./registry.js";

export type Candidate = LocalCandidate & { pkg?: Artifact };
export function overlaps(parent: string, child: string) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

// Validate the physical destination even when the last directories don't exist yet.
export async function directory(location: string, create = false, writable = false) {
  if (!isAbsolute(location)) throw Error("请输入文件夹的绝对路径");
  const root = resolve(location);
  let parent = root;
  while (!existsSync(parent) && parent !== dirname(parent)) parent = dirname(parent);
  if (!(await lstat(parent)).isDirectory()) throw Error("请选择普通目录，不能使用符号链接");
  if (writable) await access(parent, constants.W_OK);
  const target = join(await realpath(parent), relative(parent, root));
  if (create) await mkdir(target, { recursive: true, mode: 0o700 });
  return target;
}

export async function scanSkills(location: string, source: Source, single = true): Promise<Candidate[]> {
  const root = await directory(location);
  const entries = await readdir(root, { withFileTypes: true });
  const paths =
    single && entries.some((e) => e.isFile() && e.name === "SKILL.md")
      ? [""]
      : entries
          .filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules")
          .map((e) => e.name);
  if (paths.length > 500) throw Error("一次最多扫描 500 个目录，请缩小扫描范围");
  const result: Candidate[] = [];
  const names = new Set<string>();
  for (const path of paths) {
    const folder = join(root, path);
    try {
      if (!existsSync(join(folder, "SKILL.md"))) {
        if (single) result.push({ path, name: path || basename(folder), error: "找不到 SKILL.md" });
        continue;
      }
      const [pkg] = (await new DirectoryRegistry(source, folder).scan(true)).packages;
      if (!pkg || !pkg.sizes?.["SKILL.md"]) throw Error("缺少有效的 SKILL.md");
      clean(pkg.name.split("/")[1]);
      if (names.has(pkg.name)) throw Error("扫描结果中包名重复");
      names.add(pkg.name);
      pkg.path = path;
      result.push({ path, name: pkg.name, description: pkg.description, digest: pkg.digest, pkg });
    } catch (error) {
      result.push({ path, name: path || basename(root), error: (error as Error).message });
    }
  }
  return result;
}

export async function existingSkills(source: Source) {
  const rows = await scanSkills(source.location, source, false);
  return rows.map(({ pkg, path, error }) => {
    if (!pkg) throw Error(path + "：" + error);
    pkg.localOrigin = source.packages.find((p) => p.name === pkg.name)?.localOrigin ?? "directory";
    return pkg;
  });
}

export async function agentFiles(root: string, args: unknown) {
  const { name, description, instructions, files } = createLocalSkill.parse(args);
  clean(name);
  if (name === "node_modules") throw Error("不能使用保留目录名");
  const dest = join(root, name);
  await mkdir(dest);
  const body = [
    "---",
    "name: " + JSON.stringify(name),
    "description: " + JSON.stringify(description),
    "version: 1.0.0",
    "---",
    "",
    instructions,
    "",
  ].join("\n");
  await writeFile(join(dest, "SKILL.md"), body, { flag: "wx" });
  for (const file of files ?? []) {
    const path = clean(file.path);
    if (/(^|\/)\.|(^|\/)(skill\.json|skill\.md|agentboard\.yaml|mcp\.(yaml|json)|id_rsa)$|\.pem$/i.test(path))
      throw Error("不允许的附带文件 " + path);
    await mkdir(dirname(join(dest, path)), { recursive: true });
    await writeFile(join(dest, path), file.content, { flag: "wx" });
  }
  return { dest, count: 1 + (files?.length ?? 0) };
}

// Stage on the destination volume. Only publish checked directories and never replace a user's files.
export class LocalCopies {
  private staged: { temp: string; dest: string }[] = [];
  private published: string[] = [];
  constructor(private source: Source) {}
  async copy(root: string, pkg: Artifact, origin: Artifact["localOrigin"]) {
    const path = clean(pkg.name.split("/")[1]);
    if (path === "node_modules") throw Error("不能使用保留目录名");
    const dest = join(this.source.location, path);
    if (existsSync(dest) || this.staged.some((item) => item.dest === dest)) throw Error("目标目录已存在：" + path);
    const temp = await mkdtemp(join(this.source.location, ".ab2-"));
    this.staged.push({ temp, dest });
    const result = await new DirectoryRegistry(this.source, root).fetch(pkg, { root: temp });
    if (result.digest !== pkg.digest) throw Error("复制期间内容发生变化：" + pkg.name);
    return { ...pkg, path, localOrigin: origin };
  }
  async publish() {
    for (const { temp, dest } of this.staged) {
      if (existsSync(dest)) throw Error("目标目录已存在：" + dest);
      await rename(temp, dest);
      this.published.push(dest);
    }
  }
  async cleanup(committed: boolean) {
    const paths = committed ? [] : [...this.published, ...this.staged.map((s) => s.temp)];
    for (const path of paths) await rm(path, { recursive: true, force: true }).catch(() => {});
  }
}
