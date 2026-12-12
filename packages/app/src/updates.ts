const repository = "xclouder/agent-board2";
export const releasePage = `https://github.com/${repository}/releases`;

export interface UpdateState {
  installed: string;
  kind: "idle" | "checking" | "current" | "downloading" | "downloaded" | "error";
  version?: string;
  percent?: number;
  message?: string;
}

type AndroidUpdate = { kind: "current" } | { kind: "available"; version: string; url: string };

function versionParts(value: string): number[] {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(value);
  return match ? match.slice(1).map(Number) : [];
}

function compare(left: string, right: string): number {
  const a = versionParts(left);
  const b = versionParts(right);
  for (let position = 0; position < 3; position++) {
    const delta = (a[position] ?? 0) - (b[position] ?? 0);
    if (delta) return delta;
  }
  return 0;
}

async function checkAndroidFeed(installed: string, fetcher: typeof fetch, signal?: AbortSignal): Promise<AndroidUpdate> {
  const feed = await fetcher(`${releasePage}.atom`, { signal });
  if (!feed.ok) throw new Error(`GitHub 更新检查失败 (HTTP ${feed.status})`);
  const text = await feed.text();
  const versions = [...new Set([...text.matchAll(/\/releases\/tag\/android-v(\d+\.\d+\.\d+)(?=["<])/gu)].map((match) => match[1]))]
    .filter((version) => compare(version, installed) > 0).sort((a, b) => compare(b, a)).slice(0, 3);
  for (const version of versions) {
    const tag = `android-v${version}`;
    const url = `${releasePage}/download/${tag}/AgentBoard2-android.apk`;
    const apk = await fetcher(url, { signal, method: "HEAD" });
    if (apk.ok) return { kind: "available", version, url };
  }
  return { kind: "current" };
}

export async function checkAndroidUpdate(installed: string, fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<AndroidUpdate> {
  const root = `https://api.github.com/repos/${repository}`;
  const prefix = "refs/tags/android-v";
  const options = { signal, headers: { Accept: "application/vnd.github+json" } };
  const refs = await fetcher(`${root}/git/matching-refs/tags/android-v`, options);
  if (refs.status === 403 || refs.status === 429) return checkAndroidFeed(installed, fetcher, signal);
  if (refs.status === 404) return { kind: "current" };
  if (!refs.ok) throw new Error(`GitHub 更新检查失败 (HTTP ${refs.status})`);
  const data: Array<{ ref?: string }> = await refs.json();
  const versions = data.flatMap(({ ref }) => typeof ref === "string" && ref.startsWith(prefix)
    ? [ref.slice(prefix.length)] : []).filter((version) => versionParts(version).length && compare(version, installed) > 0)
    .sort((a, b) => compare(b, a)).slice(0, 3);
  for (const version of versions) {
    const tag = `android-v${version}`;
    const release = await fetcher(`${root}/releases/tags/${tag}`, options);
    if (release.status === 403 || release.status === 429) return checkAndroidFeed(installed, fetcher, signal);
    if (release.status === 404) continue;
    if (!release.ok) throw new Error(`GitHub 更新检查失败 (HTTP ${release.status})`);
    const candidate: { draft?: boolean; assets?: Array<{ name?: string }> } = await release.json();
    const apk = candidate.assets?.find(({ name }) => name?.toLowerCase().endsWith(".apk"));
    if (candidate.draft === false && apk?.name) {
      return { kind: "available", version, url: `${releasePage}/download/${tag}/${encodeURIComponent(apk.name)}` };
    }
  }
  return { kind: "current" };
}
