import type { ChatAttachment, ChatFileEdit, Message, TimelineItem } from "./index.js";
import { parseWorkspaceDiff } from "./workspace-diff.js";

export type ChatMessagePart = Message & { sourceMessageId?: string; activityAt?: string; markdownKey?: string };

export function chatPartId(message: ChatMessagePart) {
  return message.markdownKey ?? message.id;
}

export function chatToolLineFields(timeline: TimelineItem, includeFiles = false) {
  const target = timeline.toolActivity?.query || timeline.toolActivity?.path || (includeFiles && timeline.fileChanges?.files[0]?.path) || timeline.title;
  return { target, command: timeline.toolType === "command" && timeline.title !== target ? timeline.title : undefined };
}

export function isChatPlanDocument(item: TimelineItem | undefined) {
  // Older daemons stored checklist notifications as the status-less "plan" timeline item.
  return item?.kind === "plan" && !item.plan && (item.id !== "plan" || !!item.status);
}

export function chatPlanDocumentText(item: TimelineItem | undefined) {
  const text = isChatPlanDocument(item) ? item?.text : undefined;
  return text?.trim() ? text : undefined;
}

export function isRunningChatPlanDocument(item: TimelineItem | undefined) {
  return isChatPlanDocument(item) && /^(?:running|in_?progress|started|pending)$/iu.test(item?.status ?? "");
}

export function isCodexCompactionCommand(text: string, attachments?: readonly ChatAttachment[]) {
  return !attachments?.length && /^\/compact$/iu.test(text.trim());
}

export function isChatClearCommand(text: string, attachments?: readonly ChatAttachment[]) {
  return !attachments?.length && /^\/clear$/iu.test(text.trim());
}

export function isChatCompactionBoundary(item: TimelineItem | undefined) {
  return item?.kind === "compaction" && item.status === "completed";
}

const compactionTitle = "上下文已压缩";

function normalizeLegacyCompaction(entry: ChatMessagePart): ChatMessagePart {
  const item = entry.timeline;
  if (item?.kind !== "tool" || item.title !== "contextCompaction" || item.text || item.toolType ||
    item.toolActivity || item.worker || item.paths?.length || item.fileChanges || item.exitCode !== undefined) return entry;
  return { ...entry, timeline: { ...item, kind: "compaction", title: compactionTitle } };
}

export function isCompletedChatFileEdit(timeline: TimelineItem) {
  return !!timeline.fileChanges?.files.length && /^(?:completed|success|succeeded)$/iu.test(timeline.status ?? "");
}

export function chatFileEditSearchFields(edit: ChatFileEdit) {
  const diff = parseWorkspaceDiff(edit.patch ?? "");
  const content = diff.lines.length ? diff.lines.filter(({ kind }) => kind !== "separator").map(({ text }) => text)
    : diff.binary ? [] : [edit.patch];
  return [edit.previousPath, edit.path, ...content].filter((field): field is string => Boolean(field));
}

export function* chatMessageTurns(messages: Iterable<Message>) {
  let opener: Message | undefined;
  let members: Message[] = [];
  let turnGroup: string | undefined;
  let start = 0;
  let index = 0;
  for (const message of messages) {
    const group = message.nativeTurnId ?? message.historyTurnGroup;
    const changesTurn = turnGroup && group && turnGroup !== group;
    const startsTurn = message.role === "user" && !message.timeline && !(turnGroup && group === turnGroup);
    if (changesTurn || startsTurn) {
      if (opener || members.length) yield { opener, members, turnGroup, start, latest: false };
      start = index;
      opener = startsTurn ? message : undefined;
      members = startsTurn ? [] : [message];
      turnGroup = group;
    } else {
      members.push(message);
      turnGroup ??= group;
    }
    index++;
  }
  if (opener || members.length) yield { opener, members, turnGroup, start, latest: true };
}

export function projectChatTurn({ opener, members, turnGroup }: {
  opener?: Message; members: readonly Message[]; turnGroup?: string;
}, working: boolean) {
  const end = (members.findLast(({ turnEnd }) => turnEnd) ?? opener)?.turnEnd;
  const stopped = members.findLast(({ role, timeline, text }) => role === "system" && !timeline && text === "本轮已停止");
  const outcome = !working ? end?.state ?? (stopped && "interrupted") : undefined;
  const entries = members.filter((entry) => entry !== stopped).flatMap((entry): ChatMessagePart | ChatMessagePart[] => {
    const parts = entry.replyParts;
    if (!parts?.length) return entry;
    return parts.map(({ offset, at, order }, index) => {
      const last = index === parts.length - 1;
      const partKey = `${entry.id}:part:${(entry.replyPartStart ?? 0) + index}`;
      return { ...entry, id: last ? entry.id : partKey, markdownKey: partKey, at: last ? entry.at : at, activityAt: at,
        sourceMessageId: last ? undefined : entry.id, pending: last && entry.pending, turnOrder: order ?? entry.turnOrder,
        text: entry.text.slice(offset, parts[index + 1]?.offset).trim(), replyParts: undefined };
    });
  });
  const historicalGroup = entries[0]?.historyTurnGroup;
  const replayed = historicalGroup && entries.every(({ historyTurnGroup }) => historyTurnGroup === historicalGroup);
  if (entries.length > members.length || entries.some(({ turnOrder }) => turnOrder !== undefined)) entries.sort((a, b) => {
    const order = (a.turnOrder ?? 0) - (b.turnOrder ?? 0);
    return replayed ? order : (Date.parse(a.activityAt ?? a.at) - Date.parse(b.activityAt ?? b.at)) || order;
  });
  let compacted = false;
  const parentEntries = entries.map(normalizeLegacyCompaction).filter(({ timeline }) => {
    if (timeline?.workerId || isChatPlanDocument(timeline) && !chatPlanDocumentText(timeline)) return false;
    if (timeline?.kind !== "compaction") return true;
    if (compacted || !isChatCompactionBoundary(timeline)) return false;
    compacted = true;
    return true;
  });
  const answer = parentEntries.findLast(({ role, pending }) => role === "assistant" && !pending);
  const grouped = Boolean(opener || turnGroup || end || stopped);
  const details = working || !grouped ? [] : parentEntries.filter((entry) => entry.timeline ? entry.timeline.kind !== "input" && !isChatPlanDocument(entry.timeline) && !isChatCompactionBoundary(entry.timeline)
    : answer && entry.role === "assistant" && entry !== answer);
  const hidden = new Set(details);
  const visible = details.length ? parentEntries.filter((entry) => !hidden.has(entry)) : parentEntries;
  return { entries, parentEntries, answer, details, visible, grouped, end, stopped, outcome };
}
