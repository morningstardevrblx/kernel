const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('KernelordNative', {
  getSettings: () => ipcRenderer.invoke('kn:get'),
  setSettings: (patch) => ipcRenderer.invoke('kn:set', patch),
  listThemes: () => ipcRenderer.invoke('kn:themes'),
  openFolder: (what) => ipcRenderer.invoke('kn:open', what),
  relaunch: () => ipcRenderer.invoke('kn:relaunch'),
  version: () => ipcRenderer.invoke('kn:version'),
  syncStatus: () => ipcRenderer.invoke('kn:status'),
  checkUpdates: () => ipcRenderer.invoke('kn:check-updates'),
  installUpdate: () => ipcRenderer.invoke('kn:install-update')
});
