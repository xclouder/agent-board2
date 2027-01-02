const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("agentboard2", {
  video: {
    open: (id, size, mime) => ipcRenderer.invoke("agentboard2:video-open", id, size, mime),
    close: (id) => ipcRenderer.send("agentboard2:video-close", id),
    reply: (id, request, data) => ipcRenderer.send("agentboard2:video-reply", id, request, data),
    addListener: (_, listener) => {
      const handle = (_, event) => listener(event);
      ipcRenderer.on("agentboard2:video-read", handle);
      return { remove: () => ipcRenderer.removeListener("agentboard2:video-read", handle) };
    },
  },
  loginStart: enabled => ipcRenderer.invoke("agentboard2:login-start", enabled),
  account: (action,value) => ipcRenderer.invoke("agentboard2:account",action,value),
  localConnection: workspace => ipcRenderer.invoke("agentboard2:local",workspace),
  openSkills: () => ipcRenderer.invoke("agentboard2:open-skills"),
  pickFolder: () => ipcRenderer.invoke("agentboard2:folder"),
  writeClipboardText: (text) => ipcRenderer.invoke("agentboard2:clipboard-text", text),
  exportReply: (request) => ipcRenderer.invoke("agentboard2:export-reply", request),
  openExternal: (url) => ipcRenderer.invoke("agentboard2:external", url),
  openPortPreview: (request) => ipcRenderer.invoke("agentboard2:open-port-preview", request),
  revokePortPreviews: (serverId) => ipcRenderer.invoke("agentboard2:revoke-port-previews", serverId),
  chatBrowserPartition: "persist:agentboard2-chat-browser",
  prepareChatBrowser: (url) => ipcRenderer.invoke("agentboard2:prepare-chat-browser", url),
  onChatBrowserEvent: (listener) => {
    const handler = (_event, details) => listener(details);
    ipcRenderer.on("agentboard2:chat-browser-event", handler);
    return () => ipcRenderer.removeListener("agentboard2:chat-browser-event", handler);
  },
  workspaceNativeFile: (request) => ipcRenderer.invoke("agentboard2:workspace-native-file", request),
  workspaceDownload: (request) => ipcRenderer.invoke("agentboard2:workspace-download", request),
  update: (action) => ipcRenderer.invoke("agentboard2:update", action),
  hideQuickAsk: () => ipcRenderer.send("agentboard2:hide-ask"),
  openQuickAsk: () => ipcRenderer.invoke("agentboard2:quick-ask"),
  askShortcut: (value) => ipcRenderer.invoke("agentboard2:ask-shortcut", value),
  boardShortcut: (value) => ipcRenderer.invoke("agentboard2:board-shortcut", value),
  boardMiddleClick: (enabled) => ipcRenderer.invoke("agentboard2:board-middle-click", enabled),
  onOpenBoard: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("agentboard2:open-board", handler);
    return () => ipcRenderer.removeListener("agentboard2:open-board", handler);
  },
  onNavigateBack: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("agentboard2:navigate-back", handler);
    return () => ipcRenderer.removeListener("agentboard2:navigate-back", handler);
  },
  onNewTask: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("agentboard2:new-task", handler);
    return () => ipcRenderer.removeListener("agentboard2:new-task", handler);
  },
  onUpdate: (listener) => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on("agentboard2:update-state", handler);
    return () => ipcRenderer.removeListener("agentboard2:update-state", handler);
  },
});
