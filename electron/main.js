import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  Menu,
  globalShortcut,
  ipcMain,
  nativeTheme,
  shell,
} from 'electron';

import { BridgeHost } from './bridgeHost.js';
import { attachNativeContextMenu } from './contextMenu.js';
import { DynamicIslandController } from './island.js';
import { TrayPanelController } from './trayPanel.js';
import {
  MIN_WINDOW_SIZE,
  loadWindowState,
  saveWindowState,
} from './windowBounds.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isMac = process.platform === 'darwin';

const APP_NAME = 'Airhelm';
const BACKGROUND_COLOR = {
  light: '#f8f8f8',
  dark: '#0e0e10',
};
const SOUND_MODES = ['background', 'always', 'off'];
const ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.2, 1.25, 1.5];

let mainWindow = null;
let bridgeHost = null;
let trayPanel = null;
let dynamicIsland = null;
let isQuitting = false;
let saveBoundsTimer = null;
let islandPollTimer = null;
let retryBootTimer = null;
let alwaysOnTop = false;
let soundMode = 'background';
let currentZoomFactor = 1;
let registeredHotkeyLabel = '⌥Space';
let lastRendererActivityAt = 0;
let lastRendererHasApproval = false;

function getAppRoot() {
  return app.isPackaged ? app.getAppPath() : path.resolve(__dirname, '..');
}

function getWindowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function resolveBackgroundColor(mode) {
  if (mode === 'dark') return BACKGROUND_COLOR.dark;
  if (mode === 'light') return BACKGROUND_COLOR.light;
  return nativeTheme.shouldUseDarkColors ? BACKGROUND_COLOR.dark : BACKGROUND_COLOR.light;
}

function normalizeZoomFactor(raw) {
  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) return 1;
  const clamped = Math.min(1.5, Math.max(0.8, numeric));
  // Snap to nearest 0.05 step to prevent floating-point drift.
  return Math.round(clamped * 20) / 20;
}

function applyZoom(factor, { notifyRenderer = false } = {}) {
  const next = normalizeZoomFactor(factor);
  currentZoomFactor = next;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.setZoomFactor(next);
    if (isMac) {
      mainWindow.setWindowButtonPosition(getTrafficLightPosition(next));
    }
    if (notifyRenderer && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('airhelm-desktop:zoom-changed', next);
    }
  }
  return next;
}

function stepZoom(delta) {
  let closestIndex = 0;
  let minDiff = Infinity;
  ZOOM_STEPS.forEach((step, idx) => {
    const diff = Math.abs(step - currentZoomFactor);
    if (diff < minDiff) {
      minDiff = diff;
      closestIndex = idx;
    }
  });
  const nextIndex = Math.min(ZOOM_STEPS.length - 1, Math.max(0, closestIndex + delta));
  return applyZoom(ZOOM_STEPS[nextIndex], { notifyRenderer: true });
}

function getTrafficLightPosition(zoom = 1) {
  return {
    x: Math.round(18 * zoom),
    y: Math.round(16 * zoom),
  };
}

function isWorkbenchEntryUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'data:') {
      return rawUrl.startsWith('data:text/html');
    }
    const devUrl = process.env.ELECTRON_DEV_URL;
    if (devUrl) {
      const devParsed = new URL(devUrl);
      if (parsed.origin === devParsed.origin) return true;
    }
    const activePort = String(bridgeHost?.activePort || 3001);
    const isBridgeHost =
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      (parsed.port || '80') === activePort;
    if (isBridgeHost && (parsed.pathname === '/desktop' || parsed.pathname.startsWith('/desktop/'))) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function parseLocalFileTarget(rawTarget) {
  if (typeof rawTarget !== 'string') return null;
  let value = rawTarget.trim();
  if (!value) return null;

  if (/^file:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      // Strip #L10-L20 fragment before converting file URL to OS path.
      parsed.hash = '';
      parsed.search = '';
      value = fileURLToPath(parsed);
    } catch {
      return null;
    }
  } else {
    // Strip optional #L10-L20 or :10:20 line suffix from plain absolute paths.
    value = value.replace(/#L?\d+(?:-L?\d+)?$/i, '').replace(/:\d+(?::\d+)?$/, '');
  }

  if (!path.isAbsolute(value)) return null;
  return path.normalize(value);
}

async function openExternalUrlSafely(rawUrl) {
  if (typeof rawUrl !== 'string') return { ok: false, error: '无效的链接地址' };
  const trimmed = rawUrl.trim();
  if (/^file:\/\//i.test(trimmed)) {
    return openLocalFileSafely(trimmed, { revealOnly: false });
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:' && parsed.protocol !== 'mailto:') {
      return { ok: false, error: `不支持打开该协议：${parsed.protocol}` };
    }
    await shell.openExternal(parsed.toString());
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function openLocalFileSafely(rawTarget, { revealOnly = false } = {}) {
  const filePath = parseLocalFileTarget(rawTarget);
  if (!filePath) {
    return { ok: false, error: '无效的本地文件路径' };
  }
  try {
    const resolved = await fs.realpath(filePath);
    const stat = await fs.stat(resolved);
    if (revealOnly || stat.isDirectory()) {
      shell.showItemInFolder(resolved);
      return { ok: true, revealed: true };
    }
    // Kettu-style safety: never auto-execute POSIX executable binaries/scripts — reveal them in Finder instead.
    const isExecutable = process.platform !== 'win32' && (stat.mode & 0o111) !== 0;
    if (isExecutable) {
      shell.showItemInFolder(resolved);
      return { ok: true, revealed: true };
    }
    const errMsg = await shell.openPath(resolved);
    if (errMsg) {
      // Fallback to revealing in Finder if macOS has no default handler for this file extension.
      shell.showItemInFolder(resolved);
      return { ok: true, revealed: true };
    }
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error && error.code === 'ENOENT'
        ? `文件不存在：${path.basename(filePath)}`
        : (error instanceof Error ? error.message : String(error)),
    };
  }
}

function scheduleSaveWindowState() {
  if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(() => {
    saveBoundsTimer = null;
    void saveWindowState(getWindowStatePath(), mainWindow);
  }, 350);
}

function buildErrorHtml(message) {
  const escaped = String(message || '无法连接本机 Airhelm Bridge')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  :root { color-scheme: light dark; }
  body {
    margin: 0; height: 100vh; display: grid; place-items: center;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
    background: transparent; color: #141a33; -webkit-app-region: drag;
  }
  @media (prefers-color-scheme: dark) { body { color: #f3f4f6; } .card { background: rgba(28,28,32,0.92); border-color: rgba(255,255,255,0.12); } }
  .card {
    -webkit-app-region: no-drag; max-width: 440px; padding: 28px; border-radius: 14px;
    background: rgba(255,255,255,0.92); border: 0.5px solid rgba(0,0,0,0.12);
    box-shadow: 0 12px 36px rgba(0,0,0,0.14); text-align: center;
  }
  h2 { margin: 0 0 8px; font-size: 17px; }
  p { margin: 0 0 18px; font-size: 13px; opacity: 0.72; line-height: 1.5; }
  button {
    padding: 8px 16px; border-radius: 8px; border: none; background: #2f6fe4; color: #fff;
    font-size: 13px; font-weight: 500; cursor: pointer;
  }
</style>
</head>
<body>
  <div class="card">
    <h2>本机 Airhelm Bridge 启动失败</h2>
    <p>${escaped}</p>
    <button id="retry-btn" onclick="window.airhelmRetry ? window.airhelmRetry() : location.reload()">重试连接</button>
  </div>
</body>
</html>`)}`;
}

function isMainWindowFocused() {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused());
}

async function createMainWindow() {
  const saved = await loadWindowState(getWindowStatePath());
  const win = new BrowserWindow({
    ...saved.bounds,
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    show: false,
    alwaysOnTop,
    title: APP_NAME,
    backgroundColor: resolveBackgroundColor(),
    ...(isMac
      ? {
          titleBarStyle: 'hidden',
          trafficLightPosition: getTrafficLightPosition(1),
          vibrancy: 'sidebar',
          visualEffectState: 'active',
        }
      : { autoHideMenuBar: true }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  attachNativeContextMenu(win);

  if (saved.maximized) {
    win.maximize();
  }

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show();
      win.focus();
      if (isMac) {
        app.focus({ steal: true });
      }
    }
  });

  win.on('focus', () => dynamicIsland?.handleMainWindowFocusChanged(true));
  win.on('blur', () => dynamicIsland?.handleMainWindowFocusChanged(false));
  win.on('hide', () => dynamicIsland?.handleMainWindowFocusChanged(false));

  win.on('resize', scheduleSaveWindowState);
  win.on('move', scheduleSaveWindowState);
  win.on('maximize', scheduleSaveWindowState);
  win.on('unmaximize', scheduleSaveWindowState);

  // Sync macOS native fullscreen state so renderer collapses traffic-light dead space cleanly.
  win.on('enter-full-screen', () => {
    if (!win.isDestroyed()) {
      win.webContents.send('airhelm-desktop:fullscreen-changed', true);
    }
  });
  win.on('leave-full-screen', () => {
    if (!win.isDestroyed()) {
      win.webContents.send('airhelm-desktop:fullscreen-changed', false);
    }
  });

  // Kettu-style macOS trackpad 2-finger swipe navigation
  win.on('swipe', (_event, direction) => {
    if (win.isDestroyed()) return;
    if (direction === 'left' && win.webContents.navigationHistory.canGoBack()) {
      win.webContents.navigationHistory.goBack();
    } else if (direction === 'right' && win.webContents.navigationHistory.canGoForward()) {
      win.webContents.navigationHistory.goForward();
    }
  });

  // Hide to macOS Menu Bar instead of destroying the workbench on red-X close.
  win.on('close', (event) => {
    if (isMac && !isQuitting) {
      event.preventDefault();
      win.hide();
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isWorkbenchEntryUrl(url)) {
      return { action: 'allow' };
    }
    void openExternalUrlSafely(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!isWorkbenchEntryUrl(url)) {
      event.preventDefault();
      void openExternalUrlSafely(url);
    }
  });

  mainWindow = win;
  return win;
}

function showMainWindow(sessionId = null) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    void bootWorkbench();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
  if (isMac) {
    app.focus({ steal: true });
  }
  if (sessionId && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('airhelm-desktop:navigate-session', sessionId);
  }
}

function toggleMainWindowVisibility() {
  if (isMainWindowFocused()) {
    mainWindow.hide();
  } else {
    showMainWindow();
  }
}

function registerGlobalHotkey() {
  const candidates = [
    { accel: 'Option+Space', label: '⌥Space' },
    { accel: 'CommandOrControl+Shift+A', label: '⌘⇧A' },
  ];
  for (const item of candidates) {
    try {
      const ok = globalShortcut.register(item.accel, toggleMainWindowVisibility);
      if (ok) {
        registeredHotkeyLabel = item.label;
        return;
      }
    } catch {
      // Try next accelerator.
    }
  }
  registeredHotkeyLabel = '';
}

function startIslandFallbackPolling() {
  if (islandPollTimer) clearInterval(islandPollTimer);
  islandPollTimer = setInterval(async () => {
    if (!dynamicIsland?.isEnabled() || !bridgeHost?.running) return;
    // Respect fresh renderer approval/done notifications.
    if (lastRendererHasApproval && Date.now() - lastRendererActivityAt < 12_000) return;

    const running = await bridgeHost.getRunningSessions().catch(() => []);
    if (running.length > 0) {
      const top = running[0];
      const title = (top.sessionTitle || top.projectDisplayName || 'Airhelm 正在运行').trim();
      const subtitle = [top.projectDisplayName, top.statusText || top.provider].filter(Boolean).join(' · ');
      dynamicIsland.update({
        phase: 'running',
        count: running.length,
        title,
        subtitle,
        sessionId: top.sessionId || null,
        provider: top.provider || null,
      });
    } else if (Date.now() - lastRendererActivityAt > 4500) {
      dynamicIsland.update({ phase: 'idle' });
    }
  }, 4000);
}

function clearRetryBootTimer() {
  if (retryBootTimer) {
    clearInterval(retryBootTimer);
    retryBootTimer = null;
  }
}

async function bootWorkbench() {
  clearRetryBootTimer();
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : await createMainWindow();
  const devUrl = process.env.ELECTRON_DEV_URL;

  const ready = await bridgeHost.ensureReady({ autoLaunch: true });
  if (!ready.ok) {
    await win.loadURL(buildErrorHtml(ready.error));
    if (!win.isVisible()) win.show();
    // Auto-recover in the background once the local Bridge finishes starting.
    let retryProbeInFlight = false;
    retryBootTimer = setInterval(async () => {
      if (retryProbeInFlight || !mainWindow || mainWindow.isDestroyed() || isQuitting) {
        if (!mainWindow || mainWindow.isDestroyed() || isQuitting) {
          clearRetryBootTimer();
        }
        return;
      }
      retryProbeInFlight = true;
      try {
        const probe = await bridgeHost.ensureReady({ autoLaunch: false });
        if (probe.ok) {
          clearRetryBootTimer();
          const url = devUrl || `${probe.baseUrl}/desktop/`;
          await mainWindow.loadURL(url);
        }
      } finally {
        retryProbeInFlight = false;
      }
    }, 2000);
    return;
  }

  const targetUrl = devUrl || `${ready.baseUrl}/desktop/`;
  await win.loadURL(targetUrl);
}

function cycleSoundMode() {
  const idx = SOUND_MODES.indexOf(soundMode);
  soundMode = SOUND_MODES[(idx + 1) % SOUND_MODES.length];
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('airhelm-desktop:sound-mode-changed', soundMode);
  }
  return soundMode;
}

function buildAppMenu() {
  const template = [
    ...(isMac
      ? [
          {
            label: APP_NAME,
            submenu: [
              { role: 'about', label: `关于 ${APP_NAME}` },
              { type: 'separator' },
              {
                label: '连接手机（二维码）...',
                accelerator: 'CommandOrControl+Shift+P',
                click: () => trayPanel?.showAtTray(),
              },
              {
                label: '切换窗口置顶',
                accelerator: 'CommandOrControl+Shift+T',
                click: () => {
                  alwaysOnTop = !alwaysOnTop;
                  mainWindow?.setAlwaysOnTop(alwaysOnTop);
                },
              },
              {
                label: '重启本机 Bridge',
                click: async () => {
                  await bridgeHost.restart();
                  await bootWorkbench();
                },
              },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide', label: `隐藏 ${APP_NAME}` },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              {
                label: `退出 ${APP_NAME}`,
                accelerator: 'CommandOrControl+Q',
                click: () => quitCleanly(),
              },
            ],
          },
        ]
      : []),
    {
      label: '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'forceReload', label: '强制重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        {
          label: '实际大小',
          accelerator: 'CommandOrControl+0',
          click: () => applyZoom(1, { notifyRenderer: true }),
        },
        {
          label: '放大界面',
          accelerator: 'CommandOrControl+=',
          click: () => stepZoom(1),
        },
        {
          label: '缩小界面',
          accelerator: 'CommandOrControl+-',
          click: () => stepZoom(-1),
        },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac
          ? [
              { type: 'separator' },
              { role: 'front' },
              { role: 'close', label: '收起到菜单栏' },
            ]
          : [{ role: 'close' }]),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerDesktopIpc() {
  ipcMain.on('airhelm-desktop:get-bootstrap-jwt', (event) => {
    event.returnValue = bridgeHost?.jwtToken || null;
  });

  ipcMain.handle('airhelm-desktop:get-bridge-status', () => bridgeHost?.getStatusSnapshot() || null);
  ipcMain.handle('airhelm-desktop:retry-connect', async () => {
    await bootWorkbench();
    return true;
  });
  ipcMain.handle('airhelm-desktop:get-always-on-top', () => alwaysOnTop);
  ipcMain.handle('airhelm-desktop:get-sound-mode', () => soundMode);
  ipcMain.handle('airhelm-desktop:get-zoom-factor', () => currentZoomFactor);
  ipcMain.handle('airhelm-desktop:set-zoom-factor', (_event, factor) => applyZoom(factor));
  ipcMain.handle('airhelm-desktop:open-external', (_event, url) => openExternalUrlSafely(url));
  ipcMain.handle('airhelm-desktop:open-file', (_event, target) => openLocalFileSafely(target, { revealOnly: false }));
  ipcMain.handle('airhelm-desktop:show-in-folder', (_event, target) => openLocalFileSafely(target, { revealOnly: true }));

  ipcMain.handle('airhelm-desktop:toggle-always-on-top', () => {
    alwaysOnTop = !alwaysOnTop;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setAlwaysOnTop(alwaysOnTop);
    }
    return alwaysOnTop;
  });

  ipcMain.handle('airhelm-desktop:open-tray-panel', () => {
    trayPanel?.showAtTray();
    return true;
  });

  ipcMain.handle('airhelm-desktop:toggle-maximize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
    return mainWindow.isMaximized();
  });

  ipcMain.on('airhelm-desktop:sync-theme', (_event, mode) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.setBackgroundColor(resolveBackgroundColor(mode));
  });

  ipcMain.on('airhelm-desktop:report-activity', (_event, payload) => {
    lastRendererActivityAt = Date.now();
    lastRendererHasApproval = payload?.phase === 'approval';
    dynamicIsland?.update(payload);
  });
}

async function quitCleanly() {
  if (isQuitting) return;
  isQuitting = true;
  if (islandPollTimer) {
    clearInterval(islandPollTimer);
    islandPollTimer = null;
  }
  clearRetryBootTimer();
  globalShortcut.unregisterAll();
  if (mainWindow && !mainWindow.isDestroyed()) {
    await saveWindowState(getWindowStatePath(), mainWindow);
  }
  dynamicIsland?.dispose();
  trayPanel?.dispose();
  await bridgeHost?.stopManaged();
  app.quit();
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.setName(APP_NAME);

  app.on('second-instance', () => {
    showMainWindow();
  });

  app.on('before-quit', () => {
    isQuitting = true;
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });

  app.on('activate', () => {
    showMainWindow();
  });

  app.on('window-all-closed', () => {
    if (!isMac) {
      void quitCleanly();
    }
  });

  void app.whenReady().then(async () => {
    if (isMac && typeof app.setActivationPolicy === 'function') {
      app.setActivationPolicy('regular');
    }
    bridgeHost = new BridgeHost({ appRoot: getAppRoot() });

    dynamicIsland = new DynamicIslandController({
      islandDir: path.join(__dirname, 'island'),
      isMainWindowFocused,
      onOpenSession: (sessionId) => showMainWindow(sessionId),
      onApprovalDecision: (requestId, allow) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('airhelm-desktop:approval-decision', { requestId, allow });
        }
      },
    });

    trayPanel = new TrayPanelController({
      trayDir: path.join(__dirname, 'tray'),
      trayIconPath: path.join(__dirname, 'assets', 'trayTemplate.png'),
      bridgeHost,
      getHotkeyLabel: () => registeredHotkeyLabel,
      isIslandEnabled: () => dynamicIsland.isEnabled(),
      onToggleIsland: () => dynamicIsland.setEnabled(!dynamicIsland.isEnabled()),
      getSoundMode: () => soundMode,
      onToggleSound: () => cycleSoundMode(),
      onOpenMain: (sessionId) => showMainWindow(sessionId),
      onRestartBridge: async () => {
        await bridgeHost.restart();
        await bootWorkbench();
      },
      onQuit: () => {
        void quitCleanly();
      },
    });

    registerDesktopIpc();
    buildAppMenu();
    trayPanel.init();
    registerGlobalHotkey();
    await bootWorkbench();
    startIslandFallbackPolling();
  });
}
