import type { ResumeSearchExcerpt } from "@agentboard2/protocol";
import type { NativeSearchLine } from "@agentboard2/providers";

const cacheBytes = 12 * 1024 * 1024;
const cacheLifetime = 10_000;

export function resumeExcerpt(text: string, terms: readonly string[]): string | undefined {
  const lower = text.toLowerCase();
  const offsets = terms.map((term) => lower.indexOf(term));
  if (offsets.includes(-1)) return undefined;
  const start = Math.max(0, Math.min(...offsets) - 32);
  const end = start + 160;
  return (start ? "…" : "") + text.slice(start, end).replace(/\s+/gu, " ").trim() + (end < text.length ? "…" : "");
}

export function findNativeExcerpt(lines: readonly NativeSearchLine[], terms: readonly string[]): ResumeSearchExcerpt | undefined {
  for (let index = lines.length - 1; index >= 0; index--) {
    const { text, role } = lines[index];
    const excerpt = resumeExcerpt(text, terms);
    if (excerpt) return { role, excerpt };
  }
}

export class NativeSearchCache {
  private readonly entries = new Map<string, { lines: NativeSearchLine[]; bytes: number; expiresAt: number }>();
  private bytes = 0;

  get(key: string): NativeSearchLine[] | undefined {
    const row = this.entries.get(key);
    if (!row) return;
    this.remove(key);
    if (row.expiresAt <= Date.now()) return;
    this.entries.set(key, row);
    this.bytes += row.bytes;
    return row.lines;
  }

  set(key: string, lines: NativeSearchLine[]): void {
    const bytes = lines.reduce((total, row) => total + row.text.length * 2 + 64, 0);
    if (bytes > cacheBytes / 4) return;
    this.remove(key);
    this.entries.set(key, { lines, bytes, expiresAt: Date.now() + cacheLifetime });
    this.bytes += bytes;
    while (this.bytes > cacheBytes || this.entries.size > 128) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.remove(oldest.value);
    }
  }

  clear(): void {
    this.entries.clear();
    this.bytes = 0;
  }

  private remove(key: string): void {
    const row = this.entries.get(key);
    if (!row) return;
    this.bytes -= row.bytes;
    this.entries.delete(key);
  }
}
