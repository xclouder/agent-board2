import { parseChatFileLink } from "./desktopChatFileLink";

const images = /\.(?:png|jpe?g|webp|gif)$/iu;
const videoTypes = {
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime",
} as const;

export type ChatMedia =
  | { kind: "image"; name: string; cachedUri?: string; source: { uri: string } | { path: string } }
  | { kind: "video"; name: string; extension: keyof typeof videoTypes; mimeType: string; source: { uri: string } | { path: string } };

export function chatMedia(href: string, label?: string, image = false, literal = false): ChatMedia | undefined {
  const destination = href.trim();
  if (image && /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z\d+/=]+$/iu.test(destination)) {
    return { kind: "image", name: label || "图片", source: { uri: destination } };
  }
  let source: ChatMedia["source"];
  let path: string;
  if (/^https?:\/\//iu.test(destination)) {
    try {
      const url = new URL(destination);
      if (url.username || url.password) return;
      path = decodeURIComponent(url.pathname);
      source = { uri: url.href };
    } catch { return; }
  } else {
    const target = parseChatFileLink(destination, literal);
    if (!target || /^[/\\]{2}/u.test(target.path)) return;
    // Markdown links to Windows files often use URL pathname syntax (/J:/...).
    path = target.path.replace(/^\/(?=[a-z]:[/\\])/iu, "");
    source = { path };
  }
  const name = label || path.split(/[/\\]/u).at(-1) || (image ? "图片" : "媒体");
  const extension = /\.([a-z\d]+)$/iu.exec(path)?.[1].toLowerCase();
  if (extension && Object.hasOwn(videoTypes, extension)) {
    const format = extension as keyof typeof videoTypes;
    return { kind: "video", name, extension: format, mimeType: videoTypes[format], source };
  }
  if (images.test(path) || (image && "uri" in source)) return { kind: "image", name, source };
}
