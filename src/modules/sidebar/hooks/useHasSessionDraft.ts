import { useSyncExternalStore } from 'react';

import { readDraftText, subscribeToChatDrafts } from '@/shared/chatDrafts';

/**
 * Subscribes a single sidebar session row to whether it currently holds
 * unsent composer text, using useSyncExternalStore so only rows whose
 * draft presence flips re-render when drafts change.
 */
export function useHasSessionDraft(sessionId: string): boolean {
  return useSyncExternalStore(
    subscribeToChatDrafts,
    () => readDraftText(sessionId).trim().length > 0,
    () => false,
  );
}
