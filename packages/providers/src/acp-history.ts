import type { ChatAttachment } from "@agentboard2/protocol";
import { AcpTurnUpdates } from "./acp-items.js";
import type { NativeMessage } from "./history.js";
import { record } from "./rpc.js";

const replayBytes = 12 * 1024 * 1024;
const replayFrames = 12_000;
type Turn = {
  id: string;
  root: string | number | undefined;
  rows: NativeMessage[];
  items: Map<string, NativeMessage>;
  updates: AcpTurnUpdates;
  user?: NativeMessage;
  userKey?: string | number;
  inUser?: boolean;
  lastAt?: string;
  outcome?: NonNullable<NativeMessage["turnEnd"]>["state"];
  bytes: number;
  frames: number;
};

function originalTime(value: unknown) {
  return typeof value === "number" && value > 0 && value <= 253_402_300_799_000
    ? new Date(value).toISOString() : undefined;
}

function groupKey(value: unknown) {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && value.length && value.length <= 256) return value;
}

export function acpHistoryContent(content: Record<string, unknown>) {
  const display = record(content._meta).displayText;
  if (content.type === "text") return { text: typeof display === "string" ? display : typeof content.text === "string" ? content.text : "" };
  if (content.type === "image") {
    const { mimeType, data } = content;
    if ((mimeType === "image/png" || mimeType === "image/jpeg" || mimeType === "image/webp" || mimeType === "image/gif") &&
        typeof data === "string" && data.length <= 2_800_000 && /^[A-Za-z0-9+/]+={0,2}$/u.test(data)) {
      const attachment: ChatAttachment = { kind: "image", mimeType, name: "会话图片", data };
      return { attachment };
    }
  }
  if (content.type === "resource_link") return { text: String(content.name ?? content.uri ?? "") };
  if (content.type === "resource") {
    const resource = record(content.resource);
    return { text: String(resource.text ?? resource.uri ?? "") };
  }
  return {};
}

/** session/load delivers a session transcript as the same notifications as a live prompt. */
export class AcpHistory {
  private readonly turns: Turn[] = [];
  private current?: Turn;
  private number = 0;
  private bytes = 0;
  private frames = 0;
  private partial = false;

  observe(params: Record<string, unknown>, update: Record<string, unknown>) {
    const meta = record(params._meta);
    const updateMeta = record(update._meta);
    const kind = update.sessionUpdate;
    const user = kind === "user_message_chunk";
    if (!user && kind !== "agent_message_chunk" && kind !== "agent_thought_chunk" && kind !== "tool_call" &&
        kind !== "tool_call_update" && kind !== "plan" && kind !== "turn_completed") return;

    const root = groupKey(meta.promptId ?? update.prompt_id);
    const userKey = groupKey(update.messageId ?? updateMeta.promptIndex ?? (updateMeta.interjection === true ? meta.eventId : undefined));
    const previous = this.current;
    const changedTurn = root !== undefined && previous?.root !== undefined && root !== previous.root;
    const changedUser = Boolean(previous && user && updateMeta.interjection !== true &&
      !(root !== undefined && root === previous.root) && (!previous.inUser ||
        (userKey !== undefined && previous.userKey !== undefined && userKey !== previous.userKey)));
    if (!previous || changedTurn || changedUser) {
      this.current = { id: `acp-history:${++this.number}`, root, rows: [], items: new Map(),
        updates: new AcpTurnUpdates(), bytes: 0, frames: 0 };
      this.turns.push(this.current);
    }
    const turn = this.current!;
    turn.root ??= root;
    const at = originalTime(meta.agentTimestampMs ?? updateMeta.agentTimestampMs);
    if (at && (!turn.lastAt || at > turn.lastAt)) turn.lastAt = at;
    const size = Buffer.byteLength(JSON.stringify(update));
    if (size > replayBytes / 2) {
      this.partial = true;
      return;
    }
    while (this.turns.length > 1 && (this.bytes + size > replayBytes || this.frames >= replayFrames)) {
      const removed = this.turns.shift()!;
      this.bytes -= removed.bytes;
      this.frames -= removed.frames;
      this.partial = true;
    }
    if (this.bytes + size > replayBytes || this.frames >= replayFrames) {
      this.partial = true;
      const opener = turn.rows.find(({ role }) => role === "user");
      turn.rows = opener ? [opener] : [];
      turn.items.clear();
      turn.updates = new AcpTurnUpdates();
      turn.user = undefined;
      turn.bytes = this.bytes = Buffer.byteLength(JSON.stringify(turn.rows));
      turn.frames = this.frames = turn.rows.length;
    }
    turn.bytes += size;
    turn.frames++;
    this.bytes += size;
    this.frames++;

    const event = turn.updates.observe(update);
    if (user) {
      if (!turn.inUser || (userKey !== undefined && turn.userKey !== undefined && userKey !== turn.userKey)) turn.user = undefined;
      turn.userKey = userKey ?? turn.userKey;
      turn.inUser = true;
      if (updateMeta.hideFromScrollback === true) return;
      const { text, attachment } = acpHistoryContent(record(update.content));
      if (!text && !attachment) return;
      if (!turn.user) {
        turn.user = { role: "user", text: "", at };
        turn.rows.push(turn.user);
      }
      if (text) turn.user.text = (turn.user.text + text).slice(0, 100_000);
      if (attachment && (turn.user.attachments?.length ?? 0) < 3) (turn.user.attachments ??= []).push(attachment);
      return;
    }
    if (!event && kind !== "turn_completed") return;
    turn.inUser = false;
    if (!event) {
      const reason = update.stop_reason ?? update.stopReason;
      if (typeof reason === "string") turn.outcome = reason === "end_turn" ? "completed" : reason === "cancelled" ? "interrupted" : "failed";
      return;
    }
    const item = "reply" in event ? event.reply : event.timeline;
    let row = turn.items.get(item.id);
    if (!row) {
      row = { role: "reply" in event ? "assistant" : "system", text: "", at };
      turn.items.set(item.id, row);
      turn.rows.push(row);
    }
    if ("reply" in event) row.text = event.reply.text.slice(0, 100_000);
    else row.timeline = event.timeline;
  }

  messages(): NativeMessage[] {
    const rows = this.turns.flatMap(({ id, rows, lastAt, outcome }) => {
      const answer = rows.findLast(({ role }) => role === "assistant");
      if (answer && lastAt && (!answer.at || lastAt > answer.at)) answer.at = lastAt;
      const tail = rows.at(-1);
      if (tail && outcome) tail.turnEnd = { state: outcome, startedAt: rows[0]?.at, endedAt: lastAt };
      return rows.map((row, turnOrder) => ({ ...row, turnOrder, historyTurnGroup: id }));
    });
    return this.partial ? [{ role: "system", text: "已导入可读取的最近会话记录。", at: rows[0]?.at }, ...rows] : rows;
  }
}
