import { parseGitHubLink, type GitHubLinkRepository } from "@agentboard2/protocol";

const reference = /(?:\b([a-z0-9_.-]+)\/([a-z0-9_.-]+))?#([1-9][0-9]*)\b/giu;

export function* githubReferencesInText(text: string, repository: GitHubLinkRepository) {
  if (!text.includes("#")) return;
  for (const match of text.matchAll(reference)) {
    const start = match.index;
    if (/[a-z0-9_./-]/iu.test(text[start - 1] ?? "")) continue;
    const owner = match[1] ?? repository.owner;
    const name = match[2] ?? repository.name;
    const url = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${match[3]}`;
    if (parseGitHubLink(url)) yield { start, end: start + match[0].length, label: match[0], url };
  }
}
