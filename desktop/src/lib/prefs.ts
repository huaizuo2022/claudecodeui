import type {
  AirhelmDesktopIPC,
  DarkPaletteId,
  DesktopPrefs,
  LightPaletteId,
  ProviderId,
  SoundMode,
  TextSizePreset,
  ThemeMode,
  ThemePaletteId,
} from '@desktop/lib/types';

const PREFS_KEY = 'airhelm-kettu-desktop-prefs-v1';

export type ThemePaletteMeta = {
  id: ThemePaletteId;
  scheme: 'dark' | 'light';
  name: string;
  tag: string;
  desc: string;
  preview: {
    sidebar: string;
    app: string;
    surface: string;
    bubble: string;
    accent: string;
    fox: string;
    ink: string;
  };
};

export const DARK_PALETTES: Array<ThemePaletteMeta & { id: DarkPaletteId; scheme: 'dark' }> = [
  {
    id: 'obsidian',
    scheme: 'dark',
    name: '默认曜石',
    tag: 'Obsidian',
    desc: '经典中性碳黑，克制耐看',
    preview: {
      sidebar: '#111113',
      app: '#141416',
      surface: '#1c1c20',
      bubble: '#25252b',
      accent: '#5b9aff',
      fox: '#ff7a45',
      ink: '#ececef',
    },
  },
  {
    id: 'midnight',
    scheme: 'dark',
    name: '午夜靛蓝',
    tag: 'Tokyo Night',
    desc: '深海蓝紫底色与霓虹靛蓝，层级通透',
    preview: {
      sidebar: '#16161e',
      app: '#1a1b26',
      surface: '#24283b',
      bubble: '#292e42',
      accent: '#7aa2f7',
      fox: '#ff9e64',
      ink: '#c0caf5',
    },
  },
  {
    id: 'catppuccin',
    scheme: 'dark',
    name: '莫卡柔紫',
    tag: 'Catppuccin Mocha',
    desc: '奶油柔雾暗紫灰，长时间编码极舒适',
    preview: {
      sidebar: '#181825',
      app: '#1e1e2e',
      surface: '#262638',
      bubble: '#313244',
      accent: '#cba6f7',
      fox: '#fab387',
      ink: '#cdd6f4',
    },
  },
  {
    id: 'nord',
    scheme: 'dark',
    name: '北欧极光',
    tag: 'Nord',
    desc: '冰川灰蓝极简风，低饱和冷静专注',
    preview: {
      sidebar: '#222730',
      app: '#282e39',
      surface: '#313846',
      bubble: '#3b4252',
      accent: '#88c0d0',
      fox: '#d08770',
      ink: '#eceff4',
    },
  },
  {
    id: 'rose-pine',
    scheme: 'dark',
    name: '玫瑰松木',
    tag: 'Rosé Pine',
    desc: '丝绒暖夜黑配柔雾玫瑰金，优雅温润',
    preview: {
      sidebar: '#151320',
      app: '#191724',
      surface: '#211f30',
      bubble: '#2a273f',
      accent: '#ebbcba',
      fox: '#f6c177',
      ink: '#e0def4',
    },
  },
  {
    id: 'gruvbox',
    scheme: 'dark',
    name: '复古暖棕',
    tag: 'Gruvbox Dark',
    desc: '低蓝光暖木炭棕，琥珀金点缀护眼',
    preview: {
      sidebar: '#191b1c',
      app: '#1f2223',
      surface: '#282828',
      bubble: '#34312f',
      accent: '#fabd2f',
      fox: '#fe8019',
      ink: '#ebdbb2',
    },
  },
  {
    id: 'slate',
    scheme: 'dark',
    name: '深空石板',
    tag: 'GitHub Dimmed',
    desc: '柔和灰蓝暗底，对比度适中不发沉',
    preview: {
      sidebar: '#1c2128',
      app: '#22272e',
      surface: '#2b313a',
      bubble: '#333b46',
      accent: '#539bf5',
      fox: '#f0883e',
      ink: '#cdd9e5',
    },
  },
  {
    id: 'oled',
    scheme: 'dark',
    name: '纯黑极简',
    tag: 'True Black',
    desc: '高锐度纯黑背景，适合 OLED 屏幕',
    preview: {
      sidebar: '#050506',
      app: '#09090b',
      surface: '#121215',
      bubble: '#1b1b20',
      accent: '#60a5fa',
      fox: '#fb923c',
      ink: '#f4f4f5',
    },
  },
];

export const LIGHT_PALETTES: Array<ThemePaletteMeta & { id: LightPaletteId; scheme: 'light' }> = [
  {
    id: 'porcelain',
    scheme: 'light',
    name: '默认瓷白',
    tag: 'Porcelain',
    desc: '经典 macOS 纯净亮白',
    preview: {
      sidebar: '#f5f5f7',
      app: '#ffffff',
      surface: '#f8f8fa',
      bubble: '#f1f1f4',
      accent: '#0060e2',
      fox: '#f2581b',
      ink: '#18181b',
    },
  },
  {
    id: 'paper',
    scheme: 'light',
    name: '暖纸护眼',
    tag: 'Warm Paper',
    desc: '微暖书纸米白，柔光不刺眼',
    preview: {
      sidebar: '#f2ece2',
      app: '#fbf8f3',
      surface: '#f5efe6',
      bubble: '#ede5d9',
      accent: '#b8532a',
      fox: '#d96b27',
      ink: '#2d261e',
    },
  },
  {
    id: 'latte',
    scheme: 'light',
    name: '燕麦拿铁',
    tag: 'Catppuccin Latte',
    desc: '柔雾浅灰蓝底配清爽紫罗兰',
    preview: {
      sidebar: '#e6e9ef',
      app: '#eff1f5',
      surface: '#e8ebf1',
      bubble: '#dce0e8',
      accent: '#7287fd',
      fox: '#fe640b',
      ink: '#4c4f69',
    },
  },
  {
    id: 'sage',
    scheme: 'light',
    name: '雾松青灰',
    tag: 'Everforest Light',
    desc: '低饱和淡青灰底配苔藓绿，清爽护眼',
    preview: {
      sidebar: '#ebf0e6',
      app: '#f6f8f3',
      surface: '#eef2ea',
      bubble: '#e2e9dc',
      accent: '#2e8b57',
      fox: '#d97736',
      ink: '#2c352b',
    },
  },
];

export const ALL_THEME_PALETTES: ThemePaletteMeta[] = [...DARK_PALETTES, ...LIGHT_PALETTES];

const VALID_DARK_PALETTES = new Set<string>(DARK_PALETTES.map((p) => p.id));
const VALID_LIGHT_PALETTES = new Set<string>(LIGHT_PALETTES.map((p) => p.id));
const VALID_SIDEBAR_VIEWS = new Set<string>(['recent', 'projects', 'starred', 'running']);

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
  darkPalette: 'obsidian',
  lightPalette: 'porcelain',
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
      darkPalette:
        typeof parsed.darkPalette === 'string' && VALID_DARK_PALETTES.has(parsed.darkPalette)
          ? (parsed.darkPalette as DarkPaletteId)
          : DEFAULT_PREFS.darkPalette,
      lightPalette:
        typeof parsed.lightPalette === 'string' && VALID_LIGHT_PALETTES.has(parsed.lightPalette)
          ? (parsed.lightPalette as LightPaletteId)
          : DEFAULT_PREFS.lightPalette,
      zoom: normalizeZoom(parsed.zoom),
      sidebarWidth: Math.min(400, Math.max(220, Number(parsed.sidebarWidth) || 272)),
      sidebarView:
        typeof parsed.sidebarView === 'string' && VALID_SIDEBAR_VIEWS.has(parsed.sidebarView)
          ? (parsed.sidebarView as DesktopPrefs['sidebarView'])
          : DEFAULT_PREFS.sidebarView,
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
  const palette = dark ? prefs.darkPalette : prefs.lightPalette;
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.palette = palette;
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
