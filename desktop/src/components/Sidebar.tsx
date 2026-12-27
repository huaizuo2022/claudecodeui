import {
  Activity,
  BarChart3,
  Bot,
  ChevronLeft,
  ChevronRight,
  Eraser,
  FilterX,
  GitFork,
  Keyboard,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Palette,
  PanelLeftClose,
  Pencil,
  Pin,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Settings,
  SquarePen,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { BotAvatar } from '@desktop/components/BotAvatar';
import { MacFolderIcon, ProviderBadge } from '@desktop/components/ProviderBadge';
import { PROVIDER_META, formatRelativeAge } from '@desktop/lib/prefs';
import type {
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

type SidebarProps = {
  screen: MainScreen;
  sidebarView: SidebarViewMode;
  providerFilter: ProviderId[];
  projects: ProjectRecord[];
  pinned: ConversationItem[];
  recent: ConversationItem[];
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
  onRenameSession: (sessionId: string, newTitle: string) => void;
  onForkSession: (sessionId: string) => void;
  onClearSessionContext: (sessionId: string) => void;
  onDeleteSession: (sessionId: string, title: string) => void;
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
  recent,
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
  onRenameSession,
  onForkSession,
  onClearSessionContext,
  onDeleteSession,
  onOpenUsage,
  onOpenSettings,
  onExitSettings,
  onOpenPhonePairing,
  onRefresh,
  onCollapse,
}: SidebarProps) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [openRowMenuId, setOpenRowMenuId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [botsExpanded, setBotsExpanded] = useState(true);

  // Kettu-style strict separation: Bot main/work sessions & ~/.cloudcli/bots/*
  // internal workspaces stay inside the dedicated Bots section and never pollute
  // the user's normal Recent / Projects conversation lists.
  const { botSessionIds, botWorkspacePaths } = useMemo(() => {
    const sids = new Set<string>();
    const paths = new Set<string>();
    for (const bot of bots) {
      if (bot.mainSessionId) sids.add(bot.mainSessionId);
      if (bot.workspaceDir) paths.add(bot.workspaceDir);
      for (const run of bot.workRuns ?? []) {
        if (run.sessionId) sids.add(run.sessionId);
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
    if (!openRowMenuId) return;
    const onDown = () => setOpenRowMenuId(null);
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [openRowMenuId]);
  const pinnedIds = new Set(pinned.map((item) => item.sessionId));
  const runningIds = new Set(running.map((item) => item.sessionId));
  const activeSessionId = screen.kind === 'thread' ? screen.sessionId : null;
  const isSettings = screen.kind === 'settings';

  const renderConversationRow = (item: ConversationItem, showProject = true) => {
    const isActive = activeSessionId === item.sessionId;
    const isPinned = pinnedIds.has(item.sessionId);
    const isBusy = runningIds.has(item.sessionId);
    const age = formatRelativeAge(item.lastActivity);

    const isRenaming = renamingId === item.sessionId;
    const isMenuOpen = openRowMenuId === item.sessionId;

    return (
      <div key={item.sessionId} className="k-thread-row" data-menu-open={isMenuOpen ? 'true' : undefined}>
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
            title={item.sessionTitle}
          >
            <span className="k-thread-row__body">
              <span className="k-thread-row__top">
                {isBusy ? (
                  <Loader2 size={14} className="k-spin" style={{ color: 'var(--accent)', flex: 'none' }} />
                ) : (
                  <ProviderBadge provider={item.provider} />
                )}
                <span className="k-thread-row__title">{item.sessionTitle || '未命名对话'}</span>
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
            <button
              type="button"
              className="k-row-tool"
              title="更多操作（重命名 / Fork / 清空上下文 / 删除）"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setOpenRowMenuId((cur) => (cur === item.sessionId ? null : item.sessionId));
              }}
            >
              <MoreHorizontal size={13} />
            </button>
          </div>
        )}

        {isMenuOpen && (
          <div
            className="k-row-menu"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="k-popover__item"
              onClick={() => {
                setOpenRowMenuId(null);
                setRenamingId(item.sessionId);
                setRenameDraft(item.sessionTitle || '');
              }}
            >
              <Pencil size={12.5} />
              <span>重命名</span>
            </button>
            <button
              type="button"
              className="k-popover__item"
              onClick={() => {
                setOpenRowMenuId(null);
                onForkSession(item.sessionId);
              }}
            >
              <GitFork size={12.5} />
              <span>分叉会话 (Fork)</span>
            </button>
            <button
              type="button"
              className="k-popover__item"
              onClick={() => {
                setOpenRowMenuId(null);
                onClearSessionContext(item.sessionId);
              }}
            >
              <Eraser size={12.5} />
              <span>清空上下文</span>
            </button>
            <div className="k-popover__sep" />
            <button
              type="button"
              className="k-popover__item"
              style={{ color: 'var(--danger)' }}
              onClick={() => {
                if (confirmDeleteId === item.sessionId) {
                  setConfirmDeleteId(null);
                  setOpenRowMenuId(null);
                  onDeleteSession(item.sessionId, item.sessionTitle);
                } else {
                  setConfirmDeleteId(item.sessionId);
                  window.setTimeout(() => {
                    setConfirmDeleteId((cur) => (cur === item.sessionId ? null : cur));
                  }, 3000);
                }
              }}
            >
              <Trash2 size={12.5} />
              <span>{confirmDeleteId === item.sessionId ? '再次点击确认删除' : '删除对话'}</span>
            </button>
          </div>
        )}
      </div>
    );
  };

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
  const visibleRunning = running.filter((item) => matchesProvider(item.provider));
  const visibleProjects = projects
    .filter((proj) => !isBotInternalProject(proj.fullPath))
    .map((proj) => ({
      ...proj,
      sessions: (proj.sessions ?? []).filter(
        (s) => matchesProvider(s.provider) && !isBotSession(s.id, proj.displayName),
      ),
    }))
    .filter((proj) => !hasFilter || proj.sessions.length > 0);
  const unpinnedRecent = visibleRecent.filter((item) => !pinnedIds.has(item.sessionId));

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
                      (bot.workRuns ?? []).some((w) => w.sessionId === screen.sessionId));
                  const isActive = activeInWorkbench || activeInBotThread;
                  const runningCount =
                    (bot.workRuns ?? []).filter((w) => w.status === 'running').length +
                    (bot.mainSessionId && runningIds.has(bot.mainSessionId) ? 1 : 0);
                  const deliveredCount = (bot.workRuns ?? []).filter((w) => w.status === 'delivered').length;

                  return (
                    <div
                      key={bot.botId}
                      className="k-side-bot-row"
                      data-active={isActive ? 'true' : undefined}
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
            aria-pressed={sidebarView === 'running'}
            onClick={() => onChangeView('running')}
          >
            <Activity size={12} />
            <span>运行</span>
            {visibleRunning.length > 0 && (
              <span style={{ fontSize: 11, color: 'var(--success)', fontWeight: 600 }}>
                {visibleRunning.length}
              </span>
            )}
          </button>
        </div>

        {sidebarView === 'running' ? (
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
              visibleProjects.map((project) => {
                const isExpanded = !collapsedProjects.has(project.projectId);
                const sessions = project.sessions ?? [];
                return (
                  <div key={project.projectId}>
                    <div className="k-proj-row k-thread-row">
                      <button
                        type="button"
                        className="k-proj-btn"
                        aria-expanded={isExpanded}
                        onClick={() => onToggleProject(project.projectId)}
                        title={project.fullPath}
                      >
                        <ChevronRight size={13} className="k-proj-btn__arrow" />
                        <MacFolderIcon size={14} />
                        <span className="k-proj-btn__name">{project.displayName}</span>
                        <span className="k-nav-item__count">
                          {hasFilter ? sessions.length : (project.sessionMeta?.total ?? sessions.length)}
                        </span>
                      </button>
                      <div className="k-thread-row__tools" style={{ top: 2 }}>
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
                      </div>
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
                          ),
                        )}
                      </div>
                    )}
                  </div>
                );
              })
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
    </aside>
  );
}
