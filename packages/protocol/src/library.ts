import { z } from "zod";

const key = z.string().trim().min(1).max(120);
const slot = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
export const sourceConfig = z.object({
  id: z.string().uuid().optional(),
  organizationId:z.string().uuid().optional(),
  kind: z.enum(["local", "git", "codex", "project"]),
  scope: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  location: z.string().trim().max(2048),
  ref: z.string().trim().max(200).optional(),
  projectId: key.optional(),
});
export type SourceConfig = z.infer<typeof sourceConfig>;
export const mcpDefinition = z
  .object({
    command: key.optional(),
    args: z.array(z.string().max(2048)).max(60).optional(),
    url: z.string().url().optional(),
    env_vars: z.array(slot).optional(),
    bearer_token_env_var: slot.optional(),
    enabled_tools: z.array(key).optional(),
    disabled_tools: z.array(key).optional(),
  })
  .strict();
export type McpDefinition = z.infer<typeof mcpDefinition>;
export const createLocalSkill = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  description: z.string().trim().min(1).max(400),
  instructions: z.string().trim().min(1).max(300000),
  files: z.array(z.object({ path: z.string().min(1).max(320), content: z.string().max(300000) })).max(64).optional(),
}).strict();
export const localSkillTool = {
  name: "create_local_skill",
  description: "When requested, create a reusable Skill in the current host's local library. Supply a lowercase slug, description, Markdown instructions (without front matter) and optional UTF-8 files with relative paths such as scripts/check.py. Never include credentials. Does not overwrite existing skills.",
  input: createLocalSkill,
};
export interface LocalCandidate {
  path: string;
  name: string;
  description?: string;
  digest?: string;
  error?: string;
}
export interface Artifact {
  localOrigin?: "agent" | "import" | "directory";
  name: string;
  kind: "skill" | "mcp";
  version: string;
  digest: string;
  path: string;
  description: string;
  dependencies: Record<string, string>;
  optionalDependencies: Record<string, string>;
  files: string[];
  mcp?: McpDefinition;
  native?: string;
  commit?: string;
  hashes?: Record<string, string>;
  sizes?: Record<string, number>;
  executables?: string[];
  additionalBytes?: number;
}
export type Source = SourceConfig & { scopeOrigin?: "manifest" | "package" | "builtin" | "legacy"; id: string; packages: Artifact[]; updatedAt: string; commit?: string };
export interface Release extends Artifact {
  sourceId: string;
  deprecated?: boolean;
  missing?: boolean;
}
export function skillCommand(value?: string): string[] {
  try {
    const args: unknown = JSON.parse(value ?? "");
    if (Array.isArray(args) && args.length && args.length <= 64 && args.every(x =>
      typeof x === "string" && !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(x)) && args[0].trim()) return args;
  } catch { /* Report one consistent validation message. */ }
  throw new Error('请填写验收命令参数数组，例如 ["node","scripts/check.mjs"]');
}
const requirement = z.object({
  organizationId: z.string().uuid().optional(), name: key, range: key, optional: z.boolean(),
  invocation: z.enum(["auto", "first", "verify"]).optional(),
  check: z.string().max(2048).optional(),
}).superRefine((ref, ctx) => {
  if (ref.invocation !== "verify") return;
  try {
    if (ref.optional) throw new Error("强制验收技能必须设为必需");
    skillCommand(ref.check);
  } catch (error) { ctx.addIssue({code:"custom", message:(error as Error).message}); }
});
export const roleConfig = z.object({
  shared: z.boolean().optional(),
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(80),
  providerId: key,
  model: key.optional(),
  effort: key.optional(),
  persona: z.string().trim().max(2000),
  manual: z.boolean(),
  skillDelivery: z.enum(["native", "prompt"]).optional(),
  skills: z.array(requirement).max(64).refine(items => new Set(items.map(i => i.name)).size === items.length, "角色技能重复"),
  mode: z.enum(["inherit", "only", "extend"]),
  servers: z.array(z.object({ organizationId:z.string().uuid().optional(), name: key, tools: z.array(key).max(128), alias: slot })).max(32),
});
export type RoleConfig = z.infer<typeof roleConfig>;
export type Role = RoleConfig & { id: string };
export interface Library {
  localLibrary?: { location: string; defaultLocation: string; sourceId?: string; scope: string };
  localPreview?: LocalCandidate[];
  revision: number;
  sources: Source[];
  releases: Release[];
  removed?: string[];
  roles: Role[];
  bindings: { projectId: string; alias: string; name: string }[];
}
const directoryPath = z.string().trim().min(1).max(2048);
export const libraryChange = z.discriminatedUnion("op", [
  z.object({ op: z.literal("previewSkills"), location: directoryPath }),
  z.object({ op: z.literal("importSkills"), location: directoryPath,
    items: z.array(z.object({ path: z.string().max(2048), digest: z.string().regex(/^[a-f0-9]{64}$/) })).min(1).max(500) }),
  z.object({ op: z.literal("localDirectory"), location: directoryPath, preview: z.boolean().optional() }),
  z.object({ op: z.literal("refreshLocal") }),
  z.object({ op: z.literal("sync"), source: sourceConfig.partial({ scope: true }) }),
  z.object({ op: z.literal("forget"), id: key }),
  z.object({ op: z.literal("select"), sourceId: key, name: key, digest: key }),
  z.object({ op: z.literal("deprecate"), name: key, value: z.boolean() }),
  z.object({ op: z.literal("remove"), name: key, force: z.boolean().optional(), replacement: key.optional() }),
  z.object({ op: z.literal("role"), role: roleConfig }),
  z.object({ op: z.literal("deleteRole"), id: key }),
  z.object({ op: z.literal("bind"), projectId: key, alias: slot, name: key.optional() }),
  z.object({ op: z.literal("dropVersion"), name: key, digest: key }),
  z.object({ op: z.literal("clean") }),
]);
export type LibraryChange = z.infer<typeof libraryChange>;
export interface RoleLock {
  profile?: string;
  organization?:{id:string;name:string;revision:number;commit?:string;scope?:string};
  role: Role;
  warnings: string[];
  packages: (Pick<Release, "name" | "version" | "digest" | "commit" | "kind"> & { nativeName?: string })[];
  servers: { alias: string; native?: string; config?: McpDefinition; tools: string[]; digest: string }[];
}
