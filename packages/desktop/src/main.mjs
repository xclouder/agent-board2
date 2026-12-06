import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, net, protocol, shell } from "electron";
import { desktopUpdates } from "./updates.mjs";

const appUrl = "agentboard2://desktop";
const repoApp = fileURLToPath(new URL("../../app/dist", import.meta.url));
const bundledDaemon = fileURLToPath(new URL("../dist/daemon.cjs", import.meta.url));
const home = process.env.AGENTBOARD2_HOME || join(homedir(), ".agentboard2");
const pairingLink = (args) => args.find((arg) => arg.length <= 16_384 &&
  (arg.startsWith("agentboard2://pair#offer=") || arg.startsWith("agentboard2://group#invite=")));
let pendingPairing = pairingLink(process.argv);
const ownsInstance = !app.isPackaged || process.env.AGENTBOARD2_TEST_DESKTOP || app.requestSingleInstanceLock();
if (!ownsInstance) app.quit();

protocol.registerSchemesAsPrivileged([{
  scheme: "agentboard2",
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}]);

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 860,
    minHeight: 560,
    backgroundColor: "#f5f6fa",
    autoHideMenuBar: true,
    title: "AgentBoard2",
    webPreferences: {
      preload: fileURLToPath(new URL("./preload.cjs", import.meta.url)),
      contextIsolation: true,
      sandbox: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  void window.loadURL(appUrl);
  return window;
}

async function findDaemon() {
  try {
    const saved = JSON.parse(await readFile(join(home, "connection.json"), "utf8"));
    if (!Number.isSafeInteger(saved.pid) || saved.pid <= 0 || !saved.direct) return undefined;
    process.kill(saved.pid, 0);
    const snapshot = await daemonRequest(saved.direct).catch(() => undefined);
    if (snapshot?.host?.id) return { ...saved, snapshot };
  } catch (error) {
    if (!["ENOENT", "ESRCH"].includes(error.code)) throw error;
  }
  return undefined;
}

function daemonRequest({ url, token }, method, params = {}) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== "ws:" || endpoint.hostname !== "127.0.0.1" || endpoint.pathname !== "/ws") {
    return Promise.reject(new Error("本机 daemon 地址无效"));
  }
  return new Promise((done, fail) => {
    const socket = new WebSocket(url);
    const timeout = setTimeout(() => finish(undefined, new Error("本机 daemon 无响应")), 1500);
    function finish(result, error) {
      clearTimeout(timeout);
      if (socket.readyState < 2) socket.close();
      if (error) fail(error);
      else done(result);
    }
    socket.onopen = () => socket.send(JSON.stringify({ id: 0, method: "auth", params: { token } }));
    socket.onmessage = ({ data }) => {
      try {
        const reply = JSON.parse(data);
        if (reply.error) finish(undefined, new Error(reply.error));
        else if (reply.id === 0 && reply.result?.host?.id && method) socket.send(JSON.stringify({ id: 1, method, params }));
        else if (reply.id === (method ? 1 : 0)) finish(reply.result);
      } catch (error) { finish(undefined, error); }
    };
    socket.onerror = socket.onclose = () => finish(undefined, new Error("无法连接本机 daemon"));
  });
}

let installingUpdate = false;
let upgradeRetry;
async function stopManagedDaemon(saved) {
  if (!saved?.managedByDesktop) return;
  await daemonRequest(saved.direct, "daemon.shutdown");
  await waitForDaemonExit(saved.pid);
}

async function waitForDaemonExit(pid) {
  for (let attempt = 0; attempt < 50; attempt++) {
    try { process.kill(pid, 0); }
    catch (error) { if (error.code === "ESRCH") return; throw error; }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error("本机 daemon 尚未退出，请稍后重试");
}

function supportsCurrentDesktop(snapshot) {
  return snapshot.capabilities?.providerSettings === true && snapshot.capabilities?.relaySettings === true &&
    snapshot.capabilities?.providerModels === true;
}

let daemonBuild;
async function ensureDaemon() {
  if (installingUpdate) throw new Error("正在安装应用更新");
  const daemonPath = app.isPackaged ? join(process.resourcesPath, "daemon.cjs") : bundledDaemon;
  const build = await (daemonBuild ??= readFile(daemonPath)
    .then((bytes) => createHash("sha256").update(bytes).digest("hex"))
    .catch((error) => { daemonBuild = undefined; throw error; }));
  const current = await findDaemon();
  if (current) {
    if (!current.managedByDesktop) {
      if (supportsCurrentDesktop(current.snapshot) && current.snapshot.rpc?.supported?.max === 2) return current;
      throw new Error("本机独立运行的 daemon 需要更新。请退出它后重新打开 AgentBoard2。");
    }
    if (current.snapshot.rpc?.localBuild === build && supportsCurrentDesktop(current.snapshot)) return current;
    try { await stopManagedDaemon(current); } catch {
      // Let active work finish before replacing the managed daemon.
      upgradeRetry ??= setTimeout(() => {
        upgradeRetry = undefined;
        if (!installingUpdate) void startDaemon().catch((error) => console.warn(error.message));
      }, 5000);
      throw new Error("本机正在使用旧版 daemon。Agent 和终端空闲后将自动更新。");
    }
  }
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const output = openSync(join(home, "daemon.log"), "a", 0o600);
  let spawnError;
  let child;
  try {
    child = spawn(process.execPath, [daemonPath], {
      env: { ...process.env, AGENTBOARD2_HOME: home, AGENTBOARD2_MANAGED_DAEMON: "1", AGENTBOARD2_MANAGED_BUILD: build, ELECTRON_RUN_AS_NODE: "1" },
      windowsHide: true,
      detached: true,
      stdio: ["ignore", output, output],
    });
    child.once("error", (error) => { spawnError = error; });
    child.unref();
  } finally {
    closeSync(output);
  }
  for (let attempt = 0; attempt < 60; attempt++) {
    const connection = await findDaemon();
    if (connection?.snapshot.rpc?.localBuild === build && supportsCurrentDesktop(connection.snapshot)) return connection;
    if (spawnError) throw spawnError;
    if (child.exitCode !== null) break;
    await new Promise((done) => setTimeout(done, 150));
  }
  throw new Error(`本机 daemon 无法启动。请查看 ${join(home, "daemon.log")}`);
}

function assertRenderer(event) {
  const sender = new URL(event.senderFrame?.url ?? "about:blank");
  if (sender.protocol !== "agentboard2:" || sender.hostname !== "desktop" ||
      event.senderFrame !== event.sender.mainFrame) throw new Error("Untrusted renderer");
}

let daemonOperation = Promise.resolve();
function withDaemon(action) {
  const next = daemonOperation.then(action);
  daemonOperation = next.catch(() => {});
  return next;
}

function startDaemon() { return withDaemon(async () => (await ensureDaemon()).direct); }

function showPairing(link) {
  if (!link) return;
  pendingPairing = link;
  if (!app.isReady()) return;
  const window = BrowserWindow.getAllWindows()[0] ?? createWindow();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  window.webContents.send("agentboard2:pairing-link");
}

app.on("second-instance", (_event, args) => showPairing(pairingLink(args)));
app.on("open-url", (event, url) => { event.preventDefault(); showPairing(pairingLink([url])); });

if (ownsInstance) void app.whenReady().then(() => {
  if (process.platform === "win32" && app.isPackaged && !process.env.AGENTBOARD2_TEST_DESKTOP) {
    app.setAsDefaultProtocolClient("agentboard2");
  }
  const assets = app.isPackaged ? join(process.resourcesPath, "app") : repoApp;
  protocol.handle("agentboard2", (request) => {
    const url = new URL(request.url);
    if (url.hostname !== "desktop") return new Response(null, { status: 404 });
    const pathname = decodeURIComponent(url.pathname);
    const file = resolve(assets, "." + (pathname === "/" || pathname === "" ? "/index.html" : pathname));
    const within = relative(assets, file);
    if (!within || isAbsolute(within) || within.startsWith("..")) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  ipcMain.handle("agentboard2:local", (event) => {
    assertRenderer(event);
    return startDaemon();
  });
  ipcMain.handle("agentboard2:relay", (event, settings) => {
    assertRenderer(event);
    return withDaemon(async () => {
      let saved = await ensureDaemon();
      if (!saved.snapshot.capabilities?.relaySettings) throw new Error("本机 daemon 版本过旧，请更新后重试");
      if (settings !== undefined) {
        if (!saved.managedByDesktop) throw new Error("请通过启动命令配置独立运行的 daemon");
        await daemonRequest(saved.direct, "relay.configure", settings);
        await waitForDaemonExit(saved.pid);
        saved = await ensureDaemon();
      }
      return daemonRequest(saved.direct, "relay.settings");
    });
  });
  ipcMain.handle("agentboard2:pairing-link", (event) => {
    assertRenderer(event);
    const link = pendingPairing;
    pendingPairing = undefined;
    return link;
  });
  ipcMain.handle("agentboard2:folder", async (event) => {
    assertRenderer(event);
    const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
    return result.filePaths[0] ?? null;
  });
  const broadcast = (channel, value) => {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, value);
  };
  const updates = desktopUpdates(app, (value) => broadcast("agentboard2:update-state", value), async () => {
    installingUpdate = true;
    try { await withDaemon(async () => stopManagedDaemon(await findDaemon())); }
    catch (error) { installingUpdate = false; throw error; }
  });
  const updateMethods = new Map([
    ["status", updates.status], ["check", updates.check], ["download", updates.download], ["install", updates.install],
  ]);
  ipcMain.handle("agentboard2:update", (event, action) => {
    assertRenderer(event);
    const method = updateMethods.get(action);
    if (!method) throw new Error("Unsupported update action");
    return method();
  });
  ipcMain.handle("agentboard2:external", (event, address) => {
    assertRenderer(event);
    const url = new URL(address);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("Unsupported URL");
    return shell.openExternal(url.href);
  });
  createWindow();
  if (app.isPackaged && !process.env.AGENTBOARD2_TEST_DESKTOP) {
    const check = setTimeout(() => void updates.check(), 12_000);
    app.once("will-quit", () => clearTimeout(check));
  }
  if (!globalShortcut.register("Ctrl+Shift+I", () => {
    const window = BrowserWindow.getAllWindows()[0] ?? createWindow();
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    const open = () => window.webContents.send("agentboard2:new-task");
    if (window.webContents.isLoadingMainFrame() || !window.webContents.getURL()) window.webContents.once("did-finish-load", open);
    else open();
  })) console.warn("Ctrl+Shift+I is already registered on this host");
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("will-quit", () => {
  clearTimeout(upgradeRetry);
  globalShortcut.unregisterAll();
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
