import { FileText, GitBranch, GitCompare, GitFork, History } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { GitPanelView } from '@/shared/types';

type GitViewTabsProps = {
  activeView: GitPanelView;
  isHidden: boolean;
  changeCount: number;
  onChange: (view: GitPanelView) => void;
};

const TABS: { id: GitPanelView; labelKey: string; Icon: typeof FileText }[] = [
  { id: 'changes', labelKey: 'git:tabs.changes', Icon: FileText },
  { id: 'compare', labelKey: 'git:tabs.compare', Icon: GitCompare },
  { id: 'history', labelKey: 'git:tabs.history', Icon: History },
  { id: 'branches', labelKey: 'git:tabs.branches', Icon: GitBranch },
  { id: 'worktrees', labelKey: 'git:tabs.worktrees', Icon: GitFork },
];

/** Rendered by GitPanel to switch between its changes, compare, commits, branches and worktrees views. */
export default function GitViewTabs({ activeView, isHidden, changeCount, onChange }: GitViewTabsProps) {
  const { t } = useTranslation();
  return (
    <div
      className={`border-b border-black/[0.06] transition-all duration-200 ease-out dark:border-white/[0.08] ${
        isHidden ? 'max-h-0 -translate-y-1 overflow-hidden opacity-0' : 'max-h-12 translate-y-0 opacity-100'
      }`}
    >
      <div
        className="scrollbar-hide flex w-full snap-x items-center gap-0.5 overflow-x-auto overscroll-x-contain px-2 py-1 [-webkit-overflow-scrolling:touch]"
        role="tablist"
        aria-label={t('git:tabs.ariaLabel')}
      >
        {TABS.map(({ id, labelKey, Icon }) => {
          const isActive = activeView === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => onChange(id)}
              className={`flex h-7 min-w-max flex-none snap-start items-center justify-center gap-1.5 rounded-[7px] px-2.5 text-[12px] transition-colors sm:min-w-0 sm:flex-1 ${
                isActive
                  ? 'bg-black/[0.06] font-medium text-foreground dark:bg-white/[0.10]'
                  : 'font-normal text-foreground/55 hover:bg-black/[0.035] hover:text-foreground dark:hover:bg-white/[0.05]'
              }`}
            >
              <Icon className="h-3.5 w-3.5 flex-shrink-0 opacity-75" />
              <span className="truncate">{t(labelKey)}</span>
              {id === 'changes' && changeCount > 0 && (
                <span className="rounded-full bg-black/[0.08] px-1.5 py-px text-[10.5px] font-medium tabular-nums text-foreground/75 dark:bg-white/[0.12]">
                  {changeCount}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
