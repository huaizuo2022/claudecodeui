import { clsx, type ClassValue } from 'clsx';
import type { i18n as I18n } from 'i18next';
import { twMerge } from 'tailwind-merge';

import { PLUGIN_TRANSLATION_KEYS } from '@/shared/constants';
import type {
  AirhelmDesktopBridge,
  CachedImageDimensions,
  CachedImageHandle,
  DesktopSoundKind,
  DesktopSoundMode,
  Plugin,
  Project,
  ProjectSession,
  QuickSettingsTab,
  SlashCommand,
} from '@/shared/types';

//----------------- DEPLOYMENT MODE ------------

/**
 * Indicates whether the app runs in Platform mode (hosted) or OSS mode (self-hosted).
 * Read it to hide or gate features that only exist in one of the two deployments.
 */
export const IS_PLATFORM = import.meta.env?.VITE_IS_PLATFORM === 'true';

// ---------------------------

//----------------- TAILWIND CLASS COMPOSITION ------------

/**
 * Merges conditional class names and resolves conflicting Tailwind utilities so the
 * last-specified utility wins. Use it for every className built from props or state.
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ---------------------------

//----------------- CLIPBOARD ------------

/**
 * Copies text with `document.execCommand`, the only path that works in browsers or
 * contexts where the async Clipboard API is unavailable. Private to `copyTextToClipboard`.
 */
function fallbackCopyToClipboard(text: string): boolean {
  if (!text || typeof document === 'undefined') {
    return false;
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';

  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();

  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    document.body.removeChild(textarea);
  }

  return copied;
}

/**
 * Copies text to the clipboard, falling back to a hidden textarea when the Clipboard API
 * is blocked. Resolves to whether the copy succeeded so callers can show copied feedback.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) {
    return false;
  }

  let copied = false;

  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    copied = false;
  }

  if (!copied) {
    copied = fallbackCopyToClipboard(text);
  }

  return copied;
}

/**
 * Saves a blob through the browser's download flow under `fileName`. The name
 * goes to the anchor's `download` attribute as-is, so non-ASCII names survive.
 */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');

  anchor.href = url;
  anchor.download = fileName;

  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);

  // Revoking in the same task can cancel the download in Firefox and Safari,
  // which read the object URL after click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

// ---------------------------

//----------------- NOTIFICATION SOUND ------------

/** localStorage key holding the user's completion-sound preference. Private to the sound helpers. */
const NOTIFICATION_SOUND_ENABLED_STORAGE_KEY = 'notificationSoundEnabled';

/** The browser's AudioContext constructor, including the webkit-prefixed fallback; undefined outside a browser. */
const AudioContextConstructor =
  typeof window !== 'undefined'
    ? window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    : undefined;

/** Lazily created and reused, because browsers cap how many AudioContexts a page may open. */
let audioContext: AudioContext | null = null;

/** Reports whether the user has left completion sounds on; defaults to on when unset. */
export const isNotificationSoundEnabled = (): boolean => {
  if (typeof localStorage === 'undefined') {
    return true;
  }

  return localStorage.getItem(NOTIFICATION_SOUND_ENABLED_STORAGE_KEY) !== 'false';
};

/** Persists the user's completion-sound preference; call it from settings toggles. */
export const setNotificationSoundEnabled = (enabled: boolean): void => {
  if (typeof localStorage === 'undefined') {
    return;
  }

  localStorage.setItem(NOTIFICATION_SOUND_ENABLED_STORAGE_KEY, String(enabled));
};

/** Returns the shared AudioContext, creating it on first use. Private to the sound helpers. */
const getAudioContext = (): AudioContext | null => {
  if (!AudioContextConstructor) {
    return null;
  }

  if (!audioContext) {
    audioContext = new AudioContextConstructor();
  }

  return audioContext;
};

/** Schedules one synthesized sine tone on the shared context. Private to `playNotificationSound`. */
const playTone = (
  context: AudioContext,
  frequency: number,
  startsAt: number,
  duration: number,
  peakVolume: number,
): void => {
  const oscillator = context.createOscillator();
  const gain = context.createGain();

  oscillator.type = 'sine';
  oscillator.frequency.setValueAtTime(frequency, startsAt);

  // Shape the volume so the synthesized tone starts and stops cleanly.
  gain.gain.setValueAtTime(0.0001, startsAt);
  gain.gain.exponentialRampToValueAtTime(peakVolume, startsAt + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, startsAt + duration);

  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start(startsAt);
  oscillator.stop(startsAt + duration + 0.02);
};

/**
 * Plays the two-tone notification chime, honouring the user's preference unless `force`
 * is set (settings previews pass `force` so the user can hear the sound while it is off).
 */
export const playNotificationSound = async ({ force = false } = {}): Promise<void> => {
  if (!force && !isNotificationSoundEnabled()) {
    return;
  }

  const context = getAudioContext();
  if (!context) {
    return;
  }

  try {
    if (context.state === 'suspended') {
      await context.resume();
    }

    const now = context.currentTime;
    playTone(context, 740, now, 0.12, 0.075);
    playTone(context, 988, now + 0.11, 0.16, 0.06);
  } catch (error) {
    // Browsers may block audio until the page receives a user gesture.
    console.warn('Unable to play notification sound:', error);
  }
};

/** Plays the chime for a finished assistant turn; named for the chat call site it serves. */
export const playChatCompletionSound = (options = {}): Promise<void> => playNotificationSound(options);

// ---------------------------

//----------------- DOCUMENT TITLE ------------

/** Browser tab title shown when no project or session is selected. Private to the title helpers. */
const DEFAULT_PAGE_TITLE = 'Airhelm Bridge';

/**
 * Reads a session's own name: the persisted `summary` (the custom name the sessions API
 * returns for every provider, Cursor included), else the `name` a Cursor session object
 * may carry locally, else ''. Used by `getSessionTitle` and by the spoken session name,
 * which says nothing in place of a placeholder.
 */
export const getSessionOwnName = (session: ProjectSession): string =>
  (session.summary as string) || (session.name as string) || '';

/**
 * Resolves the human-readable label for a session: its own name (`getSessionOwnName`),
 * else the provider's placeholder. Reads the same fields in the same order as the
 * sidebar row, so the header, document title and sidebar never disagree about a
 * session's name.
 */
export const getSessionTitle = (session: ProjectSession): string => {
  const title = getSessionOwnName(session);
  if (session.__provider === 'cursor') {
    return title || 'Untitled Session';
  }

  return title || 'New Session';
};

/**
 * Builds the browser tab title for the current selection: the session title when one is
 * open, otherwise the project name, otherwise the app name.
 */
export const getPageTitle = (
  selectedProject: Project | null,
  selectedSession: ProjectSession | null,
): string => {
  if (selectedSession) {
    return getSessionTitle(selectedSession);
  }

  const displayName = selectedProject?.displayName?.trim();
  return displayName ? `${displayName} - ${DEFAULT_PAGE_TITLE}` : DEFAULT_PAGE_TITLE;
};

// ---------------------------

//----------------- SLASH COMMANDS ------------

/**
 * Whether a slash command is a provider skill (as opposed to a built-in or a
 * custom `.md` command). Skills are mapped with `type: 'skill'`; the metadata
 * check catches entries that only carry the skill marker there. Used wherever
 * commands are grouped or executed differently by kind.
 */
export const isSkillCommand = (command: SlashCommand): boolean =>
  command.type === 'skill' || command.metadata?.type === 'skill';

// ---------------------------

//----------------- QUICK SETTINGS PANEL ------------

/** DOM id of a quick settings tab button; pairs with `getQuickSettingsTabPanelId` for aria-controls / aria-labelledby. */
export const getQuickSettingsTabId = (tab: QuickSettingsTab): string => `quick-settings-tab-${tab}`;

/** DOM id of the tabpanel a quick settings tab controls; pairs with `getQuickSettingsTabId`. */
export const getQuickSettingsTabPanelId = (tab: QuickSettingsTab): string => `quick-settings-tabpanel-${tab}`;

// ---------------------------

//----------------- PLUGIN LOCALIZATION ------------

/** Resolves the settings card text and workspace tab label from the same plugin translation. */
export function getLocalizedPluginText(
  plugin: Pick<Plugin, 'name' | 'displayName' | 'description'>,
  i18n: Pick<I18n, 'resolvedLanguage' | 'language' | 'getFixedT'>,
) {
  const { displayName, description } = plugin;
  const locale = i18n.resolvedLanguage ?? i18n.language;
  if (locale === 'en' || !Object.prototype.hasOwnProperty.call(PLUGIN_TRANSLATION_KEYS, plugin.name)) {
    return { name: displayName, description };
  }

  const translationKey = PLUGIN_TRANSLATION_KEYS[plugin.name as keyof typeof PLUGIN_TRANSLATION_KEYS];
  const t = i18n.getFixedT(locale, 'settings', `pluginSettings.${translationKey}`);
  return {
    name: t('name', { defaultValue: displayName, fallbackLng: false }),
    description: t('description', { defaultValue: description, fallbackLng: false }),
  };
}

// ---------------------------

//----------------- DESKTOP BRIDGE & FEEDBACK SOUNDS ------------

type DesktopToneSpec = {
  startSec: number;
  durationSec: number;
  freqStart: number;
  freqEnd?: number;
  attackSec: number;
  decayRate: number;
  gain: number;
  harmonics?: Array<{ ratio: number; gain: number }>;
};

const DESKTOP_SOUND_RECIPES: Record<DesktopSoundKind, { durationMs: number; tones: DesktopToneSpec[] }> = {
  glass: {
    durationMs: 320,
    tones: [
      {
        startSec: 0,
        durationSec: 0.21,
        freqStart: 1046.5,
        attackSec: 0.006,
        decayRate: 15,
        gain: 0.24,
        harmonics: [
          { ratio: 2, gain: 0.3 },
          { ratio: 3, gain: 0.08 },
        ],
      },
      {
        startSec: 0.072,
        durationSec: 0.24,
        freqStart: 1318.5,
        attackSec: 0.006,
        decayRate: 13,
        gain: 0.25,
        harmonics: [
          { ratio: 2, gain: 0.26 },
          { ratio: 3, gain: 0.06 },
        ],
      },
    ],
  },
  pop: {
    durationMs: 155,
    tones: [
      {
        startSec: 0,
        durationSec: 0.145,
        freqStart: 440,
        freqEnd: 740,
        attackSec: 0.005,
        decayRate: 24,
        gain: 0.3,
        harmonics: [{ ratio: 2, gain: 0.14 }],
      },
    ],
  },
  tink: {
    durationMs: 215,
    tones: [
      {
        startSec: 0,
        durationSec: 0.085,
        freqStart: 1567.98,
        attackSec: 0.004,
        decayRate: 34,
        gain: 0.22,
        harmonics: [{ ratio: 2.756, gain: 0.11 }],
      },
      {
        startSec: 0.078,
        durationSec: 0.125,
        freqStart: 1975.53,
        attackSec: 0.004,
        decayRate: 26,
        gain: 0.23,
        harmonics: [{ ratio: 2.756, gain: 0.09 }],
      },
    ],
  },
  basso: {
    durationMs: 295,
    tones: [
      {
        startSec: 0,
        durationSec: 0.14,
        freqStart: 261.63,
        attackSec: 0.008,
        decayRate: 17,
        gain: 0.27,
        harmonics: [
          { ratio: 2, gain: 0.22 },
          { ratio: 3, gain: 0.06 },
        ],
      },
      {
        startSec: 0.105,
        durationSec: 0.185,
        freqStart: 196,
        attackSec: 0.008,
        decayRate: 14,
        gain: 0.29,
        harmonics: [{ ratio: 2, gain: 0.2 }],
      },
    ],
  },
};

let sharedDesktopAudioContext: AudioContext | null = null;

function synthesizeDesktopSoundSamples(
  kind: DesktopSoundKind,
  sampleRate: number,
): Float32Array<ArrayBuffer> {
  const recipe = DESKTOP_SOUND_RECIPES[kind];
  const length = Math.max(1, Math.round((recipe.durationMs / 1000) * sampleRate));
  const buffer = new Float32Array(new ArrayBuffer(length * 4));
  const twoPi = Math.PI * 2;
  const tailFadeSec = 0.008;

  for (const tone of recipe.tones) {
    const startIdx = Math.max(0, Math.floor(tone.startSec * sampleRate));
    const endIdx = Math.min(length, Math.ceil((tone.startSec + tone.durationSec) * sampleRate));
    const freqEnd = tone.freqEnd ?? tone.freqStart;
    let phase = 0;

    for (let i = startIdx; i < endIdx; i += 1) {
      const elapsed = (i - startIdx) / sampleRate;
      const progress = Math.min(1, elapsed / Math.max(tone.durationSec, 1e-6));
      const freq =
        freqEnd === tone.freqStart
          ? tone.freqStart
          : tone.freqStart * (freqEnd / tone.freqStart) ** Math.min(1, progress * 2.2);
      phase += (twoPi * freq) / sampleRate;

      const attack =
        elapsed < tone.attackSec ? 0.5 - 0.5 * Math.cos((Math.PI * elapsed) / tone.attackSec) : 1;
      const decay = Math.exp(-tone.decayRate * elapsed);
      const remaining = tone.durationSec - elapsed;
      const release =
        remaining < tailFadeSec
          ? Math.max(0, 0.5 - 0.5 * Math.cos((Math.PI * remaining) / tailFadeSec))
          : 1;

      let sample = Math.sin(phase);
      if (tone.harmonics) {
        for (const harmonic of tone.harmonics) {
          sample += Math.sin(phase * harmonic.ratio) * harmonic.gain;
        }
      }
      buffer[i] += sample * attack * decay * release * tone.gain;
    }
  }

  for (let i = 0; i < length; i += 1) {
    if (buffer[i] > 0.95) buffer[i] = 0.95;
    else if (buffer[i] < -0.95) buffer[i] = -0.95;
  }
  return buffer;
}

/** Returns the Electron desktop preload bridge (`window.airhelmDesktop`) when running inside Airhelm.app, or undefined in browsers. Used by WorkspaceHeader, ProjectEffects, and ChatInterface. */
export function getAirhelmDesktopBridge(): AirhelmDesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { airhelmDesktop?: AirhelmDesktopBridge }).airhelmDesktop;
}

/** Returns true when running inside the macOS Electron desktop app (`data-airhelm-desktop="mac"`). Used by SidebarHeader and SidebarFooter for native macOS chrome adjustments. */
export function isAirhelmMacDesktop(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.airhelmDesktop === 'mac';
}

/** Plays a pure Web Audio API macOS feedback chime respecting the desktop sound policy (`background` | `always` | `off`). Used by ChatInterface for turn completion and permission approvals. */
export function playDesktopSound(kind: DesktopSoundKind, mode: DesktopSoundMode = 'background'): void {
  if (mode === 'off' || typeof window === 'undefined') return;
  if (mode === 'background' && !document.hidden && document.hasFocus()) {
    return;
  }

  try {
    const AudioCtx =
      window.AudioContext
      || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedDesktopAudioContext) {
      sharedDesktopAudioContext = new AudioCtx();
    }
    if (sharedDesktopAudioContext.state === 'suspended') {
      void sharedDesktopAudioContext.resume();
    }

    const sampleRate = sharedDesktopAudioContext.sampleRate || 44100;
    const samples = synthesizeDesktopSoundSamples(kind, sampleRate);
    const audioBuffer = sharedDesktopAudioContext.createBuffer(1, samples.length, sampleRate);
    audioBuffer.copyToChannel(samples, 0);

    const source = sharedDesktopAudioContext.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(sharedDesktopAudioContext.destination);
    source.start();
  } catch {
    // Audio playback is best-effort and may be blocked before first user gesture.
  }
}

// ---------------------------

//----------------- CHAT TYPOGRAPHY & UI ZOOM ------------

const DEFAULT_CHAT_FONT_SIZE = 15;
const MIN_CHAT_FONT_SIZE = 12;
const MAX_CHAT_FONT_SIZE = 22;
const DEFAULT_UI_ZOOM = 1;
const MIN_UI_ZOOM = 0.8;
const MAX_UI_ZOOM = 1.5;

/** Clamps a user-supplied chat font size (px) into the readable range [12, 22], falling back to 15 (Kettu default). Used by ThemeContext and AppearanceSettingsTab. */
export function normalizeChatFontSize(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_CHAT_FONT_SIZE;
  return Math.min(MAX_CHAT_FONT_SIZE, Math.max(MIN_CHAT_FONT_SIZE, Math.round(numeric)));
}

/** Applies the selected chat transcript font size (px) to the root CSS variable so messages and composer resize immediately. Used by ThemeContext and AppearanceSettingsTab. */
export function applyChatFontSizeToDocument(sizePx: number): void {
  if (typeof document === 'undefined') return;
  const clamped = normalizeChatFontSize(sizePx);
  document.documentElement.style.setProperty('--airhelm-chat-font-size', `${clamped}px`);
}

/** Clamps a user-supplied UI zoom factor into [0.8, 1.5] snapped to 0.05 increments, falling back to 1. Used by ThemeContext and AppearanceSettingsTab. */
export function normalizeUiZoom(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_UI_ZOOM;
  const clamped = Math.min(MAX_UI_ZOOM, Math.max(MIN_UI_ZOOM, numeric));
  return Math.round(clamped * 20) / 20;
}

/** Applies the selected whole-app UI zoom factor (native Electron `webContents.setZoomFactor` inside Airhelm.app, or CSS zoom in browsers). Used by ThemeContext and AppearanceSettingsTab. */
export function applyUiZoomToDocument(factor: number): void {
  if (typeof document === 'undefined') return;
  const clamped = normalizeUiZoom(factor);
  document.documentElement.style.setProperty('--airhelm-zoom', String(clamped));
  const bridge = getAirhelmDesktopBridge();
  if (bridge?.setZoomFactor) {
    document.documentElement.style.zoom = '';
    void bridge.setZoomFactor(clamped);
    return;
  }
  document.documentElement.style.zoom = clamped === 1 ? '' : String(clamped);
}

// ---------------------------

//----------------- WORKBENCH CROSS-MODULE EVENTS ------------

const GIT_STATUS_CHANGED_EVENT = 'airhelm:git-status-changed';
const COMPOSER_INSERT_TEXT_EVENT = 'airhelm:composer-insert-text';
const OPEN_SIDE_PANEL_EVENT = 'airhelm:open-side-panel';

/** Notifies header badges and other git observers that repository working-tree state changed. Used by git-panel after stage, commit, discard, branch, or stash mutations. */
export function notifyGitStatusChanged(projectId?: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<{ projectId?: string }>(GIT_STATUS_CHANGED_EVENT, {
    detail: { projectId },
  }));
}

/** Subscribes to git working-tree mutation notifications. Used by project-workspace's useGitBadgeCount hook. */
export function subscribeGitStatusChanged(listener: (projectId?: string) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (event: Event) => {
    const customEvent = event as CustomEvent<{ projectId?: string }>;
    listener(customEvent.detail?.projectId);
  };
  window.addEventListener(GIT_STATUS_CHANGED_EVENT, handler);
  return () => window.removeEventListener(GIT_STATUS_CHANGED_EVENT, handler);
}

/** Inserts a markdown/code quote directly into the active chat composer without deep cross-module imports. Used by git-panel ("Quote to chat") and file viewers. */
export function requestInsertComposerText(text: string): void {
  if (typeof window === 'undefined' || !text) return;
  window.dispatchEvent(new CustomEvent<{ text: string }>(COMPOSER_INSERT_TEXT_EVENT, {
    detail: { text },
  }));
}

/** Subscribes to composer text-insertion requests from companion panels. Used by chat's ChatInterface. */
export function subscribeInsertComposerText(listener: (text: string) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (event: Event) => {
    const customEvent = event as CustomEvent<{ text: string }>;
    if (customEvent.detail?.text) {
      listener(customEvent.detail.text);
    }
  };
  window.addEventListener(COMPOSER_INSERT_TEXT_EVENT, handler);
  return () => window.removeEventListener(COMPOSER_INSERT_TEXT_EVENT, handler);
}

/** Requests opening the desktop right-side workbench panel (`git` or `files`). Used by chat turn-change summaries to jump straight to Git review. */
export function requestOpenSidePanel(panel: 'git' | 'files'): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<{ panel: 'git' | 'files' }>(OPEN_SIDE_PANEL_EVENT, {
    detail: { panel },
  }));
}

/** Subscribes to requests to open the desktop right-side workbench panel. Used by project-workspace's WorkspaceMain. */
export function subscribeOpenSidePanel(listener: (panel: 'git' | 'files') => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (event: Event) => {
    const customEvent = event as CustomEvent<{ panel: 'git' | 'files' }>;
    if (customEvent.detail?.panel) {
      listener(customEvent.detail.panel);
    }
  };
  window.addEventListener(OPEN_SIDE_PANEL_EVENT, handler);
  return () => window.removeEventListener(OPEN_SIDE_PANEL_EVENT, handler);
}

// ---------------------------
//----------------- IMAGE BLOB CACHE ------------

type ImageCacheEntry = {
  key: string;
  objectUrl: string | null;
  promise: Promise<string | null>;
  users: number;
  bytes: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  controller: AbortController | null;
  dropped: boolean;
};

const DEFAULT_IMAGE_IDLE_GRACE_MS = 60_000;
const MAX_IDLE_IMAGE_ENTRIES = 64;
const MAX_IDLE_IMAGE_BYTES = 96 * 1024 * 1024;
const MAX_IMAGE_DIMENSION_ENTRIES = 256;

let imageIdleGraceMs = DEFAULT_IMAGE_IDLE_GRACE_MS;

const imageCacheEntries = new Map<string, ImageCacheEntry>();
const idleImagePool = new Set<ImageCacheEntry>();
let idleImageBytes = 0;

const imageDimensionCache = new Map<string, CachedImageDimensions>();

function dropImageCacheEntry(entry: ImageCacheEntry): void {
  if (entry.idleTimer !== null) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
  if (idleImagePool.delete(entry)) {
    idleImageBytes = Math.max(0, idleImageBytes - entry.bytes);
  }
  if (imageCacheEntries.get(entry.key) === entry) {
    imageCacheEntries.delete(entry.key);
  }
  if (entry.dropped) {
    return;
  }
  entry.dropped = true;
  if (entry.controller) {
    entry.controller.abort();
    entry.controller = null;
  }
  const url = entry.objectUrl;
  entry.objectUrl = null;
  if (url) {
    URL.revokeObjectURL(url);
  }
}

function evictIdleImageOverflow(): void {
  while (idleImagePool.size > MAX_IDLE_IMAGE_ENTRIES || idleImageBytes > MAX_IDLE_IMAGE_BYTES) {
    const oldest = idleImagePool.values().next().value;
    if (!oldest) {
      break;
    }
    dropImageCacheEntry(oldest);
  }
}

function releaseImageCacheEntry(entry: ImageCacheEntry): void {
  entry.users = Math.max(0, entry.users - 1);
  if (entry.dropped || entry.users > 0 || imageCacheEntries.get(entry.key) !== entry) {
    return;
  }

  // Cancel in-flight fetches that no longer have any mounted consumers.
  if (entry.objectUrl === null) {
    dropImageCacheEntry(entry);
    return;
  }

  if (idleImagePool.delete(entry)) {
    idleImageBytes = Math.max(0, idleImageBytes - entry.bytes);
  }
  idleImagePool.add(entry);
  idleImageBytes += entry.bytes;

  if (entry.idleTimer !== null) {
    clearTimeout(entry.idleTimer);
  }

  if (imageIdleGraceMs <= 0) {
    dropImageCacheEntry(entry);
    return;
  }

  entry.idleTimer = setTimeout(() => {
    dropImageCacheEntry(entry);
  }, imageIdleGraceMs);
  evictIdleImageOverflow();
}

/**
 * Synchronously peeks an already-resolved ObjectURL from the image LRU cache.
 * Used by chat and code-editor image renderers so remounts paint on frame 1 with zero flicker.
 */
export function peekCachedImageUrl(cacheKey: string): string | null {
  const entry = imageCacheEntries.get(cacheKey);
  if (!entry || entry.dropped) {
    return null;
  }
  return entry.objectUrl;
}

/**
 * Acquires a reference-counted ObjectURL for `cacheKey`, keeping resolved URLs warm
 * in an idle LRU pool (60s grace period) across streaming/scroll remounts.
 * Used by chat's MarkdownImage/ChatMessageImages and code-editor's MarkdownPreview.
 */
export function acquireCachedImageUrl(
  cacheKey: string,
  fetcher: (signal: AbortSignal) => Promise<Blob | null>,
): CachedImageHandle {
  let entry = imageCacheEntries.get(cacheKey);

  if (!entry || entry.dropped) {
    const controller = new AbortController();
    const nextEntry: ImageCacheEntry = {
      key: cacheKey,
      objectUrl: null,
      promise: Promise.resolve(null),
      users: 0,
      bytes: 0,
      idleTimer: null,
      controller,
      dropped: false,
    };

    const promise = (async () => {
      try {
        const blob = await fetcher(controller.signal);
        if (nextEntry.dropped || imageCacheEntries.get(cacheKey) !== nextEntry) {
          return null;
        }
        if (!blob) {
          dropImageCacheEntry(nextEntry);
          return null;
        }
        const objectUrl = URL.createObjectURL(blob);
        nextEntry.objectUrl = objectUrl;
        nextEntry.bytes = blob.size;
        nextEntry.controller = null;
        if (nextEntry.users === 0) {
          releaseImageCacheEntry(nextEntry);
        }
        return objectUrl;
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          return null;
        }
        dropImageCacheEntry(nextEntry);
        return null;
      }
    })();

    nextEntry.promise = promise;
    imageCacheEntries.set(cacheKey, nextEntry);
    entry = nextEntry;
  }

  if (entry.idleTimer !== null) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
  if (idleImagePool.delete(entry)) {
    idleImageBytes = Math.max(0, idleImageBytes - entry.bytes);
  }

  entry.users += 1;
  const boundEntry = entry;
  let released = false;

  return {
    url: boundEntry.objectUrl,
    promise: boundEntry.promise,
    release: () => {
      if (released) {
        return;
      }
      released = true;
      releaseImageCacheEntry(boundEntry);
    },
  };
}

/** Immediately drops and revokes a cached ObjectURL entry (e.g. when an image fails to decode). */
export function invalidateCachedImageUrl(cacheKey: string): void {
  const entry = imageCacheEntries.get(cacheKey);
  if (entry) {
    dropImageCacheEntry(entry);
  }
}

/** Stores decoded natural image dimensions so remounts lock aspect-ratio without layout shift. */
export function rememberImageDimensions(cacheKey: string, dimensions: CachedImageDimensions): void {
  if (
    !Number.isFinite(dimensions.width)
    || !Number.isFinite(dimensions.height)
    || dimensions.width <= 0
    || dimensions.height <= 0
  ) {
    return;
  }
  if (imageDimensionCache.has(cacheKey)) {
    imageDimensionCache.delete(cacheKey);
  }
  imageDimensionCache.set(cacheKey, dimensions);
  if (imageDimensionCache.size > MAX_IMAGE_DIMENSION_ENTRIES) {
    const oldestKey = imageDimensionCache.keys().next().value;
    if (oldestKey !== undefined) {
      imageDimensionCache.delete(oldestKey);
    }
  }
}

/** Returns previously remembered natural dimensions for `cacheKey`, or null if unseen. */
export function getCachedImageDimensions(cacheKey: string): CachedImageDimensions | null {
  return imageDimensionCache.get(cacheKey) ?? null;
}

/** Overrides the idle grace period before cached image ObjectURLs are revoked; used by unit tests. */
export function setImageCacheGracePeriodMsForTest(ms: number): void {
  imageIdleGraceMs = ms;
}

/** Revokes and clears all cached image ObjectURLs and remembered dimensions; used by unit tests. */
export function clearImageBlobCache(): void {
  for (const entry of Array.from(imageCacheEntries.values())) {
    dropImageCacheEntry(entry);
  }
  imageCacheEntries.clear();
  idleImagePool.clear();
  idleImageBytes = 0;
  imageDimensionCache.clear();
  imageIdleGraceMs = DEFAULT_IMAGE_IDLE_GRACE_MS;
}
