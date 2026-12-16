import type { Conversation, ConversationPage, Message, Params } from "@agentboard2/protocol";

export type LoadedConversation = Conversation & Partial<Pick<ConversationPage, "start" | "total" | "epoch" | "persistedTotal" | "windowStart" | "precedingPlans">>
  & { expandedHistory?: boolean };

export function olderCursor(page: LoadedConversation | undefined) {
  if (page?.start === undefined) return;
  const index = page.messages.findLastIndex(m => !!m.textStart);
  if (index < 0) return page.start ? { before: page.start } : undefined;
  const { id, textStart } = page.messages[index];
  return { before: page.start + index + 1, beforeText: { id, offset: textStart! } };
}

type Cursor = Pick<Params<"chat.page">, "before" | "beforeText">;

export function canPrepend(existing: LoadedConversation | undefined, page: ConversationPage, cursor: Cursor) {
  if (existing?.start === undefined || existing.epoch !== page.epoch) return false;
  const text = cursor.beforeText;
  if (text) {
    const prefix = page.messages[0];
    return prefix?.id === text.id && prefix.text.length > 0 && (prefix.textStart ?? 0) + prefix.text.length === text.offset &&
      existing.messages.some(row => row.id === text.id && row.textStart === text.offset);
  }
  return page.start < existing.start && page.start + page.messages.length >= existing.start;
}

// A streamed draft keeps its ID but moves after newly appended tools. Join by ID
// and absolute text offset, preserving global part numbers across a split inside a part.
function joinText(prefix: Message, tail: Message): Message {
  const offset = (tail.textStart ?? 0) - (prefix.textStart ?? 0);
  if (offset <= 0 || offset > prefix.text.length) return tail;
  const parts = prefix.replyParts?.filter(p => p.offset < offset) ?? [];
  const missing = (tail.replyPartStart ?? 0) - (prefix.replyPartStart ?? 0);
  const continuation = tail.replyParts?.slice(Math.max(0, parts.length - missing))
    .map(p => ({ ...p, offset: p.offset + offset }));
  return { ...tail, text: prefix.text.slice(0, offset) + tail.text, textStart: prefix.textStart,
    replyPartStart: prefix.replyPartStart, replyParts: continuation ? [...parts, ...continuation] : undefined };
}

export function prependPage<T extends LoadedConversation>(current: T, page: ConversationPage, cursor: Cursor): T {
  if (!canPrepend(current, page, cursor)) return current;
  if (cursor.beforeText) {
    const prefix = page.messages[0];
    return { ...current, expandedHistory: true,
      messages: current.messages.map(row => row.id === prefix.id ? joinText(prefix, row) : row) };
  }
  return { ...current, expandedHistory: true, start: page.start, precedingPlans: page.precedingPlans,
    messages: [...page.messages.slice(0, current.start! - page.start), ...current.messages] };
}

export function mergeConversationPage(existing: LoadedConversation | undefined, page: ConversationPage, older = false): LoadedConversation {
  if (!existing || existing.epoch !== page.epoch || existing.start === undefined || existing.total === undefined) {
    return older ? existing ?? page : page;
  }
  if (older) {
    // A push can overtake the opening response. Only fill the missing saved
    // prefix of the current window, without opting into expanded history.
    const start = Math.max(page.start, existing.windowStart ?? page.start);
    if (start >= existing.start || page.start + page.messages.length < existing.start) return existing;
    return { ...existing, start, precedingPlans: page.precedingPlans,
      messages: [...page.messages.slice(start - page.start, existing.start - page.start), ...existing.messages] };
  }
  if (page.start < existing.start || page.start > existing.total) return page;
  const start = existing.expandedHistory ? existing.start : Math.max(existing.start, page.windowStart ?? existing.start);
  const prefix = existing.messages.slice(start - existing.start, page.start - existing.start);
  const tail = existing.expandedHistory ? page.messages.map(row => {
    if (!row.textStart) return row;
    const earlier = existing.messages.findLast(m => m.id === row.id);
    return earlier ? joinText(earlier, row) : row;
  }) : page.messages;
  return { ...page, start, expandedHistory: existing.expandedHistory,
    precedingPlans: page.start === start ? page.precedingPlans : existing.precedingPlans, messages: [...prefix, ...tail] };
}
