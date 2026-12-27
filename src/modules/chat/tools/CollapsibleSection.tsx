import React from 'react';

import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/shared/ui';
import { cn } from '@/shared/utils';
import { useIsExportingTranscript } from '@/modules/chat/context/TranscriptRenderContext';

type CollapsibleSectionProps = {
  title: string;
  /** Extra classes for the title, clickable or not. */
  titleClassName?: string;
  toolName?: string;
  open?: boolean;
  action?: React.ReactNode;
  badge?: React.ReactNode;
  onTitleClick?: () => void;
  children: React.ReactNode;
  className?: string;
};

/**
 * Reusable collapsible section with consistent styling.
 *
 * Used by chat's CollapsibleDisplay so every expandable tool block shares one
 * header, chevron and border treatment.
 */
export const CollapsibleSection: React.FC<CollapsibleSectionProps> = ({
  title,
  titleClassName,
  toolName,
  open = false,
  action,
  badge,
  onTitleClick,
  children,
  className = '',
}) => {
  // A document has no chevron to click, so a section that stays collapsed in
  // an export is simply content the reader can never reach.
  const isExporting = useIsExportingTranscript();

  return (
    <Collapsible defaultOpen={open || isExporting} className={cn('group/section', className)}>
      {/* Kettu .ui-tcc header, sticking cleanly below any enclosing group sticky header */}
      {onTitleClick ? (
        <div
          className="k-disclosure-head k-hover-wash flex min-h-[30px] cursor-default select-none items-center gap-1.5 rounded-[8px] px-1.5 -ml-1.5 py-0.5 text-[12.5px] transition-colors group-data-[state=open]/section:sticky group-data-[state=open]/section:z-[5] group-data-[state=open]/section:rounded-none group-data-[state=open]/section:bg-background/95 group-data-[state=open]/section:backdrop-blur-sm"
          style={{ top: 'var(--k-group-sticky-top, 0px)' }}
        >
          <CollapsibleTrigger className="flex flex-shrink-0 items-center p-0.5 text-foreground/45 hover:text-foreground">
            <svg
              className="h-3 w-3 transition-transform duration-200 group-data-[state=open]/section:rotate-90"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </CollapsibleTrigger>
          {toolName && (
            <span className="flex-shrink-0 font-normal text-foreground/80">{toolName}</span>
          )}
          {toolName && (
            <span className="flex-shrink-0 text-[10px] text-foreground/25">/</span>
          )}
          <button
            onClick={onTitleClick}
            className={cn(
              'flex-1 truncate text-left font-mono text-[12px] text-[var(--k-accent)] transition-colors hover:underline',
              titleClassName,
            )}
          >
            {title}
          </button>
          {badge && <span className="ml-auto flex-shrink-0">{badge}</span>}
          {action && <span className="ml-1 flex-shrink-0">{action}</span>}
        </div>
      ) : (
        <CollapsibleTrigger
          className="k-disclosure-head k-hover-wash flex min-h-[30px] w-full select-none items-center gap-1.5 rounded-[8px] px-1.5 -ml-1.5 py-0.5 text-[12.5px] text-foreground/65 transition-colors group-data-[state=open]/section:sticky group-data-[state=open]/section:z-[5] group-data-[state=open]/section:rounded-none group-data-[state=open]/section:bg-background/95 group-data-[state=open]/section:backdrop-blur-sm"
          style={{ top: 'var(--k-group-sticky-top, 0px)' }}
        >
          <svg
            className="h-3 w-3 flex-shrink-0 text-foreground/45 transition-transform duration-200 group-data-[state=open]/section:rotate-90"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
          </svg>
          {toolName && (
            <span className="flex-shrink-0 font-normal text-foreground/80">{toolName}</span>
          )}
          {toolName && (
            <span className="flex-shrink-0 text-[10px] text-foreground/25">/</span>
          )}
          <span className={cn('flex-1 truncate text-left', titleClassName)}>{title}</span>
          {badge && <span className="ml-auto flex-shrink-0">{badge}</span>}
          {action && <span className="ml-1 flex-shrink-0">{action}</span>}
        </CollapsibleTrigger>
      )}

      <CollapsibleContent>
        <div className="mt-1.5 pl-4">
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
};
