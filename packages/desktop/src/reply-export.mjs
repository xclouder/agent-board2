import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { app, BrowserWindow, clipboard } from "electron";
import { replyDocument } from "./reply-document.mjs";

const run = promisify(execFile);

export async function copyFileToClipboard(path) {
  if (process.platform === "win32") {
    // FileDropList puts CF_HDROP on the clipboard so Explorer and chat apps receive a file.
    const script = `$ErrorActionPreference = 'Stop'
      Add-Type -AssemblyName System.Windows.Forms
      $files = New-Object System.Collections.Specialized.StringCollection
      [void]$files.Add($env:AGENTBOARD2_EXPORT)
      [System.Windows.Forms.Clipboard]::SetFileDropList($files)`;
    await run(join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-STA", "-Command", script],
      { windowsHide: true, timeout: 10000, env: { ...process.env, AGENTBOARD2_EXPORT: path } });
  } else if (process.platform === "darwin") {
    await run("/usr/bin/osascript", ["-e", "on run argv\nset the clipboard to (POSIX file (item 1 of argv))\nend run", path],
      { timeout: 10000 });
  } else {
    clipboard.writeBuffer("text/uri-list", Buffer.from(pathToFileURL(path).href + "\r\n"));
  }
}

async function renderDocument(owner, html, format) {
  if (format === "html") return html;
  const window = new BrowserWindow({
    parent: BrowserWindow.fromWebContents(owner), show: false, width: 860, height: 800, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: format === "png" },
  });
  const page = window.webContents;
  const timeout = setTimeout(() => { if (!window.isDestroyed()) window.destroy(); }, 30000);
  try {
    await window.loadURL("data:text/html;charset=utf-8;base64," + Buffer.from(html).toString("base64"));
    if (format === "pdf") return await page.printToPDF({ printBackground: true, preferCSSPageSize: true });

    // Capture the document beyond the viewport, independent of the main window and OS zoom.
    const cdp = page.debugger;
    cdp.attach();
    await cdp.sendCommand("Emulation.setDeviceMetricsOverride", {
      width: 860, height: 800, deviceScaleFactor: 1, mobile: false,
    });
    const height = await page.executeJavaScript("document.fonts.ready.then(() => document.body.offsetHeight)");
    if (height > 32000) throw new Error("回复过长，无法生成单张图片，请导出 PDF 或 HTML");
    const { data } = await cdp.sendCommand("Page.captureScreenshot", {
      format: "png", captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: 860, height, scale: height > 8000 ? 1 : 2 },
    });
    return Buffer.from(data, "base64");
  } finally {
    clearTimeout(timeout);
    if (!window.isDestroyed()) window.destroy();
  }
}

export async function exportReply(owner, request) {
  const html = replyDocument(request);
  const data = await renderDocument(owner, html, request.format);
  const directory = app.getPath("downloads");
  await mkdir(directory, { recursive: true });
  const stamp = new Date().toLocaleDateString("sv-SE");
  const path = join(directory, `问答-${stamp}-${randomUUID().slice(0, 8)}.${request.format}`);
  await writeFile(path, data, { flag: "wx", mode: 0o600 });
  try {
    await copyFileToClipboard(path);
    return { path, copied: true };
  } catch {
    return { path, copied: false };
  }
}
