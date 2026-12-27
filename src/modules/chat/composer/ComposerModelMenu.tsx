import { memo, useCallback, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown } from 'lucide-react';

import type { ProviderModelOption } from '@/shared/types';
import { DEFAULT_EFFORT_VALUE } from '@/shared/constants';
import { useGlideHighlight } from '@/shared/hooks/useGlideHighlight';
import { useComposerMenuAnchor } from '@/modules/chat/hooks/useComposerMenuAnchor';
import {
  ComposerMenuHeading,
  ComposerMenuSeparator,
  ComposerMenuSurface,
} from '@/modules/chat/composer/ComposerMenuPrimitives';

type EffortOption = NonNullable<ProviderModelOption['effort']>['values'][number];

type ComposerModelMenuProps = {
  effort: string;
  /** Effort values the active provider/model actually accepts; empty hides the section. */
  effortOptions: EffortOption[];
  onSelectEffort: (effort: string) => void;
  model: string;
  /** Model catalog for the active provider; empty hides the section. */
  modelOptions: ProviderModelOption[];
  onSelectModel: (model: string) => void;
  modelsLoading: boolean;
};

/**
 * Rendered by chat's ChatComposer as a Kettu `.ui-mdpc`-inspired popover:
 * models are immediately selectable in one click with a gliding hover pill
 * and dimmed siblings, paired with an inline segmented reasoning-effort bar.
 */
function ComposerModelMenu({
  effort,
  effortOptions,
  onSelectEffort,
  model,
  modelOptions,
  onSelectModel,
  modelsLoading,
}: ComposerModelMenuProps) {
  const { t } = useTranslation('chat');
  // Controls popover open state for model and effort selection.
  const [isOpen, setIsOpen] = useState(false);
  // Tracks which model row is currently hovered so sibling rows soften to 55% opacity (Kettu .ui-mdpc).
  const [hoveredModel, setHoveredModel] = useState<string | null>(null);
  const close = useCallback(() => {
    setIsOpen(false);
    setHoveredModel(null);
  }, []);
  const { triggerRef, menuRef, anchor, updateAnchor } = useComposerMenuAnchor(isOpen, close, 310);
  const { containerRef: glideRef, pillRef: glidePillRef, onPointerMove, onPointerLeave } =
    useGlideHighlight({ borderRadius: '7px' });

  const defaultEffortLabel = t('composer.effortDefault', { defaultValue: 'Default' });
  const resolvedEffortOptions = useMemo<EffortOption[]>(
    () => (effortOptions.length > 0 ? [{ value: DEFAULT_EFFORT_VALUE }, ...effortOptions] : []),
    [effortOptions],
  );
  const effortLabel = effort === DEFAULT_EFFORT_VALUE ? defaultEffortLabel : effort;

  const selectedModelOption = useMemo(
    () => modelOptions.find((option) => option.value === model) ?? null,
    [model, modelOptions],
  );
  const modelLabel = selectedModelOption?.label || model;

  const hasEffortSection = resolvedEffortOptions.length > 0;
  const hasModelSection = modelOptions.length > 0 || modelsLoading;
  if (!hasEffortSection && !hasModelSection) {
    return null;
  }

  const triggerLabel = hasModelSection ? modelLabel : effortLabel;
  const ariaLabel = t('composer.modelMenu', {
    defaultValue: 'Select model and reasoning effort',
  });

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          updateAnchor();
          setIsOpen((current) => !current);
        }}
        className="inline-flex h-7 max-w-36 shrink-0 items-center gap-1 rounded-full px-2.5 text-[12.5px] font-medium text-foreground/80 transition-colors hover:bg-black/[0.04] hover:text-foreground active:scale-[0.97] dark:hover:bg-white/[0.06] sm:max-w-56"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={ariaLabel}
        title={ariaLabel}
      >
        <span className="truncate">{triggerLabel}</span>
        {hasModelSection && hasEffortSection && effort !== DEFAULT_EFFORT_VALUE && (
          <span className="hidden shrink-0 font-normal capitalize text-foreground/45 sm:inline">
            {effortLabel}
          </span>
        )}
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-foreground/45 transition-transform duration-200 ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {isOpen && anchor && createPortal(
        <ComposerMenuSurface anchor={anchor} menuRef={menuRef} ariaLabel={ariaLabel}>
          {hasModelSection && (
            <>
              <ComposerMenuHeading>
                {t('composer.model', { defaultValue: 'Model' })}
              </ComposerMenuHeading>

              {modelOptions.length === 0 && modelsLoading ? (
                <p className="px-2.5 py-2 text-[12.5px] text-foreground/50">
                  {t('composer.loadingModels', { defaultValue: 'Loading models…' })}
                </p>
              ) : (
                <div
                  ref={glideRef}
                  onPointerMove={onPointerMove}
                  onPointerLeave={() => {
                    onPointerLeave();
                    setHoveredModel(null);
                  }}
                  className="k-scroll-fade-y relative max-h-60 overflow-y-auto"
                >
                  <span ref={glidePillRef} className="k-glide-fill" aria-hidden="true" />
                  {modelOptions.map((option) => {
                    const isSelected = option.value === model;
                    const isDimmed = hoveredModel !== null && hoveredModel !== option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isSelected}
                        data-glide-item=""
                        onPointerEnter={() => setHoveredModel(option.value)}
                        onClick={() => {
                          onSelectModel(option.value);
                          close();
                        }}
                        className={`relative z-[1] flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[13px] transition-opacity duration-150 focus-visible:outline-none ${
                          isDimmed ? 'opacity-55' : 'opacity-100'
                        } ${isSelected ? 'font-medium text-foreground' : 'font-normal text-foreground/85'}`}
                      >
                        <span className="min-w-0 flex-1 truncate">{option.label || option.value}</span>
                        {isSelected && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--k-accent)]" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {hasEffortSection && (
            <>
              {hasModelSection && <ComposerMenuSeparator />}
              <div className="px-2 pb-1.5 pt-1">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-foreground/45">
                    {t('composer.reasoning', { defaultValue: 'Reasoning' })}
                  </span>
                  <span className="text-[11px] capitalize text-foreground/50">{effortLabel}</span>
                </div>
                <div className="flex flex-wrap gap-1 rounded-[8px] bg-black/[0.045] p-0.5 dark:bg-white/[0.06]">
                  {resolvedEffortOptions.map((option) => {
                    const isSelected = option.value === effort;
                    const label = option.value === DEFAULT_EFFORT_VALUE ? defaultEffortLabel : option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isSelected}
                        onClick={() => {
                          onSelectEffort(option.value);
                          close();
                        }}
                        title={option.description}
                        className={`flex-1 whitespace-nowrap rounded-[6px] px-2 py-1 text-center text-[11.5px] font-medium capitalize transition-all ${
                          isSelected
                            ? 'bg-white text-foreground shadow-[var(--k-card-shadow)] dark:bg-[#2a2a2e]'
                            : 'text-foreground/60 hover:text-foreground'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </ComposerMenuSurface>,
        document.body,
      )}
    </>
  );
}

/** Memoized: the composer re-renders on every keystroke and none of this menu's props change while typing. */
export default memo(ComposerModelMenu);
