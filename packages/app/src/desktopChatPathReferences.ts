import { chatFileTargetHref, chatWorkspaceFilePath, parseChatFileLink } from "./desktopChatFileLink";
import type { ChatMarkdownToken } from "./chatImageEntries";

type Candidate = { start: number; end: number; href: string; path: string };
const exactExtension = /\.\p{L}[\p{L}\p{N}\p{M}_+-]*$/u;
const proseExtension = /\.[\p{L}\p{N}][\p{L}\p{N}\p{M}_+-]*$/u;
const commonName = /^(?:README|LICENSE|Makefile|Dockerfile|AGENTS)$/iu;
const rooted = /^(?:\.{1,2}[/\\]|[a-z]:[/\\]|[/\\])/iu;
const proseWord = /[^\s<>"'“”‘’;,，。；！？、\[\]{}=]+/gu;

function candidate(text: string, cwd: string, start: number, end: number, exact: boolean): Candidate | undefined {
  const value = text.slice(start, end);
  if (value.length > 4096 || /[<>|\x00-\x1f\x7f]/u.test(value)) return;
  const target = parseChatFileLink(value, true);
  if (!target) return;
  const hasSeparator = /[/\\]/u.test(target.path);
  if (!exact && !hasSeparator) return;
  const name = target.path.split(/[/\\]/u).at(-1) ?? "";
  if (!name || !(rooted.test(target.path) || target.line || commonName.test(name) ||
    (exact ? exactExtension : proseExtension).test(name))) return;
  const location = chatWorkspaceFilePath(target.path, cwd);
  if (!location) return;
  return { start, end, path: location.path, href: chatFileTargetHref(target) };
}

function proseCandidates(text: string, cwd: string) {
  const candidates: Candidate[] = [];
  if (!/[/\\]/u.test(text)) return candidates;
  // Quoted paths can contain spaces and punctuation. Keep the quotes in the surrounding prose.
  const quoted = /"([^"\r\n]+)"|'([^'\r\n]+)'|“([^”\r\n]+)”|‘([^’\r\n]+)’/gu;
  const add = (start: number, end: number, exact: boolean) => {
    const link = candidate(text, cwd, start, end, exact);
    if (link) candidates.push(link);
  };
  function unquoted(start: number, end: number) {
    const segment = text.slice(start, end);
    const nextWord = new RegExp(` +(${proseWord.source})`, "uy");
    for (const word of segment.matchAll(proseWord)) {
      if (candidates.length >= 96) break;
      if (!/[/\\]/u.test(word[0])) continue;
      const offset = start + word.index;
      const from = offset + (/^\(+/u.exec(word[0])?.[0].length ?? 0);
      let tail = word[0];
      nextWord.lastIndex = word.index + tail.length;
      for (let last = 0; last < 4; last++) {
        const trailing = /[).!?]+$/u.exec(tail)?.[0].length ?? 0;
        add(from, start + nextWord.lastIndex - trailing, false);
        if (trailing || candidates.length >= 96) break;
        const next = nextWord.exec(segment);
        if (!next) break;
        tail = next[1];
      }
    }
  }
  let cursor = 0;
  for (const quote of text.matchAll(quoted)) {
    const start = quote.index + 1;
    const end = quote.index + quote[0].length - 1;
    const link = candidate(text, cwd, start, end, true);
    if (!link || !/[/\\]/u.test(text.slice(start, end))) continue;
    unquoted(cursor, quote.index);
    candidates.push(link);
    cursor = end + 1;
    if (candidates.length >= 96) return candidates;
  }
  unquoted(cursor, text.length);
  return candidates;
}

export function chatPathReferences(tokens: ChatMarkdownToken[], cwd: string, streaming: boolean) {
  const byToken = new Map<ChatMarkdownToken, Candidate[]>();
  const paths = new Set<string>();
  const lastInline = streaming ? tokens.findLast((token) => token.type === "inline")?.children?.at(-1) : undefined;
  let budget = streaming ? 8192 : Infinity;
  for (const block of tokens) {
    let explicitLink = 0;
    for (const token of block.children ?? []) {
      if (token.type === "link_open") explicitLink++;
      else if (token.type === "link_close") explicitLink--;
      if (explicitLink !== 0 || paths.size >= 96 || budget <= 0) continue;
      const scan = token.content.length > budget ? token.content.slice(0, budget) : token.content;
      const ended = scan === token.content && token !== lastInline;
      budget -= scan.length;
      const found = token.type === "text" ? proseCandidates(scan, cwd).filter((item) => ended || item.end < scan.length)
        : token.type === "code_inline" ? [candidate(token.content, cwd, 0, token.content.length, true)]
          .filter((item): item is Candidate => item !== undefined) : [];
      const tracked = found.filter(({ path }) => {
        if (paths.has(path)) return true;
        if (paths.size >= 96) return false;
        paths.add(path);
        return true;
      });
      if (tracked.length) byToken.set(token, tracked);
    }
  }
  return { byToken, paths: [...paths] };
}

export function confirmedChatPathReferences(candidates: Candidate[] | undefined, verified: ReadonlySet<string>) {
  if (!candidates?.length) return [];
  const matches: Candidate[] = [];
  for (const candidate of candidates.filter(({ path }) => verified.has(path))
    .sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start)) {
    if (!matches.some(({ start, end }) => candidate.start < end && start < candidate.end)) matches.push(candidate);
  }
  return matches.sort((a, b) => a.start - b.start);
}
