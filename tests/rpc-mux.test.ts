import { expect, test, vi } from "vitest";
import { RpcMux } from "@agentboard2/relay-wire/e2ee";
import { requests, type Method } from "@agentboard2/protocol";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("only interactive RPCs can use the last two credits, in both directions", async () => {
  // Audit new methods explicitly: reads, polling and transfers keep normal priority.
  const normal = new Set<string>([
    "plugin.list", "plugin.panel", "plugin.refresh", "plugin.runtime", "plugin.reload", "plugin.call",
    "team.shared", "team.list", "team.library", "team.previewRole", "team.designer",
    // Background configuration writes and local-only integration calls don't reserve relay credits.
    "executeConfig.change", "integration.projects", "integration.configs", "integration.create", "integration.status",
    "diagnostics.ping", "diagnostics.upload",
    "chat.browser", "chat.preview", "chat.linkPreview", "chat.githubReference", "chat.githubLinkPreview",
    "relay.groups", "board.get", "provider.detect", "provider.usage", "provider.models", "provider.accounts", "provider.antigravity.auth",
    "project.files", "chat.terminal.history", "chat.file", "chat.image", "speech.setup", "speech.download",
    "speech.record.append", "speech.cleanup.settings", "speech.cleanup.run",
    "chat.workspace.entries", "chat.workspace.search", "chat.workspace.fileLinks", "chat.workspace.nativePath",
    "chat.workspace.open", "chat.workspace.download", "chat.workspace.status", "chat.workspace.gitActions",
    "chat.workspace.history", "chat.workspace.branchCompare", "chat.workspace.identity", "chat.workspace.branches",
    "chat.workspace.pr.get", "chat.workspace.pr.section", "chat.workspace.pr.link", "chat.workspace.pr.fileViews",
    "chat.workspace.pr.fileContext", "chat.workspace.branchDiff", "chat.workspace.review.get", "chat.workspace.diff",
    "chat.workers", "chat.page", "chat.outline", "chat.find", "chat.find.occurrences", "chat.session.info",
    "chat.context.copy", "chat.quick.list", "chat.quick.get", "chat.resume.workspaces", "chat.resume.history",
    "chat.resume.search", "chat.resume.summaries", "chat.resume.preview", "chat.resume.handoff.info",
    "chat.resume.log", "chat.resume.nativeSearch", "chat.history", "chat.controls", "task.get", "task.options",
  ] satisfies Method[]);
  for (const method of Object.keys(requests)) {
    const sent: number[] = [];
    const fail = vi.fn();
    const mux = new RpcMux(async (packet) => { sent.push(new DataView(packet).getUint32(0)); }, fail, fail);
    for (let i = 1; i <= 7; i++) mux.send("read", i, "chat.workers");
    await tick();
    mux.send(JSON.stringify({ id: 8, method }), 8, method);
    mux.send(JSON.stringify({ id: 9, result: true }), 9, method);
    await tick();
    expect(sent.slice(6), method).toEqual(normal.has(method) ? [] : [8, 9]);
    expect(fail).not.toHaveBeenCalled();
    mux.close();
  }
});

test("task edits, deletions and ordered board updates bypass a partially sent conversation", async () => {
  const wire: ArrayBuffer[] = [];
  const received: string[] = [];
  const fail = vi.fn();
  const sender = new RpcMux(async (packet) => { wire.push(packet); }, fail, fail);
  const receiver = new RpcMux(async (ack) => sender.receive(ack), (text) => received.push(text), fail);
  const history = "h".repeat(900000);
  const edit = "改".repeat(30000);
  const acknowledged = vi.fn();
  sender.send(history, undefined, "chat.page", acknowledged);
  await tick();
  sender.send(edit, undefined, "board.delta");
  sender.send("removed", undefined, "board.delta");
  sender.send("updated", 10, "task.update");
  sender.send("deleted", 11, "task.delete");
  await tick();
  expect(wire).toHaveLength(4);
  for (let i = 0; wire.length && i < 60; i++) {
    expect(acknowledged).not.toHaveBeenCalled();
    receiver.receive(wire.shift()!);
    await tick();
  }
  expect(acknowledged).toHaveBeenCalledTimes(1);
  expect(received).toEqual(["updated", "deleted", edit, "removed", history]);
  expect(fail).not.toHaveBeenCalled();
});

test("reserves credits for interactive RPCs and interleaves pages without reordering deltas", async () => {
  const wire: ArrayBuffer[] = [];
  const received: string[] = [];
  const fail = vi.fn();
  const sender = new RpcMux(async (packet) => { wire.push(packet); }, fail, fail);
  const receiver = new RpcMux(async (ack) => sender.receive(ack), (text) => received.push(text), fail);
  const large = "中🙂".repeat(120000);
  const second = "b".repeat(350000);
  sender.send(large, 1, "chat.page");
  sender.send(second, 2, "chat.page");
  await tick();
  expect(wire).toHaveLength(1);
  expect(wire.every((packet) => packet.byteLength === 32768 + 12)).toBe(true);
  sender.send(large + "delta");
  sender.send("next");
  for (let i = 3; i <= 8; i++) sender.send("workers" + i, i, "chat.workers");
  await tick();
  expect(wire).toHaveLength(6);
  sender.send("cancel", 9, "task.cancel");
  sender.send("permission", 10, "task.permission");
  sender.send("send", 11, "chat.send");
  await tick();
  expect(wire).toHaveLength(8);
  for (let i = 0; wire.length && i < 150; i++) {
    receiver.receive(wire.shift()!);
    await tick();
  }
  expect(received.slice(0, 10)).toEqual(["workers3", "workers4", "workers5", "workers6", "workers7", "cancel", "permission", "send",
    "workers8", second]);
  expect(received.slice(10)).toHaveLength(3);
  expect(received.slice(10)).toContain(large);
  expect(received.indexOf(large + "delta")).toBeGreaterThan(9);
  expect(received.indexOf("next")).toBeGreaterThan(received.indexOf(large + "delta"));
  expect(fail).not.toHaveBeenCalled();
});

test.each(["offset", "oversize", "unexpected ACK", "truncated"])("rejects %s and clears streams", (kind) => {
  const disconnect = vi.fn();
  const deliver = vi.fn();
  const mux = new RpcMux(async () => {}, deliver, disconnect);
  const packet = new ArrayBuffer(32768 + 12);
  const view = new DataView(packet);
  view.setUint32(4, kind === "offset" ? 1 : 0);
  view.setUint32(8, kind === "oversize" ? 67108865 : 65536);
  mux.receive(kind === "unexpected ACK" ? packet.slice(0, 4) : kind === "truncated" ? packet.slice(0, 10) : packet);
  mux.receive(packet);
  expect(disconnect).toHaveBeenCalledOnce();
  expect(deliver).not.toHaveBeenCalled();
});
