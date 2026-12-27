import type { CSSProperties } from 'react';

export type BotAvatarPreset = {
  id: string;
  label: string;
};

export type BotAvatarPalette = {
  id: string;
  label: string;
  bg: string;
  fg: string;
  accent: string;
};

export const BOT_AVATAR_PRESETS: BotAvatarPreset[] = [
  { id: 'fox', label: '狐狸' },
  { id: 'cat', label: '折耳猫' },
  { id: 'owl', label: '猫头鹰' },
  { id: 'bear', label: '棕熊' },
  { id: 'rabbit', label: '折纸兔' },
  { id: 'wolf', label: '灰狼' },
  { id: 'panda', label: '熊猫' },
  { id: 'deer', label: '梅花鹿' },
  { id: 'whale', label: '蓝鲸' },
  { id: 'crane', label: '纸鹤' },
  { id: 'shiba', label: '柴犬' },
  { id: 'penguin', label: '企鹅' },
];

export const BOT_AVATAR_PALETTES: BotAvatarPalette[] = [
  { id: 'amber', label: '琥珀', bg: '#fef3c7', fg: '#b45309', accent: '#f59e0b' },
  { id: 'indigo', label: '靛蓝', bg: '#e0e7ff', fg: '#3730a3', accent: '#6366f1' },
  { id: 'emerald', label: '翠绿', bg: '#d1fae5', fg: '#065f46', accent: '#10b981' },
  { id: 'rose', label: '玫瑰', bg: '#ffe4e6', fg: '#9f1239', accent: '#f43f5e' },
  { id: 'sky', label: '晴空', bg: '#e0f2fe', fg: '#075985', accent: '#0ea5e9' },
  { id: 'violet', label: '紫罗兰', bg: '#ede9fe', fg: '#5b21b6', accent: '#8b5cf6' },
  { id: 'coral', label: '珊瑚', bg: '#ffedd5', fg: '#9a3412', accent: '#f97316' },
  { id: 'slate', label: '玄墨', bg: '#e2e8f0', fg: '#1e293b', accent: '#64748b' },
];

function renderOrigamiGlyph(preset: string, fg: string, accent: string) {
  switch (preset) {
    case 'cat':
      return (
        <>
          <polygon points="8,10 14,15 10,20" fill={accent} />
          <polygon points="28,10 22,15 26,20" fill={accent} />
          <polygon points="10,16 26,16 23,28 13,28" fill={fg} />
          <polygon points="14,19 22,19 18,26" fill="#fff" opacity="0.24" />
          <circle cx="14.5" cy="21" r="1.3" fill="#fff" />
          <circle cx="21.5" cy="21" r="1.3" fill="#fff" />
        </>
      );
    case 'owl':
      return (
        <>
          <polygon points="10,11 16,15 10,22" fill={accent} />
          <polygon points="26,11 20,15 26,22" fill={accent} />
          <polygon points="10,14 26,14 24,28 12,28" fill={fg} />
          <circle cx="14.5" cy="19.5" r="2.7" fill="#fff" />
          <circle cx="21.5" cy="19.5" r="2.7" fill="#fff" />
          <circle cx="14.5" cy="19.5" r="1.2" fill={fg} />
          <circle cx="21.5" cy="19.5" r="1.2" fill={fg} />
          <polygon points="18,21.5 16.5,24.5 19.5,24.5" fill={accent} />
        </>
      );
    case 'bear':
      return (
        <>
          <circle cx="11" cy="13" r="3.5" fill={accent} />
          <circle cx="25" cy="13" r="3.5" fill={accent} />
          <polygon points="9,16 14,11 22,11 27,16 24,27 12,27" fill={fg} />
          <polygon points="14,20 22,20 20,25 16,25" fill="#fff" opacity="0.28" />
          <circle cx="14.5" cy="18.5" r="1.2" fill="#fff" />
          <circle cx="21.5" cy="18.5" r="1.2" fill="#fff" />
        </>
      );
    case 'rabbit':
      return (
        <>
          <polygon points="12,7 16,15 11,16" fill={accent} />
          <polygon points="24,7 20,15 25,16" fill={accent} />
          <polygon points="10,16 26,16 23,28 13,28" fill={fg} />
          <circle cx="15" cy="21" r="1.3" fill="#fff" />
          <circle cx="21" cy="21" r="1.3" fill="#fff" />
          <polygon points="18,23 16.8,24.8 19.2,24.8" fill={accent} />
        </>
      );
    case 'wolf':
      return (
        <>
          <polygon points="8,9 15,15 10,20" fill={fg} />
          <polygon points="28,9 21,15 26,20" fill={fg} />
          <polygon points="10,16 26,16 18,29" fill={accent} />
          <polygon points="13,16 23,16 18,27" fill={fg} />
          <circle cx="15" cy="20" r="1.2" fill="#fff" />
          <circle cx="21" cy="20" r="1.2" fill="#fff" />
        </>
      );
    case 'panda':
      return (
        <>
          <circle cx="11" cy="12.5" r="3.2" fill={fg} />
          <circle cx="25" cy="12.5" r="3.2" fill={fg} />
          <polygon points="10,15 18,11 26,15 24,27 12,27" fill="#fff" stroke={fg} strokeWidth="1.4" />
          <ellipse cx="14.5" cy="19.5" rx="2.3" ry="2.8" fill={fg} />
          <ellipse cx="21.5" cy="19.5" rx="2.3" ry="2.8" fill={fg} />
          <circle cx="14.7" cy="19.2" r="0.9" fill="#fff" />
          <circle cx="21.3" cy="19.2" r="0.9" fill="#fff" />
        </>
      );
    case 'deer':
      return (
        <>
          <path d="M13 13 L10 8 M12 10 L14 8 M23 13 L26 8 M24 10 L22 8" stroke={accent} strokeWidth="2" strokeLinecap="round" />
          <polygon points="11,14 25,14 18,29" fill={fg} />
          <polygon points="14,14 22,14 18,26" fill="#fff" opacity="0.22" />
          <circle cx="15" cy="19.5" r="1.2" fill="#fff" />
          <circle cx="21" cy="19.5" r="1.2" fill="#fff" />
        </>
      );
    case 'whale':
      return (
        <>
          <polygon points="8,21 14,14 24,14 28,20 23,26 11,26" fill={fg} />
          <polygon points="24,19 30,14 29,23" fill={accent} />
          <polygon points="11,22 22,22 20,26 12,26" fill="#fff" opacity="0.35" />
          <circle cx="14.5" cy="19" r="1.2" fill="#fff" />
        </>
      );
    case 'crane':
      return (
        <>
          <polygon points="7,17 18,14 14,22" fill={accent} />
          <polygon points="18,14 29,11 22,22" fill={fg} />
          <polygon points="14,22 22,22 18,28" fill={fg} opacity="0.82" />
          <polygon points="18,14 20,9 23,12" fill={accent} />
        </>
      );
    case 'shiba':
      return (
        <>
          <polygon points="9,10 15,15 10,19" fill={accent} />
          <polygon points="27,10 21,15 26,19" fill={accent} />
          <polygon points="10,15 26,15 23,28 13,28" fill={fg} />
          <polygon points="13,20 23,20 21,27 15,27" fill="#fff" opacity="0.72" />
          <circle cx="14.5" cy="19.5" r="1.2" fill="#fff" />
          <circle cx="21.5" cy="19.5" r="1.2" fill="#fff" />
          <circle cx="18" cy="23.2" r="1.2" fill={fg} />
        </>
      );
    case 'penguin':
      return (
        <>
          <polygon points="12,10 24,10 26,28 10,28" fill={fg} />
          <polygon points="14,15 22,15 23,27 13,27" fill="#fff" opacity="0.88" />
          <circle cx="15" cy="14" r="1.1" fill="#fff" />
          <circle cx="21" cy="14" r="1.1" fill="#fff" />
          <polygon points="18,15.5 16,18.2 20,18.2" fill={accent} />
        </>
      );
    case 'fox':
    default:
      return (
        <>
          <polygon points="8,9 16,15 10,21" fill={accent} />
          <polygon points="28,9 20,15 26,21" fill={accent} />
          <polygon points="10,15 26,15 18,29" fill={fg} />
          <polygon points="14,21 22,21 18,29" fill="#fff" opacity="0.78" />
          <circle cx="14.5" cy="19.5" r="1.25" fill="#fff" />
          <circle cx="21.5" cy="19.5" r="1.25" fill="#fff" />
          <circle cx="18" cy="27.2" r="1.2" fill={fg} />
        </>
      );
  }
}

export function BotAvatar({
  preset = 'fox',
  palette = 'amber',
  size = 34,
  style,
}: {
  preset?: string;
  palette?: string;
  size?: number;
  style?: CSSProperties;
}) {
  const pal = BOT_AVATAR_PALETTES.find((p) => p.id === palette) ?? BOT_AVATAR_PALETTES[0];
  return (
    <span
      className="k-bot-avatar"
      style={{
        width: size,
        height: size,
        background: pal.bg,
        borderRadius: Math.round(size * 0.28),
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: 'none',
        boxShadow: 'inset 0 0 0 1px rgba(15, 23, 42, 0.08)',
        ...style,
      }}
    >
      <svg width={size} height={size} viewBox="0 0 36 36" aria-hidden="true">
        {renderOrigamiGlyph(preset, pal.fg, pal.accent)}
      </svg>
    </span>
  );
}
