import { common, createLowlight } from "lowlight";
import type { DiffLine } from "./workspaceDiff";

let highlighter: ReturnType<typeof createLowlight> | undefined;
type Node = ReturnType<NonNullable<typeof highlighter>["highlight"]>["children"][number];
export type CodeSegment = { text: string; color?: string };

const languages = new Map(Object.entries({
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  javascriptreact: "javascript", typescriptreact: "typescript",
  jsonc: "json", excalidraw: "json", mdx: "markdown", htm: "html", svg: "xml", jsp: "html",
  zsh: "bash", fish: "bash", shell: "bash", shellscript: "bash", sh: "bash",
  env: "ini", dotenv: "ini", cfg: "ini", conf: "ini", toml: "ini", tf: "ini", hcl: "ini",
  cmd: "dos", bat: "dos", cc: "cpp", cxx: "cpp", hpp: "cpp", cu: "cpp", cuh: "cpp",
  gjs: "javascript", gts: "typescript",
}));

const filenames = new Map(Object.entries({
  dockerfile: "dockerfile", makefile: "makefile", gnumakefile: "makefile",
  justfile: "bash", ".justfile": "bash", ".envrc": "bash", ".gitignore": "ini", ".gitattributes": "ini", ".editorconfig": "ini",
}));

export function androidSyntaxLanguage(path?: string, hint?: string) {
  const name = path?.split(/[\\/]/u).at(-1)?.toLowerCase() ?? "";
  const tag = hint?.trim().toLowerCase();
  const detected = tag && tag !== "plaintext" ? tag : filenames.get(name) ?? (name.startsWith(".env.") ? "dotenv" : name.split(".").at(-1) ?? "");
  const language = languages.get(detected) ?? detected;
  if (!language || language === "plaintext") return;
  highlighter ??= createLowlight(common);
  if (highlighter.registered(language)) return language;
}

const tokenColors = [
  ["", "subst"],
  ["#59636e", "comment", "quote"],
  ["#cf222e", "keyword", "doctag", "template-tag", "language_"],
  ["#116329", "name", "selector-tag", "selector-pseudo", "attr"],
  ["#0a3069", "string", "regexp", "symbol", "bullet"],
  ["#0550ae", "number", "literal", "attribute", "selector-class", "selector-id"],
  ["#953800", "type", "built_in"],
  ["#8250df", "title", "function"],
  ["#953800", "variable", "template-variable"],
  ["#0550ae", "meta", "section"],
] as const;

export function highlightAndroidCode(lines: string[], language: string | undefined, maxChars = 48_000, maxLines = 500) {
  const result: Array<CodeSegment[] | undefined> = [];
  if (!language) return result;
  let size = 0;
  let count = 0;
  for (const line of lines) {
    if (size + line.length + 1 > maxChars || count === maxLines) break;
    size += line.length + 1;
    count++;
  }
  if (!count) return result;
  const tokens: CodeSegment[][] = Array.from({ length: count }, () => []);
  let row = 0;
  let total = 0;
  function visit(nodes: Node[], inherited?: string) {
    for (const node of nodes) {
      if (node.type === "element") {
        const classes = node.properties.className;
        const palette = Array.isArray(classes) && tokenColors.find(([, ...scopes]) =>
          scopes.some((scope) => classes.includes(`hljs-${scope}`) || classes.includes(scope)));
        visit(node.children, palette ? palette[0] || undefined : inherited);
      } else if (node.type === "text") {
        for (const [index, text] of node.value.split("\n").entries()) {
          if (index) row++;
          if (!text || row >= count) continue;
          const segments = tokens[row];
          const last = segments.at(-1);
          if (last && last.color === inherited) last.text += text;
          else {
            segments.push({ text, color: inherited });
            if (++total > 4000) throw new Error("Code highlighting limit");
          }
        }
      }
    }
  }
  try {
    highlighter ??= createLowlight(common);
    visit(highlighter.highlight(language, lines.slice(0, count).join("\n")).children);
  } catch {
    return result;
  }
  return tokens.map((parts, index) =>
    parts.length <= 96 && parts.some(({ color }) => color) &&
      parts.map(({ text }) => text).join("") === lines[index] ? parts : undefined);
}

export function diffSyntaxKey({ kind, number }: DiffLine) {
  return `${kind}:${number}`;
}

export function highlightAndroidDiff(lines: DiffLine[], path: string) {
  const language = androidSyntaxLanguage(path);
  const result = new Map<string, CodeSegment[]>();
  if (!language) return result;
  for (const side of ["new", "old"] as const) {
    let run: DiffLine[] = [];
    let previous = 0;
    let remaining = 24_000;
    let count = 500;
    function addRun() {
      if (!run.length) return;
      const tokens = highlightAndroidCode(run.map(({ text }) => text), language);
      for (const [index, row] of run.entries()) {
        if (tokens[index] && (side === "new" || row.kind === "removed")) result.set(diffSyntaxKey(row), tokens[index]);
      }
      run = [];
    }
    for (const row of lines) {
      if (side === "old" && row.kind === "added" || side === "new" && row.kind === "removed") continue;
      const number = side === "old" ? row.oldNumber ?? row.number : row.number;
      if (number === undefined || row.text.length > 8000) {
        addRun();
        previous = 0;
        continue;
      }
      if (!count || remaining < row.text.length + 1) break;
      if (number !== previous + 1) addRun();
      run.push(row);
      previous = number;
      remaining -= row.text.length + 1;
      count--;
    }
    addRun();
  }
  return result;
}
