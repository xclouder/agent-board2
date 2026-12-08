import MarkdownIt from "markdown-it";
import { chatPlanDocumentText, type ChatAttachment, type Message } from "@agentboard2/protocol";
import { installChatMarkdownMath } from "./chatMarkdownMath";

export const chatMarkdown = new MarkdownIt({ html: false, linkify: true, breaks: true }).use(installChatMarkdownMath);
export const desktopChatMarkdown = new MarkdownIt({ html: false, linkify: true, breaks: true }).use(installChatMarkdownMath);
desktopChatMarkdown.validateLink = (link) => /^file:\/\//iu.test(link) || chatMarkdown.validateLink(link);
export type ChatMarkdownToken = ReturnType<typeof chatMarkdown.parse>[number];
export type ChatGalleryImage = {
  id: string;
  name: string;
  source: { uri: string } | { path: string };
};

export function attachedChatImage(attachment: Extract<ChatAttachment, { kind: "image" }>, messageId: string, index: number): ChatGalleryImage {
  return { id: `${messageId}/attachment/${index}`, name: attachment.name,
    source: { uri: `data:${attachment.mimeType};base64,${attachment.data}` } };
}

export function markdownChatImage(token: ChatMarkdownToken, messageId: string, block: number, index: number): ChatGalleryImage | undefined {
  if (token.type !== "image") return;
  const raw = token.attrGet("src");
  const src = typeof raw === "string" ? raw.trim() : "";
  if (!src) return;
  const id = `${messageId}/markdown/${block}/${index}`;
  const fallback = src.split(/[?#]/u)[0].split(/[/\\]/u).at(-1) || "图片";
  const name = token.content.trim() || (/^data:/iu.test(src) ? "图片" : fallback);
  if (/^https?:\/\//iu.test(src) || /^data:image\/(?:png|jpeg|webp|gif);base64,/iu.test(src)) {
    return { id, name, source: { uri: src } };
  }
  if (/^[a-z][a-z\d+.-]*:/iu.test(src) && !/^[a-z]:[/\\]/iu.test(src)) return;
  const path = src.replace(/%[0-9a-f]{2}(?:%[0-9a-f]{2})*/giu, (encoded) => {
    try { return decodeURIComponent(encoded); } catch { return encoded; }
  });
  return !/^[/\\]{2}/u.test(path) && /\.(?:png|jpe?g|webp|gif)$/iu.test(path) ? { id, name, source: { path } } : undefined;
}

export function chatMessageImages(message: Pick<Message, "id" | "attachments" | "text" | "timeline">): ChatGalleryImage[] {
  const images = message.attachments?.flatMap((attachment, index) => attachment.kind === "image"
    ? [attachedChatImage(attachment, message.id, index)] : []) ?? [];
  const text = chatPlanDocumentText(message.timeline) ?? message.text;
  if (!text.includes("![")) return images;
  for (const [block, token] of desktopChatMarkdown.parse(text, { chatMath: true }).entries()) {
    token.children?.forEach((child, index) => {
      const entry = markdownChatImage(child, message.id, block, index);
      if (entry) images.push(entry);
    });
  }
  return images;
}
