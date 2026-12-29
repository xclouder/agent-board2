import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
// @ts-expect-error The Electron main process is authored in JavaScript.
import { createMiddleDoubleClickDetector, createWindowsMiddleClickMonitor, installMiddleClickShortcut } from "../packages/desktop/src/middle-click-shortcut.mjs";

test("triggers on consecutive middle-button clicks within the double-click window", () => {
  const onTrigger = vi.fn();
  const detector = createMiddleDoubleClickDetector({ onTrigger, maxIntervalMs: 500 });

  detector.sample({ now: 0, down: true, pressed: true, point: { x: 200, y: 200 } });
  detector.sample({ now: 80, down: false, pressed: false, point: { x: 202, y: 201 } });
  expect(onTrigger).not.toHaveBeenCalled();

  detector.sample({ now: 240, down: true, pressed: true, point: { x: 204, y: 203 } });
  expect(onTrigger).not.toHaveBeenCalled();
  detector.sample({ now: 310, down: false, pressed: false, point: { x: 204, y: 203 } });
  expect(onTrigger).toHaveBeenCalledTimes(1);

  // A third click right after starts a fresh sequence instead of triggering twice.
  detector.sample({ now: 450, down: true, pressed: true, point: { x: 204, y: 203 } });
  detector.sample({ now: 520, down: false, pressed: false, point: { x: 204, y: 203 } });
  expect(onTrigger).toHaveBeenCalledTimes(1);
});

test("detects sub-poll clicks delivered via the pressed-since-last-poll bit", () => {
  const onTrigger = vi.fn();
  const detector = createMiddleDoubleClickDetector({ onTrigger, maxIntervalMs: 500 });

  detector.sample({ now: 100, down: false, pressed: true, point: { x: 100, y: 100 } });
  detector.sample({ now: 220, down: false, pressed: true, point: { x: 102, y: 100 } });
  expect(onTrigger).toHaveBeenCalledTimes(1);
});

test("ignores slow clicks, long presses, drags, bounces, and pre-held releases", () => {
  const onTrigger = vi.fn();
  const detector = createMiddleDoubleClickDetector({
    onTrigger, maxIntervalMs: 450, minIntervalMs: 40, maxHoldMs: 300, maxMovePx: 40,
  });

  // Pre-existing hold on start does not count when released.
  detector.reset(true);
  detector.sample({ now: 50, down: false, pressed: false, point: { x: 50, y: 50 } });

  // Slow interval (> 450ms) does not trigger, but updates the anchor for a quick follow-up.
  detector.sample({ now: 100, down: true, pressed: true, point: { x: 50, y: 50 } });
  detector.sample({ now: 160, down: false, pressed: false, point: { x: 50, y: 50 } });
  detector.sample({ now: 700, down: true, pressed: true, point: { x: 50, y: 50 } });
  detector.sample({ now: 760, down: false, pressed: false, point: { x: 50, y: 50 } });
  expect(onTrigger).not.toHaveBeenCalled();

  // Contact bounce (< 40ms) is ignored without clearing the valid first click.
  detector.sample({ now: 720, down: false, pressed: true, point: { x: 50, y: 50 } });
  expect(onTrigger).not.toHaveBeenCalled();

  // Long hold (> 300ms) invalidates the double-click sequence.
  detector.sample({ now: 850, down: true, pressed: true, point: { x: 50, y: 50 } });
  detector.sample({ now: 1200, down: false, pressed: false, point: { x: 50, y: 50 } });
  expect(onTrigger).not.toHaveBeenCalled();

  // Dragging far away while held (even if returning to origin) does not trigger.
  detector.sample({ now: 2000, down: true, pressed: true, point: { x: 100, y: 100 } });
  detector.sample({ now: 2060, down: false, pressed: false, point: { x: 100, y: 100 } });
  detector.sample({ now: 2200, down: true, pressed: true, point: { x: 100, y: 100 } });
  detector.sample({ now: 2230, down: true, pressed: false, point: { x: 250, y: 100 } });
  detector.sample({ now: 2260, down: false, pressed: false, point: { x: 100, y: 100 } });
  expect(onTrigger).not.toHaveBeenCalled();

  // Clicking two distant points does not trigger.
  detector.sample({ now: 3000, down: true, pressed: true, point: { x: 100, y: 100 } });
  detector.sample({ now: 3060, down: false, pressed: false, point: { x: 100, y: 100 } });
  detector.sample({ now: 3200, down: true, pressed: true, point: { x: 220, y: 100 } });
  detector.sample({ now: 3260, down: false, pressed: false, point: { x: 220, y: 100 } });
  expect(onTrigger).not.toHaveBeenCalled();
});

test("persists and toggles middle-click shortcut settings via IPC", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentboard2-middle-click-"));
  try {
    const handlers = new Map<string, (event: unknown, value?: unknown) => unknown>();
    const ipcMain = { handle: (channel: string, fn: (event: unknown, value?: unknown) => unknown) => handlers.set(channel, fn) };
    const app = { getPath: () => dir };
    const assertRenderer = vi.fn();
    let active = false;
    const monitor = {
      start: vi.fn(() => { active = true; return true; }),
      stop: vi.fn(() => { active = false; }),
      isActive: () => active,
    };

    const installed = installMiddleClickShortcut({
      app, ipcMain, assertRenderer,
      channel: "agentboard2:board-middle-click",
      filename: "board-middle-click.json",
      action: () => {},
      createMonitor: () => monitor,
    });
    const handle = handlers.get("agentboard2:board-middle-click")!;
    expect(handle({})).toEqual({ enabled: true, active: true, supported: true });
    expect(monitor.start).toHaveBeenCalledTimes(1);

    expect(handle({}, false)).toEqual({ enabled: false, active: false, supported: true });
    expect(JSON.parse(readFileSync(join(dir, "board-middle-click.json"), "utf8"))).toEqual({ enabled: false });
    expect(monitor.stop).toHaveBeenCalledTimes(1);

    expect(() => handle({}, "invalid")).toThrow(/无效的快捷键设置/u);

    // Reloading respects the saved disabled setting.
    monitor.start.mockClear();
    installMiddleClickShortcut({
      app, ipcMain, assertRenderer,
      channel: "agentboard2:board-middle-click",
      filename: "board-middle-click.json",
      action: () => {},
      createMonitor: () => monitor,
    });
    expect(monitor.start).not.toHaveBeenCalled();
    expect(handlers.get("agentboard2:board-middle-click")!({})).toEqual({ enabled: false, active: false, supported: true });

    // Unsupported platform degrades cleanly.
    writeFileSync(join(dir, "unsupported.json"), JSON.stringify({ enabled: true }));
    installMiddleClickShortcut({
      app, ipcMain, assertRenderer,
      channel: "agentboard2:unsupported",
      filename: "unsupported.json",
      action: () => {},
      createMonitor: () => null,
    });
    const unsupported = handlers.get("agentboard2:unsupported")!;
    expect(unsupported({})).toEqual({ enabled: false, active: false, supported: false });
    expect(() => unsupported({}, true)).toThrow(/暂不支持/u);

    installed.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.runIf(process.platform === "win32")("Windows middle-click monitor starts and stops cleanly", () => {
  const monitor = createWindowsMiddleClickMonitor(() => {});
  expect(monitor).not.toBeNull();
  expect(monitor!.isActive()).toBe(false);
  expect(monitor!.start()).toBe(true);
  expect(monitor!.isActive()).toBe(true);
  monitor!.stop();
  expect(monitor!.isActive()).toBe(false);
});
