import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, Copy, Check } from 'lucide-react';

import { cn,copyTextToClipboard } from '@/shared/utils';
import { ToolStatusBadge } from '@/modules/chat/tools/ToolStatusBadge';
import { useIsExportingTranscript } from '@/modules/chat/context/TranscriptRenderContext';
import type { ToolStatus } from '@/shared/types';

type BashCommandDisplayProps = {
  command: string;
  description?: string;
  /** Combined stdout/stderr from the tool result (empty while running). */
  output?: string;
  isError?: boolean;
  status?: ToolStatus;
  defaultOpen?: boolean;
};

/**
 * Codex-in-VSCode style command row: a compact, single-line command with a
 * chevron on the left. When the command produced output, the row becomes a
 * dropdown that expands to reveal the output inline. Theme-integrated surfaces
 * keep it clean in both light and dark mode; consecutive commands stack tightly
 * into a clean list.
 *
 * Rendered by chat's ToolRenderer for shell tools (Bash and friends).
 */
export const BashCommandDisplay: React.FC<BashCommandDisplayProps> = ({
  command,
  description,
  output,
  isError = false,
  status,
  defaultOpen = false,
}) => {
  const { t } = useTranslation();
  const trimmedOutput = (output || '').replace(/\s+$/, '');
  const hasOutput = trimmedOutput.length > 0;
  const outputLineCount = hasOutput ? trimmedOutput.split('\n').length : 0;
  const isRunning = status === 'running';
  // `open` is raised by an effect once output arrives (below). A document is
  // rendered without effects, so it would show every command and no output.
  const isExporting = useIsExportingTranscript();
  const [openState, setOpen] = useState(false);
  const open = openState || isExporting;
  const [copied, setCopied] = useState(false);

  // Output often arrives after this component first mounts, so apply the
  // auto-open intent once when there is finally something to show. After that
  // the user is in control of the toggle. Errors intentionally do NOT
  // auto-expand — the red border and status badge already signal the failure,
  // and the output stays one click away.
  const autoAppliedRef = useRef(false);
  useEffect(() => {
    if (!autoAppliedRef.current && hasOutput && defaultOpen) {
      autoAppliedRef.current = true;
      setOpen(true);
    }
  }, [hasOutput, defaultOpen]);

  const toggle = () => {
    if (hasOutput) {
      setOpen((prev) => !prev);
    }
  };

  const handleCopy = async (event: React.MouseEvent) => {
    event.stopPropagation();
    const didCopy = await copyTextToClipboard(command);
    if (!didCopy) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div
      className={cn(
        'group/cmd transition-all duration-200',
        open
          ? 'k-surface-card overflow-hidden rounded-[10px]'
          : 'rounded-[8px]',
        isError && open && 'shadow-[0_0_0_0.5px_rgba(220,38,38,0.35),0_1px_2px_rgba(0,0,0,0.05)]',
      )}
    >
      {/* Kettu .ui-tcc 30px frameless header when collapsed; sticky card header when open */}
      <div
        role={hasOutput ? 'button' : undefined}
        tabIndex={hasOutput ? 0 : undefined}
        aria-expanded={hasOutput ? open : undefined}
        onClick={toggle}
        onKeyDown={(event) => {
          if (hasOutput && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            toggle();
          }
        }}
        className={cn(
          'flex min-h-[30px] items-center gap-2 rounded-[8px] px-2 py-1 outline-none transition-colors',
          open
            ? 'sticky top-0 z-10 rounded-b-none border-b border-black/[0.06] bg-[var(--k-surface-card)] px-2.5 py-1.5 dark:border-white/[0.08]'
            : '-ml-2 hover:bg-black/[0.035] dark:hover:bg-white/[0.05]',
          hasOutput && 'cursor-pointer focus-visible:ring-1 focus-visible:ring-ring',
        )}
      >
        <span className="flex h-[18px] w-[18px] flex-shrink-0 select-none items-center justify-center rounded-[5px] bg-[var(--k-surface-card)] font-mono text-[11px] font-medium text-emerald-600 shadow-[var(--k-card-shadow)] dark:text-emerald-400">
          $
        </span>
        <span
          className={cn(
            'min-w-0 flex-1 font-mono text-[12px] text-foreground/85',
            open ? 'whitespace-pre-wrap break-words' : 'truncate',
            isRunning && 'k-text-glint',
          )}
        >
          {command}
        </span>

        {status && status !== 'running' && isError && (
          <ToolStatusBadge status={status} className="flex-shrink-0" />
        )}
        {!open && hasOutput && !isRunning && (
          <span className="flex-shrink-0 text-[11px] tabular-nums text-foreground/40 transition-opacity group-hover/cmd:opacity-0">
            {outputLineCount} {outputLineCount === 1 ? 'line' : 'lines'}
          </span>
        )}

        <button
          onClick={handleCopy}
          onKeyDown={(event) => event.stopPropagation()}
          className="flex-shrink-0 rounded-md p-1 text-foreground/45 opacity-0 transition-all hover:bg-black/[0.05] hover:text-foreground focus:opacity-100 group-hover/cmd:opacity-100 dark:hover:bg-white/[0.08]"
          title={t('chat:misc.copyCommand')}
          aria-label={t('chat:misc.copyCommand')}
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
        </button>

        {hasOutput && (
          <ChevronRight
            className={cn(
              'h-3.5 w-3.5 flex-shrink-0 text-foreground/40 transition-all duration-200',
              open ? 'rotate-90 opacity-80' : 'opacity-0 group-hover/cmd:opacity-100',
            )}
          />
        )}
      </div>

      {description && !open && (
        <div className="truncate pb-1 pl-7 text-[11.5px] text-foreground/45">
          {description}
        </div>
      )}

      {/* Expanded output with smooth Kettu code-panel surface */}
      {open && hasOutput && (
        <div className="bg-[var(--k-surface-code)]">
          {description && (
            <div className="px-3 pt-2 text-[11.5px] text-foreground/50">{description}</div>
          )}
          <pre
            className={cn(
              'k-scroll-fade-y max-h-80 overflow-auto whitespace-pre px-3 py-2.5 font-mono text-[12px] leading-[1.6]',
              isError ? 'text-red-600 dark:text-red-400' : 'text-foreground/75',
            )}
          >
            {trimmedOutput}
          </pre>
        </div>
      )}
    </div>
  );
};
