const outputLimit = 64 * 1024;
const edgeLimit = outputLimit / 2;

function prefix(bytes: Buffer, limit: number): Buffer {
  if (bytes.length <= limit) return bytes;
  let end = limit;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end);
}

function suffix(bytes: Buffer, limit: number): Buffer {
  if (bytes.length <= limit) return bytes;
  let start = bytes.length - limit;
  while ((bytes[start] & 0xc0) === 0x80) start++;
  return bytes.subarray(start);
}

function boundedEdges(head: Buffer, tail: Buffer, byteLength: number) {
  const marker = `\n… 保存时已截断，中间内容省略（原始输出 ${byteLength} 字节） …\n`;
  const limit = Math.floor((outputLimit - Buffer.byteLength(marker)) / 2);
  return { text: prefix(head, limit).toString("utf8") + marker + suffix(tail, limit).toString("utf8"),
    toolOutputBytes: byteLength };
}

/** Retain the start and end of a tool result, with the byte count of the original output. */
export function boundedToolOutput(text: string) {
  const byteLength = Buffer.byteLength(text);
  if (byteLength <= outputLimit) return { text, toolOutputBytes: undefined };
  const bytes = Buffer.from(text, "utf8");
  return boundedEdges(bytes, bytes, byteLength);
}

/** Collect streamed output without discarding its start when the provider omits a final snapshot. */
export class ToolOutputBuffer {
  private text = "";
  private edges?: { head: Buffer; tail: Buffer };
  private byteLength = 0;
  private pending = "";

  append(delta: string) {
    const joined = this.pending + delta;
    // A provider can split a UTF-16 surrogate pair across separate JSON deltas.
    this.pending = /[\uD800-\uDBFF]$/u.test(joined) ? joined.slice(-1) : "";
    const text = this.pending ? joined.slice(0, -1) : joined;
    this.byteLength += Buffer.byteLength(text);
    if (!this.edges && this.byteLength <= outputLimit) {
      this.text += text;
      return;
    }
    const bytes = Buffer.from(text, "utf8");
    if (this.edges) {
      this.edges.tail = Buffer.from(suffix(bytes.length >= edgeLimit ? bytes : Buffer.concat([this.edges.tail, bytes]), edgeLimit));
      return;
    }
    const combined = Buffer.concat([Buffer.from(this.text, "utf8"), bytes]);
    this.edges = {
      head: Buffer.from(prefix(combined, edgeLimit)),
      tail: Buffer.from(suffix(combined, edgeLimit)),
    };
    this.text = "";
  }

  output() {
    if (!this.edges) {
      const text = this.text + this.pending;
      return this.byteLength + Buffer.byteLength(this.pending) <= outputLimit ? { text, toolOutputBytes: undefined } : boundedToolOutput(text);
    }
    const tail = this.pending ? Buffer.concat([this.edges.tail, Buffer.from(this.pending)]) : this.edges.tail;
    return boundedEdges(this.edges.head, tail, this.byteLength + Buffer.byteLength(this.pending));
  }
}
