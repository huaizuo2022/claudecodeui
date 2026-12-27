import { memo } from 'react';
import { useTranslation } from 'react-i18next';

type TokenUsageSummaryProps = {
  usage: Record<string, unknown> | null;
  onClick?: () => void;
};

const RING_RADIUS = 5.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const formatTokenCount = (value: number) => {
  if (!Number.isFinite(value) || value <= 0) {
    return '0';
  }

  // Thresholds sit where rounding would carry into the next unit, so 9,960 reads "10K", not "10.0K".
  if (value >= 999_500) {
    return `${(value / 1_000_000).toFixed(value >= 9_950_000 ? 0 : 1)}M`;
  }

  if (value >= 9_950) {
    return `${Math.round(value / 1_000)}K`;
  }

  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1)}K`;
  }

  return value.toLocaleString();
};

const readUsageNumber = (value: unknown) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * Rendered by chat's ChatComposer in the Kettu bottom tray to show the
 * session's context-window fill ring and token count, opening the full
 * breakdown modal on click.
 */
function TokenUsageSummary({ usage, onClick }: TokenUsageSummaryProps) {
  const { t } = useTranslation();
  const breakdown =
    usage?.breakdown && typeof usage.breakdown === 'object'
      ? (usage.breakdown as Record<string, unknown>)
      : null;
  const inputTokens = readUsageNumber(usage?.inputTokens ?? breakdown?.input);
  const outputTokens = readUsageNumber(usage?.outputTokens ?? breakdown?.output);
  const usedTokens = readUsageNumber(usage?.used) || inputTokens + outputTokens;
  const totalLimit = readUsageNumber(usage?.total ?? usage?.contextWindow ?? usage?.maxTokens);

  const share = totalLimit > 0 ? Math.min(1, Math.max(0, usedTokens / totalLimit)) : 0;
  const percent = totalLimit > 0 ? Math.round(share * 100) : null;
  const dashOffset = RING_CIRCUMFERENCE * (1 - share);

  const ringStrokeClass =
    percent !== null && percent >= 92
      ? 'stroke-red-500'
      : percent !== null && percent >= 78
        ? 'stroke-amber-500'
        : 'stroke-[var(--k-accent)]';

  const toneTextClass =
    percent !== null && percent >= 92
      ? 'text-red-600 dark:text-red-400'
      : percent !== null && percent >= 78
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-foreground/65';

  const tooltip =
    totalLimit > 0
      ? `${formatTokenCount(usedTokens)} / ${formatTokenCount(totalLimit)} (${percent}%)`
      : t('chat:misc.tokensUsed', { count: usedTokens });

  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-6 items-center gap-1.5 rounded-full px-2 text-[11.5px] tabular-nums text-foreground/55 transition-colors hover:bg-black/[0.045] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-white/[0.07]"
      title={tooltip}
      aria-label={t('chat:misc.showTokenUsage')}
    >
      <svg className="h-3.5 w-3.5 -rotate-90 flex-shrink-0" viewBox="0 0 16 16" aria-hidden="true">
        <circle
          cx="8"
          cy="8"
          r={RING_RADIUS}
          fill="none"
          strokeWidth="1.75"
          className="stroke-black/[0.12] dark:stroke-white/[0.16]"
        />
        {(usedTokens > 0 || percent !== null) && (
          <circle
            cx="8"
            cy="8"
            r={RING_RADIUS}
            fill="none"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={totalLimit > 0 ? dashOffset : RING_CIRCUMFERENCE * 0.72}
            className={`${ringStrokeClass} transition-all duration-300`}
          />
        )}
      </svg>

      <span className={`font-medium ${toneTextClass}`}>
        {percent !== null ? `${percent}%` : formatTokenCount(usedTokens)}
      </span>
      {percent !== null && (
        <span className="hidden text-foreground/40 sm:inline">
          · {formatTokenCount(usedTokens)}
        </span>
      )}
    </button>
  );
}

/** Memoized: the composer re-renders on every keystroke and this row's numbers only move when a turn ends. */
export default memo(TokenUsageSummary);
