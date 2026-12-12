import MarkdownIt from "markdown-it";
import { chatPlanDocumentText, type ChatAttachment, type Message } from "@agentboard2/protocol";
import { installChatMarkdownMath } from "./chatMarkdownMath";
import { chatMedia } from "./chatMedia";

export const chatMarkdown = new MarkdownIt({ html: false, linkify: true, breaks: true }).use(installChatMarkdownMath);
export const desktopChatMarkdown = new MarkdownIt({ html: false, linkify: true, breaks: true }).use(installChatMarkdownMath);
const validateLink = chatMarkdown.validateLink;
chatMarkdown.validateLink = desktopChatMarkdown.validateLink = (link) => /^file:\/\//iu.test(link) || validateLink(link);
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
