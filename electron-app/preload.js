const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("scrapeApi", {
  setMode: (payload) => ipcRenderer.invoke("ui:set-mode", payload),
  openLogin: (payload) => ipcRenderer.invoke("ui:open-login", payload),
  checkLogin: (mode) => ipcRenderer.invoke("ui:check-login", mode),
  signOut: (mode) => ipcRenderer.invoke("ui:sign-out", mode),
  startScrape: (payload) => ipcRenderer.send("ui:start-scrape", payload),
  stopScrape: () => ipcRenderer.send("ui:stop-scrape"),
  exportExcel: (records, keywords) => ipcRenderer.invoke("ui:export-excel", { records, keywords }),
  setWorkspace: (workspace) => ipcRenderer.invoke("ui:set-workspace", workspace),
  listTracker: () => ipcRenderer.invoke("tracker:list"),
  openJob: (key) => ipcRenderer.invoke("tracker:open", key),
  applyToJob: (key) => ipcRenderer.invoke("tracker:apply", key),
  setJobStatus: (key, status) => ipcRenderer.invoke("tracker:set-status", { key, status }),
  removeJob: (key) => ipcRenderer.invoke("tracker:remove", key),
  onProgress: (callback) => {
    const handler = (_evt, data) => callback(data);
    ipcRenderer.on("scrape:progress", handler);
    return () => ipcRenderer.removeListener("scrape:progress", handler);
  },
  onViewUrl: (callback) => {
    const handler = (_evt, url) => callback(url);
    ipcRenderer.on("view:url", handler);
    return () => ipcRenderer.removeListener("view:url", handler);
  },
});
