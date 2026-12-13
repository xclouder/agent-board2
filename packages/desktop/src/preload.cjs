const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("agentboard2", {
  localConnection: () => ipcRenderer.invoke("agentboard2:local"),
  relaySettings: (settings) => ipcRenderer.invoke("agentboard2:relay", settings),
  takePairingLink: () => ipcRenderer.invoke("agentboard2:pairing-link"),
  onPairingLink: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("agentboard2:pairing-link", handler);
    return () => ipcRenderer.removeListener("agentboard2:pairing-link", handler);
  },
  pickFolder: () => ipcRenderer.invoke("agentboard2:folder"),
  openExternal: (url) => ipcRenderer.invoke("agentboard2:external", url),
  update: (action) => ipcRenderer.invoke("agentboard2:update", action),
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
