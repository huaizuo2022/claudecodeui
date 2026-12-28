import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, ChevronUp } from 'lucide-react';

import type {
  ChatMessage,
  ClaudePermissionSuggestion,
  DiffLine,
  DiffStats,
  LLMProvider,
  PermissionGrantResult,
  Project,
  ToolGroupItem,
} from '@/shared/types';
import { getToolConfig } from '@/modules/chat/tools';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { useIsExportingTranscript } from '@/modules/chat/context/TranscriptRenderContext';
import { DiffStatsBadge } from '@/modules/chat/tools/DiffStatsBadge';
import { parseToolPayload, summarizeDiff } from '@/modules/chat/utils/messageTransforms';
import { preserveCollapseScrollAnchor } from '@/modules/chat/utils/reasoningPresentation';
import { useStickyDisclosure } from '@/modules/chat/hooks/useStickyDisclosure';

type ToolGroupContainerProps = {
  group: ToolGroupItem;
  prevMessage: ChatMessage | null;
  createDiff: (oldStr: string, newStr: string) => DiffLine[];
  getMessageKey: (message: ChatMessage) => string;
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  onShowSettings?: () => void;
  onGrantToolPermission?: (suggestion: ClaudePermissionSuggestion) => PermissionGrantResult | null | undefined;
  showRawParameters?: boolean;
  showThinking?: boolean;
  selectedProject?: Project | null;
  provider: LLMProvider | string;
};

/**
 * Totals the lines a run of file edits added and removed.
 *
 * Works for both single-tool edit groups and mixed turn-activity summaries so
 * collapsed desktop timelines always surface total `+added -removed` impact.
 */
function useGroupDiffStats(
  messages: ChatMessage[],
  createDiff: (oldStr: string, newStr: string) => DiffLine[],
): DiffStats | null {
  return useMemo(() => {
    let added = 0;
    let removed = 0;
    let counted = 0;

    for (const message of messages) {
      if (!message.toolName) {
        continue;
      }
      const config = getToolConfig(message.toolName).input;
      if (config.contentType !== 'diff' || !config.getContentProps) {
        continue;
      }
      const contentProps = config.getContentProps(parseToolPayload(message.toolInput) ?? {});
      if (typeof contentProps?.oldContent !== 'string' || typeof contentProps?.newContent !== 'string') {
        continue;
      }

      const stats = summarizeDiff(createDiff(contentProps.oldContent, contentProps.newContent));
      added += stats.added;
      removed += stats.removed;
      counted += 1;
    }

    return counted > 0 ? { added, removed } : null;
  }, [createDiff, messages]);
}

const LARGE_GROUP_THRESHOLD = 48;
const LARGE_GROUP_INITIAL_BATCH = 24;

function getToolGroupIcon(icon: string | undefined, toolName: string): string {
  if (icon === 'terminal') {
    return '$';
  }

  return icon || toolName.slice(0, 1).toUpperCase();
}

function getStepDotState(message: ChatMessage): 'running' | 'error' | 'done' {
  if (message.toolResult?.isError || message.toolStatus === 'error') {
    return 'error';
  }
  if (message.isStreaming || message.toolStatus === 'running' || message.taskStatus?.status === 'running') {
    return 'running';
  }
  return 'done';
}

/**
 * Rendered by chat's ChatMessagesPane to collapse a run of consecutive tool
 * calls (or mixed thinking + tool steps) into a single Kettu-style expandable
 * timeline group with live running progress, dynamic sticky header, and
 * scroll-anchor preservation on collapse.
 */
function ToolGroupContainer({
  group,
  prevMessage,
  createDiff,
  getMessageKey,
  onFileOpen,
  onShowSettings,
  onGrantToolPermission,
  showRawParameters,
  showThinking,
  selectedProject,
  provider,
}: ToolGroupContainerProps) {
  const isExporting = useIsExportingTranscript();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLButtonElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const cancelAnchorRef = useRef<(() => void) | null>(null);

  // Collapsed on screen, always open in an export so hidden details remain readable in saved transcripts.
  const [isExpanded, setIsExpanded] = useState(false);
  // Lazy-mount latch so collapsed tool groups never mount child DOM until opened.
  const [hasOpened, setHasOpened] = useState(false);
  // Caps initial rendered rows when opening huge (>48 step) runs, then fills the rest in a transition.
  const [renderedLimit, setRenderedLimit] = useState(Number.POSITIVE_INFINITY);
  const showChildren = isExpanded || isExporting;
  if (showChildren && !hasOpened) {
    setHasOpened(true);
  }

  useEffect(() => {
    if (renderedLimit < group.messages.length && showChildren && !isExporting) {
      startTransition(() => {
        setRenderedLimit(Number.POSITIVE_INFINITY);
      });
    }
  }, [group.messages.length, isExporting, renderedLimit, showChildren]);

  useEffect(() => () => {
    cancelAnchorRef.current?.();
  }, []);

  const collapseWithAnchor = useCallback(() => {
    cancelAnchorRef.current?.();
    cancelAnchorRef.current = preserveCollapseScrollAnchor(rootRef.current);
    setIsExpanded(false);
  }, []);

  const handleToggle = useCallback(() => {
    if (isExpanded) {
      collapseWithAnchor();
    } else {
      cancelAnchorRef.current?.();
      cancelAnchorRef.current = null;
      if (!hasOpened && group.messages.length > LARGE_GROUP_THRESHOLD) {
        setRenderedLimit(LARGE_GROUP_INITIAL_BATCH);
      }
      setHasOpened(true);
      setIsExpanded(true);
    }
  }, [collapseWithAnchor, group.messages.length, hasOpened, isExpanded]);

  const { sticky, stuck } = useStickyDisclosure({
    kind: 'group',
    open: showChildren && !isExporting,
    rootRef,
    headerRef,
    contentRef,
  });

  const isActivitySummary = Boolean(group.isActivitySummary);
  const config = getToolConfig(group.toolName).input;
  const label = config.label || group.toolName;
  const iconClass = config.colorScheme?.icon || 'text-muted-foreground';
  const icon = getToolGroupIcon(config.icon, group.toolName);

  const hasRunningChild = useMemo(
    () => group.hasRunning ?? group.messages.some((msg) => msg.toolStatus === 'running' || msg.isStreaming),
    [group.hasRunning, group.messages],
  );

  const collapsedSummary = hasRunningChild && group.activePreview
    ? group.activePreview
    : group.preview;

  const groupDiffStats = useGroupDiffStats(group.messages, createDiff);

  // Build up to 3 stacked mini tool icons (Kettu `.ui-tcc-group__stack`) for activity summary rows.
  const stackedIcons = useMemo(() => {
    const seen = new Set<string>();
    const result: Array<{ key: string; glyph: string }> = [];
    for (const msg of group.messages) {
      const name = msg.isThinking ? 'Thinking' : (msg.toolName || 'Tool');
      if (seen.has(name)) continue;
      seen.add(name);
      if (msg.isThinking) {
        result.push({ key: name, glyph: '✦' });
      } else {
        const cfg = getToolConfig(name).input;
        result.push({ key: name, glyph: getToolGroupIcon(cfg.icon, name) });
      }
      if (result.length >= 3) break;
    }
    return result;
  }, [group.messages]);

  // Keys only have to be unique among this group's own rows, so repeats of the
  // same key are disambiguated here by occurrence.
  const messageKeys = useMemo(() => {
    const occurrences = new Map<string, number>();
    return group.messages.map((message) => {
      const key = getMessageKey(message);
      const seen = occurrences.get(key) ?? 0;
      occurrences.set(key, seen + 1);
      return seen === 0 ? key : `${key}__${seen}`;
    });
  }, [group.messages, getMessageKey]);

  const showBottomFooter = !isExporting && (sticky || group.messages.length >= 4);

  return (
    <div
      ref={rootRef}
      data-open={showChildren ? 'true' : 'false'}
      data-sticky={sticky ? 'true' : undefined}
      data-running={hasRunningChild ? 'true' : undefined}
      className="k-tcc-group chat-message tool px-3 sm:px-0"
      data-message-timestamp={group.timestamp || undefined}
    >
      {/* Direct button child preserves `.chat-message.tool > button[aria-expanded]`, sticking only when tall */}
      {isActivitySummary ? (
        <button
          ref={headerRef}
          type="button"
          data-sticky-header={sticky ? 'true' : undefined}
          data-stuck={stuck ? 'true' : undefined}
          className={`group/grp k-disclosure-head k-hover-wash inline-flex w-full max-w-full items-center gap-2 rounded-[9px] px-2 -ml-2 text-left text-[13px] text-foreground/65 transition-colors sm:w-auto ${
            sticky
              ? `sticky top-0 z-10 w-full rounded-none bg-background/95 backdrop-blur-sm sm:w-full ${
                  stuck ? 'shadow-[inset_0_-0.5px_0_var(--k-line-strong)]' : ''
                }`
              : ''
          }`}
          onClick={handleToggle}
          aria-expanded={isExpanded}
        >
          <span className="flex flex-shrink-0 items-center -space-x-1">
            {stackedIcons.map((item) => (
              <span
                key={item.key}
                className="flex h-[18px] w-[18px] items-center justify-center rounded-[5px] bg-[var(--k-surface-card)] text-[10px] font-medium text-foreground/65 shadow-[var(--k-card-shadow)]"
              >
                {item.glyph}
              </span>
            ))}
          </span>
          {hasRunningChild && (
            <span
              className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-[var(--k-fox)] shadow-[0_0_0_3px_rgba(242,88,27,0.18)]"
              aria-hidden
            />
          )}
          <span className={`min-w-0 flex-1 truncate font-normal ${hasRunningChild ? 'k-text-glint' : ''}`}>
            {collapsedSummary}
          </span>
          {!hasRunningChild && group.lastThoughtTitle && (
            <span
              dir="auto"
              title={group.lastThoughtTitle}
              className="hidden min-w-0 max-w-[38%] truncate text-[12px] text-foreground/40 sm:inline"
            >
              · {group.lastThoughtTitle}
            </span>
          )}
          {groupDiffStats && <DiffStatsBadge stats={groupDiffStats} className="ml-auto pl-1.5" />}
          <ChevronRight
            className={`k-disclosure-chevron ${groupDiffStats ? '' : 'ml-auto'} h-3.5 w-3.5 flex-shrink-0 text-foreground/40 transition-transform duration-200 sm:ml-0 ${
              isExpanded ? 'rotate-90 opacity-85' : ''
            }`}
            aria-hidden
          />
        </button>
      ) : (
        <button
          ref={headerRef}
          type="button"
          data-sticky-header={sticky ? 'true' : undefined}
          data-stuck={stuck ? 'true' : undefined}
          className={`group/grp k-disclosure-head k-hover-wash inline-flex w-full max-w-full items-center gap-2 rounded-[9px] px-2 -ml-2 text-left text-[13px] text-foreground/65 transition-colors sm:w-auto ${
            sticky
              ? `sticky top-0 z-10 w-full rounded-none bg-background/95 backdrop-blur-sm sm:w-full ${
                  stuck ? 'shadow-[inset_0_-0.5px_0_var(--k-line-strong)]' : ''
                }`
              : ''
          }`}
          onClick={handleToggle}
          aria-expanded={isExpanded}
        >
          <span className={`${iconClass} flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center rounded-[5px] bg-[var(--k-surface-card)] text-[10.5px] font-medium shadow-[var(--k-card-shadow)]`}>
            {icon}
          </span>
          <span className={`min-w-0 flex-shrink-0 font-normal text-foreground/85 ${hasRunningChild ? 'k-text-glint' : ''}`}>
            {label}
          </span>
          <span className="flex-shrink-0 rounded-full bg-black/[0.055] px-1.5 py-0.5 text-[10.5px] font-medium tabular-nums text-foreground/55 dark:bg-white/[0.09]">
            {group.messages.length}
          </span>
          {collapsedSummary && (
            <span className={`min-w-0 flex-1 truncate font-mono text-[12px] text-foreground/45 ${hasRunningChild ? 'k-text-glint' : ''}`}>
              {collapsedSummary}
            </span>
          )}
          {groupDiffStats && <DiffStatsBadge stats={groupDiffStats} className="ml-auto pl-1.5" />}
          <ChevronRight
            className={`k-disclosure-chevron h-3.5 w-3.5 flex-shrink-0 text-foreground/40 transition-transform duration-200 ${
              isExpanded ? 'rotate-90 opacity-85' : ''
            }`}
            aria-hidden
          />
        </button>
      )}

      <div
        data-open={showChildren ? 'true' : 'false'}
        aria-hidden={!showChildren || undefined}
        className="k-tcc-body"
      >
        <div className="k-tcc-clip">
          {hasOpened && (
            <div
              ref={contentRef}
              className="k-step-rail relative ml-2 mt-1 space-y-1.5 pl-4 sm:space-y-2"
            >
              {(isExporting || renderedLimit >= group.messages.length
                ? group.messages
                : group.messages.slice(0, renderedLimit)
              ).map((message, index) => {
                const dotState = getStepDotState(message);
                return (
                  <div
                    key={messageKeys[index]}
                    data-step-state={dotState}
                    className="k-step-item relative min-w-0"
                  >
                    <span className="k-step-dot" aria-hidden="true" />
                    <MessageComponent
                      message={message}
                      prevMessage={index > 0 ? group.messages[index - 1] : prevMessage}
                      createDiff={createDiff}
                      onFileOpen={onFileOpen}
                      onShowSettings={onShowSettings}
                      onGrantToolPermission={onGrantToolPermission}
                      showRawParameters={showRawParameters}
                      showThinking={isActivitySummary ? true : showThinking}
                      selectedProject={selectedProject}
                      provider={provider}
                      inRail
                    />
                  </div>
                );
              })}

              {/* Kettu .ui-tcc-group__foot: collapse long groups from the bottom with anchor preservation */}
              {showBottomFooter && (
                <div className="border-t border-black/[0.06] pt-1.5 dark:border-white/[0.08]">
                  <button
                    type="button"
                    onClick={collapseWithAnchor}
                    className="k-disclosure-foot-btn k-hover-wash inline-flex min-h-[32px] items-center gap-1.5 rounded-[7px] px-2 -ml-1.5 text-[12px] font-medium text-foreground/50 transition-colors hover:text-foreground"
                  >
                    <ChevronUp className="h-3.5 w-3.5" aria-hidden />
                    <span>收起 {group.messages.length} 步</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Memoized for the transcript re-renders that are not message changes — the
 * pane re-renders when isProcessing or the activity indicator flips, and on
 * every stream tick. `group` keeps its identity across ticks while this run's
 * rows are unchanged (see toolGrouping's cache), and `prevMessage` only
 * changes for the group whose predecessor changed.
 */
export default memo(ToolGroupContainer);
