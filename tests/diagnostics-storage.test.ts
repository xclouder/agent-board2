import { expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({
  saved: "", crash: "", exits: [] as unknown[],
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async () => state.saved || null,
    setItem: async (_key: string, value: string) => { state.saved = value; },
  },
}));
vi.mock("react-native", () => ({ Platform: { OS: "android" }, AppState: { addEventListener() {} } }));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => ({ previousExits: async () => state.exits }) }));
vi.mock("expo-file-system", () => ({
  Paths: { document: "" },
  File: class {
    get exists() { return !!state.crash; }
    textSync() { return state.crash; }
    write(text: string) { state.crash = text; }
    delete() { state.crash = ""; }
  },
}));

test("crash recovery delegates fatal errors, deduplicates exits and respects clear across restarts", async () => {
  vi.useFakeTimers();
  const original = vi.fn();
  let handler = original;
  vi.stubGlobal("ErrorUtils", { getGlobalHandler: () => original, setGlobalHandler: (next: typeof original) => { handler = next; } });
  const boot = async () => {
    vi.resetModules();
    const log = await import("../packages/app/src/diagnostics.js");
    log.initDiagnostics();
    await vi.advanceTimersByTimeAsync(10);
    expect(log.diagnosticSnapshot().ready).toBe(true);
    return log;
  };
  try {
    state.exits = [{ at: Date.now() - 100, kind: "anr", description: "private" }];
    const first = await boot();
    first.diagnosticRecorder("private-host")!({ kind: "rpc", at: Date.now(), outcome: "timeout", method: "task.get" });
    await vi.advanceTimersByTimeAsync(4010);
    const error = new TypeError("private message");
    handler(error, true);
    expect(original).toHaveBeenCalledWith(error, true);
    expect(state.crash).toContain("jsFatal");
    expect(state.crash + state.saved).not.toContain("private");
    const second = await boot();
    const kinds = second.diagnosticSnapshot("private-host").events.map(event => event.kind);
    expect(kinds).toEqual(["anr", "launch", "rpc", "jsFatal", "launch"]);
    expect(second.diagnosticSnapshot().events.some(e => e.method === "task.get")).toBe(false);
    second.clearDiagnostics();
    await vi.advanceTimersByTimeAsync(20);
    expect(second.diagnosticSnapshot("private-host").events).toEqual([]);
    const third = await boot();
    expect(third.diagnosticSnapshot("private-host").events.map(e => e.kind)).toEqual(["launch"]);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
