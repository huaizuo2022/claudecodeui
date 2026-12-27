import * as React from 'react';
import { BrainIcon, ChevronDownIcon, ChevronUpIcon } from 'lucide-react';

import { cn } from '@/shared/utils';
import { Shimmer } from '@/shared/ui';
import {
  extractThoughtTitle,
  preserveCollapseScrollAnchor,
} from '@/modules/chat/utils/reasoningPresentation';
import { useStickyDisclosure } from '@/modules/chat/hooks/useStickyDisclosure';

/* ─── Context ────────────────────────────────────────────────────── */

type ReasoningContextValue = {
  isStreaming: boolean;
  isOpen: boolean;
  hasOpened: boolean;
  setIsOpen: (open: boolean, fromUser?: boolean) => void;
  collapseWithAnchor: () => void;
  duration: number | undefined;
  title: string | null;
  inRail: boolean;
  sticky: boolean;
  stuck: boolean;
  headerRef: React.RefObject<HTMLDivElement>;
  contentRef: React.RefObject<HTMLDivElement>;
  contentId: string;
};

const ReasoningContext = React.createContext<ReasoningContextValue | null>(null);

const useReasoning = () => {
  const context = React.useContext(ReasoningContext);
  if (!context) {
    throw new Error('Reasoning components must be used within Reasoning');
  }
  return context;
};

/* ─── Reasoning (root) ───────────────────────────────────────────── */

const AUTO_CLOSE_DELAY_MS = 1000;
const MS_IN_SECOND = 1000;
const THOUGHT_CLAMP_HEIGHT_PX = 180;
const THOUGHT_CLAMP_TRIGGER_PX = 230;

export type ReasoningProps = {
  isStreaming?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  duration?: number;
  /** Raw reasoning markdown used to derive a live single-line semantic title. */
  content?: string;
  /** Explicit semantic title override when already extracted by a caller. */
  title?: string | null;
  /** True when rendered inside a grouped timeline rail (ToolGroupContainer). */
  inRail?: boolean;
} & React.HTMLAttributes<HTMLDivElement>;

/**
 * Discloses an assistant turn's reasoning text with Kettu's live heading
 * extraction, non-intrusive auto-fold, sticky header, progressive 180px clamp
 * (no mobile nested scroll trap), and collapse scroll-anchor preservation;
 * used by MessageComponent.
 */
export const Reasoning = React.memo<ReasoningProps>(
  ({
    className,
    isStreaming = false,
    open: controlledOpen,
    defaultOpen,
    onOpenChange,
    duration: durationProp,
    content,
    title: titleProp,
    inRail = false,
    children,
    ...props
  }) => {
    const resolvedDefaultOpen = defaultOpen ?? isStreaming;
    const isExplicitlyClosed = defaultOpen === false;
    const contentId = React.useId();

    const rootRef = React.useRef<HTMLDivElement | null>(null);
    const headerRef = React.useRef<HTMLDivElement | null>(null);
    const contentRef = React.useRef<HTMLDivElement | null>(null);
    const cancelAnchorRef = React.useRef<(() => void) | null>(null);

    // Tracks uncontrolled open state when the parent does not control `open`.
    const [internalOpen, setInternalOpen] = React.useState(resolvedDefaultOpen);
    const isControlled = controlledOpen !== undefined;
    const isOpen = isControlled ? controlledOpen : internalOpen;

    // Lazy-mount latch so collapsed history thoughts skip heavy markdown mounting until opened.
    const [hasOpened, setHasOpened] = React.useState(isOpen);
    if (isOpen && !hasOpened) {
      setHasOpened(true);
    }

    // Remembers whether the user manually toggled this block so streaming auto-open/close never overrides them.
    const userToggledRef = React.useRef(false);

    // Tracks elapsed seconds for live streaming reasoning blocks.
    const [duration, setDuration] = React.useState<number | undefined>(durationProp);
    const hasEverStreamedRef = React.useRef(isStreaming);
    // Ensures streaming auto-close triggers at most once per completed stream.
    const [hasAutoClosed, setHasAutoClosed] = React.useState(false);
    const startTimeRef = React.useRef<number | null>(null);

    React.useEffect(() => () => {
      cancelAnchorRef.current?.();
    }, []);

    React.useEffect(() => {
      if (durationProp !== undefined) setDuration(durationProp);
    }, [durationProp]);

    React.useEffect(() => {
      if (isStreaming) {
        hasEverStreamedRef.current = true;
        if (startTimeRef.current === null) {
          startTimeRef.current = Date.now();
        }
        const timer = window.setInterval(() => {
          if (startTimeRef.current !== null) {
            setDuration(Math.max(1, Math.floor((Date.now() - startTimeRef.current) / MS_IN_SECOND)));
          }
        }, 1000);
        return () => window.clearInterval(timer);
      }
      if (startTimeRef.current !== null) {
        setDuration(Math.max(1, Math.ceil((Date.now() - startTimeRef.current) / MS_IN_SECOND)));
        startTimeRef.current = null;
      }
      return undefined;
    }, [isStreaming]);

    const setIsOpen = React.useCallback(
      (next: boolean, fromUser = false) => {
        if (fromUser) {
          userToggledRef.current = true;
        }
        if (next) {
          cancelAnchorRef.current?.();
          cancelAnchorRef.current = null;
          setHasOpened(true);
        }
        if (!isControlled) setInternalOpen(next);
        onOpenChange?.(next);
      },
      [isControlled, onOpenChange],
    );

    const collapseWithAnchor = React.useCallback(() => {
      cancelAnchorRef.current?.();
      cancelAnchorRef.current = preserveCollapseScrollAnchor(rootRef.current);
      setIsOpen(false, true);
    }, [setIsOpen]);

    // Auto-open when streaming starts unless explicitly closed or manually toggled by the user.
    React.useEffect(() => {
      if (isStreaming && !isOpen && !isExplicitlyClosed && !userToggledRef.current) {
        setIsOpen(true, false);
      }
    }, [isStreaming, isOpen, setIsOpen, isExplicitlyClosed]);

    // Gracefully fold once after streaming ends unless the user manually interacted with this block.
    React.useEffect(() => {
      if (
        hasEverStreamedRef.current
        && !isStreaming
        && isOpen
        && !hasAutoClosed
        && !userToggledRef.current
      ) {
        const timer = window.setTimeout(() => {
          if (!userToggledRef.current) {
            setIsOpen(false, false);
            setHasAutoClosed(true);
          }
        }, AUTO_CLOSE_DELAY_MS);
        return () => window.clearTimeout(timer);
      }
      return undefined;
    }, [isStreaming, isOpen, setIsOpen, hasAutoClosed]);

    const { sticky, stuck } = useStickyDisclosure({
      kind: 'card',
      open: isOpen,
      rootRef,
      headerRef,
      contentRef,
    });

    const derivedTitle = React.useMemo(
      () => (titleProp !== undefined ? titleProp : extractThoughtTitle(content)),
      [content, titleProp],
    );

    const contextValue = React.useMemo<ReasoningContextValue>(
      () => ({
        duration,
        isOpen,
        hasOpened,
        isStreaming,
        setIsOpen,
        collapseWithAnchor,
        title: derivedTitle,
        inRail,
        sticky,
        stuck,
        headerRef,
        contentRef,
        contentId,
      }),
      [
        collapseWithAnchor,
        contentId,
        derivedTitle,
        duration,
        hasOpened,
        inRail,
        isOpen,
        isStreaming,
        setIsOpen,
        sticky,
        stuck,
      ],
    );

    return (
      <ReasoningContext.Provider value={contextValue}>
        <div
          ref={rootRef}
          data-open={isOpen ? 'true' : 'false'}
          data-streaming={isStreaming ? 'true' : undefined}
          data-sticky={sticky ? 'true' : undefined}
          data-rail={inRail ? 'true' : undefined}
          className={cn('k-thought-card not-prose relative min-w-0', className)}
          {...props}
        >
          {children}
        </div>
      </ReasoningContext.Provider>
    );
  },
);
Reasoning.displayName = 'Reasoning';

/* ─── ReasoningTrigger ───────────────────────────────────────────── */

export type ReasoningTriggerProps = {
  getThinkingMessage?: (isStreaming: boolean, duration?: number, title?: string | null) => React.ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>;

const defaultGetThinkingMessage = (isStreaming: boolean, duration?: number): React.ReactNode => {
  if (isStreaming) {
    return <Shimmer>思考中</Shimmer>;
  }
  if (duration !== undefined && duration > 0) {
    return <span>已思考 {duration}s</span>;
  }
  return <span>思考过程</span>;
};

/**
 * Toggle header of Reasoning, styled after Kettu's `thread.thought` / `.ui-tcc`
 * row with coarse-pointer tap targets, live semantic heading, and sticky pinning;
 * used by MessageComponent.
 */
export const ReasoningTrigger = React.memo<ReasoningTriggerProps>(
  ({
    className,
    children,
    getThinkingMessage = defaultGetThinkingMessage,
    onClick,
    ...props
  }) => {
    const {
      isStreaming,
      isOpen,
      setIsOpen,
      collapseWithAnchor,
      duration,
      title,
      sticky,
      stuck,
      headerRef,
      contentId,
    } = useReasoning();

    const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
      onClick?.(event);
      if (event.defaultPrevented) return;
      if (isOpen) {
        collapseWithAnchor();
      } else {
        setIsOpen(true, true);
      }
    };

    return (
      <div
        ref={headerRef}
        data-sticky-header={sticky ? 'true' : undefined}
        data-stuck={stuck ? 'true' : undefined}
        className={cn(
          'k-thought-head-wrap flex min-w-0 items-center',
          sticky && 'sticky z-[5] -mx-2 bg-background/95 px-2 backdrop-blur-sm',
          sticky && stuck && 'shadow-[inset_0_-0.5px_0_var(--k-line-strong)]',
        )}
        style={sticky ? { top: 'var(--k-group-sticky-top, 0px)' } : undefined}
      >
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={contentId}
          onClick={handleClick}
          className={cn(
            'group/think k-disclosure-head k-hover-wash inline-flex w-full max-w-full items-center gap-2 rounded-[9px] px-2 -ml-2 text-left text-[13px] text-foreground/60 transition-colors sm:w-auto',
            className,
          )}
          {...props}
        >
          {children ?? (
            <>
              <BrainIcon
                className={cn(
                  'h-3.5 w-3.5 flex-shrink-0 text-foreground/45 transition-colors',
                  isStreaming && 'text-[var(--k-fox)]',
                )}
                aria-hidden
              />
              <span className={cn('flex-shrink-0 font-medium text-foreground/75', isStreaming && 'k-text-glint')}>
                {getThinkingMessage(isStreaming, duration, title)}
              </span>
              {title && (
                <span
                  dir="auto"
                  title={title}
                  className={cn(
                    'min-w-0 flex-1 truncate text-[12.5px] font-normal text-foreground/45',
                    isStreaming && 'k-text-glint',
                  )}
                >
                  {title}
                </span>
              )}
              {isStreaming && duration !== undefined && duration > 0 && (
                <span className="flex-shrink-0 text-[11.5px] tabular-nums text-foreground/40">
                  {duration}s
                </span>
              )}
              <ChevronDownIcon
                className={cn(
                  'k-disclosure-chevron ml-auto h-3.5 w-3.5 flex-shrink-0 text-foreground/40 transition-transform duration-200 sm:ml-0',
                  isOpen ? 'rotate-180 opacity-85' : 'rotate-0',
                )}
                aria-hidden
              />
            </>
          )}
        </button>
      </div>
    );
  },
);
ReasoningTrigger.displayName = 'ReasoningTrigger';

/* ─── ReasoningContent ───────────────────────────────────────────── */

export type ReasoningContentProps = {
  children: React.ReactNode;
} & React.HTMLAttributes<HTMLDivElement>;

/**
 * Body of Reasoning rendered directly in the main transcript flow (no nested
 * mobile scroll container) with Kettu's hairline rail, 180px progressive clamp,
 * and sticky bottom collapse footer; used by MessageComponent.
 */
export const ReasoningContent = React.memo<ReasoningContentProps>(
  ({ className, children, ...props }) => {
    const {
      isOpen,
      hasOpened,
      isStreaming,
      sticky,
      collapseWithAnchor,
      contentRef,
      contentId,
    } = useReasoning();

    const bodyMeasureRef = React.useRef<HTMLDivElement | null>(null);
    // Tracks whether the user expanded past the 180px progressive clamp for a long completed thought.
    const [showFullBody, setShowFullBody] = React.useState(false);
    // Tracks whether the rendered reasoning body exceeds the 180px progressive clamp threshold.
    const [isOverflowing, setIsOverflowing] = React.useState(false);

    React.useLayoutEffect(() => {
      if (!isOpen || !hasOpened || isStreaming) {
        setIsOverflowing(false);
        return undefined;
      }
      const element = bodyMeasureRef.current;
      if (!element) return undefined;

      const checkHeight = () => {
        const height = element.scrollHeight;
        setIsOverflowing((previous) =>
          previous ? height > THOUGHT_CLAMP_HEIGHT_PX + 12 : height > THOUGHT_CLAMP_TRIGGER_PX,
        );
      };

      checkHeight();
      if (typeof ResizeObserver === 'undefined') return undefined;
      const observer = new ResizeObserver(checkHeight);
      observer.observe(element);
      return () => observer.disconnect();
    }, [hasOpened, isOpen, isStreaming, children]);

    const shouldClamp = !isStreaming && isOverflowing && !showFullBody;

    return (
      <div
        id={contentId}
        data-open={isOpen ? 'true' : 'false'}
        aria-hidden={!isOpen || undefined}
        className="k-tcc-body"
      >
        <div className="k-tcc-clip">
          {hasOpened && (
            <div
              ref={contentRef}
              className={cn(
                'ml-1.5 mt-1 border-l-[1.5px] border-black/[0.08] pl-3.5 text-[13px] leading-[1.62] text-foreground/65 dark:border-white/[0.11]',
                className,
              )}
              {...props}
            >
              <div
                ref={bodyMeasureRef}
                className={cn(
                  'relative min-w-0',
                  shouldClamp && 'max-h-[180px] overflow-hidden',
                )}
              >
                {children}
                {shouldClamp && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-background via-background/80 to-transparent"
                  />
                )}
              </div>

              {!isStreaming && isOverflowing && (
                <div className="mt-1.5 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowFullBody((current) => !current)}
                    className="k-hover-wash inline-flex min-h-[32px] items-center gap-1 rounded-[7px] px-2 -ml-2 text-[12px] font-medium text-[var(--k-accent)] transition-colors"
                  >
                    {showFullBody ? '收起长思考' : '展开全部思考'}
                  </button>
                </div>
              )}

              {sticky && (
                <div className="mt-2 border-t border-black/[0.06] pt-1.5 dark:border-white/[0.08]">
                  <button
                    type="button"
                    onClick={collapseWithAnchor}
                    className="k-disclosure-foot-btn k-hover-wash inline-flex min-h-[32px] items-center gap-1.5 rounded-[7px] px-2 -ml-2 text-[12px] font-medium text-foreground/50 transition-colors hover:text-foreground"
                  >
                    <ChevronUpIcon className="h-3.5 w-3.5" aria-hidden />
                    <span>收起思考</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  },
);
ReasoningContent.displayName = 'ReasoningContent';
