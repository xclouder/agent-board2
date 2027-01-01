import { context } from "esbuild";
import { mkdirSync, rmSync } from "node:fs";
import { publishModule } from "./publish-module.mjs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { runDaemon } from "@agentboard2/daemon";

const { values: { home, name, port } } = parseArgs({
  options: { home: { type: "string" }, name: { type: "string" }, port: { type: "string" } },
});
if (port !== undefined && (!/^\d+$/u.test(port) || Number(port) > 65535)) throw Error("Invalid TCP port");

// Keep the listener, Board and native dependencies in the long-lived host.
// esbuild removes stale output on errors in watch mode. Publish successful
// bundles atomically so other plugin changes can still load during a bad edit.
const rpcBundle = resolve("packages/daemon/dist/rpc-dev-" + process.pid + ".mjs");
mkdirSync(dirname(rpcBundle), { recursive: true });
const build = await context({
  entryPoints: ["packages/daemon/src/rpc/index.ts"],
  outfile: rpcBundle,
  bundle: true, platform: "node", format: "esm", packages: "external",
  target: "node22", logLevel: "info", write: false,
  plugins: [{
    name: "publish-rpc",
    setup(builder) {
      builder.onEnd(async result => {
        if (result.errors.length) return;
        await publishModule(rpcBundle, result.outputFiles[0].contents);
      });
    },
  }],
});
process.on("exit", () => rmSync(rpcBundle, { force: true }));
try {
  await build.rebuild();
  await build.watch();
  await runDaemon({ rpcBundle, home, name, port: port === undefined ? undefined : Number(port) });
} finally {
  await build.dispose();
}
