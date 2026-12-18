import { parseChatFileLink, type ChatFileTarget } from "@agentboard2/protocol";
export { parseChatFileLink, type ChatFileTarget };

// Absolute paths outside the workspace are only candidates. The host checks
// the exact file against the assistant's links in this conversation.
export function chatReadPath(path: string, cwd: string) {
  const local = chatWorkspaceFilePath(path, cwd);
  if (local) return local.path;
  const absolute = path.replace(/^\/(?=[a-z]:[/\\])/iu, "");
  if (!absolutePath.test(absolute) || /^[/\\]{2}/u.test(absolute) || absolute.split(/[/\\]/u).includes("..")) {
    throw new Error("请选择当前工作区或会话中 Agent 提供的文件");
  }
  return absolute;
}

export function isHtmlReport(path: string) {
  return /\.html?$/iu.test(path);
}

export function isMarkdownFile(path: string) {
  return /\.(?:md|markdown|mdown|mkd|mkdn|mdx)$/iu.test(path);
}

// Both the document and the returned target are workspace-relative.
export function markdownFileTarget(document: string, href: string): ChatFileTarget | undefined {
  const target = parseChatFileLink(href);
  if (!target || absolutePath.test(target.path) || unsupportedScheme.test(href.trim())) return;
  const folder = document.slice(0, document.lastIndexOf("/") + 1);
  const local = chatWorkspaceFilePath(folder + target.path.replaceAll("\\", "/"), "/");
  if (local) return { ...target, path: local.path };
}

const absolutePath = /^(?:[a-z]:[/\\]|[/\\])/iu;
const unsupportedScheme = /^[a-z][a-z\d+.-]*:/iu;

export function chatFileTargetHref({ path, line, column }: ChatFileTarget) {
  const escaped = path.replace(/[%?#]/gu, (symbol) => encodeURIComponent(symbol));
  return line ? `${escaped}#L${line}${column ? `C${column}` : ""}` : escaped;
}

export function chatFileRequestPath({ path, line, column }: ChatFileTarget) {
  return line ? `${path}:${line}${column ? `:${column}` : ""}` : path;
}

export function resolveChatFilePath(path: string, cwd?: string) {
  if (!cwd || absolutePath.test(path)) return path;
  const separator = /^[a-z]:|^\\\\/iu.test(cwd) ? "\\" : "/";
  const base = cwd.replace(/[/\\]+$/u, "");
  const segments = base.split(/[/\\]/u);
  const rootDepth = /^\\\\|^\/\//u.test(base) ? 4 : 1;
  for (const part of path.split(/[/\\]/u)) {
    if (part === "." || !part) continue;
    if (part === "..") {
      if (segments.length > rootDepth) segments.pop();
    } else segments.push(part);
  }
  return segments.join(separator);
}

export function chatWorkspaceFilePath(path: string, cwd: string, allowRoot = false) {
  const windows = /^(?:[a-z]:[/\\]|[\\/]{2})/iu.test(cwd);
  const base = (windows ? cwd.replaceAll("\\", "/") : cwd).replace(/\/+$/u, "") + "/";
  const same = (value: string) => windows ? value.replace(/^[a-z]:/iu, (drive) => drive.toUpperCase()) : value;
  let local = windows ? path.replaceAll("\\", "/") : path;
  if (windows && /^[a-z]:/iu.test(base) && /^\/(?!\/)/u.test(local)) local = base.slice(0, 2) + local;
  if (/^(?:[a-z]:|\/)/iu.test(local)) {
    if (same(local.replace(/\/+$/u, "") + "/") === same(base)) local = "";
    else {
      if (!same(local).startsWith(same(base))) return;
      local = local.slice(base.length);
    }
  }
  const segments: string[] = [];
  for (const segment of local.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return;
      segments.pop();
    } else {
      if (segment.toLowerCase() === ".git" || (windows && segment.includes(":"))) return;
      segments.push(segment);
    }
  }
  if (!segments.length && !allowRoot) return;
  local = segments.join("/");
  return { path: local, key: same(base + local) };
}
