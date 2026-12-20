import { expect, test, vi } from "vitest";
import type { BoardClient } from "@agentboard2/client";
import type { Catalog } from "@agentboard2/protocol";
import { cachedLibrary, loadLibrary, rememberLibrary } from "./libraryCache";

const first = { revision: 1 } as Catalog;
const second = { revision: 2 } as Catalog;

test("library reads share one request per connection until a manual refresh", async () => {
  const call = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const client = { call } as unknown as BoardClient;
  const read = loadLibrary(client);
  expect(loadLibrary(client)).toBe(read);
  await read;
  expect(await loadLibrary(client)).toBe(first);
  expect(call).toHaveBeenCalledTimes(1);
  expect(cachedLibrary({ call: client.call })).toBeUndefined();
  const refresh = loadLibrary(client, true);
  expect(cachedLibrary(client)).toBe(first);
  expect(loadLibrary(client, true)).toBe(refresh);
  await refresh;
  expect(await loadLibrary(client)).toBe(second);
  expect(call).toHaveBeenCalledTimes(2);
});

test("failed initial reads can retry and failed refreshes keep the previous library", async () => {
  const call = vi.fn().mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce(first).mockRejectedValueOnce(Error("offline"));
  const client = { call } as unknown as BoardClient;
  await expect(loadLibrary(client)).rejects.toThrow("offline");
  expect(await loadLibrary(client)).toBe(first);
  await expect(loadLibrary(client, true)).rejects.toThrow("offline");
  expect(await loadLibrary(client)).toBe(first);
});

test("a late read cannot overwrite a saved library", async () => {
  const client = { call: vi.fn().mockResolvedValue(first) } as unknown as BoardClient;
  const read = loadLibrary(client);
  rememberLibrary(client, second);
  expect(await read).toBe(second);
  expect(cachedLibrary(client)).toBe(second);
});
