import { expect, test } from "vitest";
import { codexTimelineItem } from "./codex-items.js";
import { boundedToolOutput, ToolOutputBuffer } from "./tool-output.js";

test("keeps whole short output and the UTF-8 edges of oversized streamed output", () => {
  const stream = new ToolOutputBuffer();
  const beginning = "Start of the output.\n";
  const chunk = "文件条目 🧪\n".repeat(1050);
  const tail = "End of the output.";
  stream.append(beginning);
  expect(stream.output()).toEqual({ text: beginning, toolOutputBytes: undefined });
  for (const part of [chunk, chunk, "Missing middle.\n", chunk, chunk, tail]) stream.append(part);

  const original = beginning + chunk.repeat(2) + "Missing middle.\n" + chunk.repeat(2) + tail;
  const result = stream.output();
  expect(result).toEqual(boundedToolOutput(original));
  expect(result.toolOutputBytes).toBe(Buffer.byteLength(original));
  expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(64 * 1024);
  expect(result.text.startsWith(beginning)).toBe(true);
  expect(result.text.endsWith(tail)).toBe(true);
  expect(result.text).not.toContain("Missing middle.");
  expect(result.text).not.toContain("\ufffd");
});

test("reassembles split surrogate pairs without double-counting UTF-8 bytes", () => {
  const stream = new ToolOutputBuffer();
  stream.append("a".repeat(65536));
  const emoji = "🧪";
  stream.append(emoji.slice(0, 1));
  stream.append(emoji.slice(1));
  expect(stream.output()).toEqual(boundedToolOutput("a".repeat(65536) + emoji));
});

test("does not replace streamed command output with a final failure diagnostic", () => {
  const current = {
    id: "tool", type: "commandExecution", command: "Write-Output ready", status: "failed",
    error: { message: "The terminal session closed before the command finished." },
  };
  const previous = { id: "tool", kind: "tool", title: current.command, text: "ready\n" } as const;
  expect(codexTimelineItem(current, true, previous)).toMatchObject({ status: "failed", text: previous.text });
  expect(codexTimelineItem(current, true)).toMatchObject({ status: "failed", text: current.error.message });
});
