import { cp, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const fonts = join(require.resolve("katex/dist/katex.css"), "..", "fonts");
const dev = process.argv.includes("--dev");
// The CSS exporter retains KaTeX's font URLs relative to the emitted stylesheet.
const target = fileURLToPath(new URL(dev ? "../public/fonts/" : "../dist/_expo/static/css/fonts/", import.meta.url));
await mkdir(target, { recursive: true });
await cp(fonts, target, { recursive: true });

// A classic script can run in an opaque-origin sandbox without importing the desktop renderer.
await build({
  entryPoints: [fileURLToPath(new URL("panel-frame.mjs", import.meta.url))],
  outfile: fileURLToPath(new URL(dev ? "../public/panels/runtime.js" : "../dist/panels/runtime.js", import.meta.url)),
  bundle: true, platform: "browser", format: "iife", target: "chrome120", minify: true, legalComments: "linked",
});
await build({
  entryPoints: [fileURLToPath(new URL("mermaid-frame.mjs", import.meta.url))],
  outfile: fileURLToPath(new URL(dev ? "../public/mermaid/renderer.js" : "../dist/mermaid/renderer.js", import.meta.url)),
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "chrome120",
  minify: true,
  legalComments: "linked",
});

// Keep the local log editor and its worker out of both the initial web bundle and Android.
const editorAssets = fileURLToPath(new URL(dev ? "../public/log-editor/" : "../dist/log-editor/", import.meta.url));
const worker = await build({
  entryPoints: [require.resolve("monaco-editor/esm/vs/editor/editor.worker.js")],
  bundle: true, platform: "browser", format: "iife", target: "chrome120", minify: true, write: false,
});
await build({
  entryPoints: [fileURLToPath(new URL("history-log-editor.mjs", import.meta.url))],
  outfile: join(editorAssets, "editor.js"),
  bundle: true, platform: "browser", format: "iife", target: "chrome120", minify: true, legalComments: "linked",
  loader: { ".ttf": "file" },
  define: { EDITOR_WORKER_SOURCE: JSON.stringify(worker.outputFiles[0].text) },
});
const monacoRoot = dirname(require.resolve("monaco-editor/package.json"));
await Promise.all(["LICENSE", "ThirdPartyNotices.txt"].map((name) => cp(join(monacoRoot, name), join(editorAssets, name))));
