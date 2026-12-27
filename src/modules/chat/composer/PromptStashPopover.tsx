import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Archive, ArrowDownToLine, BookmarkPlus, Trash2 } from 'lucide-react';

import { useComposerMenuAnchor } from '@/modules/chat/hooks/useComposerMenuAnchor';

const PROMPT_STASH_STORAGE_KEY = 'airhelm.prompt-stash.v1';
const MAX_STASH_ENTRIES = 24;

type StashedPrompt = {
  id: string;
  text: string;
  createdAt: number;
};

type PromptStashPopoverProps = {
  /** Current draft in the composer textarea. */
  currentInput: string;
  /** Replaces the composer textarea content when stashing or restoring a prompt. */
  onReplaceInput?: (nextText: string) => void;
};

function readStashedPrompts(): StashedPrompt[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PROMPT_STASH_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StashedPrompt =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as StashedPrompt).id === 'string' &&
        typeof (item as StashedPrompt).text === 'string',
    );
  } catch {
    return [];
  }
}

function writeStashedPrompts(items: StashedPrompt[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PROMPT_STASH_STORAGE_KEY, JSON.stringify(items.slice(0, MAX_STASH_ENTRIES)));
  } catch {
    // Ignore quota errors in restricted storage environments.
  }
}

function formatStashAge(createdAt: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - createdAt) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  return `${Math.floor(diffHour / 24)}d`;
}

/**
 * Rendered by chat's ChatComposer inside the Kettu bottom composer tray so
 * users can stash unfinished drafts and swap them back cleanly at any time.
 */
function PromptStashPopover({ currentInput, onReplaceInput }: PromptStashPopoverProps) {
  // Persists stashed prompt snippets across sessions in localStorage.
  const [items, setItems] = useState<StashedPrompt[]>(readStashedPrompts);
  // Controls whether the stashed prompts popover is currently visible.
  const [isOpen, setIsOpen] = useState(false);
  // Briefly flashes confirmation feedback after stashing the active draft.
  const [justStashed, setJustStashed] = useState(false);
  const flashTimerRef = useRef<number | null>(null);

  const close = useCallback(() => setIsOpen(false), []);
  const { triggerRef, menuRef, anchor, updateAnchor } = useComposerMenuAnchor(isOpen, close, 320);

  useEffect(() => () => {
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
  }, []);

  const persist = useCallback((next: StashedPrompt[]) => {
    const trimmed = next.slice(0, MAX_STASH_ENTRIES);
    setItems(trimmed);
    writeStashedPrompts(trimmed);
  }, []);

  const handleStashCurrent = useCallback(() => {
    const trimmed = currentInput.trim();
    if (!trimmed || !onReplaceInput) return;
    const entry: StashedPrompt = {
      id: `stash-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      text: currentInput,
      createdAt: Date.now(),
    };
    persist([entry, ...items]);
    onReplaceInput('');
    setJustStashed(true);
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = window.setTimeout(() => {
      setJustStashed(false);
      flashTimerRef.current = null;
    }, 1500);
  }, [currentInput, items, onReplaceInput, persist]);

  const handleRestore = useCallback((entry: StashedPrompt) => {
    if (!onReplaceInput) return;
    const remaining = items.filter((item) => item.id !== entry.id);
    // Kettu behavior: if composer already has a draft, swap it safely into the stash.
    if (currentInput.trim()) {
      remaining.unshift({
        id: `stash-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        text: currentInput,
        createdAt: Date.now(),
      });
    }
    persist(remaining);
    onReplaceInput(entry.text);
    setIsOpen(false);
  }, [currentInput, items, onReplaceInput, persist]);

  const handleDelete = useCallback((id: string) => {
    persist(items.filter((item) => item.id !== id));
  }, [items, persist]);

  if (!onReplaceInput) {
    return null;
  }

  const hasDraft = Boolean(currentInput.trim());

  return (
    <div className="inline-flex items-center gap-1">
      {hasDraft && (
        <button
          type="button"
          onClick={handleStashCurrent}
          className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11.5px] text-foreground/50 transition-colors hover:bg-black/[0.045] hover:text-foreground dark:hover:bg-white/[0.07]"
          title="暂存当前草稿到 Prompt Stash"
        >
          <BookmarkPlus className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">暂存</span>
        </button>
      )}

      {(items.length > 0 || justStashed) && (
        <button
          ref={triggerRef}
          type="button"
          onClick={() => {
            updateAnchor();
            setIsOpen((prev) => !prev);
          }}
          aria-haspopup="menu"
          aria-expanded={isOpen}
          className={`inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11.5px] transition-colors ${
            justStashed
              ? 'bg-[var(--k-accent-soft)] text-[var(--k-accent)]'
              : 'text-foreground/55 hover:bg-black/[0.045] hover:text-foreground dark:hover:bg-white/[0.07]'
          }`}
          title={`已暂存 ${items.length} 条草稿`}
        >
          <Archive className="h-3 w-3" />
          <span className="tabular-nums">{justStashed ? '已暂存' : items.length}</span>
        </button>
      )}

      {isOpen && anchor && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label="已暂存草稿"
          className="k-surface-pop fixed z-[100] flex w-80 flex-col overflow-hidden rounded-[12px] p-1.5 text-foreground"
          style={{
            right: anchor.right,
            bottom: anchor.bottom,
            maxHeight: Math.min(340, anchor.maxHeight),
          }}
        >
          <div className="flex items-center justify-between px-2 py-1.5">
            <span className="text-[11px] font-medium uppercase tracking-wider text-foreground/45">
              Prompt Stash ({items.length})
            </span>
            {hasDraft && (
              <button
                type="button"
                onClick={handleStashCurrent}
                className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--k-accent)] transition-colors hover:bg-[var(--k-accent-soft)]"
              >
                + 暂存当前
              </button>
            )}
          </div>

          {items.length === 0 ? (
            <p className="px-2 py-4 text-center text-[12px] text-foreground/45">暂无暂存草稿</p>
          ) : (
            <div className="k-scroll-fade-y flex max-h-64 flex-col gap-0.5 overflow-y-auto">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="group flex items-start gap-2 rounded-[8px] px-2 py-1.5 transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                >
                  <button
                    type="button"
                    onClick={() => handleRestore(item)}
                    className="min-w-0 flex-1 text-left"
                    title="点击恢复到输入框（现有草稿会自动暂存）"
                  >
                    <p className="line-clamp-2 whitespace-pre-wrap break-words text-[12.5px] leading-[1.45] text-foreground/85">
                      {item.text}
                    </p>
                    <span className="mt-0.5 block text-[10.5px] text-foreground/40">
                      {formatStashAge(item.createdAt)} · 点击恢复
                    </span>
                  </button>
                  <div className="flex flex-shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={() => handleRestore(item)}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-foreground/55 hover:bg-black/[0.06] hover:text-foreground dark:hover:bg-white/[0.10]"
                      title="恢复到输入框"
                    >
                      <ArrowDownToLine className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(item.id)}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-foreground/45 hover:bg-destructive/10 hover:text-destructive"
                      title="删除暂存"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}

export default memo(PromptStashPopover);
