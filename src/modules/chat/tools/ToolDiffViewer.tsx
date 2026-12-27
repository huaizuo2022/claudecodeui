import React, { useMemo } from 'react';
import { GitBranch } from 'lucide-react';

import type { DiffLine } from '@/shared/types';
import { requestOpenSidePanel } from '@/shared/utils';

type ToolDiffViewerProps = {
  oldContent: string;
  newContent: string;
  filePath: string;
  createDiff: (oldStr: string, newStr: string) => DiffLine[];
  onFileClick?: () => void;
  badge?: string;
  badgeColor?: 'gray' | 'green';
};

/**
 * Kettu-styled inline tool diff viewer with line-number gutter, +/- summary,
 * bounded scroll height, and one-click jump to the right-side Git panel.
 *
 * Rendered by chat's ToolRenderer for edit/write tools so a turn's file changes
 * are cleanly reviewable inline.
 */
export const ToolDiffViewer: React.FC<ToolDiffViewerProps> = ({
  oldContent,
  newContent,
  filePath,
  createDiff,
  onFileClick,
  badge = 'Diff',
  badgeColor = 'gray',
}) => {
  const badgeClasses = badgeColor === 'green'
    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
    : 'bg-black/[0.05] text-foreground/55 dark:bg-white/[0.08]';

  const diffLines = useMemo(() => {
    if (oldContent === undefined || newContent === undefined) {
      return [];
    }
    return createDiff(oldContent, newContent);
  }, [createDiff, oldContent, newContent]);

  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const line of diffLines) {
      if (line.type === 'added') added += 1;
      else if (line.type === 'removed') removed += 1;
    }
    return { added, removed };
  }, [diffLines]);

  return (
    <div className="k-surface-card overflow-hidden rounded-[10px]">
      {/* Compact hairline header */}
      <div className="flex h-8 items-center justify-between gap-2 border-b border-black/[0.06] bg-[var(--k-surface-code)] px-2.5 dark:border-white/[0.08]">
        {onFileClick ? (
          <button
            type="button"
            onClick={onFileClick}
            className="min-w-0 cursor-pointer truncate font-mono text-[11.5px] text-[var(--k-accent)] transition-colors hover:underline"
          >
            {filePath}
          </button>
        ) : (
          <span className="min-w-0 truncate font-mono text-[11.5px] text-foreground/65">
            {filePath}
          </span>
        )}
        <div className="flex flex-shrink-0 items-center gap-2">
          {(stats.added > 0 || stats.removed > 0) && (
            <span className="flex items-center gap-1 font-mono text-[11px] tabular-nums">
              {stats.added > 0 && <span className="text-emerald-600 dark:text-emerald-400">+{stats.added}</span>}
              {stats.removed > 0 && <span className="text-red-600 dark:text-red-400">-{stats.removed}</span>}
            </span>
          )}
          <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${badgeClasses}`}>
            {badge}
          </span>
          <button
            type="button"
            onClick={() => requestOpenSidePanel('git')}
            className="flex h-5 w-5 items-center justify-center rounded text-foreground/45 transition-colors hover:bg-black/[0.06] hover:text-foreground dark:hover:bg-white/[0.10]"
            title="在右侧 Git 面板审阅完整 Diff"
            aria-label="在右侧 Git 面板审阅完整 Diff"
          >
            <GitBranch className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Scroll-bounded diff body with real line numbers */}
      <div className="k-scroll-fade-y max-h-96 overflow-auto bg-[var(--k-surface-code)] font-mono text-[11.5px] leading-[19px]">
        {diffLines.map((diffLine, index) => {
          const isRemoved = diffLine.type === 'removed';
          return (
            <div
              key={index}
              className={`flex min-w-fit ${
                isRemoved
                  ? 'bg-[#cf222e]/[0.07] dark:bg-[#f85149]/[0.11]'
                  : 'bg-[#1a7f4b]/[0.08] dark:bg-[#3fb978]/[0.12]'
              }`}
            >
              <span className="w-10 flex-shrink-0 select-none pr-2 text-right text-[10.5px] tabular-nums text-foreground/30">
                {diffLine.lineNum ?? ''}
              </span>
              <span
                className={`w-5 flex-shrink-0 select-none text-center font-medium ${
                  isRemoved
                    ? 'text-[#cf222e] dark:text-[#ff7b72]'
                    : 'text-[#1a7f4b] dark:text-[#5cc08e]'
                }`}
              >
                {isRemoved ? '-' : '+'}
              </span>
              <span
                className={`flex-1 whitespace-pre pr-3 ${
                  isRemoved
                    ? 'text-[#82071e] dark:text-[#ffdcd7]'
                    : 'text-[#116329] dark:text-[#aff5b4]'
                }`}
              >
                {diffLine.content}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};
