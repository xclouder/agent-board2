import { z } from "zod";
import {
  accountCatalog,
  orgRef,
  orgSource,
  type Catalog,
  type OrgReference,
  type SourceConfig,
} from "@agentboard2/protocol";

const schema = z.array(
  z.object({
    id: z.string().uuid(),
    name: z.string().min(1).max(80),
    revision: z.number().int().nonnegative(),
    catalog: accountCatalog,
    sources: z.array(orgSource),
  }),
);

// Server-owned definitions only live for the duration of one authenticated request.
export function organizationReferences(input: unknown) {
  const references: Record<string, OrgReference> = {};
  const roles: Catalog["roles"] = [],
    rosters: Catalog["rosters"] = [],
    sources: NonNullable<Catalog["organizationSources"]> = [];
  for (const { catalog, sources: repos, ...organization } of schema.parse(input)) {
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
        members: roster.members.map((m) => (m.roleId ? { ...m, roleId: orgRef(organization.id, m.roleId) } : m)),
      });
    }
    for (const repo of repos) sources.push({ ...repo, organization });
  }
  return { references, roles, rosters, sources };
}

export function authorizedSource(refs: ReturnType<typeof organizationReferences> | undefined, s: SourceConfig) {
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
