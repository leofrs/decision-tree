const { contextBridge, ipcRenderer } = require("electron");

const IPC_CHANNELS = Object.freeze({
  open: "workspace:open",
  save: "workspace:save",
  exportMermaid: "workspace:export-mermaid",
  closeRequested: "app:close-requested",
  confirmClose: "app:confirm-close",
});

const desktopApi = Object.freeze({
  openWorkspace: () => ipcRenderer.invoke(IPC_CHANNELS.open),
  saveWorkspace: (request) => ipcRenderer.invoke(IPC_CHANNELS.save, request),
  exportMermaid: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.exportMermaid, request),
  onCloseRequested: (listener) => {
    if (typeof listener !== "function") return () => undefined;
    const handler = () => listener();
    ipcRenderer.on(IPC_CHANNELS.closeRequested, handler);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.closeRequested, handler);
  },
  confirmClose: (decision) =>
    ipcRenderer.invoke(IPC_CHANNELS.confirmClose, decision),
});

contextBridge.exposeInMainWorld("desktop", desktopApi);
