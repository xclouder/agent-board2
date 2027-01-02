import { app, globalShortcut, ipcMain } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function installGlobalShortcut(assertRenderer, channel, filename, defaultKey, action) {
  const path = join(app.getPath("userData"), filename);
  let shortcut = defaultKey;
  let registered = false;
  const valid = value => typeof value === "string" && (!value ||
    /^(?:(?:Ctrl|Alt|Shift|Super)\+){1,4}(?:Space|[A-Z0-9`=\[\]\\;',./-]|F(?:[1-9]|1[0-2]))$/.test(value));
  try {
    const saved = JSON.parse(readFileSync(path, "utf8")).shortcut;
    if (valid(saved)) shortcut = saved;
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("Invalid shortcut settings", filename, error);
  }

  function register(key) {
    if (globalShortcut.isRegistered(key) || !globalShortcut.register(key, action)) {
      throw new Error("快捷键已被占用或系统不支持，请换一个组合");
    }
  }
  if (shortcut) {
    try { register(shortcut); registered = true; }
    catch (error) { console.warn(error.message); }
  }
  ipcMain.handle(channel, (event, next) => {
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
