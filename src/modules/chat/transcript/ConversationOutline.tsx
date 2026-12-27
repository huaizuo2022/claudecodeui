import { memo, useCallback, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { ListTree, Search, X } from 'lucide-react';

import type { ChatMessage } from '@/shared/types';

type OutlineTurn = {
  id: string;
  index: number;
  label: string;
  timestamp: string | undefined;
  message: ChatMessage;
};

type ConversationOutlineProps = {
  messages: ChatMessage[];
  scrollContainerRef: RefObject<HTMLDivElement>;
  onRevealMessage?: (message: ChatMessage) => void;
};

const MAX_TICK_MARKS = 28;

/**
 * Rendered by chat's ChatMessagesPane as Kettu's `.ks-outline` minimalist
 * right-edge turn minimap with a searchable jump-to-turn popover.
 */
export const ConversationOutline = memo(function ConversationOutline({
  messages,
  scrollContainerRef,
  onRevealMessage,
}: ConversationOutlineProps) {
  // Controls whether the searchable turn list popover is open.
  const [isOpen, setIsOpen] = useState(false);
  // Holds the instant filter string typed inside the outline popover.
  const [query, setQuery] = useState('');
  // Tracks which turn index the user most recently jumped to for active tick styling.
  const [activeTurnIdx, setActiveTurnIdx] = useState<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const turns = useMemo<OutlineTurn[]>(() => {
    const result: OutlineTurn[] = [];
    let turnNumber = 0;
    for (const msg of messages) {
      if (msg.type !== 'user' || msg.sideQuestion) continue;
      const raw = typeof msg.content === 'string' ? msg.content.trim() : '';
      if (!raw) continue;
      turnNumber += 1;
      const firstLine = raw.replace(/\s+/g, ' ').slice(0, 120);
      const timestampString = msg.timestamp != null ? String(msg.timestamp) : undefined;
      result.push({
        id: (typeof msg.id === 'string' && msg.id) || timestampString || `turn-${turnNumber}`,
        index: turnNumber,
        label: firstLine,
        timestamp: timestampString,
        message: msg,
      });
    }
    return result;
  }, [messages]);

  const filteredTurns = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return turns;
    return turns.filter((turn) => turn.label.toLowerCase().includes(q));
  }, [query, turns]);

  const handleJump = useCallback((turn: OutlineTurn) => {
    const container = scrollContainerRef.current;
    if (!container) return;

    let target: HTMLElement | null = null;
    if (turn.timestamp) {
      const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(turn.timestamp) : turn.timestamp;
      target = container.querySelector<HTMLElement>(`.chat-message.user[data-message-timestamp="${escaped}"]`);
    }
    if (!target) {
      const allUsers = container.querySelectorAll<HTMLElement>('.chat-message.user');
      target = allUsers[turn.index - 1] ?? null;
    }

    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.remove('search-highlight-flash');
      void target.offsetWidth;
      target.classList.add('search-highlight-flash');
    } else if (onRevealMessage) {
      onRevealMessage(turn.message);
    }
    setActiveTurnIdx(turn.index);
    setIsOpen(false);
  }, [onRevealMessage, scrollContainerRef]);

  const handleEnter = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setIsOpen(true);
  }, []);

  const handleLeave = useCallback(() => {
    if (query.trim()) return;
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setIsOpen(false);
    }, 180);
  }, [query]);

  // Only show once the conversation has at least 2 user turns.
  if (turns.length < 2) {
    return null;
  }

  const tickSlice = turns.length > MAX_TICK_MARKS ? turns.slice(-MAX_TICK_MARKS) : turns;

  return (
    <div
      className="pointer-events-none sticky top-[44%] z-20 hidden h-0 items-center justify-end overflow-visible pr-2.5 xl:flex"
      onPointerEnter={handleEnter}
      onPointerLeave={handleLeave}
    >
      <div className="pointer-events-auto relative flex items-center">
        {/* Right-edge minimalist tick rail */}
        <button
          type="button"
          onClick={() => setIsOpen((prev) => !prev)}
          aria-label={`对话大纲（${turns.length} 轮）`}
          aria-expanded={isOpen}
          title={`对话大纲 · ${turns.length} 轮对话`}
          className="group flex flex-col items-end gap-[5px] rounded-full px-1.5 py-2 transition-opacity"
        >
          {tickSlice.map((turn) => {
            const isActive = activeTurnIdx === turn.index;
            return (
              <span
                key={turn.id}
                className={`block h-[2px] rounded-full transition-all duration-150 ${
                  isActive
                    ? 'w-4 bg-foreground/75'
                    : 'w-2.5 bg-foreground/20 group-hover:w-3.5 group-hover:bg-foreground/45'
                }`}
              />
            );
          })}
        </button>

        {/* Searchable Kettu .ks-outline popover */}
        {isOpen && (
          <div className="k-surface-pop absolute right-full top-1/2 mr-2 flex w-72 -translate-y-1/2 flex-col overflow-hidden rounded-[12px] p-1.5 text-foreground">
            <div className="flex items-center gap-1.5 border-b border-black/[0.06] px-2 pb-1.5 pt-1 dark:border-white/[0.08]">
              <Search className="h-3.5 w-3.5 flex-shrink-0 text-foreground/40" />
              <input
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="筛选轮次..."
                aria-label="筛选对话轮次"
                className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground placeholder:text-foreground/35 focus:outline-none"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="text-foreground/40 hover:text-foreground"
                  aria-label="清除筛选"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : (
                <span className="flex items-center gap-1 text-[11px] tabular-nums text-foreground/40">
                  <ListTree className="h-3 w-3" />
                  {turns.length}
                </span>
              )}
            </div>

            <div className="k-scroll-fade-y mt-1 flex max-h-72 flex-col gap-0.5 overflow-y-auto">
              {filteredTurns.length === 0 ? (
                <p className="px-2 py-4 text-center text-[12px] text-foreground/45">无匹配轮次</p>
              ) : (
                filteredTurns.map((turn) => {
                  const isActive = activeTurnIdx === turn.index;
                  return (
                    <button
                      key={turn.id}
                      type="button"
                      onClick={() => handleJump(turn)}
                      className={`flex w-full items-center gap-2 rounded-[7px] px-2 py-1.5 text-left text-[12.5px] transition-colors ${
                        isActive
                          ? 'bg-black/[0.06] font-medium text-foreground dark:bg-white/[0.09]'
                          : 'text-foreground/75 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]'
                      }`}
                    >
                      <span className="w-4 flex-shrink-0 text-right text-[11px] tabular-nums text-foreground/35">
                        {turn.index}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{turn.label}</span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
