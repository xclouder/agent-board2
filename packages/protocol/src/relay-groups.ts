import { Buffer } from "buffer";
import { z } from "zod";
import { relayEndpointSchema } from "./index.js";

const groupId = z.string().min(1).max(128);
const opaque = z.string().min(1).max(2048);
const name = z.string().min(1).max(120);
const inviteRole = z.enum(["host", "viewer"]);
const memberRole = z.enum(["owner", "host", "viewer"]);
const credentials = z.object({ groupId, token: opaque, memberId: groupId, name, role: memberRole });
export const relayGroupSessionSchema = credentials.extend({ endpoint: z.string().max(512) });
export type RelayGroupSession = z.infer<typeof relayGroupSessionSchema>;
export type RelayGroupRole = z.infer<typeof inviteRole>;

const inviteSchema = z.object({
  endpoint: z.string().max(512), groupId, invite: opaque, role: inviteRole,
});
export type RelayGroupInvite = z.infer<typeof inviteSchema>;
export const relayGroupLinkPrefix = "agentboard2://group#invite=";

export function createRelayGroupLink(invite: RelayGroupInvite): string {
  const encoded = Buffer.from(JSON.stringify(invite), "utf8").toString("base64");
  return relayGroupLinkPrefix + encoded.replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

export function parseRelayGroupLink(input: string): RelayGroupInvite {
  const value = input.trim();
  try {
    if (value.length > 16_384 || !value.startsWith(relayGroupLinkPrefix)) throw new Error();
    const encoded = value.slice(relayGroupLinkPrefix.length);
    if (!/^[\w-]+$/u.test(encoded)) throw new Error();
    const invite = inviteSchema.parse(JSON.parse(Buffer.from(encoded, "base64").toString("utf8")));
    return { ...invite, endpoint: relayEndpointSchema.parse(invite.endpoint) };
  } catch {
    throw new Error("设备组邀请链接无效");
  }
}

const inviteMetadata = z.object({ inviteId: groupId, role: inviteRole, expiresAt: z.iso.datetime() });
const memberSchema = z.object({
  memberId: groupId, name, role: memberRole,
  host: z.object({ serverId: groupId, publicKey: opaque, online: z.boolean() }).optional(),
});
const relayGroupDirectory = z.object({
  name, members: z.array(memberSchema), invites: z.array(inviteMetadata),
});
export type RelayGroupDirectory = z.infer<typeof relayGroupDirectory>;

type Auth = { groupId: string; token: string };
type Target = Auth & { serverId: string };
type Operations = {
  create: { name: string; memberName: string; creatorId?: string; creationKey?: string; creatorToken?: string };
  join: { groupId: string; invite: string; memberName: string; expectedRole: RelayGroupRole };
  list: Auth;
  invite: Auth & { role: RelayGroupRole; ttlSeconds: number };
  revokeInvite: Auth & { inviteId: string };
  removeMember: Auth & { memberId: string };
  leave: Auth;
  delete: Auth;
  register: Target & { publicKey: string; online: boolean };
  ticket: Target;
  authorize: Target & { ticket: string };
  session: Target & { memberId: string };
};
const empty = z.object({});
const responses = {
  create: credentials.extend({ creatorToken: opaque.optional() }), join: credentials, list: relayGroupDirectory,
  invite: inviteMetadata.extend({ invite: opaque }),
  revokeInvite: empty, removeMember: empty, leave: empty, delete: empty, register: empty,
  ticket: z.object({ ticket: opaque }), authorize: z.object({ memberId: groupId }), session: empty,
} as const;

export class RelayGroupError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

export async function requestRelayGroup<K extends keyof Operations>(
  endpoint: string, op: K, input: Operations[K], signal?: AbortSignal,
): Promise<z.infer<(typeof responses)[K]>> {
  const url = relayEndpointSchema.parse(endpoint).replace(/^ws/u, "http") + "/groups/v1";
  // Use a timer for runtimes without AbortSignal.timeout (including Android).
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 5000);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...input, op }),
      credentials: "omit", redirect: "error", signal: controller.signal,
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => undefined);
      const message = typeof failure?.error === "string" ? failure.error : "设备组服务不可用";
      const code = typeof failure?.code === "string" ? failure.code : undefined;
      throw new RelayGroupError(response.status, message, code);
    }
    return responses[op].parse(await response.json()) as z.infer<(typeof responses)[K]>;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}
