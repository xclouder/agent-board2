import updaterPackage from "electron-updater";

const repository = "xclouder/agent-board2";

export async function findWindowsUpdate(fetcher = fetch) {
  const response = await fetcher(`https://api.github.com/repos/${repository}/releases?per_page=100`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "AgentBoard2" },
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`GitHub 更新检查失败 (HTTP ${response.status})`);
  const releases = await response.json();
  return releases.filter(({ tag_name: tag, draft, prerelease, assets }) =>
    !draft && !prerelease && /^v\d+\.\d+\.\d+$/u.test(tag) &&
    assets?.some(({ name }) => name === "latest.yml") &&
    assets.some(({ name }) => name === `AgentBoard2-${tag.slice(1)}-x64-setup.exe`))
    .sort((a, b) => b.tag_name.localeCompare(a.tag_name, "en", { numeric: true }))[0]?.tag_name;
}

export function desktopUpdates(app, publish, beforeInstall) {
  const updater = updaterPackage.autoUpdater;
  let state = { kind: "idle", installed: app.getVersion() };
  function set(details) {
    state = { installed: app.getVersion(), ...details };
    publish(state);
  }
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.on("checking-for-update", () => set({ kind: "checking" }));
  updater.on("update-available", ({ version }) => set({ kind: "available", version }));
  updater.on("update-not-available", () => set({ kind: "current" }));
  updater.on("download-progress", ({ percent }) => set({ kind: "downloading", version: state.version, percent }));
  updater.on("update-downloaded", ({ version }) => set({ kind: "downloaded", version }));
  updater.on("error", (error) => set({ kind: "error", message: error.message }));

  async function check() {
    if (!app.isPackaged || process.platform !== "win32") {
      set({ kind: "error", message: "请在通过 Windows 安装器安装的版本中检查更新" });
      return state;
    }
    if (state.kind === "downloading" || state.kind === "downloaded") return state;
    set({ kind: "checking" });
    try {
      const tag = await findWindowsUpdate();
      if (!tag) set({ kind: "current" });
      else {
        updater.setFeedURL({ provider: "generic", url: `https://github.com/${repository}/releases/download/${tag}/` });
        await updater.checkForUpdates();
      }
    } catch (error) { set({ kind: "error", message: error.message }); }
    return state;
  }

  return {
    status: () => state,
    check,
    async download() {
      if (state.kind !== "available") return state;
      set({ kind: "downloading", version: state.version, percent: 0 });
      try { await updater.downloadUpdate(); } catch { /* The updater emits the same failure. */ }
      return state;
    },
    async install() {
      if (state.kind !== "downloaded") return state;
      try {
        await beforeInstall();
        updater.quitAndInstall(false, true);
      } catch (error) { set({ ...state, message: error.message }); }
      return state;
    },
  };
}
