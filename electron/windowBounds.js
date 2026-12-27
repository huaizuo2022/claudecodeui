import fs from 'node:fs/promises';
import path from 'node:path';
import { screen } from 'electron';

export const DEFAULT_WINDOW_SIZE = { width: 1320, height: 840 };
export const MIN_WINDOW_SIZE = { width: 920, height: 600 };

function isInteger(value) {
  return typeof value === 'number' && Number.isInteger(value);
}

function clampBoundsToDisplays(bounds) {
  const displays = screen.getAllDisplays();
  if (!displays.length) return bounds;

  const targetDisplay = screen.getDisplayMatching(bounds) || screen.getPrimaryDisplay();
  const area = targetDisplay.workArea;
  const width = Math.min(Math.max(bounds.width, MIN_WINDOW_SIZE.width), area.width);
  const height = Math.min(Math.max(bounds.height, MIN_WINDOW_SIZE.height), area.height);
  const x = Math.min(Math.max(bounds.x, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(bounds.y, area.y), area.y + area.height - height);

  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

export async function loadWindowState(filePath) {
  const primary = screen.getPrimaryDisplay().workArea;
  const fallback = {
    bounds: {
      x: Math.round(primary.x + (primary.width - DEFAULT_WINDOW_SIZE.width) / 2),
      y: Math.round(primary.y + (primary.height - DEFAULT_WINDOW_SIZE.height) / 2),
      width: Math.min(DEFAULT_WINDOW_SIZE.width, primary.width),
      height: Math.min(DEFAULT_WINDOW_SIZE.height, primary.height),
    },
    maximized: false,
  };

  try {
    const raw = JSON.parse(await fs.readFile(filePath, 'utf8'));
    if (
      raw?.version !== 1
      || typeof raw.bounds !== 'object'
      || raw.bounds === null
      || !isInteger(raw.bounds.x)
      || !isInteger(raw.bounds.y)
      || !isInteger(raw.bounds.width)
      || !isInteger(raw.bounds.height)
    ) {
      return fallback;
    }

    return {
      bounds: clampBoundsToDisplays(raw.bounds),
      maximized: Boolean(raw.maximized),
    };
  } catch {
    return fallback;
  }
}

export async function saveWindowState(filePath, window) {
  if (!window || window.isDestroyed()) return;
  const maximized = window.isMaximized();
  const bounds = maximized ? window.getNormalBounds() : window.getBounds();
  const payload = {
    version: 1,
    bounds: {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    },
    maximized,
  };

  try {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    // Non-critical persistence failure.
  }
}
