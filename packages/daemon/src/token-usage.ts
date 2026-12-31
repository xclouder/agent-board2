import type { Task, TokenCounts } from "@agentboard2/protocol";
import type { StoredTask } from "./store.js";

export function validTokenCounts(counts: TokenCounts) {
  return [counts.input, counts.output, counts.total, counts.cached ?? 0].every(n => Number.isSafeInteger(n) && n >= 0);
}

function combine(a: TokenCounts, b: TokenCounts, sign = 1): TokenCounts {
  return {
    input: a.input + sign * b.input, output: a.output + sign * b.output, total: a.total + sign * b.total,
    cached: a.cached === undefined || b.cached === undefined ? undefined : a.cached + sign * b.cached,
  };
}

function addBucket(task: Task, providerId: string, counts: TokenCounts, day?: string) {
  const buckets = task.tokenBuckets ??= [];
  const bucket = buckets.find(b => b.providerId === providerId && b.day === day);
  if (bucket) Object.assign(bucket, combine(bucket, counts));
  else buckets.push({ ...counts, providerId, day });
}

export function restoreCodexCounts(row: StoredTask, counts: TokenCounts) {
  if (!row.sessionId || row.task.tokens || !validTokenCounts(counts)) return;
  row.tokenCheckpoint = { sessionId: row.sessionId, counts };
  row.task.tokens = counts;
  preserveLegacyCounts(row.task);
}

export function preserveLegacyCounts(task: Task) {
  if (task.tokens && !task.tokenBuckets && task.providerId) addBucket(task, task.providerId, task.tokens);
}

function dayKey(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

// A session can span many turns and process restarts. A task can span many sessions.
export function recordUsage(row: StoredTask, sessionId: string, providerId: string, counts: TokenCounts,
  mode: "session" | "turn", last?: TokenCounts, date = new Date()) {
  if (!validTokenCounts(counts)) return;
  // A pre-upgrade thread may first report a lifetime total while resuming work today.
  if (mode === "session" && providerId === "codex" && !row.task.tokens && !row.sessionFromHistory && !row.tokenCheckpoint &&
      last && validTokenCounts(last) && counts.total > last.total && row.messages.some(m => m.role === "assistant" && !m.pending)) {
    restoreCodexCounts(row, combine(counts, last, -1));
  }
  const { task, tokenCheckpoint } = row;
  let delta = counts;
  if (mode === "session") {
    const prior = tokenCheckpoint?.sessionId === sessionId ? tokenCheckpoint.counts
      : !tokenCheckpoint && !task.tokenBuckets ? task.tokens : undefined;
    if (prior && prior.total === counts.total) return;
    const difference = prior && combine(counts, prior, -1);
    if (difference && validTokenCounts(difference)) delta = difference;
    else if (prior || (!tokenCheckpoint && row.sessionFromHistory)) {
      // A fork or imported thread can report its parent's entire history on its first update.
      row.tokenCheckpoint = { sessionId, counts };
      if (!last || !validTokenCounts(last) || last.total > counts.total) return;
      delta = last;
    }
    row.tokenCheckpoint = { sessionId, counts };
  }
  const total = task.tokens ? combine(task.tokens, delta) : delta;
  if (!validTokenCounts(total)) return;
  preserveLegacyCounts(task);
  task.tokens = total;
  const cutoff = new Date(date);
  cutoff.setDate(cutoff.getDate() - 29);
  const oldest = dayKey(cutoff);
  const expired = task.tokenBuckets?.filter(b => b.day && b.day < oldest);
  if (expired?.length) {
    task.tokenBuckets = task.tokenBuckets!.filter(b => !b.day || b.day >= oldest);
    for (const bucket of expired) addBucket(task, bucket.providerId, bucket);
  }
  addBucket(task, providerId, delta, dayKey(date));
}
