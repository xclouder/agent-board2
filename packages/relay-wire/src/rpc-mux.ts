// Protected binary records, after opt-in during RPC authentication. A data
// record contains the RPC id, offset and total UTF-8 bytes (uint32 BE).
// A four-byte record acknowledges one fragment on this ordered connection.
const chunk = 32 * 1024;
const header = 12;
const maxBytes = 64 * 1024 * 1024;
const events = 0xffffffff;
const controls = new Set(["task.message", "chat.send", "chat.send.status", "chat.queue.send", "task.cancel",
  "task.permission", "chat.question", "chat.worker.respond", "chat.worker.stop"]);

type Stream = { id: number; bytes: Uint8Array; offset: number };

export class RpcMux {
  private urgent: Stream[] = [];
  private small: Stream[] = [];
  private bulk: Stream[] = [];
  private pushes: Stream[] = [];
  private incoming = new Map<number, Stream>();
  private pending: { id: number; sent: number; bulk: boolean }[] = [];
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

  send(text: string, id?: number, method?: string) {
    if (this.stopped) return;
    const bytes = new TextEncoder().encode(text);
    if (!bytes.length || (id !== undefined && (!Number.isSafeInteger(id) || id < 0 || id >= events)) ||
        this.queued + bytes.length > maxBytes) return this.fail();
    const stream = { id: id ?? events, bytes, offset: 0 };
    this.queued += bytes.length;
    const queue = id === undefined ? this.pushes : bytes.length > chunk ? this.bulk :
      method && controls.has(method) ? this.urgent : this.small;
    queue.push(stream);
    this.pump();
  }

  // Reserve room for control responses even when the network is saturated.
  // Unlike bufferedAmount, these credits cover the hop beyond the Relay too.
  private next() {
    const count = this.pending.length;
    if (count < 8 && this.urgent.length) return this.urgent.shift();
    if (count < 6 && this.small.length) return this.small.shift();
    // Small event bursts can pipeline too, but must stay in publication order.
    const push = this.pushes[0];
    if (count < 3 && push && push.bytes.length <= chunk && (this.preferPush || !this.bulk.length)) {
      this.preferPush = false;
      return push;
    }
    if (count >= this.window) return;
    // Deltas must remain in order. Independent requests can interleave.
    if (this.pushes.length && (this.preferPush || !this.bulk.length)) {
      this.preferPush = false;
      return this.pushes[0];
    }
    this.preferPush = true;
    return this.bulk.shift();
  }

  private pump() {
    if (this.writing || this.stopped) return;
    const stream = this.next();
    if (!stream) return;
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
      if (id === events) this.pushes.shift();
    } else if (id !== events) this.bulk.push(stream);
    this.pending.push({ id, sent: Date.now(), bulk: bytes.length > chunk });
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
      if (id !== events) this.progress?.(id);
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
      if (id !== events) this.progress?.(id);
      return;
    }
    this.incoming.delete(id);
    this.reserved -= total;
    this.deliver(new TextDecoder().decode(stream.bytes));
  }

  close() {
    this.stopped = true;
    this.incoming.clear();
    this.urgent.length = this.small.length = this.bulk.length = this.pushes.length = 0;
    this.pending.length = 0;
  }

  private fail() {
    if (this.stopped) return;
    this.close();
    this.disconnect();
  }
}
