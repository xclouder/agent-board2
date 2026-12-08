import { z } from "zod";

export const previewChunkBytes = 64 * 1024;

/** Normalize host-local aliases without letting the host resolver choose a destination. */
export function previewLoopbackHost(value: string): string | undefined {
  const hostname = value.toLowerCase().replace(/^\[|\]$/gu, "").replace(/\.$/u, "");
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return "localhost";
  if (hostname === "0.0.0.0") return "127.0.0.1";
  if (hostname === "::" || hostname === "::1") return "::1";
  if (/^127(?:\.(?:0|[1-9]\d{0,2})){3}$/u.test(hostname) &&
      hostname.split(".").every((part) => Number(part) <= 255)) return hostname;
  const mapped = /^::ffff:(7f[0-9a-f]{2}):([0-9a-f]{1,4})$/u.exec(hostname);
  if (!mapped) return;
  const high = Number.parseInt(mapped[1], 16);
  const low = Number.parseInt(mapped[2], 16);
  return [high >>> 8, high & 255, low >>> 8, low & 255].join(".");
}

export function parsePreviewUrl(value: string) {
  if (value.length > 8192 || /[\x00-\x1f\x7f]/u.test(value)) return;
  try {
    const url = new URL(value);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return;
    const host = previewLoopbackHost(url.hostname);
    if (!host) return;
    const port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
    return { url, host, port };
  } catch { /* The link does not identify a host-local web service. */ }
}

const socketId = z.string().uuid();
const target = {
  taskId: z.string().min(1).max(256),
  host: z.string().min(1).max(253).refine((host) => previewLoopbackHost(host) !== undefined),
  port: z.number().int().min(1).max(65_535),
};

export const previewRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("check"), ...target }),
  z.object({ action: z.literal("open"), ...target }),
  z.object({ action: z.literal("read"), socketId }),
  z.object({ action: z.literal("write"), socketId, data: z.string().max(Math.ceil(previewChunkBytes / 3) * 4), end: z.boolean().optional() }),
  z.object({ action: z.literal("close"), socketId }),
]);

export type PreviewRequest = z.infer<typeof previewRequest>;
export type PreviewReply = { socketId?: string; data?: string; end?: boolean };
