import { expect, test, vi } from "vitest";
import { RpcMux } from "@agentboard2/relay-wire/e2ee";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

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
