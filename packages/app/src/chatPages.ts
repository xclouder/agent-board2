import { chatMessageTurns, type Conversation, type ConversationPage, type Message, type Params } from "@agentboard2/protocol";
import { isChatTurn, isDesktopChatWorkRun, mobileChatRows, type MobileChatRow } from "./mobileChatTurns";

export type LoadedConversation = Conversation & Partial<Pick<ConversationPage, "start" | "total" | "epoch" | "persistedTotal" | "windowStart" | "precedingPlans">>
  & { expandedHistory?: boolean };

export type HistoryCursor = Pick<Params<"chat.page">, "before" | "beforeText">;
export type HistoryStep = { cursor: HistoryCursor; page: ConversationPage };

export function olderCursor(page: LoadedConversation | undefined) {
  if (page?.start === undefined) return;
  const index = page.messages.findLastIndex(m => !!m.textStart);
  if (index < 0) return page.start ? { before: page.start } : undefined;
  const { id, textStart } = page.messages[index];
  return { before: page.start + index + 1, beforeText: { id, offset: textStart! } };
}

type Cursor = HistoryCursor;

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

export function prependPages<T extends LoadedConversation>(current: T, steps: readonly HistoryStep[]): T {
  let next = current;
  for (const { cursor, page } of steps) next = prependPage(next, page, cursor);
  return next;
}

// Reconstruct just the selected turn on demand, without moving the visible history window.
export async function loadReplyExport(page: LoadedConversation, replyId: string,
  read: (cursor: HistoryCursor) => Promise<ConversationPage>) {
  const end = page.messages.findIndex(row => row.id === replyId);
  const changed = "历史记录已变化，请重新打开会话";
  if (end < 0) throw new Error(changed);
  let history = { ...page, messages: page.messages.slice(0, end + 1) };
  for (;;) {
    const cursor = olderCursor(history);
    if (!cursor) break;
    const next = prependPage(history, await read(cursor), cursor);
    if (next === history) throw new Error(changed);
    history = next;
    const first = chatMessageTurns(history.messages).next().value;
    if (!first?.latest || (first.opener && !first.turnGroup && !first.opener.textStart && !olderCursor(history)?.beforeText)) break;
  }
  const rows = mobileChatRows(history.messages, false, { detail: "full", showDiffs: false });
  const reply = rows.find(row => row.id === replyId);
  if (!reply || !("exportContent" in reply) || !reply.exportContent) throw new Error("找不到这条回复对应的完整提问");
  return reply.exportContent;
}

export function appendPage(current: ConversationPage, page: ConversationPage): ConversationPage {
  // An around request can also return rows before its target. Keep the loaded
  // prefix, but refresh overlapping live rows (a streamed draft can move).
  const end = current.start + current.messages.length;
  if (current.epoch !== page.epoch || page.start > end || page.start + page.messages.length <= end) return current;
  const join = Math.max(current.start, page.start, Math.min(end, current.persistedTotal ?? end));
  if (join > current.start && join > page.start &&
    current.messages[join - current.start - 1].id !== page.messages[join - page.start - 1].id) return current;
  return { ...page, start: current.start, precedingPlans: current.precedingPlans,
    messages: [...current.messages.slice(0, join - current.start), ...page.messages.slice(join - page.start)] };
}

function visibleRowSignature(rows: readonly MobileChatRow[]) {
  const items: string[] = [];
  let turnCount = 0;
  for (const row of rows) {
    if (isChatTurn(row)) {
      turnCount++;
      continue;
    }
    if (isDesktopChatWorkRun(row)) {
      const chars = row.work.reduce((sum, entry) => sum + entry.text.length, 0);
      items.push(`w:${row.id}:${row.work.length}:${chars}`);
    } else if ("fork" in row) {
      items.push(`f:${row.id}`);
    } else {
      items.push(`m:${row.id}:${row.text.length}`);
    }
  }
  return { items, turnCount };
}

function turnDetailSize(row: Extract<MobileChatRow, { details: unknown }>) {
  return row.details.length + ":" + row.details.reduce((sum, entry) => sum + entry.text.length, 0);
}

/**
 * Returns true when paging in either direction exposes new visible content on screen
 * (new top-level message/turn/work run, longer visible text, or more details inside an
 * already-expanded turn). Pages that only append folded records into collapsed turns return false.
 */
export function visibleHistoryChanged(
  before: readonly MobileChatRow[],
  after: readonly MobileChatRow[],
  openTurns: ReadonlySet<string>,
): boolean {
  const prev = visibleRowSignature(before);
  const next = visibleRowSignature(after);
  if (prev.turnCount !== next.turnCount || prev.items.length !== next.items.length) return true;
  for (let i = 0; i < prev.items.length; i++) {
    if (prev.items[i] !== next.items[i]) return true;
  }
  if (!openTurns.size) return false;
  const afterTurns = after.filter(isChatTurn);
  for (const turn of before) {
    if (!isChatTurn(turn) || !openTurns.has(turn.id)) continue;
    const prevIds = new Set(turn.details.map(entry => entry.id));
    const matched = afterTurns.find(candidate =>
      candidate.id === turn.id ||
      (turn.replyId && candidate.replyId === turn.replyId) ||
      candidate.details.some(entry => prevIds.has(entry.id)));
    if (matched && turnDetailSize(matched) !== turnDetailSize(turn)) return true;
  }
  return false;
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
