import {
  AlertCircle,
  ArrowDown,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Eye,
  GitCommitHorizontal,
  Layers,
  Loader2,
  Sparkles,
  Terminal,
  Undo2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { bridgeApi } from '@desktop/lib/bridgeApi';
import type {
  CompactionInfo,
  StreamingMetrics,
  SubagentActivity,
  SubagentInfo,
  WorkingChangeFile,
  WorkingChangesSummary,
} from '@desktop/lib/types';

export function formatRelativeAgo(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 15) return '刚刚';
  if (diffSec < 60) return `${diffSec}秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatDurationSpan(ms?: number | null): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return '';
  const sec = ms / 1000;
  if (sec < 10) return `${sec.toFixed(1)}s`;
  const whole = Math.round(sec);
  if (whole < 60) return `${whole}s`;
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export function formatCompactTokens(tokens?: number | null): string {
  if (!tokens || !Number.isFinite(tokens) || tokens <= 0) return '';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

function splitFilePath(fullPath: string): { folder: string; name: string } {
  const norm = fullPath.replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  if (idx < 0) return { folder: '', name: norm };
  return { folder: norm.slice(0, idx + 1), name: norm.slice(idx + 1) };
}

/**
 * Kettu 0.1.108 `thread.compaction` divider: horizontal hairline with centered
 * compaction pill that expands an optional summary card.
 */
export function CompactionDivider({
  compact,
  contextCleared,
  label,
  summaryText,
}: {
  compact?: CompactionInfo;
  contextCleared?: boolean;
  label?: string;
  summaryText?: string;
}) {
  const [open, setOpen] = useState(false);

  const state = compact?.phase ?? 'done';
  const computedLabel = useMemo(() => {
    if (contextCleared) return '上下文已清空 · 模型将从此条之后重新记忆';
    if (state === 'running') return '正在压缩上下文…';
    if (state === 'failed') return `上下文压缩失败${compact?.error ? `：${compact.error}` : ''}`;
    const parts: string[] = ['上下文已压缩'];
    if (compact?.preTokens && compact?.postTokens) {
      parts.push(`${formatCompactTokens(compact.preTokens)} → ${formatCompactTokens(compact.postTokens)}`);
    } else if (compact?.preTokens) {
      parts.push(`${formatCompactTokens(compact.preTokens)} tokens`);
    }
    if (compact?.durationMs) {
      parts.push(formatDurationSpan(compact.durationMs));
    }
    if (parts.length === 1 && label && label !== 'Compacting conversation…') {
      return label;
    }
    return parts.join(' · ');
  }, [compact, contextCleared, label, state]);

  const hasSummary = Boolean(summaryText && summaryText.trim().length > 0);

  return (
    <div className="k-compaction">
      <div className="k-compaction__line">
        <hr />
        {hasSummary ? (
          <button
            type="button"
            className="k-compaction__words"
            data-state={state}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <Layers size={13.5} />
            <span>{computedLabel}</span>
            {open ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>
        ) : (
          <span className="k-compaction__words" data-state={state}>
            {state === 'failed' ? (
              <AlertCircle size={13.5} />
            ) : state === 'running' ? (
              <Loader2 size={13.5} className="k-spin" />
            ) : (
              <Layers size={13.5} />
            )}
            <span>{computedLabel}</span>
          </span>
        )}
        <hr />
      </div>
      {open && hasSummary && (
        <div className="k-compaction__summary">
          <b>压缩摘要</b>
          <div className="k-compaction__summary-body">{summaryText}</div>
        </div>
      )}
    </div>
  );
}

/**
 * Kettu 0.1.108 `thread.subagent` card: 44px status row with icon, name,
 * summary, meta, 4-state indicator, and expandable child timeline.
 */
export function SubagentCard({
  subagent,
  tools = [],
  resultText,
}: {
  subagent: SubagentInfo;
  tools?: SubagentActivity[];
  resultText?: string;
}) {
  const [open, setOpen] = useState(false);

  const uiState: 'waiting' | 'running' | 'done' | 'failed' =
    subagent.status === 'running'
      ? 'running'
      : subagent.status === 'failed'
        ? 'failed'
        : 'done';

  const stepCount = subagent.activityCount ?? tools.length;
  const metaParts: string[] = [];
  if (subagent.model) metaParts.push(subagent.model);
  if (stepCount > 0) metaParts.push(`${stepCount} 步`);
  if (subagent.status === 'stopped') metaParts.push('已停止');
  const metaText = metaParts.join(' · ');

  const displayName = subagent.name || subagent.type || '子代理';
  const aboutText = subagent.description || (subagent.type && subagent.name ? subagent.type : '后台协同任务');
  const hasExpandable = tools.length > 0 || Boolean(resultText?.trim());

  return (
    <div className="k-subagent">
      <button
        type="button"
        className="k-subagent__row"
        data-state={uiState}
        aria-expanded={hasExpandable ? open : undefined}
        onClick={() => {
          if (hasExpandable) setOpen((v) => !v);
        }}
      >
        <span className="k-subagent__agent">
          <Bot size={15.5} />
        </span>
        <span className="k-subagent__name">{displayName}</span>
        <span className="k-subagent__about">{aboutText}</span>
        {metaText && <span className="k-subagent__meta">{metaText}</span>}
        {uiState === 'running' && <i className="k-subagent__running" aria-label="运行中" />}
        {uiState === 'done' && <Check size={13} className="k-subagent__done" />}
        {uiState === 'failed' && <AlertCircle size={14} className="k-subagent__failed" />}
        {hasExpandable && (
          <ChevronRight
            size={15}
            className="k-subagent__chevron"
            style={{
              transform: open ? 'rotate(90deg)' : undefined,
              transition: 'transform 140ms ease',
            }}
          />
        )}
      </button>

      {open && hasExpandable && (
        <div className="k-subagent__drawer">
          {tools.length > 0 && (
            <div className="k-subagent__timeline">
              {tools.slice(-40).map((item, idx) => (
                <div key={item.toolId || `sa-${idx}`} className="k-subagent__step">
                  <i
                    className="k-subagent__step-dot"
                    data-error={item.toolResult?.isError ? 'true' : undefined}
                  />
                  {item.kind === 'tool' ? (
                    <div className="k-subagent__step-line">
                      <Terminal size={12} className="k-subagent__step-icon" />
                      <span className="k-subagent__step-name">{item.toolName || 'Tool'}</span>
                      {item.toolInput != null && (
                        <span className="k-subagent__step-summary">
                          {typeof item.toolInput === 'string'
                            ? item.toolInput.slice(0, 80)
                            : JSON.stringify(item.toolInput).slice(0, 80)}
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="k-subagent__step-line">
                      <span className="k-subagent__step-name">
                        {item.kind === 'thinking' ? '思考' : '输出'}
                      </span>
                      <span className="k-subagent__step-summary">
                        {(item.content || '').replace(/\s+/g, ' ').slice(0, 110)}
                      </span>
                    </div>
                  )}
                </div>
              ))}
              {subagent.activityCount && subagent.activityCount > tools.length && (
                <div className="k-subagent__truncated">
                  仅展示最近 {tools.length} / {subagent.activityCount} 步记录
                </div>
              )}
            </div>
          )}
          {resultText && resultText.trim() && (
            <div className="k-subagent__result">
              <div className="k-subagent__result-label">返回结果</div>
              <pre className="k-subagent__result-pre">{resultText.trim().slice(0, 2000)}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Kettu 0.1.108 `thread.working` bottom running indicator line.
 */
export function WorkingStatusLine({
  waiting,
  waitingLabel,
  metrics,
}: {
  waiting: boolean;
  waitingLabel?: string;
  metrics: StreamingMetrics;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);

  const elapsedMs = metrics.startedAt ? Math.max(0, now - metrics.startedAt) : 0;
  const silentSec =
    !waiting && metrics.lastChunkAt ? Math.floor((now - metrics.lastChunkAt) / 1000) : 0;

  return (
    <div className="k-working-line" role="status" aria-live="polite">
      {waiting ? (
        <i className="k-working-line__attention" />
      ) : (
        <span className="k-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      )}
      <span className="k-working-line__words">
        {waiting ? waitingLabel || '等待你的确认…' : metrics.label || '正在处理中…'}
      </span>
      {elapsedMs >= 500 && (
        <span className="k-working-line__count">{formatDurationSpan(elapsedMs)}</span>
      )}
      {!waiting && metrics.outputTokens && metrics.outputTokens > 0 && (
        <span className="k-working-line__count">
          ↓ {formatCompactTokens(metrics.outputTokens)}
        </span>
      )}
      {!waiting && silentSec >= 20 && (
        <span
          className="k-working-line__count"
          title={`已连续 ${silentSec} 秒未收到新输出，仍在等待模型或工具响应`}
        >
          静默 {silentSec}s
        </span>
      )}
    </div>
  );
}

/**
 * Kettu 0.1.108 `thread.latest` 34px circular floating status/scroll-to-bottom ball.
 */
export function FloatingLatestBall({
  mark,
  onClick,
}: {
  mark: 'idle' | 'running' | 'waiting' | 'ended' | 'failed';
  onClick: () => void;
}) {
  const title =
    mark === 'waiting'
      ? '有待确认的权限请求，跳至底部'
      : mark === 'running'
        ? '正在生成，跳至最新消息'
        : mark === 'failed'
          ? '运行出现错误，跳至底部'
          : '回到底部';

  return (
    <button
      type="button"
      className="k-latest-ball"
      title={title}
      aria-label={title}
      onClick={onClick}
    >
      <span className="k-latest-ball__face" data-mark={mark}>
        {mark === 'running' ? (
          <span className="k-dots">
            <i />
            <i />
            <i />
          </span>
        ) : mark === 'waiting' ? (
          <i className="k-latest-ball__attention" />
        ) : (
          <ArrowDown size={16} strokeWidth={2} />
        )}
      </span>
    </button>
  );
}

/**
 * Kettu 0.1.108 `turn-undo-dialog` modal: lets the user choose which working-tree
 * files to restore/delete with clear status indicators.
 */
function TurnUndoDialog({
  files,
  busy,
  onConfirm,
  onClose,
}: {
  files: WorkingChangeFile[];
  busy: boolean;
  onConfirm: (selectedPaths: string[]) => void;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(files.map((f) => f.path)));

  const toggle = (p: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  const toggleAll = () => {
    if (selected.size === files.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(files.map((f) => f.path)));
    }
  };

  const untrackedCount = files.filter((f) => f.status === 'U' && selected.has(f.path)).length;

  return (
    <div className="k-modal-backdrop" role="dialog" aria-modal="true" aria-label="撤销文件改动" onClick={onClose}>
      <div className="k-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="k-modal-card__head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Undo2 size={15} style={{ color: 'var(--danger)' }} />
            <span>撤销工作区改动</span>
          </div>
          <button type="button" className="k-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={14} />
          </button>
        </div>
        <div className="k-modal-card__body">
          <p className="k-modal-card__desc">
            选中的已跟踪文件将恢复到 <code>HEAD</code> 状态
            {untrackedCount > 0 ? `，其中 ${untrackedCount} 个新建未跟踪文件将被永久删除` : ''}
            。此操作不可恢复。
          </p>
          <div className="k-undo-select-bar">
            <button type="button" className="k-link-btn" onClick={toggleAll}>
              {selected.size === files.length ? '取消全选' : '全选所有文件'}
            </button>
            <span style={{ color: 'var(--faint)', fontSize: 12 }}>
              已选 {selected.size} / {files.length}
            </span>
          </div>
          <div className="k-undo-file-list">
            {files.map((f) => {
              const { folder, name } = splitFilePath(f.path);
              const checked = selected.has(f.path);
              return (
                <label key={f.path} className="k-undo-file-item">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(f.path)}
                  />
                  <span className="k-change-badge" data-status={f.status}>
                    {f.status}
                  </span>
                  <span className="k-undo-file-item__path" title={f.path}>
                    {folder && <span className="k-undo-file-item__folder">{folder}</span>}
                    {name}
                  </span>
                  <span className="k-change-nums">
                    {f.added > 0 && <span className="k-change-add">+{f.added}</span>}
                    {f.removed > 0 && <span className="k-change-del">−{f.removed}</span>}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
        <div className="k-modal-card__foot">
          <button type="button" className="k-btn k-btn--outline" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className="k-btn k-btn--danger"
            disabled={busy || selected.size === 0}
            onClick={() => onConfirm(Array.from(selected))}
          >
            {busy ? <Loader2 size={13} className="k-spin" /> : <Undo2 size={13} />}
            撤销选中的 {selected.size} 个文件
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Kettu 0.1.108 `thread.changes` card: shows file count, branch, `+N -M` line
 * stats, Undo / Review / Commit buttons (responsive via `@container`),
 * expandable file list with inline unified diff viewer, and Commit / Undo flows.
 */
export function ChangesSummaryCard({
  projectId,
  summary,
  onReviewChanges,
  onRefreshChanges,
  onNotify,
}: {
  projectId: string;
  summary: WorkingChangesSummary;
  onReviewChanges?: () => void;
  onRefreshChanges?: () => Promise<void> | void;
  onNotify?: (msg: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [undoOpen, setUndoOpen] = useState(false);
  const [undoBusy, setUndoBusy] = useState(false);
  const [commitOpen, setCommitOpen] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [commitBusy, setCommitBusy] = useState(false);
  const [genMsgBusy, setGenMsgBusy] = useState(false);
  const [expandedFile, setExpandedFile] = useState<string | null>(null);
  const [fileDiffs, setFileDiffs] = useState<Record<string, string>>({});
  const [loadingDiffFile, setLoadingDiffFile] = useState<string | null>(null);

  if (!summary.isRepo || summary.files.length === 0) return null;

  const handleToggleFileDiff = async (filePath: string) => {
    if (expandedFile === filePath) {
      setExpandedFile(null);
      return;
    }
    setExpandedFile(filePath);
    if (fileDiffs[filePath] !== undefined) return;
    setLoadingDiffFile(filePath);
    try {
      const diff = await bridgeApi.getGitDiff(projectId, filePath);
      setFileDiffs((prev) => ({ ...prev, [filePath]: diff || '（无文本差异或为二进制/空文件）' }));
    } catch (err) {
      setFileDiffs((prev) => ({
        ...prev,
        [filePath]: err instanceof Error ? `读取 Diff 失败：${err.message}` : '读取 Diff 失败',
      }));
    } finally {
      setLoadingDiffFile(null);
    }
  };

  const handleConfirmUndo = async (paths: string[]) => {
    setUndoBusy(true);
    try {
      const res = await bridgeApi.undoGitFiles(projectId, paths);
      setUndoOpen(false);
      setFileDiffs({});
      setExpandedFile(null);
      await onRefreshChanges?.();
      const total = res.restored.length + res.deleted.length;
      if (res.errors.length > 0) {
        onNotify?.(`已撤销 ${total} 个文件，${res.errors.length} 个失败`);
      } else {
        onNotify?.(`已撤销 ${total} 个文件的改动`);
      }
    } catch (err) {
      onNotify?.(err instanceof Error ? `撤销失败：${err.message}` : '撤销失败');
    } finally {
      setUndoBusy(false);
    }
  };

  const handleGenerateCommitMsg = async () => {
    setGenMsgBusy(true);
    try {
      const msg = await bridgeApi.generateGitCommitMessage(
        projectId,
        summary.files.map((f) => f.path),
      );
      if (msg.trim()) setCommitMessage(msg.trim());
    } catch (err) {
      onNotify?.(err instanceof Error ? `生成提交说明失败：${err.message}` : '生成提交说明失败');
    } finally {
      setGenMsgBusy(false);
    }
  };

  const handleCommit = async () => {
    const msg = commitMessage.trim();
    if (!msg) return;
    setCommitBusy(true);
    try {
      await bridgeApi.commitGitFiles(
        projectId,
        msg,
        summary.files.map((f) => f.path),
      );
      setCommitMessage('');
      setCommitOpen(false);
      setFileDiffs({});
      setExpandedFile(null);
      await onRefreshChanges?.();
      onNotify?.('已提交全部改动');
    } catch (err) {
      onNotify?.(err instanceof Error ? `提交失败：${err.message}` : '提交失败');
    } finally {
      setCommitBusy(false);
    }
  };

  return (
    <div className="k-changes-card">
      <div className="k-changes-card__head">
        <button
          type="button"
          className="k-changes-card__toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? (
            <ChevronDown size={14} className="k-changes-card__chevron" />
          ) : (
            <ChevronRight size={14} className="k-changes-card__chevron" />
          )}
          <b>{summary.files.length} 个文件已改动</b>
          {summary.branch && <span className="k-changes-card__muted">· {summary.branch}</span>}
          {summary.totalAdded > 0 && <span className="k-change-add">+{summary.totalAdded}</span>}
          {summary.totalRemoved > 0 && <span className="k-change-del">−{summary.totalRemoved}</span>}
        </button>

        <div style={{ flex: 1 }} />

        <button
          type="button"
          className="k-changes-card__btn"
          title="撤销改动"
          aria-label="撤销改动"
          onClick={() => setUndoOpen(true)}
        >
          <Undo2 size={13.5} className="k-changes-card__btn-icon" />
          <span>撤销</span>
        </button>

        {onReviewChanges && (
          <button
            type="button"
            className="k-changes-card__btn"
            title="在侧栏检视改动"
            aria-label="检视改动"
            onClick={onReviewChanges}
          >
            <Eye size={13.5} className="k-changes-card__btn-icon" />
            <span>检视</span>
          </button>
        )}

        <button
          type="button"
          className="k-changes-card__btn"
          data-main="true"
          title="提交改动"
          aria-label="提交改动"
          onClick={() => setCommitOpen((v) => !v)}
        >
          <GitCommitHorizontal size={13.5} className="k-changes-card__btn-icon" />
          <span>提交</span>
        </button>
      </div>

      {commitOpen && (
        <div className="k-changes-commit-box">
          <input
            type="text"
            className="k-changes-commit-box__input"
            value={commitMessage}
            placeholder="输入 Commit 说明…"
            onChange={(e) => setCommitMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleCommit();
              } else if (e.key === 'Escape') {
                setCommitOpen(false);
              }
            }}
          />
          <button
            type="button"
            className="k-changes-card__btn"
            title="AI 自动生成提交说明"
            disabled={genMsgBusy}
            onClick={() => void handleGenerateCommitMsg()}
          >
            {genMsgBusy ? <Loader2 size={13} className="k-spin" /> : <Sparkles size={13} />}
            <span>AI 生成</span>
          </button>
          <button
            type="button"
            className="k-changes-card__btn"
            data-main="true"
            disabled={commitBusy || !commitMessage.trim()}
            onClick={() => void handleCommit()}
          >
            {commitBusy ? <Loader2 size={13} className="k-spin" /> : <Check size={13} />}
            <span>确认提交</span>
          </button>
        </div>
      )}

      {open && (
        <div className="k-changes-list">
          {summary.files.map((f) => {
            const { folder, name } = splitFilePath(f.path);
            const isExpanded = expandedFile === f.path;
            return (
              <div key={f.path} className="k-changes-item">
                <button
                  type="button"
                  className="k-changes-item__row"
                  onClick={() => void handleToggleFileDiff(f.path)}
                >
                  <span className="k-change-badge" data-status={f.status}>
                    {f.status}
                  </span>
                  <span className="k-changes-item__path" title={f.path}>
                    {folder && <span className="k-changes-item__folder">{folder}</span>}
                    {name}
                  </span>
                  <span className="k-change-nums">
                    {f.binary ? (
                      <span className="k-changes-card__muted">bin</span>
                    ) : (
                      <>
                        {f.added > 0 && <span className="k-change-add">+{f.added}</span>}
                        {f.removed > 0 && <span className="k-change-del">−{f.removed}</span>}
                      </>
                    )}
                  </span>
                </button>
                {isExpanded && (
                  <div className="k-changes-item__diff">
                    {loadingDiffFile === f.path ? (
                      <div className="k-changes-item__diff-loading">
                        <Loader2 size={12} className="k-spin" /> 读取差异中…
                      </div>
                    ) : (
                      <pre className="k-changes-item__diff-pre">
                        {(fileDiffs[f.path] || '').split('\n').slice(0, 160).map((line, i) => (
                          <div
                            key={i}
                            className={
                              line.startsWith('+') && !line.startsWith('+++')
                                ? 'k-diff-line k-diff-line--add'
                                : line.startsWith('-') && !line.startsWith('---')
                                  ? 'k-diff-line k-diff-line--del'
                                  : line.startsWith('@@')
                                    ? 'k-diff-line k-diff-line--hunk'
                                    : 'k-diff-line'
                            }
                          >
                            {line}
                          </div>
                        ))}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {undoOpen && (
        <TurnUndoDialog
          files={summary.files}
          busy={undoBusy}
          onConfirm={(paths) => void handleConfirmUndo(paths)}
          onClose={() => {
            if (!undoBusy) setUndoOpen(false);
          }}
        />
      )}
    </div>
  );
}
