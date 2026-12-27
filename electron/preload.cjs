const { contextBridge, ipcRenderer } = require('electron');

function isLocalBridgeOrigin(loc) {
  return loc.protocol === 'http:' && (loc.hostname === '127.0.0.1' || loc.hostname === 'localhost');
}

// Mark the document immediately so Kettu-style macOS vibrancy & floating card
// chrome apply on first paint without any layout shift.
if (process.platform === 'darwin') {
  const applyDesktopAttr = () => {
    if (document.documentElement) {
      document.documentElement.dataset.airhelmDesktop = 'mac';
    }
  };
  applyDesktopAttr();
  document.addEventListener('DOMContentLoaded', applyDesktopAttr, { once: true });

  ipcRenderer.on('airhelm-desktop:fullscreen-changed', (_event, isFullscreen) => {
    if (document.documentElement) {
      if (isFullscreen) {
        document.documentElement.dataset.airhelmFullscreen = 'true';
      } else {
        delete document.documentElement.dataset.airhelmFullscreen;
      }
    }
  });
}

// Allow the offline fallback error card (loaded via data: URL) to trigger a real
// main-process Bridge reconnect instead of reloading the static error HTML.
if (window.location.protocol === 'data:') {
  contextBridge.exposeInMainWorld('airhelmRetry', () =>
    ipcRenderer.invoke('airhelm-desktop:retry-connect'),
  );
}

// Hydrate local loopback JWT synchronously before React's AuthProvider boots
// so local macOS users enter the workbench directly with zero login screen.
if (isLocalBridgeOrigin(window.location)) {
  try {
    const token = ipcRenderer.sendSync('airhelm-desktop:get-bootstrap-jwt');
    if (typeof token === 'string' && token.length > 0) {
      window.localStorage.setItem('auth-token', token);
    }
  } catch {
    // Ignore storage access errors during early navigation.
  }

  contextBridge.exposeInMainWorld('airhelmDesktop', {
    platform: process.platform,
    openTrayPanel: () => ipcRenderer.invoke('airhelm-desktop:open-tray-panel'),
    toggleMaximize: () => ipcRenderer.invoke('airhelm-desktop:toggle-maximize'),
    toggleAlwaysOnTop: () => ipcRenderer.invoke('airhelm-desktop:toggle-always-on-top'),
    getAlwaysOnTop: () => ipcRenderer.invoke('airhelm-desktop:get-always-on-top'),
    getSoundMode: () => ipcRenderer.invoke('airhelm-desktop:get-sound-mode'),
    getZoomFactor: () => ipcRenderer.invoke('airhelm-desktop:get-zoom-factor'),
    setZoomFactor: (factor) => ipcRenderer.invoke('airhelm-desktop:set-zoom-factor', factor),
    openExternal: (url) => ipcRenderer.invoke('airhelm-desktop:open-external', url),
    openFile: (target) => ipcRenderer.invoke('airhelm-desktop:open-file', target),
    showInFolder: (target) => ipcRenderer.invoke('airhelm-desktop:show-in-folder', target),
    syncTheme: (mode) => ipcRenderer.send('airhelm-desktop:sync-theme', mode),
    reportActivity: (payload) => ipcRenderer.send('airhelm-desktop:report-activity', payload),
    getBridgeStatus: () => ipcRenderer.invoke('airhelm-desktop:get-bridge-status'),
    onNavigateSession: (callback) => {
      const listener = (_event, sessionId) => callback(sessionId);
      ipcRenderer.on('airhelm-desktop:navigate-session', listener);
      return () => ipcRenderer.removeListener('airhelm-desktop:navigate-session', listener);
    },
    onApprovalDecision: (callback) => {
      const listener = (_event, decision) => callback(decision);
      ipcRenderer.on('airhelm-desktop:approval-decision', listener);
      return () => ipcRenderer.removeListener('airhelm-desktop:approval-decision', listener);
    },
    onSoundModeChanged: (callback) => {
      const listener = (_event, mode) => callback(mode);
      ipcRenderer.on('airhelm-desktop:sound-mode-changed', listener);
      return () => ipcRenderer.removeListener('airhelm-desktop:sound-mode-changed', listener);
    },
    onZoomChanged: (callback) => {
      const listener = (_event, factor) => callback(factor);
      ipcRenderer.on('airhelm-desktop:zoom-changed', listener);
      return () => ipcRenderer.removeListener('airhelm-desktop:zoom-changed', listener);
    },
  });
}
