import { afterEach, expect, it, vi } from "vitest";
import { createChatFileLookup } from "./desktopChatFileLookup";

afterEach(() => vi.useRealTimers());

it("retries unavailable host answers without making an existing link disappear", async () => {
  vi.useFakeTimers();
  const path = "src/parser.ts";
  const read = vi.fn<(paths: string[]) => Promise<string[]>>()
    .mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce([path])
    .mockRejectedValueOnce(new Error("disconnected")).mockResolvedValueOnce([]);
  const lookup = createChatFileLookup("J:/workspace", read);
  lookup.setAvailable(true);
  const unwatch = lookup.request([path]);
  await vi.advanceTimersByTimeAsync(500);
  expect(read).toHaveBeenCalledTimes(1);
  expect(lookup.has(path)).toBe(false);
  await vi.advanceTimersByTimeAsync(2000);
  expect(lookup.has(path)).toBe(true);

  lookup.recheck();
  await vi.advanceTimersByTimeAsync(500);
  expect(lookup.has(path)).toBe(true);
  await vi.advanceTimersByTimeAsync(2000);
  expect(lookup.has(path)).toBe(false);
  unwatch();
  lookup.setAvailable(false);
});

it("revalidates missing files while watched and stops checking when the message is no longer shown", async () => {
  vi.useFakeTimers();
  const path = "src/generated.ts";
  const read = vi.fn<(paths: string[]) => Promise<string[]>>().mockResolvedValueOnce([]).mockResolvedValue([path]);
  const lookup = createChatFileLookup("J:/workspace", read);
  lookup.setAvailable(true);
  const unwatch = lookup.request([path]);
  await vi.advanceTimersByTimeAsync(500);
  expect(lookup.has(path)).toBe(false);
  await vi.advanceTimersByTimeAsync(81_000);
  expect(lookup.has(path)).toBe(true);
  unwatch();
  await vi.advanceTimersByTimeAsync(240_000);
  expect(read).toHaveBeenCalledTimes(2);
  lookup.setAvailable(false);
});
