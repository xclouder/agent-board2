import MarkdownIt from "markdown-it";
import { chatPlanDocumentText, type ChatAttachment, type Message } from "@agentboard2/protocol";
import { installChatMarkdownMath } from "./chatMarkdownMath";
import { chatMedia, type ChatMedia } from "./chatMedia";

export const chatMarkdown = new MarkdownIt({ html: false, linkify: true, breaks: true }).use(installChatMarkdownMath);
export const desktopChatMarkdown = new MarkdownIt({ html: false, linkify: true, breaks: true }).use(installChatMarkdownMath);
const validateLink = chatMarkdown.validateLink;
chatMarkdown.validateLink = desktopChatMarkdown.validateLink = (link) => /^file:\/\//iu.test(link) || validateLink(link);
export type ChatMarkdownToken = ReturnType<typeof chatMarkdown.parse>[number];
export type ChatGalleryImage = {
  id: string;
  cachedUri?: string;
  name: string;
  source: { uri: string } | { path: string };
};

export function attachedChatImage(attachment: Extract<ChatAttachment, { kind: "image" }>, messageId: string, index: number): ChatGalleryImage {
  return { id: `${messageId}/attachment/${index}`, name: attachment.name,
    source: { uri: `data:${attachment.mimeType};base64,${attachment.data}` } };
}

export function markdownChatImage(token: ChatMarkdownToken, messageId: string, block: number, index: number): ChatGalleryImage | undefined {
  if (token.type !== "image") return;
  const media = chatMedia(String(token.attrGet("src") ?? ""), token.content.trim(), true);
  if (media?.kind === "image") return { id: `${messageId}/markdown/${block}/${index}`, name: media.name, source: media.source };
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

// Text links inside paragraphs are not standalone media blocks. Keep the prose
// clickable and render workspace thumbnails below it, outside React Native Text.
export function paragraphImages(tokens: ChatMarkdownToken[], gallery: boolean) {
  const images = new Map<string, Extract<ChatMedia, { kind: "image" }>>();
  for (const [index, token] of tokens.entries()) {
    const image = token.type === "image";
    const next = tokens[index + 1];
    if (image ? gallery : token.type !== "link_open" || next?.type === "image") continue;
    const label = image ? token.content : next?.type === "text" ? next.content : undefined;
    const media = chatMedia(String(token.attrGet(image ? "src" : "href") ?? ""), label, image);
    if (media?.kind === "image" && "path" in media.source) images.set(media.source.path, media);
  }
  return images;
}
