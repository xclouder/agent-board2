import type { BoardClient } from "@agentboard2/client";
import type { Catalog } from "@agentboard2/protocol";

type Client = Pick<BoardClient, "call">;
type Entry = { catalog?: Catalog; pending?: Promise<Catalog> };
const libraries = new WeakMap<Client, Entry>();

export function cachedLibrary(client?: Client) {
  return client && libraries.get(client)?.catalog;
}

export function rememberLibrary(client: Client, catalog: Catalog) {
  libraries.set(client, { catalog });
}

export function loadLibrary(client: Client, refresh = false): Promise<Catalog> {
  const entry = libraries.get(client) ?? {};
  if (entry.pending) return entry.pending;
  if (!refresh && entry.catalog) return Promise.resolve(entry.catalog);

  libraries.set(client, entry);
  entry.pending = client.call("team.library", {}).then(catalog => {
    // A save may have replaced the entry while this read was in flight.
    if (libraries.get(client) !== entry) return cachedLibrary(client) ?? catalog;
    entry.catalog = catalog;
    return catalog;
  }).finally(() => {
    entry.pending = undefined;
  });
  return entry.pending;
}
