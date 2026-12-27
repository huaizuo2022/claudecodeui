import { Loader2, MessageSquare, Plus, Star } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { MouseEvent } from 'react';
import type { TFunction } from 'i18next';

import { Button, LLMProviderLogo, Tooltip } from '@/shared/ui';
import { cn } from '@/shared/utils';
import { useGlideHighlight } from '@/shared/hooks/useGlideHighlight';
import type { ProjectSession, RecentConversationListItem, SessionRowActions } from '@/shared/types';
import { formatCompactAge } from '@/modules/sidebar/utils/sidebarProjectFormatting';
import { SessionDraftPill } from '@/modules/sidebar/SessionDraftPill';
import SessionOptions from '@/modules/sidebar/SessionOptions';
import { useSessionPins } from '@/modules/sidebar/hooks/useSessionPins';

type SidebarRecentConversationsProps = {
  listKind?: 'recent' | 'pinned';
  /** Only remove pinned duplicates while SidebarContent is actually showing the pinned section. */
  excludePinned?: boolean;
  conversations: RecentConversationListItem[];
  total: number;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  hasError: boolean;
  selectedSession: ProjectSession | null;
  currentTime: Date;
  title?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  activeTitleFilterCount?: number;
  onDisableTitleFilter?: () => void;
  /**
   * The same row state and callbacks the Projects list hands its rows, so a
   * conversation can be renamed, copied, forked or archived from here too.
   */
  sessionActions: SessionRowActions;
  onConversationSelect: (
    projectId: string | null,
    sessionId: string,
    provider: string,
  ) => void;
  onNewSession?: () => void;
  onLoadMore: () => void;
  onRetry: () => void;
  t: TFunction;
};

function RecentConversationSkeleton() {
  return (
    <div className="space-y-1 px-1" aria-label="Loading recent conversations">
      {Array.from({ length: 8 }).map((_, index) => (
        <div key={index} className="flex items-center gap-2 rounded-lg px-2 py-2.5">
          <div className="h-7 w-7 animate-pulse rounded-md bg-muted" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="h-3 animate-pulse rounded bg-muted" style={{ width: `${72 - index * 3}%` }} />
            <div className="h-2.5 w-1/2 animate-pulse rounded bg-muted/70" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Rendered by SidebarContent in the recents search mode to list recently active sessions across all projects. */
export default function SidebarRecentConversations({
  listKind = 'recent',
  excludePinned = false,
  conversations,
  total,
  hasMore,
  isLoading,
  isLoadingMore,
  hasError,
  selectedSession,
  currentTime,
  title,
  emptyTitle,
  emptyDescription,
  activeTitleFilterCount = 0,
  onDisableTitleFilter,
  sessionActions,
  onConversationSelect,
  onNewSession,
  onLoadMore,
  onRetry,
  t,
}: SidebarRecentConversationsProps) {
  // The row after the last conversation: once it scrolls into view, the next
  // page loads, so older conversations arrive without clicking the button.
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
  // Latest onLoadMore, so a new callback identity does not rebuild the observer.
  const onLoadMoreRef = useRef(onLoadMore);
  // The list length when a page was last requested by scrolling. A page that
  // added nothing (e.g. all duplicates) leaves it unchanged, which stops the
  // automatic loading instead of requesting the same page in a loop.
  const autoLoadedAtLengthRef = useRef<number | null>(null);
  // A full reload replaces the list, so a page requested during it would be
  // dropped; the observer comes back once the reload finishes.
  const canAutoLoadMore = hasMore && !isLoading && !isLoadingMore && !hasError;
  const conversationCount = conversations.length;

  useEffect(() => {
    onLoadMoreRef.current = onLoadMore;
  }, [onLoadMore]);

  // A full reload starts a new list, which may again have the stopped length.
  useEffect(() => {
    if (isLoading) {
      autoLoadedAtLengthRef.current = null;
    }
  }, [isLoading]);

  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (
      !canAutoLoadMore
      || !sentinel
      || autoLoadedAtLengthRef.current === conversationCount
      || typeof IntersectionObserver === 'undefined'
    ) {
      return undefined;
    }

    // Re-created after each page (the loading flag and length change), so a
    // sentinel that is still visible after a short page loads the next one.
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) {
        return;
      }
      observer.disconnect();
      autoLoadedAtLengthRef.current = conversationCount;
      onLoadMoreRef.current();
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [canAutoLoadMore, conversationCount]);

  const pins = useSessionPins();
  const glide = useGlideHighlight({ borderRadius: '8px' });
  const isPinnedList = listKind === 'pinned';
  const visibleConversations = isPinnedList || !pins || !excludePinned
    ? conversations
    : conversations.filter((conversation) => !pins.pinnedIds.has(conversation.sessionId));
  if (isLoading && conversations.length === 0) {
    return <RecentConversationSkeleton />;
  }

  if (hasError && conversations.length === 0) {
    return (
      <div className="px-4 py-10 text-center">
        <MessageSquare className="mx-auto mb-3 h-6 w-6 text-muted-foreground" />
        <p className="text-sm font-medium text-foreground">
          {t('recent.loadFailed', 'Could not load recent conversations')}
        </p>
        <Button variant="ghost" size="sm" className="mt-2" onClick={onRetry}>
          {t('buttons.retry', { ns: 'common', defaultValue: 'Try again' })}
        </Button>
      </div>
    );
  }

  if (!isPinnedList && excludePinned && pins && pins.sessions.length > 0 && visibleConversations.length === 0 && !hasMore) {
    return null;
  }

  if (conversations.length === 0) {
    return (
      <div className="px-4 py-10 text-center">
        <MessageSquare className="mx-auto mb-3 h-6 w-6 text-muted-foreground" />
        <p className="text-sm font-medium text-foreground">
          {emptyTitle || t('recent.emptyTitle', 'No conversations yet')}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {activeTitleFilterCount > 0
            ? t('recent.filteredEmptyDescription', {
              count: activeTitleFilterCount,
              defaultValue: `${activeTitleFilterCount} title filter rule(s) are currently hiding conversations.`,
            })
            : emptyDescription || t('recent.emptyDescription', 'Your most recently updated conversations will appear here.')}
        </p>
        {activeTitleFilterCount > 0 && onDisableTitleFilter && (
          <Button variant="ghost" size="sm" className="mt-2" onClick={onDisableTitleFilter}>
            {t('recent.showFiltered', 'Show filtered conversations')}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="px-1.5" data-testid={isPinnedList ? 'pinned-conversations-list' : 'recent-conversations-list'}>
      {!isPinnedList && (
        <div className="flex items-center justify-between px-2 pb-1 pt-2">
          <span className="text-[12px] font-medium leading-4 text-foreground/45">
            {title || t('recent.title', 'Recent conversations')}
          </span>
          <div className="flex items-center gap-1">
            {onNewSession && (
              <Button
                variant="ghost"
                size="sm"
                className="h-5 w-5 rounded-[5px] p-0 text-foreground/45 transition-colors hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.07]"
                onClick={onNewSession}
                title={t('sessions.newSession')}
              >
                <Plus className="h-3 w-3" />
              </Button>
            )}
            <span className="text-[11px] tabular-nums text-foreground/35">
              {!excludePinned ? total : Math.max(0, total - (pins?.sessions.length ?? 0))}
            </span>
          </div>
        </div>
      )}

      <div
        ref={glide.containerRef}
        onPointerMove={glide.onPointerMove}
        onPointerLeave={glide.onPointerLeave}
        className="relative space-y-0.5"
      >
        <span ref={glide.pillRef} aria-hidden="true" className="k-glide-fill" />
        {visibleConversations.map((conversation) => {
          const isSelected = String(selectedSession?.id ?? '') === conversation.sessionId;
          const age = formatCompactAge(conversation.lastActivity, currentTime);
          const hasBackgroundWork = sessionActions.backgroundSessionIds.has(conversation.sessionId);
          const isProcessing = sessionActions.activeSessions.has(conversation.sessionId) && !hasBackgroundWork;
          const showAttentionIndicator =
            sessionActions.attentionSessionIds.has(conversation.sessionId) && !isSelected;
          // Resolved per row so a keystroke in one rename does not redraw the rest.
          const rename = sessionActions.activeRename;
          const sessionRename =
            rename?.target === 'session' && rename.id === conversation.sessionId ? rename : null;

          const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
              return;
            }
            event.preventDefault();
            onConversationSelect(
              conversation.projectId,
              conversation.sessionId,
              conversation.provider,
            );
          };

          const handleContextMenu = (event: MouseEvent<HTMLAnchorElement>) => {
            if (event.shiftKey || sessionRename !== null) {
              return;
            }
            const row = event.currentTarget.closest('.airhelm-sb-row');
            const trigger = row?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
            if (!trigger) {
              return;
            }
            event.preventDefault();
            trigger.click();
          };

          return (
            <div key={conversation.sessionId} className="airhelm-sb-row group relative">
              {/*
                * Only the amber "needs attention" dot, and the spinner below. The
                * Projects row also has a green dot for a session touched recently,
                * which carries no information in a list ordered by recency.
                */}
              {showAttentionIndicator && (
                <div className="absolute left-0 top-1/2 -translate-x-0.5 -translate-y-1/2 transform">
                  <Tooltip
                    content={t('tooltips.attentionRequiredIndicator', { defaultValue: 'Session needs attention' })}
                    position="right"
                  >
                    <div
                      role="status"
                      aria-label={t('tooltips.attentionRequiredIndicator', { defaultValue: 'Session needs attention' })}
                      className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500"
                    />
                  </Tooltip>
                </div>
              )}

              <a
                href={`/session/${conversation.sessionId}`}
                data-glide-item="true"
                onClick={handleClick}
                onContextMenu={handleContextMenu}
                data-testid="recent-conversation-row"
                className={cn(
                  'relative z-[1] flex min-w-0 flex-col gap-0.5 rounded-[8px] px-2 py-[5px] text-left transition-colors',
                  isSelected
                    ? 'bg-black/[0.06] text-foreground dark:bg-white/[0.09]'
                    : 'text-foreground/80 hover:text-foreground',
                )}
              >
                <span className="airhelm-sb-row-body flex min-w-0 flex-col gap-0.5">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="flex h-4 w-4 flex-shrink-0 items-center justify-center">
                      <LLMProviderLogo provider={conversation.provider} className="h-[14px] w-[14px]" />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[13px] font-normal leading-[18px] tracking-[-0.003em]">
                      {conversation.sessionTitle}
                    </span>
                    <SessionDraftPill sessionId={conversation.sessionId} />
                  </span>
                  <span className="flex min-w-0 items-center gap-1.5 pl-6 text-[11.5px] leading-4 text-foreground/45">
                    <span className="truncate">{conversation.projectDisplayName}</span>
                    {(conversation.projectId && sessionActions.isProjectStarred ? sessionActions.isProjectStarred(conversation.projectId) : conversation.isProjectStarred) && (
                      <Star className="h-2.5 w-2.5 flex-shrink-0 fill-amber-400/90 text-amber-500/90" />
                    )}
                    {isProcessing ? (
                      <>
                        <span className="flex-shrink-0 text-foreground/25">·</span>
                        <Tooltip content={t('tooltips.processingSessionIndicator', 'Processing session')} position="top">
                          <Loader2 className="h-3 w-3 flex-shrink-0 animate-spin text-foreground/55" />
                        </Tooltip>
                      </>
                    ) : hasBackgroundWork ? (
                      // No spinner: nothing is responding. The purple of the
                      // workflow and agent cards says what is still running.
                      <>
                        <span className="flex-shrink-0 text-foreground/25">·</span>
                        <Tooltip content={t('tooltips.backgroundWorkIndicator', 'Background work running')} position="top">
                          <span
                            role="status"
                            aria-label={t('tooltips.backgroundWorkIndicator', 'Background work running')}
                            className="h-1.5 w-1.5 flex-shrink-0 animate-pulse rounded-full bg-purple-500 dark:bg-purple-400"
                          />
                        </Tooltip>
                      </>
                    ) : age && (
                      <>
                        <span className="flex-shrink-0 text-foreground/25">·</span>
                        <time className="flex-shrink-0 tabular-nums" dateTime={conversation.lastActivity ?? undefined}>
                          {age}
                        </time>
                      </>
                    )}
                  </span>
                </span>
              </a>

              <SessionOptions
                className={cn(
                  'airhelm-sb-row-tools absolute right-1.5 top-[4px]',
                  sessionRename !== null && '!opacity-100',
                )}
                sessionId={conversation.sessionId}
                sessionName={conversation.sessionTitle}
                provider={conversation.provider}
                projectId={conversation.projectId}
                isProcessing={isProcessing}
                isEditing={sessionRename !== null}
                renameDraft={sessionRename?.draft ?? ''}
                onRenameDraftChange={sessionActions.onRenameDraftChange}
                onStartEditingSession={sessionActions.onStartEditingSession}
                onCancelEditingSession={sessionActions.onCancelEditingSession}
                onSaveEditingSession={sessionActions.onSaveEditingSession}
                onArchiveSession={sessionActions.onArchiveSession}
                onDeleteSession={sessionActions.onDeleteSession}
                // The fork path reads only the id, provider and owning project,
                // which is all a recents row knows about the session.
                onFork={sessionActions.onForkSession
                  ? () => sessionActions.onForkSession?.({
                    id: conversation.sessionId,
                    summary: conversation.sessionTitle,
                    __provider: conversation.provider,
                    __projectId: conversation.projectId ?? undefined,
                  })
                  : undefined}
                onFilterByTitle={sessionActions.onFilterSessionTitle
                  ? () => sessionActions.onFilterSessionTitle?.(conversation.sessionTitle)
                  : undefined}
                t={t}
              />
            </div>
          );
        })}
      </div>

      {hasMore && (
        // Kept as a button: a fallback where scrolling cannot trigger the load
        // (no IntersectionObserver, a failed page) and for keyboard users.
        <div ref={loadMoreSentinelRef} data-testid="recent-conversations-load-more">
          <Button
            variant="ghost"
            size="sm"
            className="mt-1 h-8 w-full text-xs text-muted-foreground"
            onClick={onLoadMore}
            disabled={isLoadingMore}
          >
            {isLoadingMore ? (
              <>
                <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />
                {t('recent.loadingMore', 'Loading more...')}
              </>
            ) : t('recent.loadMore', 'Load older conversations')}
          </Button>
        </div>
      )}
    </div>
  );
}
