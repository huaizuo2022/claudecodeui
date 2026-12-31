import {
  Activity,
  Archive,
  ArchiveRestore,
  BarChart3,
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eraser,
  FileText,
  FilterX,
  FolderOpen,
  GitFork,
  Keyboard,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Palette,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Settings,
  Square,
  SquarePen,
  Star,
  Terminal,
  Trash2,
  Type,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { BotAvatar } from '@desktop/components/BotAvatar';
import {
  ContextMenu,
  type ContextMenuAnchor,
  type ContextMenuEntry,
} from '@desktop/components/ContextMenu';
import { MacFolderIcon, ProviderBadge } from '@desktop/components/ProviderBadge';
import { bridgeApi } from '@desktop/lib/bridgeApi';
import { PROVIDER_META, formatRelativeAge, getDesktopIPC } from '@desktop/lib/prefs';
import {
  buildCliResumeCommand,
  copyTextToClipboard,
  formatShortSessionId,
  formatTranscriptAsMarkdown,
  getCachedProviderSessionId,
  resolveProviderSessionId,
  supportsCliResumeCommand,
} from '@desktop/lib/sessionActions';
import type {
  ArchivedSessionItem,
  BotRecord,
  ConversationItem,
  MainScreen,
  ProjectRecord,
  ProviderId,
  RunningSessionItem,
  SettingsSectionId,
  SidebarViewMode,
} from '@desktop/lib/types';

const FILTER_PROVIDERS: ProviderId[] = ['claude', 'codex', 'cursor', 'opencode', 'antigravity'];

type SidebarMenuState =
  | {
      kind: 'session';
      anchor: ContextMenuAnchor;
      item: ConversationItem;
      archived?: boolean;
      projectPath?: string | null;
    }
  | {
      kind: 'project';
      anchor: ContextMenuAnchor;
      project: ProjectRecord;
    }
  | {
      kind: 'bot';
      anchor: ContextMenuAnchor;
      bot: BotRecord;
    };

type ProviderIdLookupState = {
  status: 'idle' | 'loading' | 'ready' | 'unavailable';
  id: string | null;
};

type SidebarProps = {
  screen: MainScreen;
  sidebarView: SidebarViewMode;
  providerFilter: ProviderId[];
  projects: ProjectRecord[];
  pinned: ConversationItem[];
  starred: ConversationItem[];
  recent: ConversationItem[];
  archived: ArchivedSessionItem[];
  running: RunningSessionItem[];
  bots: BotRecord[];
  collapsedProjects: Set<string>;
  isRefreshing: boolean;
  onChangeView: (view: SidebarViewMode) => void;
  onToggleProviderFilter: (provider: ProviderId) => void;
  onClearProviderFilter: () => void;
  onToggleProject: (projectId: string) => void;
  onOpenSearch: () => void;
  onNewChat: (projectId?: string | null) => void;
  onOpenBots: (botId?: string | null) => void;
  onOpenBotChat: (botId: string) => void;
  onSelectSession: (item: {
    sessionId: string;
    projectId: string | null;
    provider: ConversationItem['provider'];
  }) => void;
  onTogglePin: (sessionId: string, currentlyPinned: boolean) => void;
  onToggleSessionStar: (sessionId: string, item?: ConversationItem) => void;
  onRenameSession: (sessionId: string, newTitle: string) => void;
  onForkSession: (sessionId: string) => void;
  onClearSessionContext: (sessionId: string) => void;
  onAbortSession: (sessionId: string) => void;
  onArchiveSession: (sessionId: string, title: string) => void;
  onRestoreSession: (sessionId: string, title: string) => void;
  onDeleteSession: (sessionId: string, title: string) => void;
  onRenameProject: (projectId: string, displayName: string) => void;
  onToggleProjectStar: (projectId: string) => void;
  onNotify: (message: string) => void;
  onOpenUsage: () => void;
  onOpenSettings: (section?: SettingsSectionId) => void;
  onExitSettings: () => void;
  onOpenPhonePairing: () => void;
  onRefresh: () => void;
  onCollapse: () => void;
};

const SETTINGS_NAV: Array<{ id: SettingsSectionId; label: string; icon: typeof Palette }> = [
  { id: 'appearance', label: '外观与缩放', icon: Palette },
  { id: 'usage', label: '用量与配额', icon: BarChart3 },
  { id: 'pairing', label: '手机扫码配对', icon: QrCode },
  { id: 'shortcuts', label: '快捷键与通用', icon: Keyboard },
];

export function Sidebar({
  screen,
  sidebarView,
  providerFilter,
  projects,
  pinned,
  starred,
  recent,
  archived,
  running,
  bots,
  collapsedProjects,
  isRefreshing,
  onChangeView,
  onToggleProviderFilter,
  onClearProviderFilter,
  onToggleProject,
  onOpenSearch,
  onNewChat,
  onOpenBots,
  onOpenBotChat,
  onSelectSession,
  onTogglePin,
  onToggleSessionStar,
  onRenameSession,
  onForkSession,
  onClearSessionContext,
  onAbortSession,
  onArchiveSession,
  onRestoreSession,
  onDeleteSession,
  onRenameProject,
  onToggleProjectStar,
  onNotify,
  onOpenUsage,
  onOpenSettings,
  onExitSettings,
  onOpenPhonePairing,
  onRefresh,
  onCollapse,
}: SidebarProps) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [menuState, setMenuState] = useState<SidebarMenuState | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null);
  const [renameProjectDraft, setRenameProjectDraft] = useState('');
  const [botsExpanded, setBotsExpanded] = useState(true);
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const [providerIdLookup, setProviderIdLookup] = useState<ProviderIdLookupState>({
    status: 'idle',
    id: null,
  });
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [copiedIdFlash, setCopiedIdFlash] = useState(false);

  const providerIdReqSeqRef = useRef(0);

  const projectById = useMemo(() => {
    const map = new Map<string, ProjectRecord>();
    for (const proj of projects) {
      map.set(proj.projectId, proj);
    }
    return map;
  }, [projects]);

  // Kettu-style strict separation: Bot main/work sessions & ~/.cloudcli/bots/*
  // internal workspaces stay inside the dedicated Bots section and never pollute
  // the user's normal Recent / Projects conversation lists.
  const { botSessionIds, botWorkspacePaths } = useMemo(() => {
    const sids = new Set<string>();
    const paths = new Set<string>();
    for (const bot of bots) {
      if (bot.mainSessionId) sids.add(bot.mainSessionId);
      for (const chat of bot.chats ?? []) {
        if (chat.sessionId) sids.add(chat.sessionId);
      }
      if (bot.workspaceDir) paths.add(bot.workspaceDir);
      for (const run of bot.workRuns ?? []) {
        if (run.sessionId && run.visibility !== 'project') sids.add(run.sessionId);
        if (run.worktreePath) paths.add(run.worktreePath);
      }
    }
    return { botSessionIds: sids, botWorkspacePaths: paths };
  }, [bots]);

  const isBotInternalProject = (fullPath: string | null | undefined): boolean => {
    if (!fullPath) return false;
    if (botWorkspacePaths.has(fullPath)) return true;
    return fullPath.includes('/.cloudcli/bots/') || fullPath.endsWith('/.cloudcli/bots');
  };

  const isBotSession = (sessionId: string, projectDisplayName?: string): boolean => {
    if (botSessionIds.has(sessionId)) return true;
    if (projectDisplayName && /^bot-[a-f0-9]{6,}$/i.test(projectDisplayName.trim())) return true;
    return false;
  };

  useEffect(() => {
    if (!confirmDeleteId) return;
    const timer = window.setTimeout(() => {
      setConfirmDeleteId(null);
    }, 3200);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteId]);

  const closeMenu = useCallback(() => {
    providerIdReqSeqRef.current += 1;
    setMenuState(null);
    setConfirmDeleteId(null);
    setCopiedIdFlash(false);
    setProviderIdLookup({ status: 'idle', id: null });
  }, []);

  const openSessionMenu = useCallback(
    (
      item: ConversationItem,
      anchor: ContextMenuAnchor,
      options?: { archived?: boolean; projectPath?: string | null },
    ) => {
      const seq = ++providerIdReqSeqRef.current;
      setConfirmDeleteId(null);
      setCopiedIdFlash(false);
      setMenuState({
        kind: 'session',
        anchor,
        item,
        archived: options?.archived,
        projectPath: options?.projectPath,
      });

      const cached = getCachedProviderSessionId(item.sessionId);
      if (cached) {
        setProviderIdLookup({ status: 'ready', id: cached });
        return;
      }

      setProviderIdLookup({ status: 'loading', id: null });
      void resolveProviderSessionId(item.sessionId).then((resolved) => {
        if (seq !== providerIdReqSeqRef.current) return;
        if (resolved) {
          setProviderIdLookup({ status: 'ready', id: resolved });
        } else {
          setProviderIdLookup({ status: 'unavailable', id: null });
        }
      });
    },
    [],
  );

  const openProjectMenu = useCallback((project: ProjectRecord, anchor: ContextMenuAnchor) => {
    providerIdReqSeqRef.current += 1;
    setConfirmDeleteId(null);
    setProviderIdLookup({ status: 'idle', id: null });
    setMenuState({ kind: 'project', anchor, project });
  }, []);

  const openBotMenu = useCallback(
    (bot: BotRecord, anchor: ContextMenuAnchor) => {
      const seq = ++providerIdReqSeqRef.current;
      setConfirmDeleteId(null);
      setCopiedIdFlash(false);
      setMenuState({ kind: 'bot', anchor, bot });
      if (!bot.mainSessionId) {
        setProviderIdLookup({ status: 'unavailable', id: null });
        return;
      }
      const cached = getCachedProviderSessionId(bot.mainSessionId);
      if (cached) {
        setProviderIdLookup({ status: 'ready', id: cached });
        return;
      }
      setProviderIdLookup({ status: 'loading', id: null });
      void resolveProviderSessionId(bot.mainSessionId).then((resolved) => {
        if (seq !== providerIdReqSeqRef.current) return;
        setProviderIdLookup(resolved ? { status: 'ready', id: resolved } : { status: 'unavailable', id: null });
      });
    },
    [],
  );

  const handleCopySessionId = useCallback(
    async (sessionId: string, provider: ProviderId) => {
      const providerShort = PROVIDER_META[provider]?.short ?? provider;
      const resolved = await resolveProviderSessionId(sessionId);
      const targetId = resolved || sessionId;
      const ok = await copyTextToClipboard(targetId);
      if (!ok) {
        onNotify('复制失败，请检查系统剪贴板权限');
        return;
      }
      if (resolved) {
        onNotify(`已复制 ${providerShort} Session ID：${formatShortSessionId(resolved, 28)}`);
      } else {
        onNotify(`尚未生成 ${providerShort} 外部 ID，已复制 Airhelm 会话 ID：${formatShortSessionId(sessionId, 24)}`);
      }
    },
    [onNotify],
  );

  const handleCopyResumeCommand = useCallback(
    async (sessionId: string, provider: ProviderId, projectPath?: string | null) => {
      const providerShort = PROVIDER_META[provider]?.short ?? provider;
      const resolved = await resolveProviderSessionId(sessionId);
      if (!resolved) {
        onNotify(`该会话尚未生成 ${providerShort} 外部 Session ID，发送首条消息后即可恢复`);
        return;
      }
      const cmd = buildCliResumeCommand(provider, resolved, projectPath);
      if (!cmd) {
        onNotify(`${providerShort} 暂不支持终端 CLI 恢复命令`);
        return;
      }
      const ok = await copyTextToClipboard(cmd);
      onNotify(ok ? `已复制终端恢复命令：${cmd}` : '复制失败，请检查系统剪贴板权限');
    },
    [onNotify],
  );

  const handleCopyTranscriptMarkdown = useCallback(
    async (item: ConversationItem, projectPath?: string | null) => {
      if (exportingId === item.sessionId) return;
      setExportingId(item.sessionId);
      try {
        const [history, providerId] = await Promise.all([
          bridgeApi.getSessionMessages(item.sessionId, 500, 0),
          resolveProviderSessionId(item.sessionId),
        ]);
        const markdown = formatTranscriptAsMarkdown({
          title: item.sessionTitle,
          provider: item.provider,
          sessionId: item.sessionId,
          providerSessionId: providerId,
          projectPath,
          messages: history.messages,
        });
        const ok = await copyTextToClipboard(markdown);
        onNotify(
          ok
            ? `已复制对话 Markdown（共 ${history.messages.length} 条记录）`
            : '复制失败，请检查系统剪贴板权限',
        );
      } catch (err) {
        onNotify(err instanceof Error ? `导出失败：${err.message}` : '导出对话内容失败');
      } finally {
        setExportingId((cur) => (cur === item.sessionId ? null : cur));
      }
    },
    [exportingId, onNotify],
  );

  const pinnedIds = useMemo(() => new Set(pinned.map((item) => item.sessionId)), [pinned]);
  const starredIds = useMemo(() => new Set(starred.map((item) => item.sessionId)), [starred]);
  const runningIds = useMemo(() => new Set(running.map((item) => item.sessionId)), [running]);
  const activeSessionId = screen.kind === 'thread' ? screen.sessionId : null;
  const isSettings = screen.kind === 'settings';
  const openMenuSessionId = menuState?.kind === 'session' ? menuState.item.sessionId : null;
  const openMenuProjectId = menuState?.kind === 'project' ? menuState.project.projectId : null;
  const openMenuBotId = menuState?.kind === 'bot' ? menuState.bot.botId : null;

  const renderConversationRow = (
    item: ConversationItem,
    showProject = true,
    options?: { archived?: boolean; projectPath?: string | null },
  ) => {
    const isActive = activeSessionId === item.sessionId;
    const isPinned = pinnedIds.has(item.sessionId);
    const isStarred = starredIds.has(item.sessionId);
    const isBusy = runningIds.has(item.sessionId);
    const age = formatRelativeAge(item.lastActivity);
    const isArchived = Boolean(options?.archived);

    const isRenaming = renamingId === item.sessionId;
    const isMenuOpen = openMenuSessionId === item.sessionId;

    return (
      <div
        key={`${isArchived ? 'arch:' : ''}${item.sessionId}`}
        className="k-thread-row"
        data-menu-open={isMenuOpen ? 'true' : undefined}
        data-archived={isArchived ? 'true' : undefined}
        onContextMenu={(e) => {
          // Shift+Right-click preserves Electron's native menu (Inspect / Reload).
          if (e.shiftKey || isRenaming) return;
          e.preventDefault();
          e.stopPropagation();
          openSessionMenu(item, { kind: 'point', x: e.clientX, y: e.clientY }, options);
        }}
      >
        {isRenaming ? (
          <form
            className="k-rename-inline"
            onSubmit={(e) => {
              e.preventDefault();
              const next = renameDraft.trim();
              if (next) onRenameSession(item.sessionId, next);
              setRenamingId(null);
            }}
          >
            <input
              type="text"
              className="k-rename-inline__input"
              value={renameDraft}
              autoFocus
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={() => setRenamingId(null)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setRenamingId(null);
              }}
            />
          </form>
        ) : (
          <button
            type="button"
            className="k-thread-row__btn"
            aria-current={isActive ? 'page' : undefined}
            onClick={() =>
              onSelectSession({
                sessionId: item.sessionId,
                projectId: item.projectId,
                provider: item.provider,
              })
            }
            title={`${item.sessionTitle || '未命名对话'}（右键查看更多操作与复制 ID）`}
          >
            <span className="k-thread-row__body">
              <span className="k-thread-row__top">
                {isBusy ? (
                  <Loader2 size={14} className="k-spin" style={{ color: 'var(--accent)', flex: 'none' }} />
                ) : (
                  <ProviderBadge provider={item.provider} />
                )}
                <span className="k-thread-row__title">{item.sessionTitle || '未命名对话'}</span>
                {isStarred && !isArchived && (
                  <Star
                    size={11}
                    fill="currentColor"
                    className="k-thread-row__star"
                    aria-label="已加星"
                  />
                )}
              </span>
              {showProject && (
                <span className="k-thread-row__sub">
                  <span className="k-thread-row__proj">{item.projectDisplayName}</span>
                  {age && (
                    <>
                      <span>·</span>
                      <span style={{ flex: 'none', fontVariantNumeric: 'tabular-nums' }}>{age}</span>
                    </>
                  )}
                </span>
              )}
            </span>
          </button>
        )}

        {!isRenaming && (
          <div className="k-thread-row__tools">
            {isArchived ? (
              <button
                type="button"
                className="k-row-tool"
                title="恢复到对话列表"
                onClick={(e) => {
                  e.stopPropagation();
                  onRestoreSession(item.sessionId, item.sessionTitle);
                }}
              >
                <ArchiveRestore size={13} />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="k-row-tool"
                  data-starred={isStarred ? 'true' : undefined}
                  title={isStarred ? '取消会话加星' : '为会话加星'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleSessionStar(item.sessionId, item);
                  }}
                >
                  <Star size={13} fill={isStarred ? 'currentColor' : 'none'} />
                </button>
                <button
                  type="button"
                  className="k-row-tool"
                  title={isPinned ? '取消置顶' : '置顶对话'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onTogglePin(item.sessionId, isPinned);
                  }}
                >
                  <Pin size={13} fill={isPinned ? 'currentColor' : 'none'} />
                </button>
              </>
            )}
            <button
              type="button"
              className="k-row-tool"
              data-ctx-trigger="true"
              aria-haspopup="menu"
              aria-expanded={isMenuOpen}
              title="更多操作（加星 / 复制 Session ID / 恢复命令 / 重命名 / Fork / 归档 / 删除）"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (isMenuOpen) {
                  closeMenu();
                  return;
                }
                openSessionMenu(
                  item,
                  { kind: 'rect', rect: e.currentTarget.getBoundingClientRect(), align: 'right' },
                  options,
                );
              }}
            >
              <MoreHorizontal size={13} />
            </button>
          </div>
        )}
      </div>
    );
  };

  // Build active Portal Context Menu header + items
  const activeMenuConfig = useMemo<{
    header: React.ReactNode;
    entries: ContextMenuEntry[];
    width: number;
  } | null>(() => {
    if (!menuState) return null;
    const ipc = getDesktopIPC();

    if (menuState.kind === 'session') {
      const { item, archived: isArchived, projectPath: explicitProjectPath } = menuState;
      const providerMeta = PROVIDER_META[item.provider] ?? {
        name: item.provider,
        short: item.provider,
        color: 'var(--accent)',
        bg: 'var(--bg-chip)',
      };
      const isPinned = pinnedIds.has(item.sessionId);
      const isStarred = starredIds.has(item.sessionId);
      const isBusy = runningIds.has(item.sessionId);
      const matchedProject = item.projectId ? projectById.get(item.projectId) ?? null : null;
      const resolvedProjectPath = explicitProjectPath || matchedProject?.fullPath || null;
      const hasProviderId = providerIdLookup.status === 'ready' && Boolean(providerIdLookup.id);
      const isLoadingId = providerIdLookup.status === 'loading';
      const canResumeCli = supportsCliResumeCommand(item.provider);
      const isConfirmingDelete = confirmDeleteId === item.sessionId;

      const headerIdText = isLoadingId
        ? '正在获取 Session ID…'
        : hasProviderId && providerIdLookup.id
          ? formatShortSessionId(providerIdLookup.id, 24)
          : `Airhelm · ${formatShortSessionId(item.sessionId, 16)}`;

      const header = (
        <div className="k-ctx-menu__session-head">
          <div className="k-ctx-menu__session-title-row">
            <ProviderBadge provider={item.provider} size={14} />
            <span className="k-ctx-menu__session-title" title={item.sessionTitle}>
              {item.sessionTitle || '未命名对话'}
            </span>
          </div>
          <div className="k-ctx-menu__session-meta">
            <span className="k-ctx-menu__provider-pill">{providerMeta.short}</span>
            <button
              type="button"
              className="k-ctx-menu__id-chip"
              title={
                hasProviderId && providerIdLookup.id
                  ? `点击复制 ${providerMeta.short} Session ID:\n${providerIdLookup.id}`
                  : `点击复制会话 ID:\n${item.sessionId}`
              }
              onClick={() => {
                setCopiedIdFlash(true);
                void handleCopySessionId(item.sessionId, item.provider);
                window.setTimeout(() => setCopiedIdFlash(false), 1200);
              }}
            >
              {copiedIdFlash ? <Check size={10.5} style={{ color: 'var(--success)' }} /> : <Copy size={10.5} />}
              <span>{headerIdText}</span>
            </button>
          </div>
        </div>
      );

      const entries: ContextMenuEntry[] = [];

      if (isArchived) {
        entries.push(
          {
            kind: 'item',
            key: 'open',
            label: '打开查看对话',
            icon: <MessageSquare size={13.5} />,
            onSelect: () =>
              onSelectSession({
                sessionId: item.sessionId,
                projectId: item.projectId,
                provider: item.provider,
              }),
          },
          {
            kind: 'item',
            key: 'restore',
            label: '恢复到对话列表',
            icon: <ArchiveRestore size={13.5} />,
            onSelect: () => onRestoreSession(item.sessionId, item.sessionTitle),
          },
          { kind: 'separator', key: 'sep-arch-copy' },
          {
            kind: 'item',
            key: 'copy-id',
            label: hasProviderId
              ? `复制 ${providerMeta.short} Session ID`
              : isLoadingId
                ? `复制 ${providerMeta.short} Session ID`
                : '复制会话 ID',
            sublabel: hasProviderId && providerIdLookup.id
              ? formatShortSessionId(providerIdLookup.id, 28)
              : isLoadingId
                ? '正在获取外部 ID…'
                : '未绑定外部 ID，将复制 Airhelm ID',
            icon: <Copy size={13.5} />,
            loading: isLoadingId,
            onSelect: () => void handleCopySessionId(item.sessionId, item.provider),
          },
          {
            kind: 'item',
            key: 'copy-title',
            label: '复制会话标题',
            icon: <Type size={13.5} />,
            onSelect: () => {
              void copyTextToClipboard(item.sessionTitle || '未命名对话').then((ok) =>
                onNotify(ok ? '已复制会话标题' : '复制失败'),
              );
            },
          },
          { kind: 'separator', key: 'sep-arch-danger' },
          {
            kind: 'item',
            key: 'delete-permanent',
            label: isConfirmingDelete ? '再次点击确认永久删除' : '永久删除对话',
            sublabel: isConfirmingDelete ? '将同时清除本地历史记录，不可恢复' : undefined,
            icon: <Trash2 size={13.5} />,
            danger: true,
            closeOnSelect: isConfirmingDelete,
            onSelect: () => {
              if (isConfirmingDelete) {
                setConfirmDeleteId(null);
                onDeleteSession(item.sessionId, item.sessionTitle);
              } else {
                setConfirmDeleteId(item.sessionId);
              }
            },
          },
        );
        return { header, entries, width: 256 };
      }

      // Active / Normal session menu
      entries.push({
        kind: 'item',
        key: 'copy-provider-id',
        label: hasProviderId
          ? `复制 ${providerMeta.short} Session ID`
          : isLoadingId
            ? `复制 ${providerMeta.short} Session ID`
            : '复制会话 ID (Airhelm)',
        sublabel: hasProviderId && providerIdLookup.id
          ? formatShortSessionId(providerIdLookup.id, 28)
          : isLoadingId
            ? '正在读取外部 Session ID…'
            : `尚未生成 ${providerMeta.short} 外部 ID`,
        icon: <Copy size={13.5} />,
        loading: isLoadingId,
        onSelect: () => void handleCopySessionId(item.sessionId, item.provider),
      });

      if (canResumeCli) {
        entries.push({
          kind: 'item',
          key: 'copy-resume-cmd',
          label: '复制终端恢复命令',
          sublabel:
            item.provider === 'claude'
              ? 'claude --resume <id>'
              : item.provider === 'codex'
                ? 'codex resume <id>'
                : item.provider === 'cursor'
                  ? 'cursor-agent --resume=<id>'
                  : 'opencode -s <id>',
          icon: <Terminal size={13.5} />,
          disabled: providerIdLookup.status === 'unavailable',
          onSelect: () => void handleCopyResumeCommand(item.sessionId, item.provider, resolvedProjectPath),
        });
      }

      if (hasProviderId && providerIdLookup.id && providerIdLookup.id !== item.sessionId) {
        entries.push({
          kind: 'item',
          key: 'copy-app-id',
          label: '复制 Airhelm 内部 ID',
          hint: formatShortSessionId(item.sessionId, 10),
          icon: <Copy size={13.5} />,
          onSelect: () => {
            void copyTextToClipboard(item.sessionId).then((ok) =>
              onNotify(
                ok
                  ? `已复制 Airhelm 内部 ID：${formatShortSessionId(item.sessionId, 24)}`
                  : '复制失败',
              ),
            );
          },
        });
      }

      entries.push(
        {
          kind: 'item',
          key: 'copy-title',
          label: '复制会话标题',
          icon: <Type size={13.5} />,
          onSelect: () => {
            void copyTextToClipboard(item.sessionTitle || '未命名对话').then((ok) =>
              onNotify(ok ? '已复制会话标题' : '复制失败'),
            );
          },
        },
        {
          kind: 'item',
          key: 'copy-markdown',
          label: '复制对话为 Markdown',
          icon: <FileText size={13.5} />,
          loading: exportingId === item.sessionId,
          onSelect: () => void handleCopyTranscriptMarkdown(item, resolvedProjectPath),
        },
        { kind: 'separator', key: 'sep-session-ops' },
      );

      if (isBusy) {
        entries.push({
          kind: 'item',
          key: 'abort-run',
          label: '停止当前运行',
          icon: <Square size={13} />,
          danger: true,
          onSelect: () => onAbortSession(item.sessionId),
        });
      }

      entries.push(
        {
          kind: 'item',
          key: 'pin',
          label: isPinned ? '取消置顶' : '置顶对话',
          icon: isPinned ? <PinOff size={13.5} /> : <Pin size={13.5} />,
          onSelect: () => onTogglePin(item.sessionId, isPinned),
        },
        {
          kind: 'item',
          key: 'session-star',
          label: isStarred ? '取消会话加星' : '为会话加星',
          sublabel: '仅标记此会话，与手机端星标同步',
          icon: (
            <Star
              size={13.5}
              fill={isStarred ? 'currentColor' : 'none'}
              style={isStarred ? { color: 'var(--warn)' } : undefined}
            />
          ),
          onSelect: () => onToggleSessionStar(item.sessionId, item),
        },
        {
          kind: 'item',
          key: 'rename',
          label: '重命名',
          icon: <Pencil size={13.5} />,
          onSelect: () => {
            setRenamingId(item.sessionId);
            setRenameDraft(item.sessionTitle || '');
          },
        },
        {
          kind: 'item',
          key: 'fork',
          label: '分叉会话 (Fork)',
          sublabel: isBusy ? '运行完成后可用' : '创建独立副本继续探索',
          icon: <GitFork size={13.5} />,
          disabled: isBusy,
          onSelect: () => onForkSession(item.sessionId),
        },
        {
          kind: 'item',
          key: 'clear-context',
          label: '清空上下文',
          sublabel: isBusy ? '运行完成后可用' : '保留记录，下轮轻装出发',
          icon: <Eraser size={13.5} />,
          disabled: isBusy,
          onSelect: () => onClearSessionContext(item.sessionId),
        },
      );

      if (matchedProject || resolvedProjectPath) {
        entries.push({ kind: 'separator', key: 'sep-project' });
        if (matchedProject) {
          entries.push(
            {
              kind: 'item',
              key: 'new-chat-in-project',
              label: '在此项目新建对话',
              hint: matchedProject.displayName,
              icon: <SquarePen size={13.5} />,
              onSelect: () => onNewChat(matchedProject.projectId),
            },
            {
              kind: 'item',
              key: 'proj-star-from-session',
              label: matchedProject.isStarred ? '取消项目加星' : '为项目加星',
              hint: matchedProject.displayName,
              icon: (
                <Star
                  size={13.5}
                  fill={matchedProject.isStarred ? 'currentColor' : 'none'}
                  style={matchedProject.isStarred ? { color: 'var(--warn)' } : undefined}
                />
              ),
              onSelect: () => onToggleProjectStar(matchedProject.projectId),
            },
          );
        }
        if (resolvedProjectPath) {
          entries.push({
            kind: 'item',
            key: 'copy-project-path',
            label: '复制项目路径',
            icon: <Copy size={13.5} />,
            onSelect: () => {
              void copyTextToClipboard(resolvedProjectPath).then((ok) =>
                onNotify(ok ? `已复制项目路径：${resolvedProjectPath}` : '复制失败'),
              );
            },
          });
          if (ipc?.showInFolder) {
            entries.push({
              kind: 'item',
              key: 'reveal-project',
              label: '在访达中显示项目',
              icon: <FolderOpen size={13.5} />,
              onSelect: () => {
                void ipc.showInFolder?.(resolvedProjectPath);
              },
            });
          }
        }
      }

      entries.push(
        { kind: 'separator', key: 'sep-danger' },
        {
          kind: 'item',
          key: 'archive',
          label: '归档会话',
          sublabel: isBusy ? '运行中无法归档' : '从列表隐藏，可随时恢复',
          icon: <Archive size={13.5} />,
          disabled: isBusy,
          onSelect: () => onArchiveSession(item.sessionId, item.sessionTitle),
        },
        {
          kind: 'item',
          key: 'delete-permanent',
          label: isConfirmingDelete ? '再次点击确认永久删除' : '永久删除',
          sublabel: isBusy
            ? '运行中无法删除'
            : isConfirmingDelete
              ? '将移除本地记录文件，不可撤销'
              : undefined,
          icon: <Trash2 size={13.5} />,
          danger: true,
          disabled: isBusy,
          closeOnSelect: isConfirmingDelete,
          onSelect: () => {
            if (isConfirmingDelete) {
              setConfirmDeleteId(null);
              onDeleteSession(item.sessionId, item.sessionTitle);
            } else {
              setConfirmDeleteId(item.sessionId);
            }
          },
        },
      );

      return { header, entries, width: 264 };
    }

    if (menuState.kind === 'project') {
      const { project } = menuState;
      const isExpanded = !collapsedProjects.has(project.projectId);
      const header = (
        <div className="k-ctx-menu__session-head">
          <div className="k-ctx-menu__session-title-row">
            <MacFolderIcon size={14} />
            <span className="k-ctx-menu__session-title" title={project.displayName}>
              {project.displayName}
            </span>
          </div>
          <div className="k-ctx-menu__path-sub" title={project.fullPath}>
            {project.fullPath}
          </div>
        </div>
      );

      const entries: ContextMenuEntry[] = [
        {
          kind: 'item',
          key: 'proj-new-chat',
          label: '在此项目新建对话',
          icon: <SquarePen size={13.5} />,
          onSelect: () => onNewChat(project.projectId),
        },
        {
          kind: 'item',
          key: 'proj-toggle',
          label: isExpanded ? '折叠对话列表' : '展开对话列表',
          icon: isExpanded ? <ChevronDown size={13.5} /> : <ChevronRight size={13.5} />,
          onSelect: () => onToggleProject(project.projectId),
        },
        { kind: 'separator', key: 'sep-proj-manage' },
        {
          kind: 'item',
          key: 'proj-rename',
          label: '重命名项目显示名',
          icon: <Pencil size={13.5} />,
          onSelect: () => {
            setRenamingProjectId(project.projectId);
            setRenameProjectDraft(project.displayName || '');
          },
        },
        {
          kind: 'item',
          key: 'proj-star',
          label: project.isStarred ? '取消星标收藏' : '星标收藏项目',
          icon: <Star size={13.5} fill={project.isStarred ? 'currentColor' : 'none'} />,
          onSelect: () => onToggleProjectStar(project.projectId),
        },
        { kind: 'separator', key: 'sep-proj-fs' },
        {
          kind: 'item',
          key: 'proj-copy-path',
          label: '复制项目路径',
          icon: <Copy size={13.5} />,
          onSelect: () => {
            void copyTextToClipboard(project.fullPath).then((ok) =>
              onNotify(ok ? `已复制项目路径：${project.fullPath}` : '复制失败'),
            );
          },
        },
      ];

      if (ipc?.showInFolder) {
        entries.push({
          kind: 'item',
          key: 'proj-reveal',
          label: '在访达中显示',
          icon: <FolderOpen size={13.5} />,
          onSelect: () => {
            void ipc.showInFolder?.(project.fullPath);
          },
        });
      }

      return { header, entries, width: 250 };
    }

    // Bot context menu
    const { bot } = menuState;
    const providerMeta = PROVIDER_META[bot.provider] ?? {
      name: bot.provider,
      short: bot.provider,
      color: 'var(--accent)',
      bg: 'var(--bg-chip)',
    };
    const header = (
      <div className="k-ctx-menu__session-head">
        <div className="k-ctx-menu__session-title-row">
          <BotAvatar preset={bot.avatarPreset} palette={bot.avatarPalette} size={18} />
          <span className="k-ctx-menu__session-title">{bot.name}</span>
        </div>
        <div className="k-ctx-menu__path-sub">
          {bot.description || `${providerMeta.name} 数字员工`}
        </div>
      </div>
    );

    const entries: ContextMenuEntry[] = [
      {
        kind: 'item',
        key: 'bot-workbench',
        label: '打开工作台',
        icon: <Bot size={13.5} />,
        onSelect: () => onOpenBots(bot.botId),
      },
      {
        kind: 'item',
        key: 'bot-chat',
        label: '进入主对话',
        icon: <MessageSquare size={13.5} />,
        onSelect: () => onOpenBotChat(bot.botId),
      },
    ];

    if (bot.mainSessionId) {
      const mainSid = bot.mainSessionId;
      entries.push(
        { kind: 'separator', key: 'sep-bot-copy' },
        {
          kind: 'item',
          key: 'bot-copy-id',
          label: `复制主会话 ${providerMeta.short} ID`,
          sublabel:
            providerIdLookup.status === 'ready' && providerIdLookup.id
              ? formatShortSessionId(providerIdLookup.id, 26)
              : providerIdLookup.status === 'loading'
                ? '正在获取外部 ID…'
                : formatShortSessionId(mainSid, 22),
          icon: <Copy size={13.5} />,
          loading: providerIdLookup.status === 'loading',
          onSelect: () => void handleCopySessionId(mainSid, bot.provider),
        },
      );
    }

    if (bot.workspaceDir) {
      entries.push(
        { kind: 'separator', key: 'sep-bot-fs' },
        {
          kind: 'item',
          key: 'bot-copy-ws',
          label: '复制工作区路径',
          icon: <Copy size={13.5} />,
          onSelect: () => {
            void copyTextToClipboard(bot.workspaceDir).then((ok) =>
              onNotify(ok ? `已复制工作区路径：${bot.workspaceDir}` : '复制失败'),
            );
          },
        },
      );
      if (ipc?.showInFolder) {
        entries.push({
          kind: 'item',
          key: 'bot-reveal-ws',
          label: '在访达中显示工作区',
          icon: <FolderOpen size={13.5} />,
          onSelect: () => {
            void ipc.showInFolder?.(bot.workspaceDir);
          },
        });
      }
    }

    return { header, entries, width: 244 };
  }, [
    menuState,
    pinnedIds,
    starredIds,
    runningIds,
    projectById,
    providerIdLookup,
    confirmDeleteId,
    copiedIdFlash,
    exportingId,
    collapsedProjects,
    handleCopySessionId,
    handleCopyResumeCommand,
    handleCopyTranscriptMarkdown,
    onSelectSession,
    onRestoreSession,
    onNotify,
    onDeleteSession,
    onAbortSession,
    onTogglePin,
    onToggleSessionStar,
    onForkSession,
    onClearSessionContext,
    onNewChat,
    onArchiveSession,
    onToggleProject,
    onToggleProjectStar,
    onOpenBots,
    onOpenBotChat,
  ]);

  if (isSettings) {
    return (
      <aside className="k-side">
        <header className="k-side__head">
          <button
            type="button"
            className="k-icon-btn"
            title="收起侧边栏 (⌘B)"
            onClick={onCollapse}
          >
            <PanelLeftClose size={15} />
          </button>
        </header>

        <button type="button" className="k-side__back" onClick={onExitSettings}>
          <ChevronLeft size={16} />
          <span>设置</span>
        </button>

        <nav className="k-side__nav" aria-label="设置导航">
          <div className="k-side__group">
            {SETTINGS_NAV.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  className="k-nav-item"
                  aria-current={screen.section === item.id ? 'page' : undefined}
                  onClick={() => onOpenSettings(item.id)}
                >
                  <Icon size={15} />
                  <span className="k-nav-item__text">{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      </aside>
    );
  }

  const hasFilter = providerFilter.length > 0;
  const filterSet = new Set<ProviderId>(providerFilter);
  const matchesProvider = (p: ProviderId) => !hasFilter || filterSet.has(p);

  const visiblePinned = pinned.filter(
    (item) => matchesProvider(item.provider) && !isBotSession(item.sessionId, item.projectDisplayName),
  );
  const visibleRecent = recent.filter(
    (item) => matchesProvider(item.provider) && !isBotSession(item.sessionId, item.projectDisplayName),
  );
  const visibleStarredSessions = starred
    .filter(
      (item) => matchesProvider(item.provider) && !isBotSession(item.sessionId, item.projectDisplayName),
    )
    .sort((a, b) => Date.parse(b.lastActivity || '') - Date.parse(a.lastActivity || ''));
  const visibleArchived = archived.filter(
    (item) => matchesProvider(item.provider) && !isBotSession(item.sessionId, item.projectDisplayName),
  );
  const visibleRunning = running.filter((item) => matchesProvider(item.provider));
  const visibleProjects = projects
    .filter((proj) => !isBotInternalProject(proj.fullPath))
    .map((proj) => ({
      ...proj,
      sessions: (proj.sessions ?? []).filter(
        (s) => matchesProvider(s.provider) && !isBotSession(s.id, proj.displayName),
      ),
    }))
    .filter((proj) => !hasFilter || proj.sessions.length > 0)
    .sort((a, b) => Number(Boolean(b.isStarred)) - Number(Boolean(a.isStarred)));
  const visibleStarredProjects = visibleProjects.filter((proj) => Boolean(proj.isStarred));
  const starredTotalCount = visibleStarredProjects.length + visibleStarredSessions.length;
  const unpinnedRecent = visibleRecent.filter((item) => !pinnedIds.has(item.sessionId));

  const renderProjectItem = (project: ProjectRecord) => {
    const isExpanded = !collapsedProjects.has(project.projectId);
    const sessions = project.sessions ?? [];
    const isProjRenaming = renamingProjectId === project.projectId;
    const isProjMenuOpen = openMenuProjectId === project.projectId;
    return (
      <div key={project.projectId}>
        <div
          className="k-proj-row k-thread-row"
          data-menu-open={isProjMenuOpen ? 'true' : undefined}
          onContextMenu={(e) => {
            if (e.shiftKey || isProjRenaming) return;
            e.preventDefault();
            e.stopPropagation();
            openProjectMenu(project, { kind: 'point', x: e.clientX, y: e.clientY });
          }}
        >
          {isProjRenaming ? (
            <form
              className="k-rename-inline"
              onSubmit={(e) => {
                e.preventDefault();
                const next = renameProjectDraft.trim();
                if (next) onRenameProject(project.projectId, next);
                setRenamingProjectId(null);
              }}
            >
              <input
                type="text"
                className="k-rename-inline__input"
                value={renameProjectDraft}
                autoFocus
                onChange={(e) => setRenameProjectDraft(e.target.value)}
                onBlur={() => setRenamingProjectId(null)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setRenamingProjectId(null);
                }}
              />
            </form>
          ) : (
            <>
              <button
                type="button"
                className="k-proj-btn"
                aria-expanded={isExpanded}
                onClick={() => onToggleProject(project.projectId)}
                title={`${project.fullPath}（右键查看更多操作）`}
              >
                <span className="k-proj-btn__body">
                  <ChevronRight size={13} className="k-proj-btn__arrow" />
                  <MacFolderIcon size={14} />
                  <span className="k-proj-btn__name">{project.displayName}</span>
                  {project.isStarred && (
                    <Star
                      size={11}
                      fill="currentColor"
                      style={{ color: 'var(--warn)', flex: 'none' }}
                    />
                  )}
                  <span className="k-nav-item__count">
                    {hasFilter ? sessions.length : (project.sessionMeta?.total ?? sessions.length)}
                  </span>
                </span>
              </button>
              <div className="k-thread-row__tools" style={{ top: 2 }}>
                <button
                  type="button"
                  className="k-row-tool"
                  data-starred={project.isStarred ? 'true' : undefined}
                  title={project.isStarred ? '取消项目加星' : '为项目加星'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleProjectStar(project.projectId);
                  }}
                >
                  <Star size={13} fill={project.isStarred ? 'currentColor' : 'none'} />
                </button>
                <button
                  type="button"
                  className="k-row-tool"
                  title={`在 ${project.displayName} 中新建对话`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onNewChat(project.projectId);
                  }}
                >
                  <Plus size={13} />
                </button>
                <button
                  type="button"
                  className="k-row-tool"
                  data-ctx-trigger="true"
                  aria-haspopup="menu"
                  aria-expanded={isProjMenuOpen}
                  title="更多项目操作"
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isProjMenuOpen) {
                      closeMenu();
                      return;
                    }
                    openProjectMenu(project, {
                      kind: 'rect',
                      rect: e.currentTarget.getBoundingClientRect(),
                      align: 'right',
                    });
                  }}
                >
                  <MoreHorizontal size={13} />
                </button>
              </div>
            </>
          )}
        </div>
        {isExpanded && sessions.length > 0 && (
          <div style={{ paddingLeft: 10 }}>
            {sessions.slice(0, 12).map((session) =>
              renderConversationRow(
                {
                  sessionId: session.id,
                  provider: session.provider,
                  projectId: project.projectId,
                  projectDisplayName: project.displayName,
                  sessionTitle: session.summary || '未命名对话',
                  lastActivity: session.lastActivity ?? null,
                },
                false,
                { projectPath: project.fullPath },
              ),
            )}
          </div>
        )}
      </div>
    );
  };

  const totalBotRunning = bots.reduce(
    (sum, b) =>
      sum +
      (b.workRuns ?? []).filter((w) => w.status === 'running').length +
      (b.mainSessionId && runningIds.has(b.mainSessionId) ? 1 : 0),
    0,
  );

  return (
    <aside className="k-side">
      <header className="k-side__head">
        <span className="k-brand-mini" style={{ display: document.documentElement.dataset.airhelmDesktop === 'mac' ? 'none' : 'inline-flex' }}>
          <img src="/logo-64.png" alt="Airhelm" />
          <span>Airhelm</span>
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <button
            type="button"
            className="k-icon-btn"
            title="新建对话 (⌘N)"
            onClick={() => onNewChat()}
          >
            <SquarePen size={15} />
          </button>
          <button
            type="button"
            className="k-icon-btn"
            title="刷新列表"
            onClick={onRefresh}
            disabled={isRefreshing}
          >
            <RefreshCw size={14} className={isRefreshing ? 'k-spin' : undefined} />
          </button>
          <button
            type="button"
            className="k-icon-btn"
            title="收起侧边栏 (⌘B)"
            onClick={onCollapse}
          >
            <PanelLeftClose size={15} />
          </button>
        </div>
      </header>

      <button type="button" className="k-side__search" onClick={onOpenSearch}>
        <Search size={14} />
        <span>搜索对话与项目…</span>
        <kbd>⌘K</kbd>
      </button>

      <div className="k-provider-filter" role="group" aria-label="按 IDE / 代理筛选">
        <div className="k-provider-filter__icons">
          {FILTER_PROVIDERS.map((p) => {
            const active = filterSet.has(p);
            const dimmed = hasFilter && !active;
            return (
              <button
                key={p}
                type="button"
                className="k-provider-filter__btn"
                aria-pressed={active}
                data-dimmed={dimmed ? 'true' : undefined}
                title={`${PROVIDER_META[p].name}${active ? '（已选中，点击取消）' : '（点击筛选，支持多选）'}`}
                onClick={() => onToggleProviderFilter(p)}
              >
                <ProviderBadge provider={p} size={15} />
              </button>
            );
          })}
        </div>
        {hasFilter && (
          <button
            type="button"
            className="k-provider-filter__clear"
            title="清除筛选，显示全部"
            onClick={onClearProviderFilter}
          >
            <FilterX size={13} />
          </button>
        )}
      </div>

      {hasFilter && (
        <button
          type="button"
          className="k-provider-filter__banner"
          title="点击清除代理筛选，显示全部 Claude / Codex / Antigravity 等会话"
          onClick={onClearProviderFilter}
        >
          <span>
            仅显示 {providerFilter.map((p) => PROVIDER_META[p]?.short ?? p).join(' / ')}
          </span>
          <span className="k-provider-filter__banner-action">显示全部</span>
        </button>
      )}

      <nav className="k-side__nav" aria-label="主导航">
        <div className="k-side__group">
          <button
            type="button"
            className="k-nav-item"
            aria-current={screen.kind === 'start' ? 'page' : undefined}
            onClick={() => onNewChat()}
          >
            <SquarePen size={15} />
            <span className="k-nav-item__text">新对话</span>
          </button>
        </div>

        {/* Kettu-style dedicated collapsible Bots section (separated from Recent threads) */}
        <section className="k-side-bots" aria-label="数字员工">
          <div className="k-side-bots__head">
            <button
              type="button"
              className="k-side-bots__toggle"
              aria-expanded={botsExpanded}
              onClick={() => setBotsExpanded((v) => !v)}
            >
              <ChevronRight
                size={12}
                className="k-side-bots__arrow"
                data-open={botsExpanded ? 'true' : undefined}
              />
              <span>数字员工</span>
              {bots.length > 0 && <span className="k-nav-item__count">{bots.length}</span>}
              {totalBotRunning > 0 && (
                <span className="k-side-bots__running" title={`${totalBotRunning} 个 Bot 任务运行中`}>
                  <Loader2 size={10.5} className="k-spin" /> {totalBotRunning}
                </span>
              )}
            </button>
            <button
              type="button"
              className="k-row-tool"
              title="新建或管理数字员工"
              onClick={() => onOpenBots(null)}
            >
              <Plus size={13.5} />
            </button>
          </div>

          {botsExpanded && (
            <div className="k-side-bots__list">
              {bots.length === 0 ? (
                <button
                  type="button"
                  className="k-side-bot-empty"
                  onClick={() => onOpenBots(null)}
                >
                  <Bot size={14} style={{ color: 'var(--accent)' }} />
                  <span>创建你的第一个数字员工</span>
                </button>
              ) : (
                bots.map((bot) => {
                  const activeInWorkbench = screen.kind === 'bots' && screen.botId === bot.botId;
                  const activeInBotThread =
                    screen.kind === 'thread' &&
                    (bot.mainSessionId === screen.sessionId ||
                      (bot.chats ?? []).some((c) => c.sessionId === screen.sessionId) ||
                      (bot.workRuns ?? []).some((w) => w.sessionId === screen.sessionId));
                  const isActive = activeInWorkbench || activeInBotThread;
                  const runningCount =
                    (bot.workRuns ?? []).filter((w) => w.status === 'running').length +
                    (bot.mainSessionId && runningIds.has(bot.mainSessionId) ? 1 : 0) +
                    (bot.chats ?? []).filter((c) => c.sessionId && c.sessionId !== bot.mainSessionId && runningIds.has(c.sessionId)).length;
                  const pendingCardCount = (bot.accessRequests ?? []).filter((r) => r.status === 'pending').length;
                  const deliveredCount =
                    (bot.workRuns ?? []).filter((w) => w.status === 'delivered').length + pendingCardCount;

                  return (
                    <div
                      key={bot.botId}
                      className="k-side-bot-row"
                      data-active={isActive ? 'true' : undefined}
                      data-menu-open={openMenuBotId === bot.botId ? 'true' : undefined}
                      onContextMenu={(e) => {
                        if (e.shiftKey) return;
                        e.preventDefault();
                        e.stopPropagation();
                        openBotMenu(bot, { kind: 'point', x: e.clientX, y: e.clientY });
                      }}
                    >
                      <button
                        type="button"
                        className="k-side-bot-row__main"
                        title={`${bot.name}${bot.description ? ` · ${bot.description}` : ''}`}
                        onClick={() => onOpenBots(bot.botId)}
                      >
                        <BotAvatar
                          preset={bot.avatarPreset}
                          palette={bot.avatarPalette}
                          size={22}
                        />
                        <span className="k-side-bot-row__name">{bot.name}</span>
                        {runningCount > 0 ? (
                          <span className="k-side-bot-row__badge k-side-bot-row__badge--run">
                            <Loader2 size={10} className="k-spin" />
                          </span>
                        ) : deliveredCount > 0 ? (
                          <span
                            className="k-side-bot-row__badge k-side-bot-row__badge--deliver"
                            title={`${deliveredCount} 个任务待验收`}
                          >
                            {deliveredCount}
                          </span>
                        ) : bot.paused ? (
                          <span className="k-side-bot-row__badge">停</span>
                        ) : null}
                      </button>
                      <button
                        type="button"
                        className="k-row-tool k-side-bot-row__chat"
                        title={`直接进入「${bot.name}」主对话`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenBotChat(bot.botId);
                        }}
                      >
                        <MessageSquare size={12.5} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </section>

        <div className="k-side__sep" />

        <div className="k-seg" role="tablist" aria-label="对话视图">
          <button
            type="button"
            className="k-seg__btn"
            aria-pressed={sidebarView === 'recent'}
            onClick={() => onChangeView('recent')}
          >
            最近
          </button>
          <button
            type="button"
            className="k-seg__btn"
            aria-pressed={sidebarView === 'projects'}
            onClick={() => onChangeView('projects')}
          >
            项目
          </button>
          <button
            type="button"
            className="k-seg__btn"
            aria-pressed={sidebarView === 'starred'}
            onClick={() => onChangeView('starred')}
            title="星标项目与星标对话"
          >
            <Star
              size={11}
              fill={starredTotalCount > 0 ? 'currentColor' : 'none'}
              style={starredTotalCount > 0 ? { color: 'var(--warn)', flex: 'none' } : { flex: 'none' }}
            />
            <span>星标</span>
            {starredTotalCount > 0 && (
              <span style={{ fontSize: 10.5, color: 'var(--warn)', fontWeight: 600 }}>
                {starredTotalCount > 99 ? '99+' : starredTotalCount}
              </span>
            )}
          </button>
          <button
            type="button"
            className="k-seg__btn"
            aria-pressed={sidebarView === 'running'}
            onClick={() => onChangeView('running')}
          >
            <Activity size={11} style={{ flex: 'none' }} />
            <span>运行</span>
            {visibleRunning.length > 0 && (
              <span style={{ fontSize: 10.5, color: 'var(--success)', fontWeight: 600 }}>
                {visibleRunning.length}
              </span>
            )}
          </button>
        </div>

        {sidebarView === 'starred' ? (
          <div style={{ marginTop: 8 }}>
            {visibleStarredProjects.length === 0 && visibleStarredSessions.length === 0 ? (
              <div className="k-side-empty">
                <Star size={20} style={{ color: 'var(--faint)', opacity: 0.7 }} />
                <div className="k-side-empty__title">
                  {hasFilter ? '所选代理暂无星标内容' : '暂无星标内容'}
                </div>
                <div className="k-side-empty__sub">
                  悬停或右键任意对话、项目，或在对话顶部点击星标图标即可收藏
                </div>
              </div>
            ) : (
              <>
                {visibleStarredProjects.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <div className="k-side__label-row">
                      <span className="k-side__label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <Star size={11} fill="currentColor" style={{ color: 'var(--warn)' }} />
                        星标项目
                      </span>
                      <span className="k-nav-item__count" style={{ color: 'var(--warn)' }}>
                        {visibleStarredProjects.length}
                      </span>
                    </div>
                    {visibleStarredProjects.map((project) => renderProjectItem(project))}
                  </div>
                )}

                {visibleStarredSessions.length > 0 && (
                  <div style={{ marginTop: visibleStarredProjects.length > 0 ? 10 : 0 }}>
                    <div className="k-side__label-row">
                      <span className="k-side__label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <Star size={11} fill="currentColor" style={{ color: 'var(--warn)' }} />
                        星标对话
                      </span>
                      <span className="k-nav-item__count" style={{ color: 'var(--warn)' }}>
                        {visibleStarredSessions.length}
                      </span>
                    </div>
                    {visibleStarredSessions.map((item) => renderConversationRow(item, true))}
                  </div>
                )}
              </>
            )}
          </div>
        ) : sidebarView === 'running' ? (
          <div style={{ marginTop: 8 }}>
            <div className="k-side__label-row">
              <span className="k-side__label">正在运行的会话</span>
              <span className="k-nav-item__count">{visibleRunning.length}</span>
            </div>
            {visibleRunning.length === 0 ? (
              <div style={{ padding: '20px 8px', fontSize: 12.5, color: 'var(--faint)', textAlign: 'center' }}>
                {hasFilter ? '所选代理暂无运行中的任务' : '当前没有运行中的任务'}
              </div>
            ) : (
              visibleRunning.map((item) =>
                renderConversationRow({
                  sessionId: item.sessionId,
                  provider: item.provider,
                  projectId: item.projectId ?? null,
                  projectDisplayName: item.projectDisplayName || item.statusText || item.provider,
                  sessionTitle: item.sessionTitle || '运行中的会话',
                  lastActivity: item.startedAt ? new Date(item.startedAt).toISOString() : null,
                }),
              )
            )}
          </div>
        ) : sidebarView === 'projects' ? (
          <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 2 }}>
            {visibleProjects.length === 0 ? (
              <div style={{ padding: '20px 8px', fontSize: 12.5, color: 'var(--faint)', textAlign: 'center' }}>
                所选代理暂无匹配项目
              </div>
            ) : (
              visibleProjects.map((project) => renderProjectItem(project))
            )}
          </div>
        ) : (
          <>
            {visiblePinned.length > 0 && (
              <div>
                <div className="k-side__label-row">
                  <span className="k-side__label">置顶</span>
                  <span className="k-nav-item__count">{visiblePinned.length}</span>
                </div>
                {visiblePinned.map((item) => renderConversationRow(item, true))}
              </div>
            )}

            <div>
              <div className="k-side__label-row">
                <span className="k-side__label">最近对话</span>
                <span className="k-nav-item__count">{unpinnedRecent.length}</span>
              </div>
              {unpinnedRecent.length === 0 ? (
                <div style={{ padding: '20px 8px', fontSize: 12.5, color: 'var(--faint)', textAlign: 'center' }}>
                  {hasFilter ? '所选代理暂无对话记录' : '暂无最近对话'}
                </div>
              ) : (
                unpinnedRecent.map((item) => renderConversationRow(item, true))
              )}
            </div>

            {visibleArchived.length > 0 && (
              <div className="k-side-archived">
                <button
                  type="button"
                  className="k-side-archived__toggle"
                  aria-expanded={archivedExpanded}
                  onClick={() => setArchivedExpanded((v) => !v)}
                >
                  <ChevronRight
                    size={12}
                    className="k-side-bots__arrow"
                    data-open={archivedExpanded ? 'true' : undefined}
                  />
                  <Archive size={12} />
                  <span>已归档</span>
                  <span className="k-nav-item__count">{visibleArchived.length}</span>
                </button>
                {archivedExpanded && (
                  <div className="k-side-archived__list">
                    {visibleArchived.map((item) =>
                      renderConversationRow(
                        {
                          sessionId: item.sessionId,
                          provider: item.provider,
                          projectId: item.projectId,
                          projectDisplayName: item.projectDisplayName,
                          sessionTitle: item.sessionTitle,
                          lastActivity: item.lastActivity,
                        },
                        true,
                        { archived: true, projectPath: item.projectPath },
                      ),
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </nav>

      <footer className="k-side__foot">
        <button
          type="button"
          className="k-nav-item"
          style={{ flex: 1 }}
          onClick={() => onOpenSettings('appearance')}
        >
          <Settings size={15} />
          <span className="k-nav-item__text">设置</span>
        </button>
        <button
          type="button"
          className="k-icon-btn"
          aria-pressed={screen.kind === 'usage'}
          title="用量概览"
          onClick={onOpenUsage}
        >
          <BarChart3 size={15} />
        </button>
        <button
          type="button"
          className="k-icon-btn"
          title="连接手机（扫码配对）"
          onClick={onOpenPhonePairing}
        >
          <QrCode size={15} />
        </button>
      </footer>

      <ContextMenu
        anchor={menuState?.anchor ?? null}
        header={activeMenuConfig?.header}
        entries={activeMenuConfig?.entries ?? []}
        width={activeMenuConfig?.width ?? 256}
        onClose={closeMenu}
      />
    </aside>
  );
}
