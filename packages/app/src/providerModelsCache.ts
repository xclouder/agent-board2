import type { BoardClient } from "@agentboard2/client";
import type { ProviderInfo, Results } from "@agentboard2/protocol";

type Catalog = Results["provider.models"];
type ModelClient = Pick<BoardClient, "call">;
type CacheEntry = {
  catalog?: Catalog;
  signature?: string;
  pending?: { token: symbol; promise: Promise<Catalog> };
};

const cache = new WeakMap<ModelClient, Map<string, CacheEntry>>();

function entriesFor(client: ModelClient) {
  let entries = cache.get(client);
  if (!entries) {
    entries = new Map();
    cache.set(client, entries);
  }
  return entries;
}

export function providerModelSignature(provider?: ProviderInfo): string | undefined {
  if (!provider) return undefined;
  return JSON.stringify([provider.command, provider.args, provider.detection?.installed ?? null, provider.detection?.chat ?? null]);
}

export function cachedProviderModels(client: ModelClient | undefined, providerId: string, signature?: string): Catalog | undefined {
  if (!client) return undefined;
  const entry = cache.get(client)?.get(providerId);
  if (!entry?.catalog) return undefined;
  if (signature !== undefined && entry.signature !== undefined && entry.signature !== signature) return undefined;
  return entry.catalog;
}

export function loadProviderModels(
  client: ModelClient,
  providerId: string,
  options?: { refresh?: boolean; signature?: string },
): Promise<Catalog> {
  const refresh = Boolean(options?.refresh);
  const signature = options?.signature;
  const entries = entriesFor(client);
  let entry = entries.get(providerId);
  const signatureMismatch = signature !== undefined && entry?.signature !== undefined && entry.signature !== signature;
  if (!refresh && !signatureMismatch) {
    if (entry?.catalog) return Promise.resolve(entry.catalog);
    if (entry?.pending) return entry.pending.promise;
  }
  if (!entry) {
    entry = {};
    entries.set(providerId, entry);
  } else if (signatureMismatch) {
    entry.catalog = undefined;
  }
  const token = Symbol();
  const params = refresh ? { providerId, refresh: true as const } : { providerId };
  const promise = client.call("provider.models", params).then((catalog) => {
    if (entries.get(providerId) === entry && entry.pending?.token === token) {
      entry.catalog = catalog;
      entry.signature = signature ?? entry.signature;
      entry.pending = undefined;
    }
    return catalog;
  }, (error) => {
    if (entries.get(providerId) === entry && entry.pending?.token === token) {
      entry.pending = undefined;
    }
    throw error;
  });
  entry.pending = { token, promise };
  return promise;
}

export function invalidateProviderModels(client: ModelClient | undefined, providerId?: string): void {
  if (!client) return;
  if (providerId) cache.get(client)?.delete(providerId);
  else cache.delete(client);
}
