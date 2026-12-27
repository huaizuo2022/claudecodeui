import { memo } from 'react';

import type { TurnPhase } from '@/shared/types';
import { cn } from '@/shared/utils';

type DotPattern = 'chase' | 'think' | 'read' | 'search' | 'edit' | 'fetch' | 'compact' | 'write';

const PHASE_TO_PATTERN: Record<Exclude<TurnPhase, 'idle' | 'approval'>, DotPattern> = {
  thinking: 'think',
  waiting_background: 'think',
  read: 'read',
  search: 'search',
  edit: 'edit',
  execute: 'chase',
  working: 'chase',
  fetch: 'fetch',
  compacting: 'compact',
  writing: 'write',
};

const CHASE_ORDER = [0, 1, 2, 7, -1, 3, 6, 5, 4];
const THINK_PHASES = [0, 0.53, 0.21, 0.78, 0.37, 0.91, 0.12, 0.66, 0.45];

const PATTERN_DURATION_MS: Record<DotPattern, number> = {
  chase: 960,
  think: 2000,
  read: 1500,
  search: 1600,
  edit: 1400,
  fetch: 1200,
  compact: 1200,
  write: 1800,
};

function getDotCellTiming(pattern: DotPattern, col: number, row: number): { still: boolean; offset: number } {
  const index = row * 3 + col;
  switch (pattern) {
    case 'chase': {
      const slot = CHASE_ORDER[index];
      return slot < 0 ? { still: true, offset: 0 } : { still: false, offset: slot / 8 };
    }
    case 'think':
      return { still: false, offset: THINK_PHASES[index] };
    case 'read':
      return { still: false, offset: (row * 1.2 + col * 0.3) / 3.6 };
    case 'search':
      return { still: false, offset: col === 1 ? 0 : col / 4 };
    case 'edit':
      return { still: false, offset: (col + row) % 2 === 1 ? 0.5 : 0 };
    case 'fetch':
      return { still: false, offset: Math.hypot(col - 1, row - 1) / 2.6 };
    case 'compact':
      return { still: false, offset: (Math.SQRT2 - Math.hypot(col - 1, row - 1)) / 2.6 };
    case 'write':
      return { still: false, offset: index * 0.05 };
  }
}

const GRID_CELLS: ReadonlyArray<readonly [number, number]> = [
  [0, 0], [1, 0], [2, 0],
  [0, 1], [1, 1], [2, 1],
  [0, 2], [1, 2], [2, 2],
];

type TurnDotsProps = {
  phase: TurnPhase;
  className?: string;
};

/**
 * Kettu's 3x3 phase-aware dot matrix (`turn-dots`): encodes the active agent
 * phase (thinking twinkle, reading scan, search sweep, edit swap, command chase,
 * fetch ripple, compaction inward pull, writing fill) in a tiny GPU-light SVG.
 * Used by ActivityIndicator and SmartJumpButton.
 */
export const TurnDots = memo(function TurnDots({ phase, className }: TurnDotsProps) {
  if (phase === 'idle') return null;

  if (phase === 'approval') {
    return (
      <span
        data-turn-dots="approval"
        aria-hidden="true"
        className={cn(
          'inline-block h-2 w-2 flex-shrink-0 rounded-full bg-[var(--k-fox)] shadow-[0_0_0_3px_rgba(242,88,27,0.22)] k-jump-waiting',
          className,
        )}
      />
    );
  }

  const pattern = PHASE_TO_PATTERN[phase];
  const durationMs = PATTERN_DURATION_MS[pattern];

  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      data-turn-dots={pattern}
      className={cn('h-3.5 w-3.5 flex-shrink-0 overflow-visible', className)}
    >
      {GRID_CELLS.map(([col, row], index) => {
        const { still, offset } = getDotCellTiming(pattern, col, row);
        const delayMs = -Math.round(offset * durationMs);
        return (
          <circle
            key={`${col}-${row}`}
            cx={3 + col * 5}
            cy={3 + row * 5}
            r={1.55}
            fill="currentColor"
            data-cell={index}
            data-still={still ? 'true' : undefined}
            className={still ? 'opacity-20' : 'k-turn-dot'}
            style={
              still
                ? undefined
                : {
                    animationDuration: `${durationMs}ms`,
                    animationDelay: `${delayMs}ms`,
                  }
            }
          />
        );
      })}
    </svg>
  );
});
