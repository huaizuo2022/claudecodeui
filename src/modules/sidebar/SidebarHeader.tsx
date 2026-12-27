import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Filter, FolderPlus, MessageSquarePlus, Plus, RefreshCw, Search, SlidersHorizontal, X, PanelLeftClose } from 'lucide-react';
import type { TFunction } from 'i18next';

import { Button, Input, LLMProviderLogo, Tooltip } from '@/shared/ui';
import { CLOUDCLI_WORDMARK_FONT_FAMILY } from '@/shared/constants';
import { IS_PLATFORM, cn, isAirhelmMacDesktop } from '@/shared/utils';
import type { ConversationTitleFilter, LLMProvider, SidebarSearchMode } from '@/shared/types';
import GitHubStarBadge from '@/modules/sidebar/GitHubStarBadge';
import SidebarModeTabs from '@/modules/sidebar/SidebarModeTabs';

const MOD_KEY =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

type SidebarHeaderProps = {
  isPWA: boolean;
  isMobile: boolean;
  isLoading: boolean;
  projectsCount: number;
  starredSessionsCount?: number;
  runningSessionsCount: number;
  archivedSessionsCount: number;
  isArchivedSessionsLoading: boolean;
  searchFilter: string;
  onSearchFilterChange: (value: string) => void;
  onClearSearchFilter: () => void;
  /** Active client filter (null = all clients) for the Conversations feed. */
  providerFilter: LLMProvider | null;
  onToggleProviderFilter: (provider: LLMProvider) => void;
  titleFilter: ConversationTitleFilter;
  onToggleTitleFilterEnabled: () => void;
  onOpenTitleFilterDialog: () => void;
  searchMode: SidebarSearchMode;
  onSearchModeChange: (mode: SidebarSearchMode) => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  onCreateProject: () => void;
  onNewSession: () => void;
  onCollapseSidebar: () => void;
  t: TFunction;
};

/** Module-level, not a nested render function, so the wordmark is not remounted on every SidebarHeader render. */
function LogoBlock({ t }: { t: TFunction }) {
  const brandTitle = isAirhelmMacDesktop() ? 'Airhelm' : t('app.title');
  return (
    <div className="flex min-w-0 items-center gap-2">
      <img
        src="/logo-64.png"
        alt={brandTitle}
        className="h-5 w-5 flex-shrink-0 rounded-[5px] object-cover shadow-[0_0_0_0.5px_rgba(0,0,0,0.08),0_1px_1px_rgba(0,0,0,0.12)]"
      />
      <h1
        className="truncate text-[13.5px] font-medium tracking-[-0.01em] text-foreground"
        style={isAirhelmMacDesktop() ? undefined : { fontFamily: CLOUDCLI_WORDMARK_FONT_FAMILY }}
      >
        {brandTitle}
      </h1>
    </div>
  );
}

/**
 * Client filter chips under the search box. Tapping the active chip clears the
 * filter, so the bar reads as "all clients" by default with no extra button.
 * Module-level so it is not remounted on every SidebarHeader render.
 */
function ProviderFilterBar({
  providerFilter,
  onToggleProviderFilter,
  titleFilter,
  onToggleTitleFilterEnabled,
  onOpenTitleFilterDialog,
  t,
}: {
  providerFilter: LLMProvider | null;
  onToggleProviderFilter: (provider: LLMProvider) => void;
  titleFilter: ConversationTitleFilter;
  onToggleTitleFilterEnabled: () => void;
  onOpenTitleFilterDialog: () => void;
  t: TFunction;
}) {
  const providers: Array<{ id: LLMProvider; label: string }> = [
    { id: 'claude', label: t('search.providerFilterClaude', 'Claude Code') },
    { id: 'codex', label: t('search.providerFilterCodex', 'Codex') },
    { id: 'cursor', label: t('search.providerFilterCursor', 'Cursor') },
    { id: 'opencode', label: t('search.providerFilterOpenCode', 'OpenCode') },
    { id: 'antigravity', label: t('search.providerFilterAntigravity', 'Antigravity') },
  ];
  const ruleCount = titleFilter.patterns.length;
  const isFilterActive = ruleCount > 0 && titleFilter.enabled;
  const toggleTooltip = isFilterActive
    ? t('titleFilter.toggleTooltipActive', {
      count: ruleCount,
      defaultValue: `Hiding titles matching ${ruleCount} rule(s) (click to pause)`,
    })
    : t('titleFilter.toggleTooltipPaused', {
      count: ruleCount,
      defaultValue: `Title filter paused (click to enable ${ruleCount} rule(s))`,
    });

  return (
    <div className="flex items-center justify-between gap-2">
      <div
        className="flex items-center gap-1"
        role="group"
        aria-label={t('search.providerFilterGroup', 'Filter by client')}
      >
        {providers.map((provider) => {
          const isActive = providerFilter === provider.id;
          return (
            <Tooltip key={provider.id} content={provider.label} position="top">
              <button
                onClick={() => onToggleProviderFilter(provider.id)}
                aria-pressed={isActive}
                aria-label={provider.label}
                title={provider.label}
                className={cn(
                  'flex h-6 w-6 items-center justify-center rounded-[6px] transition-colors',
                  isActive
                    ? 'bg-white text-foreground shadow-[0_0_0_0.5px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.06)] dark:bg-white/[0.12]'
                    : 'text-foreground/45 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]',
                )}
              >
                <LLMProviderLogo
                  provider={provider.id}
                  className={cn('h-3.5 w-3.5 transition-opacity', isActive ? 'opacity-100' : 'opacity-55 grayscale-[30%] hover:opacity-90 hover:grayscale-0')}
                />
              </button>
            </Tooltip>
          );
        })}
      </div>

      <div className="flex items-center gap-1">
        {ruleCount > 0 && (
          <Tooltip content={toggleTooltip} position="top">
            <button
              type="button"
              onClick={onToggleTitleFilterEnabled}
              aria-pressed={isFilterActive}
              aria-label={toggleTooltip}
              data-testid="title-filter-toggle"
              className={cn(
                'flex h-6 items-center gap-1 rounded-[6px] px-1.5 text-[11px] font-medium tabular-nums transition-colors',
                isFilterActive
                  ? 'bg-white text-foreground shadow-[0_0_0_0.5px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.06)] dark:bg-white/[0.12]'
                  : 'text-foreground/45 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]',
              )}
            >
              {isFilterActive ? (
                <EyeOff className="h-3 w-3" />
              ) : (
                <Eye className="h-3 w-3 opacity-70" />
              )}
              <span>{ruleCount}</span>
            </button>
          </Tooltip>
        )}

        <Tooltip content={t('titleFilter.configureTooltip', 'Filter conversations by title')} position="top">
          <button
            type="button"
            onClick={onOpenTitleFilterDialog}
            aria-label={t('titleFilter.configureTooltip', 'Filter conversations by title')}
            data-testid="title-filter-configure"
            className={cn(
              'flex h-6 w-6 items-center justify-center rounded-[6px] transition-colors',
              ruleCount > 0
                ? 'text-foreground/75 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]'
                : 'text-foreground/45 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]',
            )}
          >
            <Filter className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

/** Rendered by SidebarContent at the top of the panel for the search box, search-mode tabs, refresh and new-project actions. */
export default function SidebarHeader({
  isPWA,
  isMobile,
  isLoading,
  projectsCount,
  starredSessionsCount = 0,
  runningSessionsCount,
  archivedSessionsCount,
  isArchivedSessionsLoading,
  searchFilter,
  onSearchFilterChange,
  onClearSearchFilter,
  providerFilter,
  onToggleProviderFilter,
  titleFilter,
  onToggleTitleFilterEnabled,
  onOpenTitleFilterDialog,
  searchMode,
  onSearchModeChange,
  onRefresh,
  isRefreshing,
  onCreateProject,
  onNewSession,
  onCollapseSidebar,
  t,
}: SidebarHeaderProps) {
  const showSearchTools = (projectsCount > 0 || runningSessionsCount > 0 || archivedSessionsCount > 0 || starredSessionsCount > 0 || isArchivedSessionsLoading) && !isLoading;
  const searchPlaceholder = searchMode === 'conversations'
    ? t('search.conversationsPlaceholder')
    : searchMode === 'starred'
      ? t('search.starredPlaceholder', 'Search starred sessions...')
      : searchMode === 'archived'
        ? t('search.archivedPlaceholder', 'Search archived sessions...')
        : searchMode === 'running'
          ? t('search.runningPlaceholder', 'Search running sessions...')
          : t('projects.searchPlaceholder');

  const isMacDesktop = isAirhelmMacDesktop();
  // Controls the Kettu-style compact filter popover on desktop so provider/title filters don't burn permanent vertical height.
  const [showFilterPopover, setShowFilterPopover] = useState(false);
  const filterPopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showFilterPopover) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (filterPopoverRef.current && !filterPopoverRef.current.contains(event.target as Node)) {
        setShowFilterPopover(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowFilterPopover(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showFilterPopover]);

  const ruleCount = titleFilter.patterns.length;
  const isTitleFilterActive = ruleCount > 0 && titleFilter.enabled;
  const hasActiveFilters = providerFilter !== null || isTitleFilterActive;

  return (
    <div className="flex-shrink-0">
      {/* Desktop header */}
      <div className={cn('hidden md:block', isMacDesktop ? 'pb-1.5' : 'px-2.5 pb-2 pt-2.5')}>
        <div
          className={cn(
            'flex items-center gap-1',
            isMacDesktop ? 'airhelm-sidebar-mac-head justify-end' : 'justify-between px-0.5',
          )}
        >
          {!isMacDesktop && (
            IS_PLATFORM ? (
              <a
                href="https://cloudcli.ai/dashboard"
                className="flex min-w-0 items-center gap-2 transition-opacity hover:opacity-80"
                title={t('tooltips.viewEnvironments')}
              >
                <LogoBlock t={t} />
              </a>
            ) : (
              <LogoBlock t={t} />
            )
          )}

          <div className="flex flex-shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 rounded-[8px] p-0 text-foreground/55 transition-colors hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.07]"
              onClick={onNewSession}
              title={t('sessions.newSession')}
            >
              <MessageSquarePlus className="h-[15px] w-[15px]" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 rounded-[8px] p-0 text-foreground/55 transition-colors hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.07]"
              onClick={onRefresh}
              disabled={isRefreshing}
              title={t('tooltips.refresh')}
            >
              <RefreshCw
                className={`h-[14px] w-[14px] ${
                  isRefreshing ? 'animate-spin' : ''
                }`}
              />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 rounded-[8px] p-0 text-foreground/55 transition-colors hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.07]"
              onClick={onCreateProject}
              title={t('tooltips.createProject')}
            >
              <Plus className="h-[15px] w-[15px]" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 rounded-[8px] p-0 text-foreground/55 transition-colors hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.07]"
              onClick={onCollapseSidebar}
              title={t('tooltips.hideSidebar')}
            >
              <PanelLeftClose className="h-[15px] w-[15px]" />
            </Button>
          </div>
        </div>

        {!isMacDesktop && <GitHubStarBadge />}

        {/* Search bar & compact controls (Kettu 30px crisp surface geometry) */}
        {showSearchTools && (
          <div className={cn('space-y-2', isMacDesktop ? 'mt-2 px-2.5' : 'mt-2')}>
            {/* Search mode toggle */}
            <SidebarModeTabs
              searchMode={searchMode}
              onSearchModeChange={onSearchModeChange}
              runningSessionsCount={runningSessionsCount}
              starredSessionsCount={starredSessionsCount}
              t={t}
            />
            <div className="relative flex items-center gap-1.5" ref={filterPopoverRef}>
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-[14px] w-[14px] -translate-y-1/2 text-foreground/40" />
                <Input
                  type="text"
                  placeholder={searchPlaceholder}
                  value={searchFilter}
                  onChange={(event) => onSearchFilterChange(event.target.value)}
                  className="h-[30px] rounded-[8px] border-0 bg-white pl-8 pr-11 text-[13px] text-foreground shadow-[0_0_0_0.5px_rgba(0,0,0,0.09),0_1px_2px_rgba(0,0,0,0.04)] transition-shadow placeholder:text-foreground/40 hover:shadow-[0_0_0_0.5px_rgba(0,0,0,0.16),0_1px_3px_rgba(0,0,0,0.06)] focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:shadow-[0_0_0_1px_rgba(0,0,0,0.18),0_1px_3px_rgba(0,0,0,0.06)] dark:bg-white/[0.06] dark:shadow-[0_0_0_0.5px_rgba(255,255,255,0.10),0_1px_2px_rgba(0,0,0,0.35)]"
                />
                {searchFilter ? (
                  <button
                    onClick={onClearSearchFilter}
                    aria-label={t('tooltips.clearSearch')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-[5px] p-0.5 text-foreground/45 hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                ) : (
                  <kbd
                    aria-hidden
                    title={t('tooltips.openCommandPalette')}
                    className="pointer-events-none absolute right-1.5 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 rounded-[4px] px-[5px] text-[11px] leading-[18px] text-foreground/40 shadow-[inset_0_0_0_0.5px_rgba(0,0,0,0.14)] dark:shadow-[inset_0_0_0_0.5px_rgba(255,255,255,0.16)] md:inline-flex"
                  >
                    {MOD_KEY}
                    <span>K</span>
                  </kbd>
                )}
              </div>

              {/* Compact Kettu filter popover trigger */}
              <Tooltip content={t('search.filterTooltip', 'Filter by client or title')} position="top">
                <button
                  type="button"
                  onClick={() => setShowFilterPopover((prev) => !prev)}
                  aria-expanded={showFilterPopover}
                  aria-haspopup="dialog"
                  aria-label={t('search.filterTooltip', 'Filter by client or title')}
                  className={cn(
                    'relative flex h-[30px] w-[30px] flex-shrink-0 items-center justify-center rounded-[8px] transition-colors',
                    showFilterPopover || hasActiveFilters
                      ? 'bg-white text-foreground shadow-[0_0_0_0.5px_rgba(0,0,0,0.10),0_1px_2px_rgba(0,0,0,0.06)] dark:bg-white/[0.12] dark:shadow-[0_0_0_0.5px_rgba(255,255,255,0.12)]'
                      : 'text-foreground/50 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.07]',
                  )}
                >
                  {providerFilter ? (
                    <LLMProviderLogo provider={providerFilter} className="h-3.5 w-3.5" />
                  ) : (
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                  )}
                  {hasActiveFilters && (
                    <span
                      aria-hidden="true"
                      className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--k-fox)]"
                    />
                  )}
                </button>
              </Tooltip>

              {showFilterPopover && (
                <div
                  data-testid="sidebar-filter-popover"
                  className="k-surface-pop absolute left-0 right-0 top-[calc(100%+6px)] z-30 rounded-[11px] p-2.5"
                >
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11px] font-medium text-foreground/45">
                      {t('search.providerFilterGroup', 'Filter by client')}
                    </span>
                    {providerFilter && (
                      <button
                        type="button"
                        onClick={() => onToggleProviderFilter(providerFilter)}
                        className="text-[11px] text-foreground/50 transition-colors hover:text-foreground"
                      >
                        {t('actions.clear', 'Clear')}
                      </button>
                    )}
                  </div>
                  <ProviderFilterBar
                    providerFilter={providerFilter}
                    onToggleProviderFilter={onToggleProviderFilter}
                    titleFilter={titleFilter}
                    onToggleTitleFilterEnabled={onToggleTitleFilterEnabled}
                    onOpenTitleFilterDialog={() => {
                      setShowFilterPopover(false);
                      onOpenTitleFilterDialog();
                    }}
                    t={t}
                  />
                </div>
              )}
            </div>

            {/* Active filter status chips shown only when a filter is engaged */}
            {hasActiveFilters && (
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                {providerFilter && (
                  <button
                    type="button"
                    onClick={() => onToggleProviderFilter(providerFilter)}
                    className="inline-flex h-[22px] items-center gap-1 rounded-[6px] bg-black/[0.05] px-1.5 text-[11px] text-foreground/75 transition-colors hover:bg-black/[0.08] dark:bg-white/[0.08] dark:hover:bg-white/[0.12]"
                    title={t('actions.clear', 'Clear')}
                  >
                    <LLMProviderLogo provider={providerFilter} className="h-3 w-3" />
                    <span className="capitalize">{providerFilter}</span>
                    <X className="h-2.5 w-2.5 opacity-60" />
                  </button>
                )}
                {isTitleFilterActive && (
                  <button
                    type="button"
                    onClick={onToggleTitleFilterEnabled}
                    data-testid="title-filter-active-chip"
                    className="inline-flex h-[22px] items-center gap-1 rounded-[6px] bg-black/[0.05] px-1.5 text-[11px] text-foreground/75 transition-colors hover:bg-black/[0.08] dark:bg-white/[0.08] dark:hover:bg-white/[0.12]"
                  >
                    <EyeOff className="h-3 w-3 opacity-65" />
                    <span className="tabular-nums">{ruleCount}</span>
                    <X className="h-2.5 w-2.5 opacity-60" />
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Subtle hairline divider on web; macOS Kettu chrome keeps the list open and airy */}
      {!isMacDesktop && <div className="nav-divider hidden md:block" />}

      {/* Mobile header */}
      <div
        className="p-3 pb-2 md:hidden"
        style={isPWA && isMobile ? { paddingTop: '16px' } : {}}
      >
        <div className="flex items-center justify-between">
          {IS_PLATFORM ? (
            <a
              href="https://cloudcli.ai/dashboard"
              className="flex min-w-0 items-center gap-2.5 transition-opacity active:opacity-70"
              title={t('tooltips.viewEnvironments')}
            >
              <LogoBlock t={t} />
            </a>
          ) : (
            <LogoBlock t={t} />
          )}

          <div className="flex flex-shrink-0 gap-1.5">
            <button
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/90 text-primary-foreground transition-all active:scale-95"
              onClick={onNewSession}
              aria-label={t('sessions.newSession')}
              title={t('sessions.newSession')}
            >
              <MessageSquarePlus className="h-4 w-4" />
            </button>
            <button
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted/50 transition-all active:scale-95"
              onClick={onRefresh}
              disabled={isRefreshing}
            >
              <RefreshCw className={`h-4 w-4 text-muted-foreground ${isRefreshing ? 'animate-spin' : ''}`} />
            </button>
            <button
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted/50 transition-all active:scale-95"
              onClick={onCreateProject}
            >
              <FolderPlus className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Mobile search */}
        {showSearchTools && (
          <div className="mt-2.5 space-y-2">
            <SidebarModeTabs
              searchMode={searchMode}
              onSearchModeChange={onSearchModeChange}
              runningSessionsCount={runningSessionsCount}
              starredSessionsCount={starredSessionsCount}
              t={t}
            />
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/50" />
              <Input
                type="text"
                placeholder={searchPlaceholder}
                value={searchFilter}
                onChange={(event) => onSearchFilterChange(event.target.value)}
                className="nav-search-input h-10 rounded-xl border-0 pl-10 pr-9 text-sm transition-all duration-200 placeholder:text-muted-foreground/40 focus-visible:ring-0 focus-visible:ring-offset-0"
              />
              {searchFilter && (
                <button
                  onClick={onClearSearchFilter}
                  aria-label={t('tooltips.clearSearch')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 hover:bg-accent"
                >
                  <X className="h-3.5 w-3.5 text-muted-foreground" />
                </button>
              )}
            </div>
            {/* Client filter chips and title exclusion controls */}
            <ProviderFilterBar
              providerFilter={providerFilter}
              onToggleProviderFilter={onToggleProviderFilter}
              titleFilter={titleFilter}
              onToggleTitleFilterEnabled={onToggleTitleFilterEnabled}
              onOpenTitleFilterDialog={onOpenTitleFilterDialog}
              t={t}
            />
          </div>
        )}
      </div>

      {/* Mobile divider */}
      <div className="nav-divider md:hidden" />
    </div>
  );
}
