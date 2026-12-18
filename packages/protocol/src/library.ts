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
export interface Artifact {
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
}
export type Source = SourceConfig & { id: string; packages: Artifact[]; updatedAt: string; commit?: string };
export interface Release extends Artifact {
  sourceId: string;
  deprecated?: boolean;
  missing?: boolean;
}
const requirement = z.object({ organizationId:z.string().uuid().optional(), name: key, range: key, optional: z.boolean() });
export const roleConfig = z.object({
  shared: z.boolean().optional(),
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(80),
  providerId: key,
  model: key.optional(),
  effort: key.optional(),
  persona: z.string().trim().max(2000),
  manual: z.boolean(),
  skills: z.array(requirement).max(64),
  mode: z.enum(["inherit", "only", "extend"]),
  servers: z.array(z.object({ organizationId:z.string().uuid().optional(), name: key, tools: z.array(key).max(128), alias: slot })).max(32),
});
export type RoleConfig = z.infer<typeof roleConfig>;
export type Role = RoleConfig & { id: string };
export interface Library {
  revision: number;
  sources: Source[];
  releases: Release[];
  roles: Role[];
  bindings: { projectId: string; alias: string; name: string }[];
}
export const libraryChange = z.discriminatedUnion("op", [
  z.object({ op: z.literal("sync"), source: sourceConfig }),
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
  organization?:{id:string;name:string;revision:number};
  role: Role;
  warnings: string[];
  packages: Pick<Release, "name" | "version" | "digest" | "commit" | "kind">[];
  servers: { alias: string; native?: string; config?: McpDefinition; tools: string[]; digest: string }[];
}
