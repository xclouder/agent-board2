import { expect, test, vi } from "vitest";
import { mcpOverrides, serverFingerprint, verifyMcp } from "../packages/providers/src/role-mcp.js";
import type { JsonRpcProcess, Launch } from "../packages/providers/src/rpc.js";

const launch: Launch = {
  command: "codex",
  args: [],
  env: {},
  cwd: ".",
  roleMcp: {
    mode: "only",
    servers: [{ alias: "logs", digest: "test", tools: ["read"], config: { command: "log-service" } }],
  },
};
const rpc = (result: unknown) => ({ request: vi.fn(async () => result) }) as unknown as JsonRpcProcess;

test("role MCP overrides are scoped and reject collisions before thread creation", async () => {
  const global = { production: { command: "production-logs" } };
  const result = await mcpOverrides(launch, rpc({ config: { mcp_servers: global } }));
  expect(result).toMatchObject({
    config: {
      mcp_servers: { production: { enabled: false }, logs: { command: "log-service", enabled_tools: ["read"] } },
    },
  });
  expect(global.production).toEqual({ command: "production-logs" });
  await expect(mcpOverrides(launch, rpc({ config: { mcp_servers: { logs: global.production } } }))).rejects.toThrow();
  const native = {
    ...launch,
    roleMcp: {
      mode: "extend" as const,
      servers: [{ native: "logs", alias: "logs", digest: serverFingerprint(global.production), tools: [] }],
    },
  };
  await expect(
    mcpOverrides(native, rpc({ config: { mcp_servers: { logs: { command: "other" } } } })),
  ).rejects.toThrow();
});

test("role MCP verifies actual server and tool inventory, including extra connections", async () => {
  const good = { name: "logs", runtimeStatus: "connected", tools: { read: {} } };
  await verifyMcp(launch, rpc({ data: [good, { name: "production", runtimeStatus: "disabled" }] }), "task");
  await expect(verifyMcp(launch, rpc({ data: [good, { ...good, name: "production" }] }), "task")).rejects.toThrow();
  await expect(
    verifyMcp(launch, rpc({ data: [{ ...good, tools: { read: {}, write: {} } }] }), "task"),
  ).rejects.toThrow();
});
