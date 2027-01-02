// Protected binary records, after opt-in during RPC authentication. A data
// record contains the RPC id, offset and total UTF-8 bytes (uint32 BE).
// A four-byte record acknowledges one fragment on this ordered connection.
const chunk = 32 * 1024;
const header = 12;
const maxBytes = 64 * 1024 * 1024;
const events = 0xffffffff;
// Board deltas are ordered relative to other board deltas, not chat pages.
// Older receivers already reassemble by id and dispatch by the JSON envelope.
const boardEvents = events - 1;

// Explicit user actions only. Polling, discovery, previews, audio chunks and
// history reads must not consume the credits reserved for interactive traffic.
const controls = new Set([
  "plugin.install", "plugin.configure", "plugin.remove", "plugin.start", "plugin.link",
  "workspace.open", "account.host", "team.access", "team.manage", "team.roleTask", "team.start", "team.control", "team.plan", "team.configureDesigner",
  "task.create", "task.update", "task.setKey", "task.delete", "task.start", "task.message", "task.cancel", "task.finish", "task.permission",
  "project.create", "project.add", "project.remove", "project.associate", "project.setParent", "project.dictation.terms",
  "chat.create", "chat.rename", "chat.archive", "chat.fork", "chat.rewind", "chat.continue", "chat.adopt",
  "chat.handoff", "chat.resume.handoff", "chat.switchProvider", "chat.option", "chat.approval", "chat.goal",
  "chat.send", "chat.send.status", "chat.question", "chat.worker.respond", "chat.worker.stop", "quick.ask",
  "chat.queue.send", "chat.queue.resume", "chat.queue.edit", "chat.queue.editLease", "chat.queue.editStatus",
  "chat.queue.move", "chat.queue.remove", "chat.quick.save", "chat.quick.remove", "chat.quick.run",
  "chat.terminal.open", "chat.terminal.input", "chat.terminal.close", "chat.terminal.newChat",
  "chat.resume.nativeSearch.cancel", "chat.resume.search.configure", "chat.readRestriction.configure", "chat.workspace.search.cancel",
  "chat.workspace.save", "chat.workspace.createEntry", "chat.workspace.stage", "chat.workspace.commit",
  "chat.workspace.push", "chat.workspace.switchBranch", "chat.workspace.pr.ask", "chat.workspace.pr.fileViewed",
  "chat.workspace.pr.discussion", "chat.workspace.pr.lineComment",
  "chat.workspace.review.save", "chat.workspace.review.remove", "chat.workspace.review.send",
  "speech.record.start", "speech.record.finish", "speech.record.cancel", "speech.cleanup.cancel",
  "speech.configure", "speech.cleanup.configure", "provider.set", "provider.default", "provider.defaults",
  "provider.environment", "provider.account.add", "provider.account.select", "provider.account.remove", "provider.account.rename",
  "provider.antigravity.configure", "provider.antigravity.login", "provider.antigravity.answer", "provider.antigravity.cancel",
  "relay.group.create", "relay.group.join", "relay.group.leave",
]);

type Stream = { id: number; bytes: Uint8Array; offset: number; acknowledged?: () => void };

export class RpcMux {
  private urgent: Stream[] = [];
  private boards: Stream[] = [];
  private interactiveBulk: Stream[] = [];
  private small: Stream[] = [];
  private bulk: Stream[] = [];
  private pushes: Stream[] = [];
  private incoming = new Map<number, Stream>();
  private pending: { id: number; sent: number; bulk: boolean; acknowledged?: () => void }[] = [];
  private window = 1;
  private queued = 0;
  private reserved = 0;
  private writing = false;
  private stopped = false;
  private preferPush = true;

  constructor(
    private write: (packet: ArrayBuffer) => Promise<void>,
    private deliver: (text: string) => void,
    private disconnect: () => void,
    private progress?: (id: number) => void,
  ) {}

  send(text: string, id?: number, method?: string, acknowledged?: () => void) {
    if (this.stopped) return;
    const bytes = new TextEncoder().encode(text);
    if (!bytes.length || (id !== undefined && (!Number.isSafeInteger(id) || id < 0 || id >= boardEvents)) ||
        this.queued + bytes.length > maxBytes) return this.fail();
    const board = id === undefined && (method === "board.delta" || method === "board");
    const stream = { id: id ?? (board ? boardEvents : events), bytes, offset: 0, acknowledged };
    this.queued += bytes.length;
    if (board) this.boards.push(stream);
    else if (id === undefined) this.pushes.push(stream);
    else if (method && controls.has(method)) (bytes.length > chunk ? this.interactiveBulk : this.urgent).push(stream);
    else (bytes.length > chunk ? this.bulk : this.small).push(stream);
    this.pump();
  }

  // Reserve room for control responses even when the network is saturated.
  // Unlike bufferedAmount, these credits cover the hop beyond the Relay too.
  private next() {
    const count = this.pending.length;
    if (count < 8 && this.urgent.length) return this.urgent;
    const board = this.boards[0];
    if (count < 7 && board && board.bytes.length <= chunk) return this.boards;
    // Allow one extra fragment for long edits/attachments, never a whole
    // upload. Leave room for short actions such as stop and permission.
    if (count < this.window + 1 && (board || this.interactiveBulk.length)) {
      return board ? this.boards : this.interactiveBulk;
    }
    if (count < 6 && this.small.length) return this.small;
    // Small event bursts can pipeline too, but must stay in publication order.
    const push = this.pushes[0];
    if (count < 3 && push && push.bytes.length <= chunk && (this.preferPush || !this.bulk.length)) {
      this.preferPush = false;
      return this.pushes;
    }
    if (count >= this.window) return;
    // Deltas must remain in order. Independent requests can interleave.
    if (this.pushes.length && (this.preferPush || !this.bulk.length)) {
      this.preferPush = false;
      return this.pushes;
    }
    this.preferPush = true;
    return this.bulk;
  }

  private pump() {
    if (this.writing || this.stopped) return;
    const queue = this.next();
    if (!queue?.length) return;
    const stream = queue[0];
    const { id, bytes, offset } = stream;
    const part = bytes.subarray(offset, offset + chunk);
    const packet = new ArrayBuffer(header + part.length);
    const view = new DataView(packet);
    view.setUint32(0, id);
    view.setUint32(4, offset);
    view.setUint32(8, bytes.length);
    new Uint8Array(packet, header).set(part);
    stream.offset += part.length;
    if (stream.offset === bytes.length) {
      this.queued -= bytes.length;
      queue.shift();
    } else if (id < boardEvents) {
      queue.shift();
      queue.push(stream);
    }
    this.pending.push({ id, sent: Date.now(), bulk: bytes.length > chunk,
      acknowledged: stream.offset === bytes.length ? stream.acknowledged : undefined });
    this.writing = true;
    void this.write(packet).then(() => {
      this.writing = false;
      this.pump();
    }, () => this.fail());
  }

  receive(packet: ArrayBuffer) {
    if (this.stopped) return;
    const view = new DataView(packet);
    if (packet.byteLength === 4) {
      const id = view.getUint32(0);
      const sent = this.pending.shift();
      if (sent?.id !== id) return this.fail();
      // Probe with one fragment. Grow on fast links, back off on a slow uplink.
      if (sent.bulk) this.window = Date.now() - sent.sent < 200 ? Math.min(3, this.window + 1) : 1;
      if (id < boardEvents) this.progress?.(id);
      sent.acknowledged?.();
      this.pump();
      return;
    }
    if (packet.byteLength <= header || packet.byteLength > header + chunk) return this.fail();
    const id = view.getUint32(0);
    const offset = view.getUint32(4);
    const total = view.getUint32(8);
    if (offset >= total || packet.byteLength - header !== Math.min(chunk, total - offset)) return this.fail();
    let stream = this.incoming.get(id);
    if (!stream) {
      if (offset || this.reserved + total > maxBytes) return this.fail();
      stream = { id, offset, bytes: new Uint8Array(total) };
      this.incoming.set(id, stream);
      this.reserved += total;
    }
    if (stream.offset !== offset || stream.bytes.length !== total) return this.fail();
    stream.bytes.set(new Uint8Array(packet, header), offset);
    stream.offset += packet.byteLength - header;
    // Never put ACKs behind data waiting for credit in the other direction.
    void this.write(packet.slice(0, 4)).catch(() => this.fail());
    if (stream.offset < total) {
      if (id < boardEvents) this.progress?.(id);
      return;
    }
    this.incoming.delete(id);
    this.reserved -= total;
    this.deliver(new TextDecoder().decode(stream.bytes));
  }

  close() {
    this.stopped = true;
    this.incoming.clear();
    this.boards.length = this.interactiveBulk.length = 0;
    this.urgent.length = this.small.length = this.bulk.length = this.pushes.length = 0;
    this.pending.length = 0;
  }

  private fail() {
    if (this.stopped) return;
    this.close();
    this.disconnect();
  }
}
