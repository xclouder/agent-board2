import type { Message, Params } from "@agentboard2/protocol";

export const chatPageBytes = 100 * 1024;
const replyPartsPerPage = 12;
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

// A single assistant row can contain hundreds of interleaved commentary blocks.
// Keep the original message/index and global part numbers for search and scroll anchors.
function textSlice(row: Message, end: number, budget: number): Message {
  const parts = row.replyParts;
  const last = parts?.findLastIndex(p => p.offset < end) ?? -1;
  const first = Math.max(0, last + 1 - replyPartsPerPage);
  const floor = first ? parts![first].offset : 0;
  if (!first && end === row.text.length && end <= budget && size(row) <= budget) return row;
  let start = Math.max(floor, end - budget);
  for (;;) {
    if (start && /[\uDC00-\uDFFF]/.test(row.text[start])) start++;
    const index = Math.max(0, parts?.findLastIndex(p => p.offset <= start) ?? 0);
    const slice = { ...row, text: row.text.slice(start, end), textStart: start || undefined,
      replyPartStart: index || undefined,
      replyParts: parts?.slice(index, last + 1).map(p => ({ ...p, offset: Math.max(0, p.offset - start) })) };
    if (size(slice) <= budget || end - start <= 2) return slice;
    start += Math.floor((end - start) / 2);
  }
}

export function chatWindow(rows: readonly Message[], { before, beforeText, around, aroundMessageId }: Params<"chat.page">,
  metadataBytes: number) {
  const budget = Math.max(4096, chatPageBytes - metadataBytes - 256);
  if (beforeText) {
    const index = rows[before! - 1]?.id === beforeText.id ? before! - 1 : rows.findLastIndex(m => m.id === beforeText.id);
    const row = rows[index];
    if (!row || beforeText.offset > row.text.length || /[\uDC00-\uDFFF]/.test(row.text[beforeText.offset])) {
      throw new Error("这条消息已变化，请刷新后重试");
    }
    return { start: index, messages: [textSlice(row, beforeText.offset, budget)] };
  }
  if (aroundMessageId && (around === undefined || rows[around]?.id !== aroundMessageId)) {
    around = rows.findIndex(row => row.id === aroundMessageId);
    if (around < 0) throw new Error("这条消息已不在当前记录中");
  }
  const anchored = around !== undefined && around < rows.length;
  let start = anchored ? around! : Math.min(before ?? rows.length, rows.length);
  const messages: Message[] = [];
  let bytes = 0;
  // An explicit jump must include the target in full, including the matched text.
  if (anchored) {
    for (let i = start; i < rows.length && messages.length < 32; i++) {
      const next = size(rows[i]) + 1;
      if (messages.length && bytes + next > budget) break;
      bytes += next;
      messages.push(rows[i]);
    }
  }
  while (start > 0 && messages.length < 40) {
    const row = rows[start - 1];
    // Large binary attachments and structured tool records are indivisible.
    if (messages.length && ((row.replyParts?.length ?? 0) > replyPartsPerPage || row.text.length > budget - bytes)) break;
    const next = !messages.length && row.text && !row.attachments?.length && !row.timeline && !row.ui
      ? textSlice(row, row.text.length, budget) : row;
    const length = size(next) + 1;
    if (messages.length && bytes + length > budget) break;
    bytes += length;
    messages.unshift(next);
    start--;
  }
  return { start, messages };
}
