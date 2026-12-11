import { useState } from 'react';
import type { FormEvent } from 'react';
import { EyeOff, Plus, X } from 'lucide-react';
import type { TFunction } from 'i18next';

import { Button, Dialog, DialogContent, DialogTitle, Input } from '@/shared/ui';
import { cn } from '@/shared/utils';
import type { ConversationTitleFilter } from '@/shared/types';
import { normalizeTitleFilterPatterns } from '@/modules/sidebar/utils/sidebarStoredPreferences';

type ConversationTitleFilterDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  titleFilter: ConversationTitleFilter;
  /** Optional keyword pre-filled when opened from a conversation row's action menu. */
  initialDraft?: string;
  onSave: (next: ConversationTitleFilter) => void;
  t: TFunction;
};

type ConversationTitleFilterFormProps = Omit<ConversationTitleFilterDialogProps, 'open'>;

function ConversationTitleFilterForm({
  onOpenChange,
  titleFilter,
  initialDraft = '',
  onSave,
  t,
}: ConversationTitleFilterFormProps) {
  // Draft toggle state while the dialog is open so edits can be cancelled cleanly.
  const [enabledDraft, setEnabledDraft] = useState(
    initialDraft.trim() ? true : titleFilter.enabled,
  );
  // Draft keyword list edited inside the dialog before committing via Save.
  const [patternsDraft, setPatternsDraft] = useState<string[]>(titleFilter.patterns);
  // Current text in the keyword input box, also committed on Save if non-empty.
  const [inputDraft, setInputDraft] = useState(initialDraft);

  const handleAddPattern = () => {
    const nextPatterns = normalizeTitleFilterPatterns([...patternsDraft, inputDraft]);
    if (nextPatterns.length !== patternsDraft.length) {
      setPatternsDraft(nextPatterns);
      if (patternsDraft.length === 0) {
        setEnabledDraft(true);
      }
    }
    setInputDraft('');
  };

  const handleRemovePattern = (target: string) => {
    setPatternsDraft((previous) => previous.filter((pattern) => pattern !== target));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextPatterns = normalizeTitleFilterPatterns([...patternsDraft, inputDraft]);
    const addedNewPattern = nextPatterns.length > patternsDraft.length;
    onSave({
      enabled: addedNewPattern && patternsDraft.length === 0 ? true : enabledDraft,
      patterns: nextPatterns,
    });
    onOpenChange(false);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="flex items-center justify-between rounded-lg border border-border/70 bg-muted/30 px-3 py-2.5">
        <div className="min-w-0 pr-3">
          <p className="text-sm font-medium text-foreground">
            {t('titleFilter.enableLabel', 'Hide matching conversations')}
          </p>
          <p className="text-xs text-muted-foreground">
            {t('titleFilter.enableDescription', 'Toggle off anytime to temporarily view hidden tasks.')}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabledDraft}
          aria-label={t('titleFilter.enableLabel', 'Hide matching conversations')}
          onClick={() => setEnabledDraft((previous) => !previous)}
          className={cn(
            'relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer items-center rounded-full border-2 transition-colors duration-200',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
            enabledDraft ? 'border-primary bg-primary' : 'border-border bg-muted',
          )}
        >
          <span
            className={cn(
              'pointer-events-none inline-block h-4 w-4 rounded-full shadow-sm transition-transform duration-200',
              enabledDraft ? 'translate-x-5 bg-white' : 'translate-x-0.5 bg-foreground/60 dark:bg-foreground/80',
            )}
          />
        </button>
      </div>

      <div className="space-y-2">
        <label htmlFor="title-filter-keyword-input" className="block text-xs font-medium text-foreground">
          {t('titleFilter.keywordsLabel', 'Blocked title keywords')}
        </label>
        <div className="flex gap-2">
          <Input
            id="title-filter-keyword-input"
            type="text"
            value={inputDraft}
            onChange={(event) => setInputDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && inputDraft.trim()) {
                event.preventDefault();
                handleAddPattern();
              }
            }}
            placeholder={t('titleFilter.inputPlaceholder', 'e.g. 线上异常巡检 or 每4小时')}
            className="h-9 flex-1 text-sm"
            autoFocus
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleAddPattern}
            disabled={!inputDraft.trim()}
            className="h-9 px-3"
          >
            <Plus className="mr-1 h-3.5 w-3.5" />
            {t('titleFilter.addKeyword', 'Add')}
          </Button>
        </div>
      </div>

      <div className="min-h-[68px] rounded-lg border border-border/60 bg-background/60 p-2.5">
        {patternsDraft.length === 0 ? (
          <p className="py-3 text-center text-xs text-muted-foreground">
            {t('titleFilter.emptyKeywords', 'No keywords added yet.')}
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {patternsDraft.map((pattern) => (
              <span
                key={pattern}
                className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-1 text-xs text-foreground"
              >
                <span className="truncate">{pattern}</span>
                <button
                  type="button"
                  onClick={() => handleRemovePattern(pattern)}
                  aria-label={t('titleFilter.removeKeyword', { keyword: pattern, defaultValue: `Remove ${pattern}` })}
                  className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 pt-1">
        <div>
          {patternsDraft.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setPatternsDraft([])}
              className="text-xs text-muted-foreground hover:text-destructive"
            >
              {t('titleFilter.clearAll', 'Clear all')}
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {t('actions.cancel')}
          </Button>
          <Button type="submit" size="sm">
            {t('titleFilter.save', 'Save')}
          </Button>
        </div>
      </div>
    </form>
  );
}

/** Rendered by SidebarModals to let users configure title keywords hidden from recent and starred conversation lists. */
export default function ConversationTitleFilterDialog({
  open,
  onOpenChange,
  titleFilter,
  initialDraft = '',
  onSave,
  t,
}: ConversationTitleFilterDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md p-6">
        <div className="mb-4 flex items-start gap-3">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
            <EyeOff className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1 pr-6">
            <DialogTitle className="text-base font-semibold text-foreground">
              {t('titleFilter.dialogTitle', 'Filter conversations by title')}
            </DialogTitle>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {t(
                'titleFilter.dialogDescription',
                'Hide conversations whose title contains any of these keywords (case-insensitive), such as recurring scheduled tasks.',
              )}
            </p>
          </div>
        </div>

        {open && (
          <ConversationTitleFilterForm
            onOpenChange={onOpenChange}
            titleFilter={titleFilter}
            initialDraft={initialDraft}
            onSave={onSave}
            t={t}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
