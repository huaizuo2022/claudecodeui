import { memo, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDownIcon } from 'lucide-react';

import type { TurnPhaseSnapshot } from '@/shared/types';
import { TurnDots } from '@/modules/chat/transcript/TurnDots';

type JumpMark = 'idle' | 'running' | 'waiting' | 'ended' | 'failed';

type SmartJumpButtonProps = {
  visible: boolean;
  isProcessing: boolean;
  hasFailedTail: boolean;
  turnPhase: TurnPhaseSnapshot;
  hasActivityIndicator: boolean;
  onJump: () => void;
};

const PHASE_STATUS_LABELS: Record<TurnPhaseSnapshot['phase'], string> = {
  idle: '',
  thinking: '正在思考',
  read: '正在读取文件',
  search: '正在搜索代码',
  edit: '正在编辑文件',
  execute: '正在运行命令',
  fetch: '正在拉取内容',
  writing: '正在生成回复',
  compacting: '正在压缩上下文',
  waiting_background: '后台任务运行中',
  approval: '等待你的确认',
  working: '正在处理',
};

/**
 * Mirrors Kettu's `.ks-jump` floating scroll-to-bottom control: shows the 3x3
 * phase dot matrix while the turn runs, pulses when approval is waiting, nudges
 * gently when a turn finishes while the user is reading history, and shakes on
 * error. Used by ChatInterface.
 */
export const SmartJumpButton = memo(function SmartJumpButton({
  visible,
  isProcessing,
  hasFailedTail,
  turnPhase,
  hasActivityIndicator,
  onJump,
}: SmartJumpButtonProps) {
  const { t } = useTranslation('chat');
  // Records that the active turn ended while the user was scrolled up so the jump button can nudge once.
  const [endedWhileAway, setEndedWhileAway] = useState(false);
  const prevProcessingRef = useRef(isProcessing);

  useEffect(() => {
    if (prevProcessingRef.current && !isProcessing && visible) {
      setEndedWhileAway(true);
    }
    prevProcessingRef.current = isProcessing;
  }, [isProcessing, visible]);

  useEffect(() => {
    if (!visible && endedWhileAway) {
      setEndedWhileAway(false);
    }
  }, [endedWhileAway, visible]);

  if (!visible) return null;

  let mark: JumpMark = 'idle';
  if (turnPhase.phase === 'approval') {
    mark = 'waiting';
  } else if (isProcessing) {
    mark = 'running';
  } else if (endedWhileAway) {
    mark = hasFailedTail ? 'failed' : 'ended';
  }

  const baseLabel = t('input.scrollToBottom', { defaultValue: '回到底部' });
  const phaseDetail = mark === 'waiting'
    ? '等待审批'
    : mark === 'running'
      ? PHASE_STATUS_LABELS[turnPhase.phase]
      : mark === 'ended'
        ? '本轮已完成'
        : mark === 'failed'
          ? '执行出错'
          : '';
  const fullLabel = phaseDetail ? `${baseLabel} · ${phaseDetail}` : baseLabel;

  return (
    <div
      className={`pointer-events-none absolute left-0 right-0 z-20 flex justify-center ${
        hasActivityIndicator ? '-top-14' : '-top-12'
      }`}
    >
      <button
        type="button"
        onClick={onJump}
        data-jump=""
        data-mark={mark}
        aria-label={fullLabel}
        title={fullLabel}
        className="k-smart-jump group pointer-events-auto relative grid place-items-center rounded-full bg-[var(--k-surface-card)] text-foreground/75 shadow-[var(--k-pop-shadow)] transition-transform duration-150 hover:scale-[1.04] hover:text-foreground active:scale-[0.95]"
      >
        {mark === 'running' ? (
          <>
            <span className="k-smart-jump__dots col-start-1 row-start-1 flex items-center justify-center text-[var(--k-fox)] transition-all duration-150">
              <TurnDots phase={turnPhase.phase} className="h-4 w-4" />
            </span>
            <ArrowDownIcon
              className="k-smart-jump__arrow col-start-1 row-start-1 h-4 w-4 transition-all duration-150"
              aria-hidden
            />
          </>
        ) : mark === 'waiting' ? (
          <>
            <span className="k-smart-jump__dots col-start-1 row-start-1 flex items-center justify-center transition-all duration-150">
              <TurnDots phase="approval" />
            </span>
            <ArrowDownIcon
              className="k-smart-jump__arrow col-start-1 row-start-1 h-4 w-4 text-[var(--k-fox)] transition-all duration-150"
              aria-hidden
            />
          </>
        ) : (
          <ArrowDownIcon
            className={`k-smart-jump__arrow h-4 w-4 ${
              mark === 'ended'
                ? 'text-[var(--k-fox)]'
                : mark === 'failed'
                  ? 'text-destructive'
                  : ''
            }`}
            aria-hidden
          />
        )}
      </button>
    </div>
  );
});
