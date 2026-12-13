import type { BoardClient } from "@agentboard2/client";
import { expect, test, vi } from "vitest";
import { openWorkspaceVideo, type VideoBridge, type VideoRead } from "./workspaceVideo";

test("opens after one chunk, seeks without reading the gap and refuses a changed file", async () => {
  const size = 500_000_000;
  const call = vi.fn(async (_, { offset }) => ({
    size, offset, revision: offset === 42 ? "changed" : "initial", bytes: 3, data: "YWJj",
  }));
  let read!: (event: VideoRead) => void;
  const remove = vi.fn();
  const bridge: VideoBridge = {
    addListener(_, handler) { read = handler; return { remove }; },
    open: async () => "stream", close: vi.fn(), reply: vi.fn(),
  };
  const fail = vi.fn();
  const controller = new AbortController();
  const file = { taskId: "task", path: "demo.mp4" };
  expect(await openWorkspaceVideo({ call } as unknown as BoardClient, file, "video/mp4", bridge, "id",
    controller.signal, fail)).toBe("stream");
  expect(call).toHaveBeenCalledTimes(1);
  await read({ id: "id", request: "a", offset: 0 });
  expect(call).toHaveBeenCalledTimes(2);
  expect(call).toHaveBeenLastCalledWith("chat.workspace.download", { ...file, stream: true, offset: 3, revision: "initial" });
  await read({ id: "id", request: "b", offset: size - 3 });
  expect(call).toHaveBeenCalledTimes(3);
  expect(call).toHaveBeenLastCalledWith("chat.workspace.download", { ...file, stream: true, revision: "initial", offset: size - 3 });
  expect(bridge.reply).toHaveBeenLastCalledWith("id", "b", "YWJj");
  await read({ id: "id", request: "c", offset: 42 });
  expect(fail).toHaveBeenCalledOnce();
  expect(bridge.reply).toHaveBeenLastCalledWith("id", "c", "");
  expect(bridge.close).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledOnce();
});
