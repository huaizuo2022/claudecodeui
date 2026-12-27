const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('airhelmTray', {
  getState: () => ipcRenderer.invoke('tray:get-state'),
  openMainWindow: (sessionId) => ipcRenderer.invoke('tray:open-main', sessionId || null),
  togglePreventSleep: () => ipcRenderer.invoke('tray:toggle-sleep'),
  toggleIsland: () => ipcRenderer.invoke('tray:toggle-island'),
  toggleSound: () => ipcRenderer.invoke('tray:toggle-sound'),
  createPairing: (mode) => ipcRenderer.invoke('tray:create-pairing', mode),
  stopRelay: () => ipcRenderer.invoke('tray:stop-relay'),
  copyText: (text) => ipcRenderer.invoke('tray:copy-text', text),
  restartBridge: () => ipcRenderer.invoke('tray:restart-bridge'),
  quitApp: () => ipcRenderer.invoke('tray:quit'),
  reportHeight: (height) => ipcRenderer.send('tray:resize', height),
  onRefresh: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('tray:state', listener);
    return () => ipcRenderer.removeListener('tray:state', listener);
  },
});
