import { Fragment } from 'react';
import { Activity, Archive, Folder, MessageSquare, MoreHorizontal, Star } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { TFunction } from 'i18next';

import { ActionMenu, Tooltip } from '@/shared/ui';
import { cn } from '@/shared/utils';
import type { SidebarSearchMode } from '@/shared/types';
import { useTabOverflow } from '@/modules/sidebar/hooks/useTabOverflow';

type ModeTab = {
  mode: SidebarSearchMode;
  /** The dropdown always shows this; the strip shows it only when `showLabel` is set. */
  label: string;
  icon: LucideIcon;
  showLabel: boolean;
};

type SidebarModeTabsProps = {
  searchMode: SidebarSearchMode;
  onSearchModeChange: (mode: SidebarSearchMode) => void;
  runningSessionsCount: number;
  starredSessionsCount?: number;
  t: TFunction;
};

/**
 * Used by SidebarHeader for the section strip above the search box, in both the
 * desktop and the mobile header.
 *
 * The sidebar is resizable, so the strip cannot assume it has room for all four
 * tabs: the ones that no longer fit move into a "…" dropdown at its right edge
 * instead of spilling out over the panel.
 */
export default function SidebarModeTabs({
  searchMode,
  onSearchModeChange,
  runningSessionsCount,
  starredSessionsCount = 0,
  t,
}: SidebarModeTabsProps) {
  const tabs: ModeTab[] = [
    { mode: 'projects', label: t('search.modeProjects'), icon: Folder, showLabel: true },
    { mode: 'conversations', label: t('search.modeConversations'), icon: MessageSquare, showLabel: true },
    { mode: 'starred', label: t('search.starredTooltip', 'Starred sessions'), icon: Star, showLabel: false },
    { mode: 'running', label: t('search.runningTooltip', 'Running sessions'), icon: Activity, showLabel: false },
    { mode: 'archived', label: t('search.archiveOnlyTooltip', 'Archive only'), icon: Archive, showLabel: false },
  ];

  const activeIndex = tabs.findIndex((tab) => tab.mode === searchMode);
  const { rowRef, mirrorRef, visibleIndexes } = useTabOverflow(tabs.length, activeIndex);
  const hiddenTabs = tabs.filter((_, index) => !visibleIndexes.includes(index));
  const runningBadgeText = runningSessionsCount > 99 ? '99+' : String(runningSessionsCount);
  const starredBadgeText = starredSessionsCount > 99 ? '99+' : String(starredSessionsCount);
  const moreLabel = t('search.modeMore', 'More');

  /** Running and starred carry quiet inline counts/dots inside the 30px segmented track rather than overflowing badges. */
  const renderTabIcon = (tab: ModeTab, isActive: boolean) => {
    if (tab.mode === 'running') {
      return (
        <span className="inline-flex items-center gap-1">
          <Activity
            className={cn(
              'h-3.5 w-3.5',
              runningSessionsCount > 0 ? 'text-emerald-600 dark:text-emerald-400' : '',
            )}
          />
          {runningSessionsCount > 0 && (
            <span className="text-[10.5px] font-medium leading-none text-emerald-600 tabular-nums dark:text-emerald-400">
              {runningBadgeText}
            </span>
          )}
        </span>
      );
    }

    if (tab.mode === 'starred') {
      const Icon = tab.icon;
      return (
        <span className="inline-flex items-center gap-1">
          <Icon
            className={cn(
              'h-3.5 w-3.5',
              isActive
                ? 'fill-amber-500 text-amber-500'
                : starredSessionsCount > 0
                  ? 'text-amber-500/80'
                  : '',
            )}
          />
          {starredSessionsCount > 0 && (
            <span className="text-[10.5px] font-medium leading-none text-foreground/50 tabular-nums">
              {starredBadgeText}
            </span>
          )}
        </span>
      );
    }

    const Icon = tab.icon;
    return <Icon className={cn('h-3.5 w-3.5', isActive ? 'text-foreground/85' : 'text-foreground/50')} />;
  };

  const renderTab = (tab: ModeTab, canGrow: boolean) => {
    const isActive = tab.mode === searchMode;

    const button = (
      <button
        onClick={() => onSearchModeChange(tab.mode)}
        aria-pressed={isActive}
        aria-label={tab.showLabel ? undefined : tab.label}
        title={tab.showLabel ? undefined : tab.label}
        className={cn(
          'flex h-[26px] min-w-0 items-center justify-center gap-1.5 rounded-[6px] px-2 text-[12.5px] transition-colors',
          !tab.showLabel && 'px-1.5',
          canGrow && tab.showLabel && 'flex-1',
          isActive
            ? 'bg-white font-medium text-foreground shadow-[0_0_0_0.5px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.08),0_1px_1px_rgba(0,0,0,0.05)] dark:bg-white/[0.12] dark:shadow-[0_0_0_0.5px_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.4)]'
            : 'font-normal text-foreground/60 hover:text-foreground/85',
        )}
      >
        {renderTabIcon(tab, isActive)}
        {tab.showLabel && <span className="truncate">{tab.label}</span>}
      </button>
    );

    // The labelled tabs say what they are; the icon-only ones need the tooltip.
    return tab.showLabel ? button : <Tooltip content={tab.label} position="top">{button}</Tooltip>;
  };

  const overflowTrigger = (
    <ActionMenu
      label={moreLabel}
      ariaLabel={moreLabel}
      icon={MoreHorizontal}
      iconOnly
      portal
      variant="ghost"
      size="sm"
      className="flex-none"
      triggerClassName="h-[26px] rounded-[6px] px-1.5 text-foreground/55 hover:bg-transparent hover:text-foreground [&_svg]:size-3.5"
      items={hiddenTabs.map((tab) => ({
        key: tab.mode,
        label: tab.label,
        icon: tab.icon,
        onSelect: () => onSearchModeChange(tab.mode),
      }))}
    />
  );

  return (
    <div className="rounded-[8px] bg-black/[0.055] p-[2px] shadow-[inset_0_0_0_0.5px_rgba(0,0,0,0.06)] dark:bg-white/[0.07] dark:shadow-[inset_0_0_0_0.5px_rgba(255,255,255,0.06)]">
      <div ref={rowRef} className="relative flex items-center">
        {visibleIndexes.map((index) => (
          <Fragment key={tabs[index].mode}>{renderTab(tabs[index], true)}</Fragment>
        ))}
        {hiddenTabs.length > 0 && overflowTrigger}

        {/*
          An off-layout copy of the whole strip. What to drop can only be decided
          from every tab's natural width, and a tab that has already been dropped
          is no longer in the row to measure. Clipped rather than merely hidden so
          it cannot widen an ancestor's scroll area.
        */}
        <div aria-hidden className="pointer-events-none invisible absolute inset-0 overflow-hidden">
          <div ref={mirrorRef} className="flex w-max">
            {tabs.map((tab) => (
              <div key={tab.mode} className="flex-none">{renderTab(tab, false)}</div>
            ))}
            <div className="flex-none">{overflowTrigger}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
