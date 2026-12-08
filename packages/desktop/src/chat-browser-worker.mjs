import { randomUUID } from "node:crypto";
import { app, BrowserWindow, session } from "electron";
import { browserAddress, configureChatBrowserProfile, secureChatBrowserPage } from "./chat-browser.mjs";

const pages = new Map();
const profiles = new Map();
const daemonPort = process.env.AGENTBOARD2_BROWSER_DAEMON_PORT;
const allow = (address) => {
  const url = new URL(address);
  const port = url.port || (["https:", "wss:"].includes(url.protocol) ? "443" :
    ["http:", "ws:"].includes(url.protocol) ? "80" : "");
  return !daemonPort || daemonPort !== port;
};

app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});
process.once("disconnect", () => app.quit());

function navigate(record, requested) {
  const candidate = browserAddress(requested);
  if (!candidate || !allow(candidate)) throw new Error("无法打开此网页地址");
  const address = new URL(candidate);
  if (address.hostname === "0.0.0.0") address.hostname = "127.0.0.1";
  if (address.hostname === "[::]") address.hostname = "[::1]";
  const url = address.href;
  record.url = url;
  record.error = undefined;
  record.popup = undefined;
  void record.view.webContents.loadURL(url).catch((failure) => {
    if (!record.view.isDestroyed() && failure.code !== "ERR_ABORTED") record.error = "无法加载网页";
  });
}

function handleInput(record, events) {
  const page = record.view.webContents;
  const send = (command, details) => page.debugger.sendCommand(command, details);
  return (async () => {
    for (const event of events) {
      if (event.kind === "text") { await send("Input.insertText", { text: event.text }); continue; }
      if (event.kind === "key") {
        const { type, key, code, modifiers, text, repeat, keyCode } = event;
        const command = modifiers & (2 | 4);
        const letter = key.toLowerCase();
        const insert = letter === "insert" || code === "Insert" || keyCode === 45;
        const remove = letter === "delete" || code === "Delete" || keyCode === 46;
        const clipboard = ["c", "v", "x"].includes(letter) || ["KeyC", "KeyV", "KeyX"].includes(code) ||
          [67, 86, 88].includes(keyCode);
        if ((command && (clipboard || insert)) || ((modifiers & 8) && (insert || remove))) continue;
        if (type === "keyDown" && (key === "Enter" || key === " ")) record.gesture = Date.now();
        await send("Input.dispatchKeyEvent", {
          type, key, code, modifiers, autoRepeat: repeat, windowsVirtualKeyCode: keyCode,
          ...(text && type === "keyDown" && { text }),
        });
        continue;
      }
      const { x, y, modifiers, buttons } = event;
      if (x > record.width || y > record.height) continue;
      if (event.kind === "wheel") {
        await send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, modifiers, buttons, deltaX: event.deltaX, deltaY: event.deltaY });
      } else {
        if (event.type === "mousePressed") record.gesture = Date.now();
        await send("Input.dispatchMouseEvent", { type: event.type, x, y, modifiers, buttons, button: event.button, clickCount: event.clickCount });
      }
    }
  })();
}

function profileFor(owner) {
  let profile = profiles.get(owner);
  if (!profile) {
    profile = session.fromPartition("chat-browser-" + randomUUID());
    configureChatBrowserProfile(profile, allow);
    profiles.set(owner, profile);
  }
  return profile;
}

function renewPainting(record) {
  const web = record.view.webContents;
  clearTimeout(record.stopPaint);
  if (!web.isPainting()) {
    web.startPainting();
    web.invalidate();
  }
  record.stopPaint = setTimeout(() => {
    if (!record.view.isDestroyed()) web.stopPainting();
  }, 1500);
  record.stopPaint.unref();
}

async function openPage({ pageId, owner, width, height, url }) {
  if (!browserAddress(url) || !allow(url)) throw new Error("无法打开此网页地址");
  if (pages.has(pageId) || pages.size >= 16 || [...pages.values()].filter((page) => page.owner === owner).length >= 8) {
    throw new Error("主机浏览器标签页已满");
  }
  const profile = profileFor(owner);
  const view = new BrowserWindow({
    show: false, width, height, useContentSize: true, frame: false, focusable: false, fullscreenable: false, skipTaskbar: true,
    webPreferences: { session: profile, offscreen: true, backgroundThrottling: false, sandbox: true,
      contextIsolation: true, nodeIntegration: false, webviewTag: false, webSecurity: true, disableDialogs: true,
      navigateOnDragDrop: false },
  });
  const web = view.webContents;
  web.setAudioMuted(true);
  const record = { owner, view, width, height, url, sequence: 0, timestamp: 0, gesture: 0, popupSequence: 0 };
  pages.set(pageId, record);
  view.once("closed", () => {
    clearTimeout(record.stopPaint);
    if (pages.get(pageId) === record) pages.delete(pageId);
    if (![...pages.values()].some((page) => page.owner === owner)) {
      profiles.delete(owner);
      void Promise.allSettled([profile.clearStorageData(), profile.clearCache(), profile.closeAllConnections()]);
    }
  });
  secureChatBrowserPage(web);
  web.setWindowOpenHandler(({ url: target, disposition, postBody }) => {
    const address = browserAddress(target);
    if (address && allow(address) && !postBody && (disposition === "foreground-tab" || disposition === "background-tab") &&
        Date.now() - record.gesture < 1000) {
      record.gesture = 0;
      record.popup = { url: address, id: ++record.popupSequence };
    }
    return { action: "deny" };
  });
  web.on("did-start-loading", () => { record.error = undefined; });
  web.on("did-fail-load", (_event, code, detail, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) record.error = "无法加载网页（" + detail + "）";
  });
  web.on("render-process-gone", () => { record.error = "网页进程已关闭"; });
  web.on("paint", (_event, _dirty, image) => {
    const now = Date.now();
    if (image.isEmpty() || now - record.timestamp < 65) return;
    record.timestamp = now;
    const size = image.getSize();
    const scaled = size.width !== record.width || size.height !== record.height
      ? image.resize({ width: record.width, height: record.height }) : image;
    const png = scaled.toPNG();
    const imageType = png.length <= 320 * 1024 ? "png" : "jpeg";
    const bytes = imageType === "png" ? png : scaled.toJPEG(86);
    if (!record.buffer?.equals(bytes)) {
      record.buffer = bytes;
      record.imageType = imageType;
      record.sequence++;
    }
  });
  web.setFrameRate(12);
  try {
    // Give the debugger a renderer before installing handlers, without loading any host content.
    await web.loadURL("about:blank");
    if (view.isDestroyed()) return;
    web.debugger.attach("1.3");
    await web.debugger.sendCommand("Page.setInterceptFileChooserDialog", { enabled: true });
    await web.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(window, 'print', { value: () => {}, configurable: false, writable: false })" });
    if (!view.isDestroyed()) { renewPainting(record); navigate(record, url); }
  } catch (error) {
    if (!view.isDestroyed()) view.destroy();
    throw error;
  }
}

async function handle(input) {
  if (input.action === "open") { await openPage(input); return {}; }
  const record = pages.get(input.pageId);
  if (input.action === "close") { record?.view.destroy(); return {}; }
  if (!record || record.view.isDestroyed()) throw new Error("主机浏览器标签页已关闭");
  const { view } = record;
  const web = view.webContents;
  const history = web.navigationHistory;
  if (input.action === "frame") {
    renewPainting(record);
    const url = browserAddress(web.getURL()) ?? record.url;
    const title = web.getTitle().replace(/[\u0000-\u001f\u007f]/gu, "").slice(0, 140);
    return { frame: { sequence: record.sequence,
      ...(record.sequence > input.after && { image: record.buffer.toString("base64"), imageType: record.imageType }),
      width: record.width, height: record.height, back: history.canGoBack(), forward: history.canGoForward(),
      loading: web.isLoadingMainFrame(), url, title, error: record.error, popup: record.popup } };
  }
  if (input.action === "resize") {
    if (record.width !== input.width || record.height !== input.height) {
      record.width = input.width;
      record.height = input.height;
      view.setContentSize(input.width, input.height);
    }
  } else if (input.action === "navigate") navigate(record, input.url);
  else if (input.action === "input") await handleInput(record, input.input);
  else if (input.action === "command") {
    if (input.command === "stop") web.stop();
    else if (input.command === "reload") web.reload();
    else if (input.command === "back" && history.canGoBack()) history.goBack();
    else if (input.command === "forward" && history.canGoForward()) history.goForward();
  }
  return {};
}

void app.whenReady().then(() => {
  process.on("message", ({ id, input }) => {
    void handle(input).then(
      (value) => { if (process.connected) process.send({ id, value }); },
      (error) => { if (process.connected) process.send({ id, error: error instanceof Error ? error.message : String(error) }); },
    );
  });
  process.send({ ready: true });
});
