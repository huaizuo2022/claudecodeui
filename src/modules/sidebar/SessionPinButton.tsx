import { Loader2, Pin } from 'lucide-react';
import type { TFunction } from 'i18next';

import { cn } from '@/shared/utils';
import { useSessionPins } from '@/modules/sidebar/hooks/useSessionPins';

/** Shared by Projects rows, Conversations controls and sidebar conversation search results. */
export default function SessionPinButton({ sessionId, sessionName, t }: {
  sessionId: string;
  sessionName: string;
  t: TFunction;
}) {
  const pins = useSessionPins();
  if (!pins) return null;
  const isPinned = pins.pinnedIds.has(sessionId);
  const label = isPinned ? t('pinned.unpin', 'Unpin session') : t('pinned.pin', 'Pin session');
  const isPending = pins.pendingSessionId === sessionId;
  return (
    <button
      type="button"
      className={cn(
        'flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-[6px] transition-colors hover:bg-black/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 dark:hover:bg-white/[0.09]',
        isPinned ? 'text-foreground/75 hover:text-foreground' : 'text-foreground/45 hover:text-foreground',
      )}
      title={label}
      aria-label={`${label}: ${sessionName}`}
      aria-pressed={isPinned}
      disabled={!pins.ready || pins.pendingSessionId !== null}
      onClick={(event) => {
        event.stopPropagation();
        event.preventDefault();
        void pins.setPinned(sessionId, !isPinned);
      }}
    >
      {isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : (
        <Pin className={cn('h-3.5 w-3.5', isPinned && 'fill-current')} />
      )}
    </button>
  );
}
