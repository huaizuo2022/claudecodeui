import path from 'node:path';
import { BrowserWindow, Tray, clipboard, ipcMain, nativeImage, powerSaveBlocker, screen } from 'electron';
import QRCode from 'qrcode';

const PANEL_WIDTH = 340;
const MIN_HEIGHT = 200;
const MAX_HEIGHT = 680;
const GAP = 6;
const MARGIN = 8;
const REOPEN_AFTER_BLUR_MS = 260;
const KEEP_AFTER_HIDE_MS = 60_000;

function computePanelBounds(iconBounds, height) {
  const display = screen.getDisplayNearestPoint({
    x: Math.round(iconBounds.x + iconBounds.width / 2),
    y: Math.round(iconBounds.y + iconBounds.height / 2),
  });
  const workArea = display.workArea;
  const clampedHeight = Math.min(Math.max(height, MIN_HEIGHT), Math.min(MAX_HEIGHT, workArea.height - 16));
  const minX = workArea.x + MARGIN;
  const maxX = workArea.x + workArea.width - MARGIN - PANEL_WIDTH;
  const x = Math.round(Math.min(Math.max(iconBounds.x + iconBounds.width / 2 - PANEL_WIDTH / 2, minX), maxX));
  const below = iconBounds.y + iconBounds.height / 2 < workArea.y + workArea.height / 2;
  const rawY = below ? iconBounds.y + iconBounds.height + GAP : iconBounds.y - GAP - clampedHeight;
  const y = Math.round(Math.min(Math.max(rawY, workArea.y), workArea.y + workArea.height - MARGIN - clampedHeight));

  return { x, y, width: PANEL_WIDTH, height: Math.round(clampedHeight) };
}

/**
 * Kettu-style 340px macOS Menu Bar popover panel (`vibrancy: 'popover'`).
 * Surfaces live running sessions, model quota bars, LAN/Relay E2EE phone QR pairing,
 * Dynamic Island & background sound toggles, and Caffeine sleep prevention.
 */
export class TrayPanelController {
  constructor({
    trayDir,
    trayIconPath,
    bridgeHost,
    getHotkeyLabel,
    isIslandEnabled,
    onToggleIsland,
    getSoundMode,
    onToggleSound,
    onOpenMain,
    onRestartBridge,
    onQuit,
  }) {
    this.trayDir = trayDir;
    this.trayIconPath = trayIconPath;
    this.bridgeHost = bridgeHost;
    this.getHotkeyLabel = getHotkeyLabel;
    this.isIslandEnabled = isIslandEnabled;
    this.onToggleIsland = onToggleIsland;
    this.getSoundMode = getSoundMode;
    this.onToggleSound = onToggleSound;
    this.onOpenMain = onOpenMain;
    this.onRestartBridge = onRestartBridge;
    this.onQuit = onQuit;

    this.tray = null;
    this.window = null;
    this.iconBounds = null;
    this.panelHeight = 280;
    this.shown = false;
    this.blurredAt = 0;
    this.keepAliveTimer = null;
    this.powerSaveId = null;

    this.#registerIpc();
  }

  init() {
    if (this.tray) return;
    const icon = nativeImage.createFromPath(this.trayIconPath);
    if (process.platform === 'darwin') {
      icon.setTemplateImage(true);
    }
    this.tray = new Tray(icon);
    this.tray.setToolTip('Airhelm — 本机直连');
    this.tray.on('click', (_event, bounds) => {
      this.toggle(bounds);
    });
    this.tray.on('right-click', (_event, bounds) => {
      this.toggle(bounds);
    });
  }

  isPreventSleepActive() {
    return this.powerSaveId !== null && powerSaveBlocker.isStarted(this.powerSaveId);
  }

  togglePreventSleep() {
    if (this.isPreventSleepActive()) {
      powerSaveBlocker.stop(this.powerSaveId);
      this.powerSaveId = null;
    } else {
      this.powerSaveId = powerSaveBlocker.start('prevent-app-suspension');
    }
  }

  async getPanelState() {
    const [relayStatus, runningSessions, usageSummary] = await Promise.all([
      this.bridgeHost.getRelayStatus().catch(() => null),
      this.bridgeHost.getRunningSessions().catch(() => []),
      this.bridgeHost.getUsageSummary().catch(() => null),
    ]);
    return {
      bridge: this.bridgeHost.getStatusSnapshot(),
      relayStatus,
      runningSessions,
      usageSummary,
      preventSleep: this.isPreventSleepActive(),
      islandEnabled: this.isIslandEnabled(),
      soundMode: this.getSoundMode(),
      hotkeyLabel: this.getHotkeyLabel(),
    };
  }

  #ensureWindow() {
    if (this.window && !this.window.isDestroyed()) {
      return this.window;
    }

    const win = new BrowserWindow({
      width: PANEL_WIDTH,
      height: this.panelHeight,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      transparent: true,
      hasShadow: true,
      ...(process.platform === 'darwin'
        ? { vibrancy: 'popover', visualEffectState: 'active', roundedCorners: true }
        : {}),
      webPreferences: {
        preload: path.join(this.trayDir, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    // Keep Airhelm as a regular foreground macOS app (do not transform process to UIElement/accessory).
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    win.on('blur', () => {
      this.blurredAt = Date.now();
      this.hide();
    });
    win.on('closed', () => {
      if (this.window === win) {
        this.window = null;
        this.shown = false;
      }
    });

    void win.loadFile(path.join(this.trayDir, 'index.html'));
    this.window = win;
    return win;
  }

  async showAtTray(bounds) {
    if (this.keepAliveTimer) {
      clearTimeout(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    this.iconBounds = bounds || this.tray?.getBounds() || { x: 800, y: 0, width: 24, height: 24 };
    const win = this.#ensureWindow();
    const target = computePanelBounds(this.iconBounds, this.panelHeight);
    win.setBounds(target, false);
    this.shown = true;
    win.show();
    win.focus();

    const state = await this.getPanelState();
    if (!win.isDestroyed()) {
      win.webContents.send('tray:state', state);
    }
  }

  toggle(bounds) {
    if (this.shown) {
      this.hide();
      return;
    }
    if (Date.now() - this.blurredAt < REOPEN_AFTER_BLUR_MS) {
      return;
    }
    void this.showAtTray(bounds);
  }

  hide() {
    if (!this.shown) return;
    this.shown = false;
    const win = this.window;
    if (win && !win.isDestroyed() && win.isVisible()) {
      win.hide();
    }
    if (this.keepAliveTimer) clearTimeout(this.keepAliveTimer);
    this.keepAliveTimer = setTimeout(() => {
      this.keepAliveTimer = null;
      if (!this.shown && this.window && !this.window.isDestroyed()) {
        this.window.destroy();
        this.window = null;
      }
    }, KEEP_AFTER_HIDE_MS);
  }

  dispose() {
    if (this.keepAliveTimer) {
      clearTimeout(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.isPreventSleepActive()) {
      powerSaveBlocker.stop(this.powerSaveId);
      this.powerSaveId = null;
    }
    if (this.window && !this.window.isDestroyed()) {
      this.window.destroy();
      this.window = null;
    }
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }

  #registerIpc() {
    ipcMain.handle('tray:get-state', () => this.getPanelState());
    ipcMain.handle('tray:open-main', (_event, sessionId) => {
      this.hide();
      this.onOpenMain(sessionId || null);
    });
    ipcMain.handle('tray:toggle-sleep', () => {
      this.togglePreventSleep();
      return this.getPanelState();
    });
    ipcMain.handle('tray:toggle-island', () => {
      this.onToggleIsland();
      return this.getPanelState();
    });
    ipcMain.handle('tray:toggle-sound', () => {
      this.onToggleSound();
      return this.getPanelState();
    });
    ipcMain.handle('tray:create-pairing', async (_event, mode) => {
      const result = await this.bridgeHost.createPairingSession(mode === 'relay' ? 'relay' : 'lan');
      if (!result.ok) return result;
      const qrDataUrl =
        result.session.qrDataUrl ||
        (await QRCode.toDataURL(result.session.pairUri, {
          width: 320,
          margin: 1,
          color: { dark: '#111827', light: '#ffffff' },
        }));
      return {
        ok: true,
        ...result.session,
        qrDataUrl,
      };
    });
    ipcMain.handle('tray:stop-relay', async () => {
      await this.bridgeHost.stopRelay();
      return this.getPanelState();
    });
    ipcMain.handle('tray:copy-text', (_event, text) => {
      clipboard.writeText(String(text || ''));
      return true;
    });
    ipcMain.handle('tray:restart-bridge', async () => {
      await this.onRestartBridge();
      return this.getPanelState();
    });
    ipcMain.handle('tray:quit', () => {
      this.hide();
      this.onQuit();
    });
    ipcMain.on('tray:resize', (_event, rawHeight) => {
      const h = Number(rawHeight);
      if (!Number.isFinite(h) || h < MIN_HEIGHT) return;
      this.panelHeight = Math.min(Math.max(Math.round(h), MIN_HEIGHT), MAX_HEIGHT);
      if (this.window && !this.window.isDestroyed() && this.iconBounds) {
        this.window.setBounds(computePanelBounds(this.iconBounds, this.panelHeight), false);
      }
    });
  }
}
