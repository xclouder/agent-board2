import { diagnosticEvent, type DiagnosticEvent } from "@agentboard2/protocol";

export type LocalEvent = { host?: number; event: DiagnosticEvent };
export const diagnosticLifetime = 24 * 60 * 60 * 1000;

// Local correlation only. Neither the original machine key nor this index is exported.
export function hostIndex(key: string) {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  return hash >>> 0;
}

export function recentEvents(rows: LocalEvent[], now: number) {
  return rows.filter(({ event }) => event.at > now - diagnosticLifetime && event.at <= now)
    .sort((a, b) => a.event.at - b.event.at).slice(-1500);
}

export function parseLocalEvent(row: unknown): LocalEvent[] {
  if (!row || typeof row !== "object" || !("event" in row)) return [];
  const host = "host" in row ? row.host : undefined;
  if (host !== undefined && typeof host !== "number") return [];
  const parsed = diagnosticEvent.safeParse(row.event);
  return parsed.success ? [{ host, event: parsed.data }] : [];
}

export function forHost(rows: LocalEvent[], key?: string) {
  const host = key === undefined ? undefined : hostIndex(key);
  return rows.filter(row => row.host === undefined || row.host === host).map(row => row.event);
}

// Only locations in the bundled code are retained. No exception message, URL, path or function name.
export function jsFailure(kind: "jsError" | "jsFatal" | "rejection", error: unknown): DiagnosticEvent {
  const name = error instanceof Error ? error.name : "";
  const errorType = name === "TypeError" || name === "RangeError" || name === "ReferenceError" ||
    name === "SyntaxError" || name === "Error" ? name : "Other";
  const stack = error instanceof Error && typeof error.stack === "string" ? error.stack : "";
  const frames = stack.split("\n").slice(1, 20).flatMap(line => {
    const match = /:(\d{1,9}:\d{1,9})\)?\s*$/.exec(line);
    return match ? [match[1]] : [];
  }).slice(0, 8);
  return { kind, at: Date.now(), errorType, frames };
}
