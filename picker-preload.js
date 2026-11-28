const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('picker', {
  onSources: (fn) => ipcRenderer.on('sources', (_e, s) => fn(s)),
  onInit: (fn) => ipcRenderer.on('init', (_e, d) => fn(d)),
  choose: (id, audio, res, fps) => ipcRenderer.send('picker:choose', { id, audio, res, fps }),
  setTier: (t) => ipcRenderer.send('picker:tier', t),
  cancel: () => ipcRenderer.send('picker:cancel')
});
