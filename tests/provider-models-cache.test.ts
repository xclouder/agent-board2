import { describe, expect, test, vi } from "vitest";
import type { ProviderInfo, Results } from "@agentboard2/protocol";
import {
  cachedProviderModels,
  invalidateProviderModels,
  loadProviderModels,
  providerModelSignature,
} from "../packages/app/src/providerModelsCache.ts";

function fakeClient(impl: (params: { providerId: string; refresh?: boolean }) => Promise<Results["provider.models"]>) {
  const call = vi.fn((_method: string, params: { providerId: string; refresh?: boolean }) => impl(params));
  return { call: call as unknown as import("@agentboard2/client").BoardClient["call"], spy: call };
}

function fakeProvider(overrides: Partial<ProviderInfo> = {}): ProviderInfo {
  return {
    id: "antigravity",
    name: "Antigravity",
    enabled: true,
    default: false,
    command: "agy",
    args: ["acp"],
    envKeys: [],
    detection: { installed: true, chat: true },
    ...overrides,
  } as ProviderInfo;
}

describe("providerModelsCache", () => {
  test("caches first load, deduplicates concurrent loads, and refreshes on demand", async () => {
    let version = 0;
    const { call, spy } = fakeClient(async () => {
      version += 1;
      await Promise.resolve();
      return { choices: [{ id: `m-${version}`, label: `Model ${version}` }] };
    });
    const client = { call };
    const sig = providerModelSignature(fakeProvider());

    expect(cachedProviderModels(client, "antigravity", sig)).toBeUndefined();
    const [a, b] = await Promise.all([
      loadProviderModels(client, "antigravity", { signature: sig }),
      loadProviderModels(client, "antigravity", { signature: sig }),
    ]);
    expect(a.choices).toEqual([{ id: "m-1", label: "Model 1" }]);
    expect(b).toEqual(a);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenLastCalledWith("provider.models", { providerId: "antigravity" });

    expect(cachedProviderModels(client, "antigravity", sig)).toEqual(a);
    const cached = await loadProviderModels(client, "antigravity", { signature: sig });
    expect(cached).toEqual(a);
    expect(spy).toHaveBeenCalledTimes(1);

    const refreshed = await loadProviderModels(client, "antigravity", { refresh: true, signature: sig });
    expect(refreshed.choices).toEqual([{ id: "m-2", label: "Model 2" }]);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenLastCalledWith("provider.models", { providerId: "antigravity", refresh: true });
    expect(cachedProviderModels(client, "antigravity", sig)).toEqual(refreshed);
  });

  test("preserves previous cached catalog when manual refresh fails, and invalidates on signature change or explicit invalidation", async () => {
    let fail = false;
    const { call, spy } = fakeClient(async () => {
      if (fail) throw new Error("network down");
      return { choices: [{ id: "m-1", label: "Model 1" }] };
    });
    const client = { call };
    const sigA = providerModelSignature(fakeProvider({ command: "agy" }));
    const sigB = providerModelSignature(fakeProvider({ command: "/custom/agy" }));

    const initial = await loadProviderModels(client, "antigravity", { signature: sigA });
    fail = true;
    await expect(loadProviderModels(client, "antigravity", { refresh: true, signature: sigA })).rejects.toThrow("network down");
    expect(cachedProviderModels(client, "antigravity", sigA)).toEqual(initial);

    expect(cachedProviderModels(client, "antigravity", sigB)).toBeUndefined();
    fail = false;
    await loadProviderModels(client, "antigravity", { signature: sigB });
    expect(spy).toHaveBeenCalledTimes(3);

    invalidateProviderModels(client, "antigravity");
    expect(cachedProviderModels(client, "antigravity", sigB)).toBeUndefined();
  });

  test("keeps caches isolated per client instance", async () => {
    const c1 = fakeClient(async () => ({ choices: [{ id: "host-a", label: "Host A" }] }));
    const c2 = fakeClient(async () => ({ choices: [{ id: "host-b", label: "Host B" }] }));

    await loadProviderModels({ call: c1.call }, "pi");
    await loadProviderModels({ call: c2.call }, "pi");
    expect(cachedProviderModels({ call: c1.call }, "pi")?.choices[0]?.id).toBeUndefined();
    const client1 = { call: c1.call };
    const client2 = { call: c2.call };
    await loadProviderModels(client1, "pi");
    await loadProviderModels(client2, "pi");
    expect(cachedProviderModels(client1, "pi")?.choices[0]?.id).toBe("host-a");
    expect(cachedProviderModels(client2, "pi")?.choices[0]?.id).toBe("host-b");
  });
});
