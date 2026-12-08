import { editor, languages } from "monaco-editor/esm/vs/editor/edcore.main.js";
import "monaco-editor/esm/vs/basic-languages/css/css.contribution.js";
import "monaco-editor/esm/vs/basic-languages/go/go.contribution.js";
import "monaco-editor/esm/vs/basic-languages/html/html.contribution.js";
import "monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution.js";
import "monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution.js";
import "monaco-editor/esm/vs/basic-languages/python/python.contribution.js";
import "monaco-editor/esm/vs/basic-languages/rust/rust.contribution.js";
import "monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution.js";
import "monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution.js";

let workerUrl;
globalThis.MonacoEnvironment = {
  getWorker() {
    workerUrl ??= URL.createObjectURL(new Blob([EDITOR_WORKER_SOURCE], { type: "text/javascript" }));
    return new Worker(workerUrl);
  },
};

// JSON Lines logs contain one independent JSON value on each physical line.
languages.register({ id: "agentboard-log-jsonl" });
languages.setMonarchTokensProvider("agentboard-log-jsonl", {
  tokenizer: {
    root: [
      [/"(?:(?:\\.)|[^"\\])*"(?=\s*:)/u, "key"],
      [/"(?:(?:\\.)|[^"\\])*"/u, "string"],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/u, "number"],
      [/\b(?:true|false|null)\b/u, "keyword"],
      [/[{}\[\],:]/u, "delimiter"],
    ],
  },
});

editor.defineTheme("agentboard-log", {
  base: "vs", inherit: true,
  rules: [
    { token: "key", foreground: "295B72" },
    { token: "string", foreground: "9B3042" },
    { token: "number", foreground: "365EA3" },
    { token: "keyword", foreground: "4A49C7" },
  ],
  colors: {
    "editor.foreground": "#1b2134",
    "editorLineNumber.foreground": "#64718a",
    "editor.selectionBackground": "#dcd9ff",
    "editor.findMatchBackground": "#f4cf88",
    "editor.findMatchHighlightBackground": "#f4cf8880",
    "focusBorder": "#4a49c7",
  },
});

globalThis.agentboardLogEditor = editor;
