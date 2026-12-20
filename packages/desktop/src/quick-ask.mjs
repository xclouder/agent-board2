import { BrowserWindow, ipcMain, screen } from "electron";
import { installGlobalShortcut } from "./global-shortcut.mjs";
import { fileURLToPath } from "node:url";

let popup;

export function mainWindow() {
  return BrowserWindow.getAllWindows().find(win => win !== popup && !win.getParentWindow());
}

export function installQuickAsk(appUrl, assertRenderer) {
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

  installGlobalShortcut(assertRenderer, "agentboard2:ask-shortcut", "quick-ask.json", "Ctrl+Shift+Space", show);
  ipcMain.on("agentboard2:hide-ask", event => {
    assertRenderer(event);
    if (event.sender === popup?.webContents) popup.hide();
  });
  ipcMain.handle("agentboard2:quick-ask", event => { assertRenderer(event); show(); });
}
