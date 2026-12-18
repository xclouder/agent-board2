import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { BrowserWindow, session } from "electron";

// A one-document browser with no preload, app IPC, ambient cookies or network.
// Allow inline report logic (filters, charts) in a sandboxed opaque origin.
export async function previewReport(owner, path, title) {
  const profile = session.fromPartition("report-" + randomUUID(), { cache: false });
  const url = "https://report.invalid/index.html";
  profile.setPermissionCheckHandler(() => false);
  profile.setPermissionRequestHandler((_page, _permission, respond) => respond(false));
  profile.on("will-download", event => event.preventDefault());
  profile.webRequest.onBeforeRequest(({ url: address }, respond) => {
    respond({ cancel: address !== url && !address.startsWith("data:") });
  });
  profile.protocol.handle("https", request => {
    if (request.url !== url) return new Response(null, { status: 403 });
    return new Response(Readable.toWeb(createReadStream(path)), { headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'",
      "Cache-Control": "no-store",
    } });
  });
  const window = new BrowserWindow({
    parent: BrowserWindow.fromWebContents(owner), width: 1180, height: 820, show: false, title,
    webPreferences: { session: profile, nodeIntegration: false, contextIsolation: true, sandbox: true, devTools: false },
  });
  window.removeMenu();
  const page = window.webContents;
  page.setWindowOpenHandler(() => ({ action: "deny" }));
  page.on("will-navigate", event => event.preventDefault());
  page.on("page-title-updated", event => event.preventDefault());
  const close = () => { if (!window.isDestroyed()) window.destroy(); };
  owner.once("destroyed", close);
  window.once("closed", () => {
    owner.removeListener("destroyed", close);
    profile.protocol.unhandle("https");
  });
  try {
    await window.loadURL(url);
    window.show();
  } catch (error) {
    close();
    throw error;
  }
}
