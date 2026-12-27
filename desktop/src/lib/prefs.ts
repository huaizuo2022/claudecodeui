import type {
  AirhelmDesktopIPC,
  DesktopPrefs,
  ProviderId,
  SoundMode,
  TextSizePreset,
  ThemeMode,
} from '@desktop/lib/types';

const PREFS_KEY = 'airhelm-kettu-desktop-prefs-v1';

export const ZOOM_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0.8, label: '80%' },
  { value: 0.9, label: '90%' },
  { value: 1, label: '100%' },
  { value: 1.1, label: '110%' },
  { value: 1.2, label: '120%' },
  { value: 1.25, label: '125%' },
  { value: 1.5, label: '150%' },
];

export const TEXT_SIZE_OPTIONS: Array<{ value: TextSizePreset; label: string; px: number }> = [
  { value: 'small', label: '小', px: 14 },
  { value: 'default', label: '默认', px: 15 },
  { value: 'large', label: '大', px: 16 },
  { value: 'xlarge', label: '特大', px: 18 },
];

export const PROVIDER_META: Record<
  ProviderId,
  { name: string; short: string; color: string; bg: string }
> = {
  claude: { name: 'Claude Code', short: 'Claude', color: '#d97757', bg: 'rgba(217,119,87,0.14)' },
  codex: { name: 'Codex', short: 'Codex', color: '#10a37f', bg: 'rgba(16,163,127,0.14)' },
  antigravity: { name: 'Antigravity', short: 'AGY', color: '#0f9d58', bg: 'rgba(15,157,88,0.14)' },
  cursor: { name: 'Cursor', short: 'Cursor', color: '#6366f1', bg: 'rgba(99,102,241,0.14)' },
  opencode: { name: 'OpenCode', short: 'OpenCode', color: '#64748b', bg: 'rgba(100,116,139,0.14)' },
};

export const DEFAULT_PREFS: DesktopPrefs = {
  theme: 'system',
  zoom: 1,
  textSize: 'default',
  conversationWidth: 'standard',
  soundMode: 'background',
  sidebarWidth: 272,
  sidebarView: 'recent',
  collapsedProjects: [],
  defaultProvider: 'claude',
  permissionMode: 'bypassPermissions',
  providerFilter: [],
};

export function getDesktopIPC(): AirhelmDesktopIPC | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { airhelmDesktop?: AirhelmDesktopIPC }).airhelmDesktop;
}

export function loadPrefs(): DesktopPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<DesktopPrefs>;
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      zoom: normalizeZoom(parsed.zoom),
      sidebarWidth: Math.min(400, Math.max(220, Number(parsed.sidebarWidth) || 272)),
      collapsedProjects: Array.isArray(parsed.collapsedProjects) ? parsed.collapsedProjects : [],
      providerFilter: Array.isArray(parsed.providerFilter) ? parsed.providerFilter : [],
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePrefs(prefs: DesktopPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors.
  }
}

export function normalizeZoom(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 1;
  return Math.round(Math.min(1.5, Math.max(0.8, num)) * 20) / 20;
}

export function resolveDarkMode(theme: ThemeMode): boolean {
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
}

export function applyPrefsToDocument(prefs: DesktopPrefs): void {
  const root = document.documentElement;
  const dark = resolveDarkMode(prefs.theme);
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.textSize = prefs.textSize;
  root.dataset.conversationWidth = prefs.conversationWidth;
  root.style.setProperty('--zoom', String(prefs.zoom));

  const ipc = getDesktopIPC();
  ipc?.syncTheme?.(dark ? 'dark' : 'light');

  if (ipc?.setZoomFactor) {
    root.style.zoom = '';
    void ipc.setZoomFactor(prefs.zoom);
  } else {
    root.style.zoom = prefs.zoom === 1 ? '' : String(prefs.zoom);
  }
}

export function formatRelativeAge(iso?: string | null): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d`;
  return `${Math.floor(diffDay / 30)}mo`;
}

let audioCtx: AudioContext | null = null;

export function playChime(kind: 'done' | 'approval' | 'error', mode: SoundMode): void {
  if (mode === 'off' || typeof window === 'undefined') return;
  if (mode === 'background' && !document.hidden && document.hasFocus()) return;
  try {
    const Ctx =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    const now = audioCtx.currentTime;
    const notes =
      kind === 'approval'
        ? [880, 1174.66]
        : kind === 'error'
          ? [329.63, 246.94]
          : [587.33, 880];
    notes.forEach((freq, idx) => {
      if (!audioCtx) return;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.085);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.085);
      gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.085 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.085 + 0.22);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + idx * 0.085);
      osc.stop(now + idx * 0.085 + 0.24);
    });
  } catch {
    // Ignore Web Audio errors prior to gesture.
  }
}
