import { Check, ChevronRight, Copy, MessageSquarePlus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { FileStatusCode } from '@/shared/types';
import { requestInsertComposerText } from '@/shared/utils';
import { getStatusBadgeClass, getStatusLabelKey } from '@/modules/git-panel/utils/gitPanelUtils';
import GitDiffViewer from '@/modules/git-panel/GitDiffViewer';

type FileChangeItemProps = {
  filePath: string;
  status: FileStatusCode;
  isMobile: boolean;
  isExpanded: boolean;
  isSelected: boolean;
  diff?: string;
  wrapText: boolean;
  onToggleSelected: (filePath: string) => void;
  onToggleExpanded: (filePath: string) => void;
  onOpenFile: (filePath: string) => void;
  onToggleWrapText: () => void;
  onRequestFileAction: (filePath: string, status: FileStatusCode) => void;
};

function computeDiffCounts(diff?: string): { added: number; removed: number } | null {
  if (!diff) return null;
  let added = 0;
  let removed = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      added += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      removed += 1;
    }
  }
  return added > 0 || removed > 0 ? { added, removed } : null;
}

/** Rendered by FileChangeList for one changed file, with its status badge, diff counts, quote-to-chat action and expandable diff. */
export default function FileChangeItem({
  filePath,
  status,
  isMobile,
  isExpanded,
  isSelected,
  diff,
  wrapText,
  onToggleSelected,
  onToggleExpanded,
  onOpenFile,
  onToggleWrapText,
  onRequestFileAction,
}: FileChangeItemProps) {
  const { t } = useTranslation();
  // Briefly switches the diff copy button icon to a check mark after copying.
  const [copiedDiff, setCopiedDiff] = useState(false);
  const statusLabel = t(getStatusLabelKey(status));
  const badgeClass = getStatusBadgeClass(status);
  const counts = useMemo(() => computeDiffCounts(diff), [diff]);

  const slashIdx = filePath.lastIndexOf('/');
  const dirPart = slashIdx >= 0 ? filePath.slice(0, slashIdx + 1) : '';
  const baseName = slashIdx >= 0 ? filePath.slice(slashIdx + 1) : filePath;

  const handleCopyDiff = async () => {
    if (!diff || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(diff);
      setCopiedDiff(true);
      window.setTimeout(() => setCopiedDiff(false), 1600);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  const handleQuoteToChat = () => {
    if (!diff) return;
    const clipped = diff.length > 6_000 ? `${diff.slice(0, 6_000)}\n... (diff truncated)` : diff;
    requestInsertComposerText(`@${filePath}\n\`\`\`diff\n${clipped}\n\`\`\`\n`);
  };

  return (
    <div className="border-b border-black/[0.05] last:border-0 dark:border-white/[0.06]">
      <div
        className={`group flex items-center transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.04] ${
          isMobile ? 'px-2 py-1.5' : 'px-2.5 py-1.5'
        }`}
      >
        <input
          type="checkbox"
          checked={isSelected}
          onChange={() => onToggleSelected(filePath)}
          onClick={(event) => event.stopPropagation()}
          className={`h-3.5 w-3.5 rounded border-border bg-background text-primary checked:bg-primary focus:ring-primary/40 ${
            isMobile ? 'mr-1.5' : 'mr-2'
          }`}
        />

        <div className="flex min-w-0 flex-1 items-center gap-1">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onToggleExpanded(filePath);
            }}
            className="flex h-5 w-5 flex-shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-foreground/45 transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
            title={isExpanded ? t('git:item.collapseDiff') : t('git:item.expandDiff')}
          >
            <ChevronRight className={`h-3 w-3 transition-transform duration-150 ${isExpanded ? 'rotate-90' : 'rotate-0'}`} />
          </button>

          <button
            type="button"
            className={`min-w-0 flex-1 truncate text-left ${isMobile ? 'text-xs' : 'text-[12.5px]'} transition-colors hover:text-foreground`}
            onClick={(event) => {
              event.stopPropagation();
              onToggleExpanded(filePath);
            }}
            onDoubleClick={(event) => {
              event.stopPropagation();
              onOpenFile(filePath);
            }}
            title={`${filePath} (${t('git:item.openFileTitle')})`}
          >
            <span className="font-medium text-foreground/90">{baseName}</span>
            {dirPart && (
              <span className="ml-1.5 text-[11.5px] text-foreground/40">{dirPart}</span>
            )}
          </button>

          {counts && (
            <span className="flex flex-shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums">
              {counts.added > 0 && (
                <span className="text-[#1a7f4b] dark:text-[#3fb978]">+{counts.added}</span>
              )}
              {counts.removed > 0 && (
                <span className="text-[#cf222e] dark:text-[#ff7b72]">-{counts.removed}</span>
              )}
            </span>
          )}

          <span className="ml-1 flex flex-shrink-0 items-center gap-1">
            {(status === 'M' || status === 'D' || status === 'U') && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onRequestFileAction(filePath, status);
                }}
                className={`${
                  isMobile
                    ? 'px-2 py-1 text-xs'
                    : 'flex h-5 w-5 items-center justify-center opacity-0 transition-opacity group-hover:opacity-100'
                } flex items-center gap-1 rounded-[5px] font-medium text-red-600 hover:bg-red-500/10 dark:text-red-400`}
                title={status === 'U' ? t('git:item.deleteUntrackedTitle') : t('git:item.discardChangesTitle')}
              >
                <Trash2 className="h-3 w-3" />
                {isMobile && <span>{status === 'U' ? t('git:item.deleteShort') : t('git:item.discardShort')}</span>}
              </button>
            )}

            <span
              className={`inline-flex h-[18px] w-[18px] items-center justify-center rounded-[4px] border text-[10px] font-semibold ${badgeClass}`}
              title={statusLabel}
            >
              {status}
            </span>
          </span>
        </div>
      </div>

      {isExpanded && diff && (
        <div className="border-t border-black/[0.05] bg-black/[0.015] dark:border-white/[0.06] dark:bg-white/[0.015]">
          <div className="flex items-center justify-between border-b border-black/[0.05] px-2.5 py-1 dark:border-white/[0.06]">
            <button
              type="button"
              onClick={() => onOpenFile(filePath)}
              className="min-w-0 truncate text-[11.5px] font-medium text-foreground/65 transition-colors hover:text-foreground hover:underline"
              title={t('git:item.openFileTitle')}
            >
              {filePath}
            </button>
            <div className="flex flex-shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={handleQuoteToChat}
                className="inline-flex h-6 items-center gap-1 rounded-[6px] px-1.5 text-[11px] font-medium text-foreground/55 transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
                title="引用此 Diff 到聊天框"
              >
                <MessageSquarePlus className="h-3 w-3" />
                {!isMobile && <span>引用到对话</span>}
              </button>
              <button
                type="button"
                onClick={() => void handleCopyDiff()}
                className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-foreground/50 transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
                title="复制 Diff"
                aria-label="复制 Diff"
              >
                {copiedDiff ? (
                  <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
              </button>
              {isMobile && (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleWrapText();
                  }}
                  className="px-1.5 text-[11px] text-foreground/55 transition-colors hover:text-foreground"
                  title={wrapText ? t('git:item.switchToScroll') : t('git:item.switchToWrap')}
                >
                  {wrapText ? t('git:item.scroll') : t('git:item.wrap')}
                </button>
              )}
            </div>
          </div>

          <div className="k-scroll-fade-y max-h-96 overflow-y-auto">
            <GitDiffViewer diff={diff} isMobile={isMobile} wrapText={wrapText} />
          </div>
        </div>
      )}
    </div>
  );
}
