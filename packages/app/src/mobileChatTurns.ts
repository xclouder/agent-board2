import { chatMessageTurns, chatPartId, isChatCompactionBoundary, projectChatTurn, type ChatMessagePart, type Message, type Task } from "@agentboard2/protocol";
import type { Draft } from "./chatDrafts";
import { buildChatTurnDiff, type ChatTurnDiff } from "./chatTurnDiff";

export type MobileChatTurn = {
  id: string;
  startedAt: number;
  elapsedSeconds?: number;
  outcome?: NonNullable<Message["turnEnd"]>["state"];
  working: boolean;
  beforeCompaction?: boolean;
  replyId?: string;
  details: MobileChatMessage[];
  desktopDetails?: readonly (MobileChatMessage | DesktopChatWorkRun)[];
  turnDiff?: ChatTurnDiff;
};

export type MobileChatMessage = ChatMessagePart & { turnDiff?: ChatTurnDiff; desktopResponseFooter?: "latest" | "previous" };
export type DesktopChatWorkRun = {
  id: string;
  work: readonly MobileChatMessage[];
  live: boolean;
  turnDiff?: ChatTurnDiff;
};
type ForkMarker = { id: string; fork: NonNullable<Task["forkedFrom"]> };
export type MobileChatRow = MobileChatMessage | MobileChatTurn | DesktopChatWorkRun | ForkMarker;

export function markMobileFork(rows: MobileChatRow[], fork: NonNullable<Task["forkedFrom"]>): MobileChatRow[] {
  const marker = { id: `fork:${fork.taskId}`, fork };
  if (!fork.throughMessageId) return [marker, ...rows];
  const index = rows.findIndex((row) => row.id === fork.throughMessageId ||
    chatRowMessages(row).some(({ id }) => id === fork.throughMessageId));
  if (index >= 0) {
    const next = rows[index + 1];
    const hasFooter = next && isChatTurn(next) && next.replyId === fork.throughMessageId;
    rows.splice(index + (hasFooter ? 2 : 1), 0, marker);
  }
  return rows;
}

export function restoreRewoundDraft(draft: Draft, message: Pick<Message, "text" | "attachments">): Draft {
  const existing = draft.text.trimEnd();
  const restored = message.text.trimEnd();
  const replace = existing.trim() === "" || /^\/(?:compact|clear|new)$/iu.test(existing.trimStart());
  const alreadyPresent = existing === restored || existing.endsWith(`\n\n${restored}`);
  const text = !restored.trim() || alreadyPresent ? draft.text : replace ? message.text : `${existing}\n\n${message.text}`;
  return { text, attachments: [...draft.attachments, ...(message.attachments ?? [])] };
}

export function rewindMessageIds(messages: readonly Message[], startsAtBeginning: boolean): ReadonlySet<string> {
  const turns = new Set<string>();
  const anchors = new Set<string>();
  for (const row of messages) {
    if (!row.nativeTurnId || turns.has(row.nativeTurnId)) continue;
    if (row.role === "user" && !row.command && (startsAtBeginning || turns.size > 0)) anchors.add(row.id);
    turns.add(row.nativeTurnId);
  }
  return anchors;
}

export function isChatTurn(row: MobileChatRow): row is MobileChatTurn {
  return "details" in row;
}

export function isDesktopChatWorkRun(row: MobileChatRow): row is DesktopChatWorkRun {
  return "work" in row;
}

export function chatRowFindOrder(row: MobileChatRow): string[] {
  if (isChatTurn(row) && row.desktopDetails) return row.desktopDetails.flatMap(chatRowFindOrder);
  const messages = chatRowMessages(row).map(chatPartId);
  return isDesktopChatWorkRun(row) ? [row.id, ...messages] : messages;
}

export function chatRowMessages(row: MobileChatRow): readonly MobileChatMessage[] {
  if (isChatTurn(row)) return row.details;
  if (isDesktopChatWorkRun(row)) return row.work;
  return "fork" in row ? [] : [row];
}

/** Work belongs to one turn and stops at prose, approvals and worker rows. */
export function desktopChatWorkRuns(entries: readonly MobileChatMessage[], working = false): (MobileChatMessage | DesktopChatWorkRun)[] {
  const rows: (MobileChatMessage | DesktopChatWorkRun)[] = [];
  let work: MobileChatMessage[] = [];
  const flush = (live: boolean) => {
    if (work.some(({ timeline }) => isDesktopToolWork(timeline))) {
      const turnDiff = work.at(-1)?.turnDiff;
      rows.push({ id: `work:${work[0].id}`, live, work: turnDiff
        ? work.map(({ turnDiff: _, ...entry }) => entry) : work, turnDiff });
    } else rows.push(...work);
    work = [];
  };
  for (const entry of entries) {
    const kind = entry.timeline?.kind;
    if (isDesktopToolWork(entry.timeline) || kind === "thought" && !/^(?:running|inprogress|started|pending|in_progress)$/iu.test(entry.timeline?.status ?? "")) {
      work.push(entry);
    } else {
      flush(false);
      rows.push(entry);
    }
  }
  flush(working);
  return rows;
}

export function isDesktopToolWork(item: Message["timeline"]) {
  return !!item && (item.kind === "tool" || item.kind === "file" && !item.paths?.length || item.kind === "plan" && !!item.plan) && !item.worker;
}

export function isRunningChatTool(item: Message["timeline"]) {
  return item?.kind === "tool" && /^(?:inprogress|running|started|pending)$/iu.test(item.status ?? "");
}

export function findMobileChatRow(rows: readonly MobileChatRow[], id: string, query?: string) {
  const term = query?.trim().toLowerCase();
  if (term) {
    for (const [index, row] of rows.entries()) {
      const detail = chatRowMessages(row).find((entry) => entry.sourceMessageId === id && entry.text.toLowerCase().includes(term));
      if (detail) return { index, id: detail.id };
    }
  }
  const index = rows.findIndex((row) => row.id === id || chatRowMessages(row).some((detail) => detail.id === id));
  return { index, id };
}

export function mobileChatRows(messages: readonly Message[], active: boolean, {
  cwd = "", startsAtBeginning = true, endsAtLatest = true, showDiffs = true, desktopFooters = false,
}: { cwd?: string; startsAtBeginning?: boolean; endsAtLatest?: boolean; showDiffs?: boolean; desktopFooters?: boolean } = {}): MobileChatRow[] {
  const rows: MobileChatRow[] = [];
  for (const turn of chatMessageTurns(messages)) {
    const { opener, members, latest } = turn;
    const working = latest && active;
    const trailingPartial = latest && !endsAtLatest;
    const partial = trailingPartial || rows.length === 0 && !startsAtBeginning;
    if (opener) rows.push(opener);
    const { end, stopped, outcome, entries, parentEntries, answer, details, visible, grouped } = projectChatTurn(turn, working);
    const turnDiff = showDiffs ? buildChatTurnDiff(entries, cwd, partial) : undefined;
    function publish(messages: MobileChatMessage[]) {
      const tail = messages.at(-1);
      const assistant = (row: ChatMessagePart) => row.role === "assistant" && !row.timeline && !row.pending;
      const footer = desktopFooters && !working && (!trailingPartial || end || stopped) ? messages.findLast((row) => assistant(row) && row.text.trim()) ??
        messages.findLast((row) => assistant(row) && row.attachments?.some(({ kind }) => kind === "image")) : undefined;
      const decorated = messages.map((row): MobileChatMessage => {
        if (row === footer || row === tail && turnDiff) return { ...row,
          ...(row === footer && { desktopResponseFooter: latest && endsAtLatest ? "latest" as const : "previous" as const }),
          ...(row === tail && turnDiff && { turnDiff }),
        };
        return row;
      });
      for (const row of desktopFooters ? desktopChatWorkRuns(decorated, working) : decorated) rows.push(row);
    }
    if (!grouped || (!details.length && !answer && !working && !outcome)) {
      publish(parentEntries);
      continue;
    }

    const start = opener ?? members[0];
    if (!start) continue;
    const startedAt = Date.parse(end?.startedAt ?? start.at);
    const endedAt = Date.parse(end?.endedAt ?? (stopped ?? answer ?? members.at(-1) ?? start).at);
    // Some providers omit historical timestamps; those turns can still retain their execution details.
    const elapsedSeconds = !working && (endedAt > startedAt || (end?.startedAt && endedAt === startedAt))
      ? Math.floor((endedAt - startedAt) / 1000) : undefined;
    if (!working && !details.length && elapsedSeconds === undefined && outcome !== "interrupted" && outcome !== "failed") {
      publish(parentEntries);
      continue;
    }
    const folded = new Set(details);
    const desktopDetails = desktopFooters && details.length ? desktopChatWorkRuns(parentEntries).filter((row) =>
      isDesktopChatWorkRun(row) ? row.work.every((entry) => folded.has(entry)) : folded.has(row)) : undefined;
    const replyId = !working && answer ? answer.id : undefined;
    const status: MobileChatTurn = { id: `turn:${start.id}`, startedAt, working, elapsedSeconds, outcome, details, desktopDetails,
      replyId, beforeCompaction: !replyId && isChatCompactionBoundary(visible[0]?.timeline),
      ...(!visible.length && turnDiff && { turnDiff }) };
    if (!replyId) rows.push(status);
    publish(visible);
    if (replyId) rows.push(status);
  }

  return rows;
}

export function chatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours) return `${hours} 小时 ${minutes % 60} 分 ${seconds % 60} 秒`;
  if (minutes) return `${minutes} 分 ${seconds % 60} 秒`;
  return `${seconds} 秒`;
}
