import {
  BarChart3,
  Folder,
  Moon,
  QrCode,
  Search,
  Settings,
  SquarePen,
  Star,
  Sun,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { ProviderBadge } from '@desktop/components/ProviderBadge';
import { bridgeApi } from '@desktop/lib/bridgeApi';
import { ALL_THEME_PALETTES, formatRelativeAge } from '@desktop/lib/prefs';
import type {
  ConversationItem,
  DarkPaletteId,
  LightPaletteId,
  ProjectRecord,
} from '@desktop/lib/types';

type CommandPaletteProps = {
  open: boolean;
  recent: ConversationItem[];
  starred?: ConversationItem[];
  projects: ProjectRecord[];
  isDark: boolean;
  activePaletteId?: string;
  onClose: () => void;
  onSelectSession: (item: {
    sessionId: string;
    projectId: string | null;
    provider: ConversationItem['provider'];
  }) => void;
  onNewChat: (projectId?: string | null) => void;
  onOpenStarred?: () => void;
  onOpenSettings: () => void;
  onOpenUsage: () => void;
  onOpenPairing: () => void;
  onToggleTheme: () => void;
  onSelectPalette?: (scheme: 'dark' | 'light', id: DarkPaletteId | LightPaletteId) => void;
  onStepZoom: (delta: number) => void;
};

type PaletteRow = {
  id: string;
  label: string;
  meta?: string;
  icon: React.ReactNode;
  run: () => void;
};

export function CommandPalette({
  open,
  recent,
  starred = [],
  projects,
  isDark,
  activePaletteId,
  onClose,
  onSelectSession,
  onNewChat,
  onOpenStarred,
  onOpenSettings,
  onOpenUsage,
  onOpenPairing,
  onToggleTheme,
  onSelectPalette,
  onStepZoom,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [remoteHits, setRemoteHits] = useState<ConversationItem[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIdx(0);
    setRemoteHits([]);
    window.setTimeout(() => inputRef.current?.focus(), 10);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setRemoteHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void bridgeApi
        .searchSessions(trimmed)
        .then((hits) => setRemoteHits(hits))
        .catch(() => {});
    }, 180);
    return () => window.clearTimeout(timer);
  }, [open, query]);

  const rows = useMemo<PaletteRow[]>(() => {
    const q = query.trim().toLowerCase();
    const list: PaletteRow[] = [];

    const actions: PaletteRow[] = [
      {
        id: 'act-new',
        label: '新建对话',
        meta: '⌘N',
        icon: <SquarePen size={15} />,
        run: () => onNewChat(),
      },
      ...(onOpenStarred
        ? [
            {
              id: 'act-starred',
              label: '查看星标收藏',
              meta:
                starred.length > 0
                  ? `${starred.length} 个星标对话`
                  : undefined,
              icon: (
                <Star
                  size={15}
                  fill={starred.length > 0 ? 'currentColor' : 'none'}
                  style={starred.length > 0 ? { color: 'var(--warn)' } : undefined}
                />
              ),
              run: onOpenStarred,
            },
          ]
        : []),
      {
        id: 'act-theme',
        label: isDark ? '切换为浅色外观' : '切换为深色外观',
        icon: isDark ? <Sun size={15} /> : <Moon size={15} />,
        run: onToggleTheme,
      },
      {
        id: 'act-zoom-in',
        label: '放大界面',
        meta: '⌘+',
        icon: <ZoomIn size={15} />,
        run: () => onStepZoom(1),
      },
      {
        id: 'act-zoom-out',
        label: '缩小界面',
        meta: '⌘-',
        icon: <ZoomOut size={15} />,
        run: () => onStepZoom(-1),
      },
      {
        id: 'act-usage',
        label: '打开用量概览',
        icon: <BarChart3 size={15} />,
        run: onOpenUsage,
      },
      {
        id: 'act-pair',
        label: '连接手机（扫码配对）',
        icon: <QrCode size={15} />,
        run: onOpenPairing,
      },
      {
        id: 'act-settings',
        label: '打开设置',
        meta: '⌘,',
        icon: <Settings size={15} />,
        run: onOpenSettings,
      },
    ];

    if (!q) {
      list.push(...actions.slice(0, 5));
    } else {
      list.push(...actions.filter((a) => a.label.toLowerCase().includes(q)));
      if (onSelectPalette) {
        const themeQuery = /主题|配色|theme|dark|light|color/.test(q);
        for (const p of ALL_THEME_PALETTES) {
          const haystack = `${p.name} ${p.tag} ${p.desc} ${p.id} ${p.scheme === 'dark' ? '深色 暗黑' : '浅色 亮色'}`.toLowerCase();
          if (themeQuery || haystack.includes(q)) {
            list.push({
              id: `theme-${p.id}`,
              label: `切换主题：${p.name} (${p.tag})`,
              meta: activePaletteId === p.id ? '当前使用' : p.scheme === 'dark' ? '深色' : '浅色',
              icon: (
                <span
                  className="k-swatch-dot"
                  style={{
                    background: `linear-gradient(135deg, ${p.preview.app} 50%, ${p.preview.accent} 50%)`,
                  }}
                />
              ),
              run: () => onSelectPalette(p.scheme, p.id),
            });
          }
        }
      }
    }

    const starredIds = new Set(starred.map((s) => s.sessionId));
    const seen = new Set<string>();
    const sessionsPool = [...remoteHits, ...starred, ...recent];
    for (const s of sessionsPool) {
      if (seen.has(s.sessionId)) continue;
      if (
        q &&
        !s.sessionTitle.toLowerCase().includes(q) &&
        !s.projectDisplayName.toLowerCase().includes(q)
      ) {
        continue;
      }
      seen.add(s.sessionId);
      const isStarred = starredIds.has(s.sessionId) || Boolean(s.isStarred);
      const metaParts = [
        isStarred ? '★' : '',
        s.projectDisplayName,
        s.lastActivity ? formatRelativeAge(s.lastActivity) : '',
      ].filter(Boolean);
      list.push({
        id: `s-${s.sessionId}`,
        label: s.sessionTitle || '未命名对话',
        meta: metaParts.join(' · '),
        icon: <ProviderBadge provider={s.provider} />,
        run: () =>
          onSelectSession({
            sessionId: s.sessionId,
            projectId: s.projectId,
            provider: s.provider,
          }),
      });
      if (list.length >= 26) break;
    }

    for (const p of projects) {
      if (q && !p.displayName.toLowerCase().includes(q) && !p.fullPath.toLowerCase().includes(q)) {
        continue;
      }
      list.push({
        id: `p-${p.projectId}`,
        label: `在 ${p.displayName} 中新建对话`,
        meta: p.fullPath,
        icon: <Folder size={14} />,
        run: () => onNewChat(p.projectId),
      });
      if (list.length >= 34) break;
    }

    return list;
  }, [
    activePaletteId,
    isDark,
    onNewChat,
    onOpenPairing,
    onOpenSettings,
    onOpenStarred,
    onOpenUsage,
    onSelectPalette,
    onSelectSession,
    onStepZoom,
    onToggleTheme,
    projects,
    query,
    recent,
    remoteHits,
    starred,
  ]);

  if (!open) return null;

  const runItem = (row: PaletteRow) => {
    onClose();
    row.run();
  };

  return (
    <div
      className="k-cmd-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="k-cmd" role="dialog" aria-label="命令面板">
        <div className="k-cmd__head">
          <Search size={15} style={{ color: 'var(--faint)', flex: 'none' }} />
          <input
            ref={inputRef}
            className="k-cmd__input"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIdx((i) => Math.min(rows.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && rows[activeIdx]) {
                e.preventDefault();
                runItem(rows[activeIdx]);
              }
            }}
            placeholder="搜索历史对话、项目或快捷操作…"
          />
          <kbd
            style={{
              fontSize: 11,
              color: 'var(--faint)',
              padding: '1px 5px',
              borderRadius: 4,
              boxShadow: 'inset 0 0 0 0.5px var(--line-strong)',
            }}
          >
            ESC
          </kbd>
        </div>

        <div className="k-cmd__list">
          {rows.length === 0 ? (
            <div style={{ padding: '24px 12px', textAlign: 'center', color: 'var(--faint)' }}>
              没有匹配结果
            </div>
          ) : (
            rows.map((row, idx) => (
              <button
                key={row.id}
                type="button"
                className="k-cmd__item"
                data-active={idx === activeIdx ? 'true' : undefined}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => runItem(row)}
              >
                <span style={{ color: 'var(--muted)', display: 'inline-flex', flex: 'none' }}>
                  {row.icon}
                </span>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {row.label}
                </span>
                {row.meta && (
                  <span
                    style={{
                      fontSize: 11.5,
                      color: 'var(--faint)',
                      maxWidth: 180,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      flex: 'none',
                    }}
                  >
                    {row.meta}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
