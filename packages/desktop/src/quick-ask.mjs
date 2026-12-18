import { app, BrowserWindow, globalShortcut, ipcMain, screen } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

let popup;

export function mainWindow() {
  return BrowserWindow.getAllWindows().find(win => win !== popup && !win.getParentWindow());
}

export function installQuickAsk(appUrl, assertRenderer) {
  const path = join(app.getPath("userData"), "quick-ask.json");
  let shortcut = "Ctrl+Shift+Space";
  let registered = false;
  const valid = value => typeof value === "string" && (!value ||
    /^(?:(?:Ctrl|Alt|Shift|Super)\+){1,4}(?:Space|[A-Z0-9]|F(?:[1-9]|1[0-2]))$/.test(value));
  try {
    const saved = JSON.parse(readFileSync(path, "utf8")).shortcut;
    if (valid(saved)) shortcut = saved;
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("Invalid quick ask settings", error);
  }

  function show() {
    if (!popup) {
      popup = new BrowserWindow({
        title: "快速问答", width: 680, height: 460, minWidth: 400, minHeight: 320,
        alwaysOnTop: true, autoHideMenuBar: true, show: false, backgroundColor: "#ffffff",
        webPreferences: { preload: fileURLToPath(new URL("./preload.cjs", import.meta.url)), contextIsolation: true, sandbox: true },
      });
      const win = popup;
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", event => event.preventDefault());
      const parent = mainWindow();
      const dispose = () => { if (!win.isDestroyed()) win.close(); };
      parent?.once("closed", dispose);
      win.once("closed", () => { parent?.removeListener("closed", dispose); popup = undefined; });
      void win.loadURL(appUrl + "/#quick-ask");
    }
    if (popup.isMinimized()) popup.restore();
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const [width, height] = popup.getSize();
    popup.setPosition(area.x + Math.round((area.width - width) / 2), area.y + Math.round((area.height - height) / 2));
    popup.show();
    popup.focus();
  }

  function register(key) {
    if (globalShortcut.isRegistered(key) || !globalShortcut.register(key, show)) {
      throw new Error("快捷键已被占用或系统不支持，请换一个组合");
    }
  }
  if (shortcut) {
    try { register(shortcut); registered = true; }
    catch (error) { console.warn(error.message); }
  }
  ipcMain.on("agentboard2:hide-ask", event => {
    assertRenderer(event);
    if (event.sender === popup?.webContents) popup.hide();
  });
  ipcMain.handle("agentboard2:quick-ask", event => { assertRenderer(event); show(); });
  ipcMain.handle("agentboard2:ask-shortcut", (event, next) => {
    assertRenderer(event);
    if (next !== undefined && (next !== shortcut || !registered)) {
      if (!valid(next)) throw new Error("无效的快捷键组合");
      if (next) register(next);
      try { writeFileSync(path, JSON.stringify({ shortcut: next })); }
      catch (error) { if (next) globalShortcut.unregister(next); throw error; }
      if (registered) globalShortcut.unregister(shortcut);
      registered = !!next;
      shortcut = next;
    }
    return { shortcut, registered };
  });
}
