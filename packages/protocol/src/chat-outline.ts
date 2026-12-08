import type { Message } from "./index.js";

export interface ChatOutlineEntry {
  id: string;
  index: number;
  at: string;
  preview: string;
  reply?: string;
  imageCount: number;
}

function previewText(text: string) {
  const flat = text.replace(/\s+/gu, " ").trim();
  const end = /[\uD800-\uDBFF]/u.test(flat[199] ?? "") ? 199 : 200;
  return flat.slice(0, end).trimEnd();
}

function replyPreview(text: string) {
  const snippets: string[] = [];
  let length = 0;
  let fenced = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (/^(?:```|~~~)/u.test(trimmed)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const plain = trimmed.replace(/^(?:[#>]+|[-*+]|\d+[.)])\s+/u, "").replace(/\*\*|`/gu, "");
    if (!/[\p{L}\p{N}]/u.test(plain)) continue;
    snippets.push(plain);
    length += plain.length + 1;
    if (length >= 200) break;
  }
  return previewText(snippets.join(" "));
}

export function chatOutlineEntries(messages: readonly Message[], start = 0): ChatOutlineEntry[] {
  const rows: ChatOutlineEntry[] = [];
  let turn: string | undefined;
  let reply = "";
  for (let offset = messages.length - 1; offset >= 0; offset--) {
    const message = messages[offset];
    if (message.timeline) continue;
    const group = message.nativeTurnId ?? message.historyTurnGroup;
    if (group && turn && turn !== group) reply = "";
    if (group) turn = group;
    else if (turn && message.role !== "system") { turn = undefined; reply = ""; }
    if (message.role === "assistant" && !reply && message.text) reply = replyPreview(message.text);
    if (message.role !== "user" || message.pending) continue;
    const imageCount = message.attachments?.filter(({ kind }) => kind === "image").length ?? 0;
    const fileNames = message.attachments?.filter(({ kind }) => kind !== "image").map(({ name }) => name).join(" · ");
    const preview = previewText(message.text) || (fileNames ? previewText(fileNames) : "");
    if (preview || imageCount) rows.push({ id: message.id, index: start + offset, at: message.at,
      preview, reply: reply || undefined, imageCount });
    if (!group) {
      turn = undefined;
      reply = "";
    }
  }
  return rows.reverse();
}
