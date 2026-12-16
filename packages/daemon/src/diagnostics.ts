import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { diagnosticReport, requests } from "@agentboard2/protocol";
import { writeJson } from "./store.js";

interface Timing {
  method: string;
  receivedAt: number;
  relayMs?: number;
  daemonMs?: number;
  outcome?: "ok" | "error";
}

export class Diagnostics {
  private timings = new Map<string, Timing>();
  private lastUpload = 0;

  constructor(private home: string) {}

  begin(trace: string, method: string, relayMs?: number) {
    if (!Object.hasOwn(requests, method)) return;
    const start = performance.now();
    const timing: Timing = { method, receivedAt: Date.now(), relayMs };
    this.timings.set(trace, timing);
    if (this.timings.size > 4096) this.timings.delete(this.timings.keys().next().value!);
    return (error: boolean) => {
      timing.daemonMs = Math.round(performance.now() - start);
      timing.outcome = error ? "error" : "ok";
      return timing.daemonMs;
    };
  }

  upload(input: unknown) {
    const parsed = diagnosticReport.safeParse(input);
    if (!parsed.success) throw new Error("诊断报告格式无效");
    const now = Date.now();
    if (now - this.lastUpload < 5000) throw new Error("请稍后再发送诊断报告");
    const events = parsed.data.events.map(event => {
      const hit = event.trace && this.timings.get(event.trace);
      return hit && hit.method === event.method && now - hit.receivedAt <= 86_400_000 ? { ...event, host: hit } : event;
    });
    const dir = join(this.home, "diagnostics");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = "android-" + now + "-" + randomUUID() + ".json";
    const old = readdirSync(dir).filter(name => /^android-\d{13}-[0-9a-f-]{36}\.json$/.test(name)).sort();
    writeJson(join(dir, file), { receivedAt: now, ...parsed.data, events });
    this.lastUpload = now;
    for (const name of old.slice(0, -9)) {
      try { unlinkSync(join(dir, name)); } catch { /* Retry pruning on the next upload. */ }
    }
    return { file };
  }
}
