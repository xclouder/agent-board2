import { z } from "zod";
import {
  type Source,
  orgRef,
  orgSource,
  type Catalog,
  type OrgReference,
  type SourceConfig,
} from "@agentboard2/protocol";

import { createHash } from "node:crypto";
import { registry, GitRegistry, type GitDefinitions } from "./registry.js";

const schema = z.array(
  z.object({
    id: z.string().uuid(),
    name: z.string().min(1).max(80),
    revision: z.number().int().nonnegative(),
    sources: z.array(orgSource),
  }),
);

export type DefinitionCache = Map<string, { scanned?: string; tree: GitDefinitions }>;
export type Lookup = "cached" | "refresh" | Set<string>;
// A request sees only confirmed repositories and a single immutable tree per source.
export async function organizationReferences(
  input: unknown,
  home: string,
  subscribed: Source[],
  cache: DefinitionCache,
  lookup: Lookup,
) {
  const references: Record<string, OrgReference> = {};
  const roles: Catalog["roles"] = [],
    rosters: Catalog["rosters"] = [],
    sources: NonNullable<Catalog["organizationSources"]> = [];
  const issues: Record<string, string> = {};
  const orgs = schema.parse(input);
  for (const { sources: repos, ...organization } of orgs)
    for (const repo of repos) sources.push({ ...repo, organization });
  for (const id of cache.keys()) if (!subscribed.some((s) => s.id === id)) cache.delete(id);
  const available = subscribed.filter((s) => {
    if (s.kind !== "git" || !authorizedSource({ sources }, s)) return false;
    if (!(lookup instanceof Set)) return true;
    return (
      lookup.has(s.id) ||
      sources.some(
        (v) => lookup.has(v.organization.id) && v.scope === s.scope && v.location === s.location && v.ref === s.ref,
      )
    );
  });
  const trees = new Map<string, Awaited<ReturnType<GitRegistry["definitions"]>>>();
  await Promise.all(
    available.map(async (source) => {
      try {
        const git = registry(home, source) as GitRegistry;
        const saved = cache.get(source.id);
        const previous = saved && saved.scanned === source.commit ? saved.tree : undefined;
        const pinned = lookup === "cached" ? (previous?.commit ?? source.commit) : undefined;
        const tree = await git.definitions(pinned, previous);
        cache.set(source.id, { tree, scanned: source.commit });
        trees.set(source.id, tree);
      } catch (e) {
        issues[source.id] =
          e instanceof Error && !e.message.includes("Command failed")
            ? e.message.slice(0, 240)
            : "无法读取 Git 配置，请检查仓库地址、分支和凭据";
      }
    }),
  );
  for (const source of available.filter((s) => !s.organizationId)) {
    const { scope, location, ref } = source;
    orgs.push({
      id: source.id,
      name: "Git · @" + scope,
      revision: 0,
      sources: [{ kind: "git", scope, location, ref }],
    });
  }
  for (const org of orgs) {
    const repos = org.sources
      .map((repo) =>
        available.find(
          (s) =>
            (!s.organizationId || s.organizationId === org.id) &&
            s.scope === repo.scope &&
            s.location === repo.location &&
            s.ref === repo.ref,
        ),
      )
      .filter((s) => !!s);
    const ids = new Set<string>();
    const duplicate = repos.some((s) => {
      const config = trees.get(s.id)?.catalog;
      return (
        config &&
        [...config.roles, ...config.rosters].some((v) => {
          if (ids.has(v.id)) return true;
          ids.add(v.id);
          return false;
        })
      );
    });
    if (duplicate) {
      for (const s of repos) issues[s.id] = "多个 Git 来源声明了相同的角色或团队 ID";
      continue;
    }
    const revision = parseInt(
      createHash("sha256")
        .update(JSON.stringify([org.revision, org.sources, repos.map((s) => trees.get(s.id)?.commit)]))
        .digest("hex")
        .slice(0, 12),
      16,
    );
    for (const repo of repos) {
      const tree = trees.get(repo.id);
      if (!tree) continue;
      const { catalog, commit } = tree;
      const organization = { id: org.id, name: org.name, revision, commit, scope: repo.scope };
      for (const role of catalog.roles) {
        const id = orgRef(organization.id, role.id);
        references[id] = organization;
        roles.push({ ...role, id, shared: false });
      }
      for (const roster of catalog.rosters) {
        const id = orgRef(organization.id, roster.id);
        references[id] = organization;
        rosters.push({
          ...roster,
          id,
          shared: false,
          members: roster.members.map((m) => {
            const role = catalog.roles.find((r) => r.id === m.roleId);
            return role
              ? {
                  ...m,
                  roleId: orgRef(organization.id, role.id),
                  role: role.name,
                  model: role.model,
                  effort: role.effort,
                }
              : m;
          }),
        });
      }
    }
  }
  return { references, roles, rosters, sources, issues, input };
}

export function authorizedSource(
  refs: { sources: NonNullable<Catalog["organizationSources"]> } | undefined,
  s: SourceConfig,
) {
  return (
    !s.organizationId ||
    refs?.sources.some(
      (v) =>
        v.organization.id === s.organizationId &&
        v.scope === s.scope &&
        v.location === s.location &&
        v.ref === s.ref &&
        s.kind === "git",
    )
  );
}
