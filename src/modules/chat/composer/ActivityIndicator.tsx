import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';

import { Shimmer } from '@/shared/ui';
import type { BackgroundTaskSummary, SessionActivity, TurnPhase, TurnPhaseSnapshot } from '@/shared/types';
import { describeBackgroundTask, ownBackgroundTasks } from '@/modules/chat/utils/backgroundTasks';
import { TurnDots } from '@/modules/chat/transcript/TurnDots';

type ActivityIndicatorProps = {
  activity: SessionActivity | null;
  turnPhase?: TurnPhaseSnapshot;
  onAbort?: () => void;
  isInputFocused?: boolean;
};

const ACTION_KEYS = [
  'claudeStatus.actions.thinking',
  'claudeStatus.actions.processing',
  'claudeStatus.actions.analyzing',
  'claudeStatus.actions.working',
  'claudeStatus.actions.computing',
  'claudeStatus.actions.reasoning',
];
const DEFAULT_ACTION_WORDS = ['Thinking', 'Processing', 'Analyzing', 'Working', 'Computing', 'Reasoning'];
const EXIT_ANIMATION_MS = 220;

const PHASE_LABELS: Partial<Record<TurnPhase, string>> = {
  thinking: '正在思考',
  read: '正在读取',
  search: '正在搜索',
  edit: '正在编辑',
  execute: '正在运行命令',
  fetch: '正在拉取',
  writing: '正在回复',
  compacting: '正在压缩上下文',
  approval: '等待确认',
};

/** What the background work is: the one task by kind and name, or how many when there are several. */
function describeBackgroundTasks(allTasks: BackgroundTaskSummary[], t: TFunction): string {
  const tasks = ownBackgroundTasks(allTasks);
  return tasks.length === 1
    ? describeBackgroundTask(tasks[0], t)
    : t('claudeStatus.backgroundTask.count', { count: tasks.length, defaultValue: '{{count}} tasks' });
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1)}k`;
  }
  return String(tokens);
}

/**
 * Minimal response-in-progress indicator, upgraded with Kettu's 3x3 phase dot
 * matrix, semantic phase label, and live thinking token counter while keeping
 * the Stop affordance above the composer.
 *
 * Rendered by chat's ChatComposer above the input so the user can see and
 * interrupt the in-flight turn without leaving the composer.
 */
export default function ActivityIndicator({
  activity,
  turnPhase,
  onAbort,
  isInputFocused = false,
}: ActivityIndicatorProps) {
  const { t } = useTranslation('chat');
  // Keeps the outgoing activity visible briefly during the exit animation.
  const [renderedActivity, setRenderedActivity] = useState<SessionActivity | null>(activity);
  // Controls exit transition class once `activity` clears.
  const [isExiting, setIsExiting] = useState(false);
  const startedAt = renderedActivity?.startedAt ?? null;
  // Ticks once per second while the session has an active turn or background task.
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    if (activity) {
      setRenderedActivity(activity);
      setIsExiting(false);
      return;
    }

    if (!renderedActivity) return;

    setIsExiting(true);
    const timer = setTimeout(() => {
      setRenderedActivity(null);
      setIsExiting(false);
    }, EXIT_ANIMATION_MS);

    return () => clearTimeout(timer);
  }, [activity, renderedActivity]);

  useEffect(() => {
    if (startedAt === null) return;
    const update = () => setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [startedAt]);

  if (!renderedActivity) return null;

  const isBackground = Boolean(renderedActivity.background);
  const actionWords = ACTION_KEYS.map((key, i) => t(key, { defaultValue: DEFAULT_ACTION_WORDS[i] }));
  const phaseLabel = !isBackground && turnPhase ? PHASE_LABELS[turnPhase.phase] : undefined;
  const label = isBackground
    ? t('claudeStatus.backgroundWork', 'Background work')
    : (renderedActivity.statusText || phaseLabel || actionWords[Math.floor(elapsedSeconds / 4) % actionWords.length])
      .replace(/\.+$/, '');
  const detail = isBackground
    ? describeBackgroundTasks(renderedActivity.tasks ?? [], t)
    : (turnPhase?.phase === 'thinking' && turnPhase.activeThoughtTitle ? turnPhase.activeThoughtTitle : '');
  const showThinkingTokens = !isBackground && turnPhase?.phase === 'thinking' && turnPhase.thinkingTokens > 0;
  const effectivePhase: TurnPhase | null = turnPhase && turnPhase.phase !== 'idle' ? turnPhase.phase : null;

  const minutes = Math.floor(elapsedSeconds / 60);
  const seconds = elapsedSeconds % 60;
  const elapsedLabel = minutes < 1
    ? t('claudeStatus.elapsed.seconds', { count: seconds, defaultValue: '{{count}}s' })
    : t('claudeStatus.elapsed.minutesSeconds', { minutes, seconds, defaultValue: '{{minutes}}m {{seconds}}s' });
  const tabSurfaceClassName = [
    'chat-activity-tab inline-flex h-7 items-center rounded-b-none rounded-t-[10px] bg-[var(--k-surface-card)] px-3 text-[12px] transition-all duration-200',
    isInputFocused
      ? 'shadow-[0_-0.5px_0_0_var(--k-line-strong),0.5px_0_0_0_var(--k-line-strong),-0.5px_0_0_0_var(--k-line-strong)]'
      : 'shadow-[0_-0.5px_0_0_var(--k-line),0.5px_0_0_0_var(--k-line),-0.5px_0_0_0_var(--k-line)]',
  ].join(' ');

  return (
    <div
      className={`pointer-events-none bg-transparent ${
        isExiting ? 'chat-activity-exit' : 'chat-activity-enter'
      }`}
    >
      <div className="flex items-end justify-between gap-2">
        <div className={`${tabSurfaceClassName} min-w-0 max-w-full gap-2`}>
          {effectivePhase ? (
            <TurnDots
              phase={effectivePhase}
              className={isBackground ? 'text-purple-500 dark:text-purple-400' : 'text-[var(--k-fox)]'}
            />
          ) : (
            <span
              className={`h-1.5 w-1.5 shrink-0 animate-pulse rounded-full ${
                isBackground ? 'bg-purple-500 dark:bg-purple-400' : 'bg-primary'
              }`}
              aria-hidden
            />
          )}
          <Shimmer className="shrink-0 font-medium">{`${label}…`}</Shimmer>
          {detail && (
            <span className="min-w-0 truncate text-muted-foreground" title={detail}>{detail}</span>
          )}
          <span className="shrink-0 tabular-nums text-muted-foreground/60">{elapsedLabel}</span>
          {showThinkingTokens && (
            <span
              className="shrink-0 tabular-nums text-muted-foreground/55"
              title="估算思考 Token 数"
            >
              · ~{formatCompactTokens(turnPhase.thinkingTokens)} tok
            </span>
          )}
        </div>

        {renderedActivity.canInterrupt && onAbort && (
          <button
            type="button"
            onClick={onAbort}
            className={`${tabSurfaceClassName} k-hover-wash pointer-events-auto gap-1.5 text-muted-foreground hover:text-destructive`}
            aria-label={t('claudeStatus.stop', { defaultValue: 'Stop' })}
          >
            <svg className="h-2.5 w-2.5 fill-current" viewBox="0 0 24 24" aria-hidden>
              <rect x="5" y="5" width="14" height="14" rx="2" />
            </svg>
            <span>{t('claudeStatus.stop', { defaultValue: 'Stop' })}</span>
            <kbd className="k-kbd-hide-mobile hidden rounded border border-border/60 px-1 text-[10px] text-muted-foreground/70 sm:inline-block">
              esc
            </kbd>
          </button>
        )}
      </div>
    </div>
  );
}
