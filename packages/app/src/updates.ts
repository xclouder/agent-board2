const repository = "xclouder/agent-board2";
export const releasePage = `https://github.com/${repository}/releases`;

export interface UpdateState {
  installed: string;
  kind: "idle" | "checking" | "current" | "available" | "downloading" | "downloaded" | "error";
  version?: string;
  url?: string;
  percent?: number;
  message?: string;
}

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

export async function checkAndroidUpdate(installed: string, fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<UpdateState> {
  const root = `https://api.github.com/repos/${repository}`;
  const prefix = "refs/tags/android-v";
  const options = { signal, headers: { Accept: "application/vnd.github+json" } };
  const refs = await fetcher(`${root}/git/matching-refs/tags/android-v`, options);
  if (refs.status === 404) return { kind: "current", installed };
  if (!refs.ok) throw new Error(`GitHub 更新检查失败 (HTTP ${refs.status})`);
  const data: Array<{ ref?: string }> = await refs.json();
  const versions = data.flatMap(({ ref }) => typeof ref === "string" && ref.startsWith(prefix)
    ? [ref.slice(prefix.length)] : []).filter((version) => versionParts(version).length && compare(version, installed) > 0)
    .sort((a, b) => compare(b, a)).slice(0, 3);
  for (const version of versions) {
    const tag = `android-v${version}`;
    const release = await fetcher(`${root}/releases/tags/${tag}`, options);
    if (release.status === 404) continue;
    if (!release.ok) throw new Error(`GitHub 更新检查失败 (HTTP ${release.status})`);
    const candidate: { draft?: boolean; assets?: Array<{ name?: string }> } = await release.json();
    if (candidate.draft === false && candidate.assets?.some(({ name }) => name?.toLowerCase().endsWith(".apk"))) {
      return { kind: "available", installed, version, url: `${releasePage}/tag/${tag}` };
    }
  }
  return { kind: "current", installed };
}
