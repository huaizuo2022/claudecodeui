import path from 'node:path';
import { BrowserWindow, ipcMain, screen } from 'electron';

const DEFAULT_WIDTH = 340;
const DEFAULT_HEIGHT = 64;

/**
 * Kettu-style macOS floating Dynamic Island capsule anchored centered beneath
 * the Menu Bar. Shows live background agent status and inline tool-approval
 * Allow/Deny actions without stealing focus from other apps.
 */
export class DynamicIslandController {
  constructor({ islandDir, isMainWindowFocused, onOpenSession, onApprovalDecision }) {
    this.islandDir = islandDir;
    this.isMainWindowFocused = isMainWindowFocused;
    this.onOpenSession = onOpenSession;
    this.onApprovalDecision = onApprovalDecision;

    this.enabled = true;
    this.window = null;
    this.width = DEFAULT_WIDTH;
    this.height = DEFAULT_HEIGHT;
    this.lastPayload = null;
    this.hideTimer = null;

    this.#registerIpc();
  }

  isEnabled() {
    return this.enabled;
  }

  setEnabled(next) {
    this.enabled = Boolean(next);
    if (!this.enabled) {
      this.hide();
    } else if (this.lastPayload && this.lastPayload.phase !== 'idle') {
      this.update(this.lastPayload);
    }
    return this.enabled;
  }

  #computeBounds(width = this.width, height = this.height) {
    const primary = screen.getPrimaryDisplay();
    const area = primary.workArea;
    const clampedW = Math.min(Math.max(Math.round(width), 190), 460);
    const clampedH = Math.min(Math.max(Math.round(height), 44), 110);
    const x = Math.round(area.x + (area.width - clampedW) / 2);
    const y = Math.round(area.y + 6);
    return { x, y, width: clampedW, height: clampedH };
  }

  #ensureWindow() {
    if (this.window && !this.window.isDestroyed()) {
      return this.window;
    }

    const bounds = this.#computeBounds();
    const win = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      webPreferences: {
        preload: path.join(this.islandDir, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    win.setAlwaysOnTop(true, 'status');
    // Keep Airhelm as a regular foreground macOS app (do not transform process to UIElement/accessory).
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    win.on('closed', () => {
      if (this.window === win) this.window = null;
    });

    void win.loadFile(path.join(this.islandDir, 'index.html'));
    this.window = win;
    return win;
  }

  update(payload) {
    this.lastPayload = payload;
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }

    if (!this.enabled || !payload || payload.phase === 'idle') {
      this.hide();
      return;
    }

    // Don't clutter the screen while the user is actively looking at Airhelm,
    // except briefly when an approval pops up or a background run finishes.
    const focused = this.isMainWindowFocused();
    if (focused && payload.phase === 'running') {
      this.hide();
      return;
    }

    const win = this.#ensureWindow();
    const send = () => {
      if (win.isDestroyed()) return;
      win.webContents.send('island:state', payload);
      win.setBounds(this.#computeBounds(), false);
      if (!win.isVisible()) {
        win.showInactive();
      }
    };

    if (win.webContents.isLoading()) {
      win.webContents.once('did-finish-load', send);
    } else {
      send();
    }

    if (payload.phase === 'done') {
      this.hideTimer = setTimeout(() => {
        this.hideTimer = null;
        this.hide();
      }, 3600);
    }
  }

  handleMainWindowFocusChanged(focused) {
    if (!this.lastPayload) return;
    if (focused && this.lastPayload.phase === 'running') {
      this.hide();
    } else if (!focused && this.enabled && (this.lastPayload.phase === 'running' || this.lastPayload.phase === 'approval')) {
      this.update(this.lastPayload);
    }
  }

  hide() {
    if (this.window && !this.window.isDestroyed() && this.window.isVisible()) {
      this.window.hide();
    }
  }

  dispose() {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    if (this.window && !this.window.isDestroyed()) {
      this.window.destroy();
      this.window = null;
    }
  }

  #registerIpc() {
    ipcMain.on('island:open-session', (_event, sessionId) => {
      this.onOpenSession(sessionId);
    });
    ipcMain.on('island:approval-decision', (_event, data) => {
      if (data?.requestId) {
        this.onApprovalDecision(data.requestId, Boolean(data.allow));
      }
    });
    ipcMain.on('island:dismiss', () => {
      this.hide();
    });
    ipcMain.on('island:resize', (_event, data) => {
      const w = Number(data?.width);
      const h = Number(data?.height);
      if (!Number.isFinite(w) || !Number.isFinite(h)) return;
      this.width = w;
      this.height = h;
      if (this.window && !this.window.isDestroyed()) {
        this.window.setBounds(this.#computeBounds(w, h), false);
      }
    });
  }
}
