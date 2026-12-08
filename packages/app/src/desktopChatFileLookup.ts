import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

const batchSize = 96;
const cacheSize = 2048;
const retryDelays = [2000, 10_000, 30_000];
const noPaths: string[] = [];
const noopSubscribe = () => () => {};
type Answer = { watchers: number; exists?: boolean; expires: number; failures: number };

export type ChatFileLookup = ReturnType<typeof createChatFileLookup>;

export function createChatFileLookup(cwd: string, read: (paths: string[], fresh: boolean) => Promise<string[]>) {
  const known = new Map<string, Answer>();
  const queued = new Set<string>();
  const listeners = new Set<() => void>();
  const retries = new Set<ReturnType<typeof setTimeout>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refresh: ReturnType<typeof setInterval> | undefined;
  let running = false;
  let available = false;
  let refreshInventory = false;
  let epoch = 0;

  function batch() {
    if (!available || running || timer !== undefined || !queued.size) return;
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, 80);
  }

  async function flush() {
    if (!available) return;
    const paths = [...queued].slice(0, batchSize);
    for (const path of paths) queued.delete(path);
    running = true;
    const requestEpoch = epoch;
    const fresh = refreshInventory;
    refreshInventory = false;
    try {
      const files = new Set(await read(paths, fresh));
      if (requestEpoch !== epoch) return;
      let changed = false;
      for (const path of paths) {
        const answer = known.get(path);
        if (!answer) continue;
        const exists = files.has(path);
        changed ||= Boolean(answer.exists) !== exists;
        answer.exists = exists;
        answer.expires = Date.now() + (exists ? 120_000 : 60_000);
        answer.failures = 0;
      }
      if (changed) for (const listener of listeners) listener();
    } catch {
      if (requestEpoch === epoch) retry(paths);
    }
    finally { running = false; batch(); }
  }

  function retry(paths: string[]) {
    const groups = new Map<number, string[]>();
    for (const path of paths) {
      const answer = known.get(path);
      if (!answer?.watchers) continue;
      const delay = retryDelays[answer.failures++];
      if (delay === undefined) continue;
      const group = groups.get(delay) ?? [];
      group.push(path);
      groups.set(delay, group);
    }
    for (const [delay, group] of groups) {
      const retry = setTimeout(() => {
        retries.delete(retry);
        for (const path of group) if (known.get(path)?.watchers) queued.add(path);
        batch();
      }, delay);
      retries.add(retry);
    }
  }

  function recheck(fresh = false) {
    refreshInventory ||= fresh;
    for (const retry of retries) clearTimeout(retry);
    retries.clear();
    for (const [path, answer] of known) if (answer.watchers) {
      answer.failures = 0;
      queued.add(path);
    }
    batch();
  }

  return {
    cwd, recheck,
    has: (path: string) => known.get(path)?.exists === true,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    request(paths: string[]) {
      for (const path of paths) {
        let answer = known.get(path);
        if (!answer) {
          if (known.size >= cacheSize) {
            for (const [unused, cached] of known) {
              if (cached.watchers) continue;
              known.delete(unused);
              break;
            }
          }
          answer = { watchers: 0, expires: 0, failures: 0 };
          known.set(path, answer);
        }
        if (!answer.watchers && answer.expires <= Date.now()) {
          answer.failures = 0;
          queued.add(path);
        }
        answer.watchers++;
      }
      batch();
      return () => {
        for (const path of paths) {
          const answer = known.get(path);
          if (answer && --answer.watchers === 0) queued.delete(path);
        }
      };
    },
    setAvailable(next: boolean) {
      if (available === next) return;
      available = next;
      epoch++;
      if (next) {
        recheck();
        refresh = setInterval(() => {
          const now = Date.now();
          for (const [path, answer] of known) {
            if (answer.watchers && answer.expires <= now && !answer.failures) queued.add(path);
          }
          batch();
        }, 20_000);
      }
      else {
        clearTimeout(timer);
        timer = undefined;
        clearInterval(refresh);
        for (const retry of retries) clearTimeout(retry);
        retries.clear();
        queued.clear();
      }
    },
  };
}

export function useChatFileMatches(lookup: ChatFileLookup | undefined, paths = noPaths, streaming = false) {
  const subscribe = paths.length && lookup ? lookup.subscribe : noopSubscribe;
  const snapshot = useCallback(() => lookup && paths.length ? paths.map((path) => lookup.has(path) ? "1" : "0").join("") : "",
    [lookup, paths]);
  const matches = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => paths.length && !streaming ? lookup?.request(paths) : undefined, [lookup, paths, streaming]);
  return useMemo(() => new Set(paths.filter((_, index) => matches[index] === "1")), [matches, paths]);
}
