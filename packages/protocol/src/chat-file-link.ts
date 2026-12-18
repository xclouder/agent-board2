export type ChatFileTarget = { path: string; line?: number; column?: number };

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
