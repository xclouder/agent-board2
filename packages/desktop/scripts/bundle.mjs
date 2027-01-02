import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const file = (relative) => fileURLToPath(new URL(relative, import.meta.url));
await build({
  entryPoints: { daemon: file("../../daemon/dist/main.js"), "panel-worker": file("../../daemon/dist/panel-worker.js"),
    cli: file("../../cli/dist/index.js") },
  outdir: file("../dist"),
  outExtension: { ".js": ".cjs" },
  define: { "import.meta.dirname": "__dirname" },
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["bufferutil", "utf-8-validate", "koffi", "node-pty", "transcribe-cpp", "@vscode/ripgrep-universal"],
  legalComments: "linked",
});
await build({
  entryPoints: { "ui-mcp":file("../../cli/dist/ui-mcp.js"), "team-mcp":file("../../cli/dist/team-mcp.js") },
  outdir: file("../dist"),
  outExtension: { ".js": ".cjs" },
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  legalComments: "linked",
});
await build({
  entryPoints: [file("../../client/dist/port-preview.js")],
  outfile: file("../dist/port-preview.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  legalComments: "linked",
});
