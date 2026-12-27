import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useHasSessionDraft } from '@/modules/sidebar/hooks/useHasSessionDraft';

type SessionDraftPillProps = {
  sessionId: string;
};

/**
 * Rendered by SidebarSessionItem and SidebarRecentConversations to show a quiet
 * Kettu-style draft tag whenever a session has unsent text saved in the composer.
 */
export const SessionDraftPill = memo(function SessionDraftPill({ sessionId }: SessionDraftPillProps) {
  const hasDraft = useHasSessionDraft(sessionId);
  const { t } = useTranslation('sidebar');

  if (!hasDraft) {
    return null;
  }

  return (
    <span className="flex-shrink-0 rounded-[4px] bg-amber-500/12 px-1 py-[1px] text-[10px] font-medium leading-none text-amber-700 dark:bg-amber-400/15 dark:text-amber-300">
      {t('sessions.draftBadge', 'Draft')}
    </span>
  );
});
