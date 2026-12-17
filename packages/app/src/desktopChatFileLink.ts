export type ChatFileTarget = { path: string; line?: number; column?: number };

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

const lineHash = /^#(?:L|line-?)(\d+)(?:C(\d+))?(?:-L\d+(?:C\d+)?)?$/iu;
const lineSuffix = /:(\d+)(?::(\d+))?$/u;
const absolutePath = /^(?:[a-z]:[/\\]|[/\\])/iu;
const unsupportedScheme = /^[a-z][a-z\d+.-]*:/iu;

function positiveIndex(value?: string) {
  const index = Number(value);
  return Number.isSafeInteger(index) && index > 0 ? index : undefined;
}

export function parseChatFileLink(value: string, literal = false): ChatFileTarget | undefined {
  const href = value.trim();
  const fileUrl = /^file:\/\//iu.test(href);
  const literalPath = literal && !fileUrl;
  const hashIndex = literalPath ? href.lastIndexOf("#") : href.indexOf("#");
  const hash = hashIndex >= 0 ? lineHash.exec(href.slice(hashIndex)) : undefined;
  let path = literalPath ? (hash ? href.slice(0, hashIndex) : href) : href.split(/[?#]/u, 1)[0];
  if (fileUrl) {
    try {
      const url = new URL(path);
      path = url.hostname ? `//${url.hostname}${url.pathname}` : url.pathname.replace(/^\/(?=[a-z]:\/)/iu, "");
    } catch { return; }
  } else if (unsupportedScheme.test(path) && !absolutePath.test(path) &&
    !/^[^:/\\]+:\d+(?::\d+)?$/u.test(path)) return;

  const suffix = lineSuffix.exec(path);
  if (suffix) path = path.slice(0, suffix.index);
  if (!literalPath) {
    try { path = decodeURIComponent(path); } catch { /* Preserve names containing a literal percent sign. */ }
  }
  if (!path || /[\x00-\x1f\x7f]/u.test(path) || (unsupportedScheme.test(path) && !absolutePath.test(path))) return;
  const line = positiveIndex((hash ?? suffix)?.[1]);
  const column = line === undefined ? undefined : positiveIndex((hash ?? suffix)?.[2]);
  return { path, line, column };
}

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
