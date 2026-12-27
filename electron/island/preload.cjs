const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('airhelmIsland', {
  openSession: (sessionId) => ipcRenderer.send('island:open-session', sessionId || null),
  respondApproval: (requestId, allow) => ipcRenderer.send('island:approval-decision', { requestId, allow }),
  dismiss: () => ipcRenderer.send('island:dismiss'),
  reportSize: (width, height) => ipcRenderer.send('island:resize', { width, height }),
  onState: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('island:state', listener);
    return () => ipcRenderer.removeListener('island:state', listener);
  },
});
