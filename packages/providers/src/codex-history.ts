import type { ChatAttachment, ChatWorker, TimelineItem } from "@agentboard2/protocol";
import { codexTimelineItem } from "./codex-items.js";
import { createConversationPreview, type NativeMessage, type NativeSearchLine } from "./history.js";
import { record, type JsonRpcProcess } from "./rpc.js";

const pageSize = 12;
const rootPages = 50;
const maxChildren = 16;
const maxWorkerSummaries = 160;
const maxItems = 220;
const historyBytes = 12 * 1024 * 1024;
type Reader = Pick<JsonRpcProcess, "request">;
type Child = { parent: string; rootRows: NativeMessage[]; row: NativeMessage; worker: ChatWorker; depth: number };

function timestamp(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 253_402_300_799) return undefined;
  return new Date(value * 1000).toISOString();
}

function terminalState(value: unknown): ChatWorker["state"] | undefined {
  if (value === "completed") return "completed";
  if (value === "errored" || value === "failed") return "failed";
  if (value === "shutdown" || value === "interrupted" || value === "cancelled") return "stopped";
  if (value === "inProgress" || value === "running") return "running";
}

function asId(value: unknown) {
  return typeof value === "string" && value.length > 0 && value.length <= 256 ? value : undefined;
}

function fullTurn(turn: Record<string, unknown>) {
  return Array.isArray(turn.items) && (turn.itemsView === undefined || turn.itemsView === "full");
}

async function readTurns(rpc: Reader, thread: Record<string, unknown>, pages: number, deadline: number,
  direction: "desc" | "asc" = "desc", stopAfterPage?: (added: Record<string, unknown>[]) => boolean) {
  const threadId = thread.id;
  const inline = Array.isArray(thread.turns) ? thread.turns.map(record) : [];
  const existing = inline.every(fullTurn) ? inline : [];
  if (thread.historyMode !== "paginated" && existing.length) return { turns: existing, partial: false };
  const collected = new Map<string, Record<string, unknown>>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  let partial = false;
  let bytes = 0;
  for (let i = 0; i < pages && Date.now() < deadline; i++) {
    let answer;
    try {
      answer = record(await rpc.request("thread/turns/list", { threadId, sortDirection: direction, limit: pageSize, itemsView: "full", ...(cursor && { cursor }) },
        Math.min(5000, Math.max(1, deadline - Date.now()))));
    } catch {
      if (collected.size) { partial = true; break; }
      break;
    }
    const page = Array.isArray(answer.data) ? answer.data.map(record) : undefined;
    if (!page || page.some((turn) => !fullTurn(turn))) {
      if (collected.size) partial = true;
      break;
    }
    const added: Record<string, unknown>[] = [];
    for (const turn of page) {
      const id = asId(turn.id);
      if (!id || collected.has(id)) { partial = true; continue; }
      bytes += Buffer.byteLength(JSON.stringify(turn));
      if (collected.size && bytes > 2 * historyBytes) break;
      collected.set(id, turn);
      added.push(turn);
    }
    if (bytes > 2 * historyBytes) { partial = true; break; }
    cursor = typeof answer.nextCursor === "string" && answer.nextCursor ? answer.nextCursor : undefined;
    if (page.length === 0 && !collected.size && !cursor && !inline.length) return { turns: [], partial: false };
    if (!cursor || stopAfterPage?.(added)) break;
    if (cursors.has(cursor)) { partial = true; break; }
    cursors.add(cursor);
  }
  if (collected.size) {
    const turns = [...collected.values()];
    return { turns: direction === "desc" ? turns.reverse() : turns, partial: partial || !!cursor };
  }
  if (existing.length) return { turns: existing, partial: false };
  const fallback = record(record(await rpc.request("thread/read", { threadId, includeTurns: true },
    Math.min(5000, Math.max(1, deadline - Date.now())))).thread);
  if (fallback.id !== threadId || !Array.isArray(fallback.turns)) throw new Error("Provider 未返回所选会话的历史");
  const turns = fallback.turns.map(record);
  if (turns.some((turn) => !fullTurn(turn)) || (!turns.length && fallback.historyMode === "paginated")) {
    throw new Error("Provider 未提供完整的会话历史");
  }
  return { turns, partial: false };
}

function conversationLines(turn: Record<string, unknown>): NativeSearchLine[] {
  const lines: NativeSearchLine[] = [];
  if (!Array.isArray(turn.items)) return lines;
  for (const item of turn.items.map(record)) {
    if ((item.type === "agentMessage" || item.type === "plan" && !Array.isArray(item.plan ?? item.entries)) &&
        typeof item.text === "string") {
      lines.push({ role: "assistant", text: item.text });
    } else if (item.type === "userMessage" && Array.isArray(item.content)) {
      const text = item.content.map(record).filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => String(part.text)).join("\n");
      if (text) lines.push({ role: "user", text });
    }
  }
  return lines;
}

export async function codexSearchLines(rpc: Reader, thread: Record<string, unknown>) {
  const { turns, partial } = await readTurns(rpc, thread, rootPages, Date.now() + 15_000);
  return { lines: turns.flatMap(conversationLines), partial };
}

export async function codexConversationPreview(rpc: Reader, thread: Record<string, unknown>, title: string, fullPrompt = false) {
  const recent = createConversationPreview(title);
  const preview = createConversationPreview(title, fullPrompt);
  const latest = await readTurns(rpc, thread, rootPages, Date.now() + 5000, "desc", (page) => {
    for (const turn of page) {
      for (const message of conversationLines(turn).reverse()) recent.add(message, false);
    }
    return recent.result.recent.length === 3;
  });
  for (const message of latest.turns.flatMap(conversationLines)) preview.add(message, !latest.partial);
  if (latest.partial) {
    const firstUser = ({ role, text }: NativeSearchLine) => role === "user" && !!text.trim();
    const earliest = await readTurns(rpc, thread, rootPages, Date.now() + 5000, "asc",
      (page) => page.some((turn) => conversationLines(turn).some(firstUser)));
    const first = earliest.turns.flatMap(conversationLines).find(firstUser);
    if (first) preview.captureFirstPrompt(first.text.trim());
  }
  return preview.result;
}

function userContent(value: unknown, inlineImages: boolean) {
  const text: string[] = [];
  const attachments: ChatAttachment[] = [];
  for (const input of Array.isArray(value) ? value : []) {
    const part = record(input);
    if (part.type === "text" && typeof part.text === "string") text.push(part.text);
    if (attachments.length >= 3) continue;
    if (part.type === "localImage" && typeof part.path === "string" && part.path.length <= 4096 && part.path.trim()) {
      const name = part.path.split(/[/\\]/u).at(-1)?.slice(0, 180) || "图片";
      attachments.push({ kind: "reference", name, path: part.path });
    }
    if (inlineImages && part.type === "image" && typeof part.url === "string" && part.url.length <= 2_800_040) {
      const inline = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+=*)$/u.exec(part.url);
      if (inline && inline[2].length <= 2_800_000) attachments.push({
        kind: "image", name: "会话图片", mimeType: inline[1] as Extract<ChatAttachment, { kind: "image" }>["mimeType"], data: inline[2],
      });
    }
  }
  return { text: text.join("\n").slice(0, 100_000), ...(attachments.length && { attachments }) };
}

function turnItems(turn: Record<string, unknown>) {
  if (!Array.isArray(turn.items)) return [];
  const items = turn.items.slice(-maxItems).map(record);
  if (turn.items.length > maxItems) {
    const prompt = turn.items.map(record).find(({ type }) => type === "userMessage");
    if (prompt && !items.includes(prompt)) return [prompt, ...items];
  }
  return items;
}

function translate(turn: Record<string, unknown>, workerId?: string): NativeMessage[] {
  const nativeTurnId = asId(turn.id);
  const started = timestamp(turn.startedAt);
  const completed = timestamp(turn.completedAt);
  const at = started ?? completed;
  const items = turnItems(turn);
  const lastReply = items.findLastIndex(({ type }) => type === "agentMessage");
  let compacted = false;
  const rows = items.flatMap((item, index): NativeMessage[] => {
    const role = item.type === "userMessage" ? "user" : item.type === "agentMessage" ? "assistant" : undefined;
    if (!role) {
      if (item.type === "contextCompaction") {
        if (compacted) return [];
        compacted = true;
      }
      const timeline = codexTimelineItem(item, true);
      return timeline ? [{ role: "system", text: "", at, nativeTurnId, timeline: { ...timeline, workerId } }] : [];
    }
    const content = role === "user" ? userContent(item.content, !workerId)
      : { text: typeof item.text === "string" ? item.text.slice(0, 100_000) : "" };
    if (!content.text.trim() && !("attachments" in content && content.attachments?.length)) return [];
    const itemAt = index === lastReply ? completed ?? at : at;
    if (!workerId) return [{ role, ...content, nativeTurnId, at: itemAt }];
    const timeline: TimelineItem = { id: String(item.id ?? index), kind: "tool", title: "消息", status: "completed",
      workerId, workerRole: role, text: content.text };
    return [{ role: "system", ...content, nativeTurnId, at: itemAt, timeline }];
  });
  if (workerId || !rows.length) return rows;
  const status = terminalState(turn.status);
  if (status === "completed" || status === "failed" || status === "stopped") {
    const state = status === "stopped" ? "interrupted" : status;
    const detail = record(turn.error).message;
    if (state === "failed" && typeof detail === "string" && detail.trim()) {
      rows.push({ role: "system", text: detail.slice(0, 16_000), at: completed ?? at, nativeTurnId });
    }
    rows[rows.length - 1].turnEnd = { state, startedAt: started, endedAt: completed };
  }
  return rows;
}

function announcedWorkers(item: Record<string, unknown>) {
  if (item.type === "subAgentActivity" && item.kind === "started") {
    const id = asId(item.agentThreadId);
    return id ? [id] : [];
  }
  return item.type === "collabAgentToolCall" && item.tool === "spawnAgent" && Array.isArray(item.receiverThreadIds)
    ? item.receiverThreadIds.map(asId).filter((id): id is string => !!id) : [];
}

function trimNewestTurn(rows: NativeMessage[], budget: number) {
  const kept: NativeMessage[] = [];
  const firstPrompt = rows.find(({ role }) => role === "user");
  if (firstPrompt) {
    budget -= Buffer.byteLength(JSON.stringify(firstPrompt)) + 24;
    if (budget >= 0) kept.push(firstPrompt);
  }
  const recent: NativeMessage[] = [];
  for (const row of rows.toReversed()) {
    if (row === firstPrompt) continue;
    const size = Buffer.byteLength(JSON.stringify(row)) + 24;
    if (size > budget) {
      if (row.role !== "user" || !row.attachments?.length || !row.text) continue;
      const { attachments, ...plain } = row;
      void attachments;
      const plainSize = Buffer.byteLength(JSON.stringify(plain)) + 24;
      if (plainSize > budget) continue;
      budget -= plainSize;
      recent.push(plain);
      continue;
    }
    budget -= size;
    recent.push(row);
  }
  return [...kept, ...recent.reverse()];
}

export async function importCodexHistory(rpc: Reader, thread: Record<string, unknown>, preview = false): Promise<NativeMessage[]> {
  const rootId = asId(thread.id);
  if (!rootId) throw new Error("Provider 未返回所选会话");
  const deadline = Date.now() + (preview ? 6500 : 19_000);
  const snapshot = await readTurns(rpc, thread, preview ? 1 : rootPages, Math.min(deadline, Date.now() + 13_000));
  const seen = new Map<string, Child>();
  const groups: NativeMessage[][] = [];
  let partial = snapshot.partial;
  const capture = (turn: Record<string, unknown>, parent: string, rows: NativeMessage[], rootTurn: string | undefined, depth: number) => {
    partial ||= Array.isArray(turn.items) && turn.items.length > maxItems;
    const discovered: Child[] = [];
    for (const item of turnItems(turn)) {
      const snapshots = record(item.agentsStates);
      for (const id of announcedWorkers(item)) {
        if (id === rootId || id === parent || seen.has(id) || record(snapshots[id]).status === "notFound") continue;
        if (seen.size >= maxWorkerSummaries) { partial = true; continue; }
        const prompt = typeof item.prompt === "string" ? item.prompt.slice(0, 2400) : undefined;
        const name = typeof item.agentPath === "string" ? item.agentPath.split("/").filter(Boolean).at(-1)?.slice(0, 80) : undefined;
        const state = terminalState(record(snapshots[id]).status) ?? "pending";
        const worker: ChatWorker = {
          id, parentId: parent === rootId ? undefined : parent, name: name || prompt?.split(/\s+/u).join(" ").slice(0, 80) || "子 Agent",
          state, instruction: prompt, model: typeof item.model === "string" ? item.model.slice(0, 100) : undefined,
          effort: typeof item.reasoningEffort === "string" ? item.reasoningEffort.slice(0, 80) : undefined,
        };
        const row: NativeMessage = { role: "system", text: "", nativeTurnId: rootTurn,
          at: timestamp(turn.startedAt) ?? timestamp(turn.completedAt),
          timeline: { id: `worker:${id}`, kind: "worker", title: worker.name, text: prompt, status: state, worker } };
        rows.push(row);
        const child = { worker, row, rootRows: rows, parent, depth };
        seen.set(id, child);
        discovered.push(child);
      }
      for (const [id, value] of Object.entries(snapshots)) {
        const child = seen.get(id);
        const updated = record(value);
        if (!child) continue;
        child.worker.state = terminalState(updated.status) ?? child.worker.state;
        if (child.row.timeline) child.row.timeline.status = child.worker.state;
        if (typeof updated.message === "string") child.worker.note = updated.message.slice(0, 2000);
      }
    }
    return discovered;
  };
  for (const turn of snapshot.turns) {
    const rows = translate(turn);
    capture(turn, rootId, rows, asId(turn.id), 1);
    if (rows.length) groups.push(rows);
  }
  const candidates = [...seen.values()];
  const queue = preview ? [] : candidates.slice(-maxChildren);
  for (const entry of candidates.slice(0, candidates.length - queue.length)) entry.worker.partial = true;
  for (let start = 0; start < queue.length; start += 3) {
    const batch = queue.slice(start, start + 3);
    const reads = await Promise.all(batch.map(async ({ worker, parent }) => {
      try {
        if (Date.now() >= deadline) return undefined;
        const child = record(record(await rpc.request("thread/read", { threadId: worker.id, includeTurns: false },
          Math.max(1, Math.min(3000, deadline - Date.now())))).thread);
        const spawn = record(record(record(child.source).subAgent).thread_spawn);
        if (child.id !== worker.id || spawn.parent_thread_id !== parent) return undefined;
        return { child, ...await readTurns(rpc, child, 17, Math.min(deadline, Date.now() + 4000)) };
      } catch { return undefined; }
    }));
    for (const [index, entry] of batch.entries()) {
      const result = reads[index];
      const { worker, rootRows, row, depth } = entry;
      if (result) {
        const name = result.child.agentNickname;
        if (typeof name === "string" && name.trim()) worker.name = name.trim().slice(0, 80);
        const last = result.turns.at(-1);
        worker.state = terminalState(last?.status) ?? worker.state;
        worker.partial = result.partial;
        const transcript = result.turns.flatMap((turn) => {
          for (const entry of capture(turn, worker.id, rootRows, row.nativeTurnId, depth + 1)) {
            if (depth < 3 && queue.length < maxChildren) queue.push(entry);
            else entry.worker.partial = true;
          }
          return translate(turn, worker.id);
        });
        if (transcript.length > 60) worker.partial = true;
        for (const message of transcript.slice(-60)) rootRows.push({ ...message, nativeTurnId: row.nativeTurnId });
      } else {
        worker.partial = true;
      }
      if (row.timeline) {
        row.timeline.title = worker.name;
        row.timeline.status = worker.state;
      }
    }
  }
  let remaining = historyBytes - 1024;
  let start = groups.length;
  while (start > 0) {
    const rows = groups[start - 1];
    const size = Buffer.byteLength(JSON.stringify(rows)) + 24 * rows.length;
    if (size > remaining) {
      if (start === groups.length) {
        groups[--start] = trimNewestTurn(rows, remaining);
        partial = true;
      }
      break;
    }
    remaining -= size;
    start--;
  }
  const history: NativeMessage[] = groups.slice(start).flatMap((rows) => rows.map((message, turnOrder) => ({ ...message, turnOrder })));
  if (partial || start > 0) {
    history.unshift({ role: "system", text: "已导入可读取的最近会话记录。", at: history[0]?.at });
  }
  return history;
}
