import { randomUUID } from "node:crypto";

export const chatBrowserPartition = "persist:agentboard2-chat-browser";
const attachMarker = "data:text/html,agentboard2-browser-attach-";

export function browserAddress(value) {
  if (typeof value !== "string" || value.length > 8192 || /[\u0000-\u001f\u007f]/u.test(value)) return;
  try {
    const url = new URL(value);
    if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password) return url.href;
  } catch { /* Invalid addresses are left in the address field for correction. */ }
}

const configured = new WeakSet();
const embedders = new WeakMap();
const pageResources = new Set(["http:", "https:", "ws:", "wss:", "blob:", "data:", "about:"]);

function permittedResource(url) {
  try { return pageResources.has(new URL(url).protocol); }
  catch { return false; }
}

export function prepareChatBrowser(host, value) {
  const address = browserAddress(value);
  const state = embedders.get(host);
  if (!address || !state) throw new Error("请输入有效的 HTTP 或 HTTPS 地址");
  const now = Date.now();
  for (const [token, request] of state.pending) if (request.expires <= now) state.pending.delete(token);
  const token = attachMarker + randomUUID();
  state.pending.set(token, { address, expires: now + 20000 });
  return token;
}

export function configureChatBrowserProfile(profile, allow = () => true) {
  if (!configured.has(profile)) {
    configured.add(profile);
    profile.setPermissionCheckHandler(() => false);
    profile.setPermissionRequestHandler((_guest, _permission, answer) => answer(false));
    profile.setDevicePermissionHandler(() => false);
    profile.on("will-download", (event) => event.preventDefault());
    profile.webRequest.onBeforeRequest((details, answer) => {
      const allowed = details.resourceType === "mainFrame" ? Boolean(browserAddress(details.url)) : permittedResource(details.url);
      answer({ cancel: !allowed || !allow(details.url) });
    });
  }
}

export function secureChatBrowserPage(page) {
  const check = (event) => {
    if (event.isMainFrame ? !browserAddress(event.url) : !permittedResource(event.url)) event.preventDefault();
  };
  page.on("will-frame-navigate", check);
  page.on("will-redirect", check);
  page.on("select-client-certificate", (event, _url, _certificates, answer) => {
    event.preventDefault();
    answer();
  });
}

export function installChatBrowser(host, profile) {
  const state = { pending: new Map(), admitted: undefined };
  embedders.set(host, state);
  configureChatBrowserProfile(profile);

  host.on("will-attach-webview", (event, preferences, params) => {
    const prepared = state.pending.get(params.src);
    state.pending.delete(params.src);
    const owner = host.getURL();
    if (!prepared || prepared.expires <= Date.now() || (preferences.partition ?? params.partition) !== chatBrowserPartition ||
        (owner !== "agentboard2://desktop" && !owner.startsWith("agentboard2://desktop/"))) {
      event.preventDefault();
      return;
    }
    delete preferences.preload;
    delete preferences.preloadURL;
    delete preferences.enableBlinkFeatures;
    delete params.preload;
    delete params.src;
    state.admitted = prepared;
    queueMicrotask(() => { if (state.admitted === prepared) state.admitted = undefined; });
    Object.assign(preferences, {
      session: profile,
      partition: chatBrowserPartition,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false,
      experimentalFeatures: false,
      plugins: false,
      devTools: false,
      disableDialogs: true,
      additionalArguments: [],
    });
  });

  host.on("did-attach-webview", (_event, page) => {
    const prepared = state.admitted;
    state.admitted = undefined;
    if (!prepared || page.session !== profile) {
      page.close();
      return;
    }
    const send = (type, details) => {
      if (!host.isDestroyed()) host.send("agentboard2:chat-browser-event", { pageId: page.id, type, ...details });
    };
    secureChatBrowserPage(page);
    let gestureAt = 0;
    page.on("before-mouse-event", (event, input) => {
      // A webview's mouse events do not bubble to the workspace window.
      if (input.button === "back") {
        event.preventDefault();
        if (input.type === "mouseUp") send("shortcut", { shortcut: { type: "keydown", key: "BrowserBack", code: "BrowserBack" } });
        return;
      }
      if (input.type === "mouseDown") gestureAt = Date.now();
    });
    page.setWindowOpenHandler(({ url, disposition, postBody }) => {
      const address = browserAddress(url);
      if (address && !postBody && (disposition === "foreground-tab" || disposition === "background-tab") &&
          Date.now() - gestureAt < 1000) {
        gestureAt = 0;
        send("popup", { url: address });
      }
      return { action: "deny" };
    });
    let switching = false;
    page.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && !input.isAutoRepeat && (input.key === "Enter" || input.key === " ")) gestureAt = Date.now();
      const { type, key, code, control: ctrlKey, alt: altKey, shift: shiftKey, meta: metaKey } = input;
      const closingSwitcher = switching && ((type === "keyUp" && (key === "Control" || (code === "Tab" && !ctrlKey))) ||
        (type === "keyDown" && key === "Escape"));
      const switchingTab = type === "keyDown" && ctrlKey && !altKey && !metaKey && code === "Tab";
      const selectingDigit = type === "keyDown" && altKey && !ctrlKey && !metaKey && !shiftKey && /^Digit[1-9]$/u.test(code);
      const steppingTab = type === "keyDown" && (ctrlKey || metaKey) && (shiftKey !== altKey) &&
        (code === "BracketLeft" || code === "BracketRight") && (!altKey || key === "[" || key === "]");
      const back = type === "keyDown" && !ctrlKey && !metaKey && !shiftKey &&
        (key === "BrowserBack" || (altKey && key === "ArrowLeft"));
      if (back || closingSwitcher || switchingTab || selectingDigit || steppingTab) {
        event.preventDefault();
        switching = switchingTab;
        send("shortcut", { shortcut: { type: type.toLowerCase(), key, code, ctrlKey, altKey, shiftKey, metaKey, repeat: input.isAutoRepeat } });
        return;
      }
      if (input.type !== "keyDown" || input.isAutoRepeat || input.alt || input.shift || (!input.control && !input.meta)) return;
      const letter = key.toLowerCase();
      if (letter === "l" || letter === "w" || letter === "r") {
        event.preventDefault();
        if (letter === "r") page.reload();
        else send(letter === "l" ? "address" : "close");
      }
    });
    page.on("blur", () => { switching = false; });
    void page.loadURL(prepared.address).catch(() => {});
  });
}
