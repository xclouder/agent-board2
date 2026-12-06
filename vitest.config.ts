import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/**/*.test.ts",
      "tests/**/*.test.ts",
      ...(process.env.AGENTBOARD2_TEST_RELAY ? ["tests/relay.integration.ts"] : []),
    ],
    exclude: ["**/node_modules/**", "**/dist/**", "ref/**"],
    testTimeout: 30_000,
  },
});
