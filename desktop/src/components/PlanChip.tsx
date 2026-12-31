import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Circle,
  Loader2,
  Minus,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { formatRelativeAgo } from '@desktop/components/ThreadCards';
import type { PlanStepItem, PlanStepStatus, SessionPlanState } from '@desktop/lib/planState';
import { shouldDisplayPlan } from '@desktop/lib/planState';

function ringStateFor(
  status: PlanStepStatus,
  hasWaitingApproval: boolean,
): 'done' | 'running' | 'error' | 'waiting' | 'pending' {
  if (status === 'completed' || status === 'skipped') return 'done';
  if (status === 'failed') return 'error';
  if (status === 'in_progress') return hasWaitingApproval ? 'waiting' : 'running';
  return 'pending';
}

export function StepProgressRing({
  items,
  size = 15,
  hasWaitingApproval = false,
}: {
  items: PlanStepItem[];
  size?: number;
  hasWaitingApproval?: boolean;
}) {
  const count = Math.max(1, items.length);
  const gap = count > 12 || count === 1 ? 0 : 0.1;
  const dash = count > 12 || count === 1 ? 1 : 0.8;

  return (
    <svg
      className="k-plan-ring"
      viewBox="0 0 16 16"
      width={size}
      height={size}
      aria-hidden="true"
    >
      {items.map((item, idx) => {
        const rotate = ((idx + gap) / count) * 360 - 90;
        return (
          <circle
            key={`${item.id}-${idx}`}
            className="k-plan-ring__seg"
            cx="8"
            cy="8"
            r="6"
            pathLength={count}
            strokeDasharray={`${dash} ${count}`}
            transform={`rotate(${rotate} 8 8)`}
            data-state={ringStateFor(item.status, hasWaitingApproval)}
          />
        );
      })}
    </svg>
  );
}

function StepStatusIcon({
  status,
  hasWaitingApproval,
}: {
  status: PlanStepStatus;
  hasWaitingApproval: boolean;
}) {
  if (status === 'completed') {
    return <Check size={13} className="k-plan-item__icon" data-status="completed" />;
  }
  if (status === 'skipped') {
    return <Minus size={13} className="k-plan-item__icon" data-status="skipped" />;
  }
  if (status === 'failed') {
    return <AlertCircle size={13} className="k-plan-item__icon" data-status="failed" />;
  }
  if (status === 'in_progress') {
    return (
      <Loader2
        size={13}
        className={`k-plan-item__icon ${hasWaitingApproval ? '' : 'k-spin'}`}
        data-status={hasWaitingApproval ? 'waiting' : 'in_progress'}
      />
    );
  }
  return <Circle size={11} className="k-plan-item__icon" data-status="pending" />;
}

function PlanStepRows({
  items,
  hasWaitingApproval,
}: {
  items: PlanStepItem[];
  hasWaitingApproval: boolean;
}) {
  return (
    <ol className="k-plan-list">
      {items.map((item, idx) => {
        const displayText =
          item.status === 'in_progress' && item.activeForm ? item.activeForm : item.content;
        return (
          <li
            key={`${item.id}-${idx}`}
            className="k-plan-item"
            data-status={item.status}
          >
            <span className="k-plan-item__num">{idx + 1}</span>
            <StepStatusIcon status={item.status} hasWaitingApproval={hasWaitingApproval} />
            <span className="k-plan-item__text">{displayText}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function PlanChip({
  plan,
  isBusy,
  hasWaitingApproval = false,
}: {
  plan: SessionPlanState | null;
  isBusy: boolean;
  hasWaitingApproval?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!plan || !shouldDisplayPlan(plan, isBusy)) {
    return null;
  }

  const percent = plan.totalCount > 0 ? Math.round((plan.completedCount / plan.totalCount) * 100) : 0;
  const chipLabel = plan.allCompleted
    ? `已完成 ${plan.totalCount} 步`
    : plan.activeStepText || `第 ${plan.activeIndex + 1} 步`;
  const countLabel = plan.allCompleted
    ? `${plan.totalCount}/${plan.totalCount}`
    : `${plan.completedCount}/${plan.totalCount}`;
  const relativeUpdated = formatRelativeAgo(plan.updatedAt);

  return (
    <div ref={wrapRef} className="k-plan-chip-wrap">
      <button
        type="button"
        className="k-plan-chip"
        data-tone={plan.hasFailed ? 'error' : plan.allCompleted ? 'done' : hasWaitingApproval ? 'waiting' : isBusy ? 'running' : 'idle'}
        aria-expanded={open}
        title={plan.allCompleted ? `任务清单：${plan.totalCount} 步已完成` : `任务清单：${chipLabel}`}
        onClick={() => setOpen((v) => !v)}
      >
        <StepProgressRing
          items={plan.items}
          size={14}
          hasWaitingApproval={hasWaitingApproval}
        />
        <span className="k-plan-chip__count">{countLabel}</span>
        <span className="k-plan-chip__label">{chipLabel}</span>
        {open ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
      </button>

      {open && (
        <div className="k-plan-popover" role="dialog" aria-label="任务清单">
          <div className="k-plan-popover__head">
            <span className="k-plan-popover__title">任务清单</span>
            <span className="k-plan-popover__meta">
              已完成 {plan.completedCount} / {plan.totalCount} 步
              {relativeUpdated ? ` · ${relativeUpdated}` : ''}
            </span>
          </div>
          <div className="k-plan-bar" aria-hidden="true">
            <div
              className="k-plan-bar__fill"
              data-status={plan.hasFailed ? 'failed' : plan.allCompleted ? 'completed' : 'running'}
              style={{ width: `${percent}%` }}
            />
          </div>
          <div className="k-plan-popover__body">
            <PlanStepRows items={plan.items} hasWaitingApproval={hasWaitingApproval} />
          </div>
        </div>
      )}
    </div>
  );
}

export function LivePlanDock({
  sessionId,
  plan,
  isBusy,
  hasWaitingApproval = false,
}: {
  sessionId: string;
  plan: SessionPlanState | null;
  isBusy: boolean;
  hasWaitingApproval?: boolean;
}) {
  const [userPref, setUserPref] = useState<'expanded' | 'collapsed' | null>(null);
  const lastSessionRef = useRef(sessionId);
  const lastPlanSignatureRef = useRef<string>('');

  const planSignature = plan
    ? `${plan.items.length}:${plan.items.map((item) => item.content).join('|')}`
    : '';

  useEffect(() => {
    if (lastSessionRef.current !== sessionId) {
      lastSessionRef.current = sessionId;
      lastPlanSignatureRef.current = planSignature;
      setUserPref(null);
      return;
    }
    if (planSignature && lastPlanSignatureRef.current && planSignature !== lastPlanSignatureRef.current) {
      lastPlanSignatureRef.current = planSignature;
      setUserPref(null);
    } else if (!lastPlanSignatureRef.current && planSignature) {
      lastPlanSignatureRef.current = planSignature;
    }
  }, [sessionId, planSignature]);

  if (!plan || !shouldDisplayPlan(plan, isBusy) || (!plan.ownTurn && !isBusy && plan.allCompleted)) {
    return null;
  }

  const defaultExpanded = plan.ownTurn && (isBusy || !plan.allCompleted);
  const expanded = userPref === null ? defaultExpanded : userPref === 'expanded';
  const percent = plan.totalCount > 0 ? Math.round((plan.completedCount / plan.totalCount) * 100) : 0;

  const headSummary = plan.allCompleted
    ? `已完成全部 ${plan.totalCount} 步`
    : plan.activeStepText
      ? `${plan.completedCount}/${plan.totalCount} · ${plan.activeStepText}`
      : `已完成 ${plan.completedCount}/${plan.totalCount} 步`;

  return (
    <section
      className="k-plan-dock"
      data-expanded={expanded ? 'true' : 'false'}
      data-status={plan.hasFailed ? 'failed' : plan.allCompleted ? 'completed' : isBusy ? 'running' : 'idle'}
      aria-label="任务清单"
    >
      <button
        type="button"
        className="k-plan-dock__head"
        aria-expanded={expanded}
        onClick={() => setUserPref(expanded ? 'collapsed' : 'expanded')}
      >
        <StepProgressRing
          items={plan.items}
          size={15}
          hasWaitingApproval={hasWaitingApproval}
        />
        <span className="k-plan-dock__title">任务清单</span>
        <span className="k-plan-dock__summary">{headSummary}</span>
        <span className="k-plan-dock__toggle">
          {expanded ? '收起' : '展开清单'}
          {expanded ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
        </span>
      </button>

      {expanded && (
        <>
          <div className="k-plan-bar" aria-hidden="true">
            <div
              className="k-plan-bar__fill"
              data-status={plan.hasFailed ? 'failed' : plan.allCompleted ? 'completed' : 'running'}
              style={{ width: `${percent}%` }}
            />
          </div>
          <div className="k-plan-dock__body">
            <PlanStepRows items={plan.items} hasWaitingApproval={hasWaitingApproval} />
          </div>
        </>
      )}
    </section>
  );
}
