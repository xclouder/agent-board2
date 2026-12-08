const privateSuffixes = [".localhost", ".local", ".internal", ".lan", ".home.arpa"];

/** Normalize URLs offered in a chat before requesting metadata from its host. */
export function previewableLinkUrl(raw: string): string | null {
  if (!raw || raw.length > 8192) return null;
  let url: URL;
  try { url = new URL(raw); }
  catch { return null; }
  const host = url.hostname.toLowerCase().replace(/\.$/u, "");
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password ||
      !host.includes(".") || /^[\d.]+$/u.test(host) || host.startsWith("[") ||
      privateSuffixes.some((suffix) => host.endsWith(suffix))) return null;
  url.hash = "";
  return url.href.length <= 8192 ? url.href : null;
}

export type LinkPreview = {
  url: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
  imageDataUrl: string | null;
  faviconDataUrl: string | null;
};

export type LinkPreviewResult = { kind: "page"; preview: LinkPreview } | { kind: "unavailable" };

export function linkPreviewSize(preview: LinkPreview): number {
  return [preview.url, preview.title, preview.description, preview.siteName, preview.imageDataUrl, preview.faviconDataUrl]
    .reduce((total, text) => total + (text?.length ?? 0), 0);
}
