import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const vkMiddleButton = 0x04;
const defaultPollMs = 16;

let cachedWin32;

function loadKoffi() {
  const require = createRequire(import.meta.url);
  if (process.resourcesPath && !process.defaultApp) {
    try { return createRequire(join(process.resourcesPath, "package.json"))("koffi"); }
    catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
  }
  return require("koffi");
}

function win32Api() {
  if (cachedWin32) return cachedWin32;
  const koffi = loadKoffi();
  const user32 = koffi.load("user32.dll");
  const kernel32 = koffi.load("kernel32.dll");
  koffi.struct("AgentBoard2MousePoint", { x: "long", y: "long" });
  cachedWin32 = {
    getAsyncKeyState: user32.func("int16_t __stdcall GetAsyncKeyState(int vKey)"),
    getDoubleClickTime: user32.func("uint32_t __stdcall GetDoubleClickTime()"),
    getCursorPos: user32.func("int __stdcall GetCursorPos(_Out_ AgentBoard2MousePoint *lpPoint)"),
    getForegroundWindow: user32.func("intptr_t __stdcall GetForegroundWindow()"),
    getWindowThreadProcessId: user32.func("uint32_t __stdcall GetWindowThreadProcessId(intptr_t hWnd, void *lpdwProcessId)"),
    getCurrentThreadId: kernel32.func("uint32_t __stdcall GetCurrentThreadId()"),
    attachThreadInput: user32.func("int __stdcall AttachThreadInput(uint32_t idAttach, uint32_t idAttachTo, int fAttach)"),
    bringWindowToTop: user32.func("int __stdcall BringWindowToTop(intptr_t hWnd)"),
    setForegroundWindow: user32.func("int __stdcall SetForegroundWindow(intptr_t hWnd)"),
  };
  return cachedWin32;
}

export function focusWindowNative(window) {
  if (process.platform !== "win32" || !window || window.isDestroyed() || window.isFocused()) return;
  try {
    const api = win32Api();
    const handle = window.getNativeWindowHandle();
    const hwnd = handle.length >= 8 ? handle.readBigInt64LE(0) : BigInt(handle.readInt32LE(0));
    if (!hwnd) return;
    const foreground = api.getForegroundWindow();
    const fgThread = foreground ? api.getWindowThreadProcessId(foreground, null) : 0;
    const currentThread = api.getCurrentThreadId();
    const attached = fgThread && fgThread !== currentThread ? api.attachThreadInput(fgThread, currentThread, 1) : 0;
    try {
      api.bringWindowToTop(hwnd);
      api.setForegroundWindow(hwnd);
    } finally {
      if (attached) api.attachThreadInput(fgThread, currentThread, 0);
    }
  } catch { /* Best-effort native foreground activation. */ }
}

export function createMiddleDoubleClickDetector({
  onTrigger,
  maxIntervalMs = 500,
  minIntervalMs = 40,
  maxHoldMs = 350,
  maxMovePx = 48,
}) {
  let wasDown = false;
  let pressStart = null;
  let firstClick = null;

  const movedTooFar = (a, b) => Boolean(a && b && Math.hypot(b.x - a.x, b.y - a.y) > maxMovePx);

  function completeClick(pressedAt, releasedAt, startPoint, endPoint, dragged = false) {
    if (dragged || releasedAt - pressedAt > maxHoldMs || movedTooFar(startPoint, endPoint)) {
      firstClick = null;
      return;
    }
    const anchor = startPoint ?? endPoint;
    if (firstClick) {
      const interval = pressedAt - firstClick.pressedAt;
      if (interval < minIntervalMs) return;
      if (interval <= maxIntervalMs && !movedTooFar(firstClick.point, anchor)) {
        firstClick = null;
        onTrigger();
        return;
      }
    }
    firstClick = { pressedAt, point: anchor };
  }

  return {
    reset(down = false) {
      wasDown = Boolean(down);
      pressStart = null;
      firstClick = null;
    },
    sample({ now, down, pressed = false, point }) {
      if (!wasDown && down) {
        wasDown = true;
        pressStart = { at: now, point, dragged: false };
        return;
      }
      if (wasDown && down) {
        if (pressStart && !pressStart.dragged && movedTooFar(pressStart.point, point)) {
          pressStart.dragged = true;
        }
        return;
      }
      if (wasDown && !down) {
        wasDown = false;
        const start = pressStart;
        pressStart = null;
        if (start) completeClick(start.at, now, start.point, point, start.dragged);
        return;
      }
      if (pressed) {
        completeClick(now, now, point, point, false);
      }
    },
  };
}

export function createWindowsMiddleClickMonitor(action, options = {}) {
  if (process.platform !== "win32") return null;
  let api;
  try { api = win32Api(); }
  catch (error) {
    console.warn("Middle click shortcut unavailable", error);
    return null;
  }
  const systemDoubleClick = api.getDoubleClickTime();
  const maxIntervalMs = options.maxIntervalMs ?? Math.min(Math.max(systemDoubleClick || 500, 300), 600);
  const pollMs = options.pollMs ?? defaultPollMs;
  const detector = createMiddleDoubleClickDetector({
    ...options,
    maxIntervalMs,
    onTrigger: () => {
      try { action(); }
      catch (error) { console.warn("Middle click shortcut action failed", error); }
    },
  });
  const cursor = { x: 0, y: 0 };
  let timer;
  let lastDown = false;

  function readPoint() {
    return api.getCursorPos(cursor) ? { x: cursor.x, y: cursor.y } : undefined;
  }

  function poll() {
    const state = api.getAsyncKeyState(vkMiddleButton);
    const down = (state & 0x8000) !== 0;
    const pressed = (state & 0x0001) !== 0;
    const point = (down || pressed || lastDown) ? readPoint() : undefined;
    lastDown = down;
    detector.sample({ now: Date.now(), down, pressed, point });
  }

  return {
    start() {
      if (timer) return true;
      const initial = api.getAsyncKeyState(vkMiddleButton);
      lastDown = (initial & 0x8000) !== 0;
      detector.reset(lastDown);
      timer = setInterval(poll, pollMs);
      timer.unref?.();
      return true;
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
      lastDown = false;
      detector.reset(false);
    },
    isActive() {
      return Boolean(timer);
    },
  };
}

export function installMiddleClickShortcut({ app, ipcMain, assertRenderer, channel, filename, action, createMonitor = createWindowsMiddleClickMonitor }) {
  const path = join(app.getPath("userData"), filename);
  const monitor = createMonitor(action);
  const supported = Boolean(monitor);
  let enabled = supported;

  try {
    const saved = JSON.parse(readFileSync(path, "utf8")).enabled;
    if (typeof saved === "boolean") enabled = supported && saved;
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("Invalid middle click shortcut settings", filename, error);
  }

  if (supported && enabled) {
    try { monitor.start(); }
    catch (error) { console.warn("Failed to start middle click shortcut", error); }
  }

  ipcMain.handle(channel, (event, next) => {
    assertRenderer(event);
    if (next !== undefined) {
      if (typeof next !== "boolean") throw new Error("无效的快捷键设置");
      if (next && !supported) throw new Error("当前系统暂不支持全局鼠标中键监听");
      if (next !== enabled || (next && !monitor.isActive())) {
        const wasActive = Boolean(monitor?.isActive());
        if (next) monitor.start();
        else monitor?.stop();
        try { writeFileSync(path, JSON.stringify({ enabled: next })); }
        catch (error) {
          if (wasActive) monitor?.start();
          else monitor?.stop();
          throw error;
        }
        enabled = next;
      }
    }
    return { enabled, active: Boolean(monitor?.isActive()), supported };
  });

  return {
    stop() { monitor?.stop(); },
  };
}
