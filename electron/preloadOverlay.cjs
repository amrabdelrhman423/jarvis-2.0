const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jarvisOverlay', {
  onCommand: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('overlay:cmd', handler);
    return () => ipcRenderer.removeListener('overlay:cmd', handler);
  },
});
