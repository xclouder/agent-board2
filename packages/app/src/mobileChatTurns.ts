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

export type MobileChatMessage = ChatMessagePart & {
  turnDiff?: ChatTurnDiff;
  desktopResponseFooter?: "latest" | "previous";
  exportContent?: { question: string; answer: string };
  exportNeedsHistory?: boolean;
};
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
export function desktopChatWorkRuns(entries: readonly MobileChatMessage[], working = false, include?: ReadonlySet<MobileChatMessage>): (MobileChatMessage | DesktopChatWorkRun)[] {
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
    if (include && !include.has(entry)) {
      flush(false);
      continue;
    }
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
  return item?.kind === "tool" && /^(?:in_?progress|running|started|pending)$/iu.test(item.status ?? "");
}

export function runningChatCommands(rows: readonly Message[]) {
  return rows.flatMap(({ id, at, timeline }) =>
    timeline?.toolType === "command" && isRunningChatTool(timeline) && timeline.exitCode === undefined
      ? [{ id, startedAt: Date.parse(at), title: timeline.title.trim() || "命令详情暂不可用" }] : []);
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

export type ReplyDetail = "summary" | "key" | "full";

// Only pick explicitly labelled findings from public prose. Never include an
// entire progress message, a thought, or a tool result in the shared answer.
function replyExportContent(opener: Message, entries: ChatMessagePart[], footer: ChatMessagePart) {
  const questions = [opener.text];
  const findings = new Set<string>();
  const analysis = /^(?:#{1,6}\s+)?(?:\*\*)?(?:关键分析|关键发现|核心分析|根因分析|主要发现|Key findings)(?:\*\*)?\s*(?:[:：](?:\*\*)?|$)/iu;
  for (const row of entries) {
    if (row === footer) break;
    if (row.timeline || row.pending || row.ui || row.savedSkill || row.command) continue;
    if (row.role === "user") questions.push(row.text);
    if (row.role !== "assistant") continue;
    const lines = row.text.trim().split(/\r?\n/u);
    for (const [i, line] of lines.entries()) {
      const label = analysis.exec(line);
      if (!label) continue;
      const finding = line.slice(label[0].length).trim() || lines.slice(i + 1).find(text => text.trim())?.trim();
      if (finding && !footer.text.includes(finding)) findings.add(finding);
    }
  }
  const question = questions.map(text => text.trim()).filter(Boolean).join("\n\n");
  if (!question) return;
  const answer = findings.size ? `**关键分析**\n\n${[...findings].join("\n\n")}\n\n${footer.text}` : footer.text;
  return { question, answer };
}

function keyEvent(entry: MobileChatMessage) {
  const item = entry.timeline;
  return !!entry.savedSkill || !!entry.ui || !!entry.attachments?.length || !!item && (
    item.kind === "plan" || item.kind === "file" || item.kind === "input" ||
    item.kind === "context-clear" || (item.exitCode != null && item.exitCode !== 0) || !!item.approval || !!item.approvalDecision ||
    /^(failed|error|interrupted|denied|rejected|cancelled|canceled)$/i.test(item.status ?? "")
  );
}

export function mobileChatRows(messages: readonly Message[], active: boolean, {
  cwd = "", startsAtBeginning = true, endsAtLatest = true, showDiffs = true, desktopFooters = false, detail,
}: { cwd?: string; startsAtBeginning?: boolean; endsAtLatest?: boolean; showDiffs?: boolean; desktopFooters?: boolean; detail?: ReplyDetail } = {}): MobileChatRow[] {
  const rows: MobileChatRow[] = [];
  for (const turn of chatMessageTurns(messages)) {
    const { opener, members, latest } = turn;
    const working = latest && active;
    const trailingPartial = latest && !endsAtLatest;
    const partial = trailingPartial || rows.length === 0 && !startsAtBeginning;
    if (opener) rows.push(opener);
    const projection = projectChatTurn(turn, working);
    const { end, stopped, outcome, entries, parentEntries, answer, grouped } = projection;
    let { visible, details } = projection;
    const turnDiff = showDiffs && detail !== "summary" ? buildChatTurnDiff(entries, cwd, partial) : undefined;
    function publish(messages: MobileChatMessage[]) {
      const tail = messages.at(-1);
      const assistant = (row: ChatMessagePart) => row.role === "assistant" && !row.timeline && !row.pending;
      const footer = !working && (!trailingPartial || end || stopped) ? messages.findLast((row) => assistant(row) && row.text.trim()) ??
        messages.findLast((row) => assistant(row) && row.attachments?.some(({ kind }) => kind === "image")) : undefined;
      // Use the turn boundary, even when the visible rows include tools or hide follow-ups.
      const canExport = footer && !!footer.text.trim() && !opener?.command && !opener?.pending &&
        outcome !== "failed" && outcome !== "interrupted";
      // A page can start at a tool, a follow-up in the same turn, or a slice of the answer.
      const missingStart = turn.start === 0 && !startsAtBeginning && (!opener || !!turn.turnGroup);
      const exportNeedsHistory = canExport && (missingStart || !!opener?.textStart || parentEntries.some(row => row.textStart));
      const exportContent = canExport && footer && opener && !exportNeedsHistory
        ? replyExportContent(opener, parentEntries, footer)
        : undefined;
      const decorated = messages.map((row): MobileChatMessage => {
        if (row === footer || row === tail && turnDiff) return { ...row,
          ...(row === footer && desktopFooters && { desktopResponseFooter: latest && endsAtLatest ? "latest" as const : "previous" as const }),
          ...(row === footer && exportContent && { exportContent }),
          ...(row === footer && exportNeedsHistory && { exportNeedsHistory: true }),
          ...(row === tail && turnDiff && { turnDiff }),
        };
        return row;
      });
      for (const row of desktopFooters && detail !== "full" ? desktopChatWorkRuns(decorated, working) : decorated) rows.push(row);
    }
    if (detail === "summary") {
      // Only the last prose part represents the conclusion. Keep approvals and failure states actionable.
      const conclusion = !working && parentEntries.findLast(row => row.role === "assistant" && !row.timeline &&
        (row.text.trim() || row.attachments?.length));
      publish(parentEntries.filter(row => row === conclusion || row.ui || row.savedSkill || row.timeline?.kind === "input" ||
        (!working && !conclusion && row.timeline?.kind === "plan") ||
        (!row.timeline && row.role !== "assistant")));
      if (outcome === "failed" || outcome === "interrupted") {
        const start = opener ?? members[0];
        if (start) rows.push({ id: "turn:" + start.id, startedAt: Date.parse(start.at), working: false, outcome, details: [] });
      }
      continue;
    }
    if (detail === "full") {
      visible = parentEntries;
      details = [];
    } else if (detail === "key") {
      const progress = parentEntries.findLast(row => row.role === "assistant" && !row.timeline);
      const running = working && parentEntries.findLast(row => isRunningChatTool(row.timeline));
      const hidden = new Set(projection.details);
      details = parentEntries.filter(row => !keyEvent(row) && row !== running &&
        (working || !grouped ? row.timeline?.kind === "tool" || row.timeline?.kind === "thought" ||
          row.role === "assistant" && row !== progress : hidden.has(row)));
      const folded = new Set(details);
      visible = parentEntries.filter(row => !folded.has(row));
    }
    if ((!grouped && !detail) || (!details.length && !answer && !working && !outcome)) {
      publish(visible);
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
      publish(visible);
      continue;
    }
    const desktopDetails = desktopFooters && details.length
      ? desktopChatWorkRuns(parentEntries, false, new Set(details)) : undefined;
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
