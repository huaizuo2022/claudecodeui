import {
  AlertCircle,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  File as FileIcon,
  FolderOpen,
  GitFork,
  Layers,
  Loader2,
  MessageSquarePlus,
  Pencil,
  Send,
  ShieldAlert,
  Terminal,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  LocalAudioCard,
  LocalImageCard,
  LocalImageGrid,
  LocalVideoCard,
  type MediaOpenHandler,
} from '@desktop/components/LocalMedia';
import { MarkdownRenderer } from '@desktop/components/MarkdownRenderer';
import { MediaViewer } from '@desktop/components/MediaViewer';
import {
  ChangesSummaryCard,
  CompactionDivider,
  FloatingLatestBall,
  SubagentCard,
  WorkingStatusLine,
  formatDurationSpan,
  formatRelativeAgo,
} from '@desktop/components/ThreadCards';
import { resolveAttachmentDisplayUrl } from '@desktop/lib/bridgeApi';
import {
  fileNameFromPath,
  formatFileSize,
  getMediaKindFromPath,
  triggerDownload,
  type ViewerMediaItem,
} from '@desktop/lib/mediaUtils';
import type {
  AirhelmDesktopIPC,
  CompactionInfo,
  MessageAttachmentItem,
  NormalizedMessage,
  PendingApproval,
  SideQuestionItem,
  StreamingMetrics,
  SubagentActivity,
  SubagentInfo,
  WorkingChangesSummary,
} from '@desktop/lib/types';

function getDesktopIPC(): AirhelmDesktopIPC | undefined {
  return (window as unknown as { airhelmDesktop?: AirhelmDesktopIPC }).airhelmDesktop;
}

type ResolvedUserAttachment = {
  id: string;
  kind: 'image' | 'video' | 'audio' | 'file';
  src: string;
  downloadSrc: string;
  rawPath?: string;
  name: string;
  mimeType?: string;
  size?: number;
};

type ToolStep = {
  kind: 'tool';
  id: string;
  name: string;
  summary: string;
  said?: string;
  inputText: string;
  outputText?: string;
  isError?: boolean;
  pending?: boolean;
  durationMs?: number;
  startedAtMs?: number;
};

type ThinkingStep = {
  kind: 'thinking';
  id: string;
  text: string;
  title?: string;
  durationMs?: number;
  thinking?: boolean;
};

type ActivityStep = ToolStep | ThinkingStep;

type RenderBlock =
  | {
      kind: 'user';
      id: string;
      anchorId?: string;
      text: string;
      attachments: ResolvedUserAttachment[];
      timestamp?: string;
    }
  | {
      kind: 'assistant';
      id: string;
      anchorId?: string;
      text: string;
      model?: string;
      timestamp?: string;
      durationMs?: number;
      costUsd?: number;
    }
  | { kind: 'activity_group'; id: string; steps: ActivityStep[] }
  | {
      kind: 'subagent';
      id: string;
      subagent: SubagentInfo;
      tools?: SubagentActivity[];
      resultText?: string;
    }
  | {
      kind: 'compaction';
      id: string;
      compact?: CompactionInfo;
      contextCleared?: boolean;
      label?: string;
      summaryText?: string;
    }
  | { kind: 'error'; id: string; text: string };

const NOISE_TOOLS = new Set(['update_steps', 'update_focus']);

function summarizeToolInput(toolName: string, input: unknown): string {
  if (!input || typeof input !== 'object') {
    return typeof input === 'string' ? input.slice(0, 120) : '';
  }
  const obj = input as Record<string, unknown>;
  const pick =
    obj.toolSummary ??
    obj.description ??
    obj.command ??
    obj.CommandLine ??
    obj.file_path ??
    obj.Path ??
    obj.path ??
    obj.pattern ??
    obj.query;
  if (typeof pick === 'string' && pick.trim()) {
    const cleaned = pick.trim();
    if (cleaned.startsWith('/') && cleaned.includes('/')) {
      const parts = cleaned.split('/').filter(Boolean);
      return parts.slice(-2).join('/');
    }
    return cleaned.slice(0, 100);
  }
  return toolName;
}

function formatJson(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value ?? '');
  }
}

function summarizeActivityGroup(steps: ActivityStep[]): {
  headline: string;
  isPending: boolean;
  hasError: boolean;
  errorCount: number;
  lastErrorText: string | null;
} {
  let reads = 0;
  let edits = 0;
  let commands = 0;
  let otherTools = 0;
  let thinkingCount = 0;
  let pendingStep: ToolStep | null = null;
  let errorCount = 0;
  let lastErrorText: string | null = null;

  for (const step of steps) {
    if (step.kind === 'thinking') {
      thinkingCount += 1;
      continue;
    }
    if (step.pending) pendingStep = step;
    if (step.isError) {
      errorCount += 1;
      const detail = (step.outputText ?? '').trim();
      lastErrorText = detail || `${step.name} 执行失败`;
    }
    const lower = step.name.toLowerCase();
    if (NOISE_TOOLS.has(lower)) continue;
    if (lower.includes('read') || lower.includes('grep') || lower.includes('glob') || lower.includes('search') || lower.includes('find')) {
      reads += 1;
    } else if (lower.includes('edit') || lower.includes('write') || lower.includes('patch')) {
      edits += 1;
    } else if (lower.includes('bash') || lower.includes('command') || lower.includes('shell') || lower.includes('exec')) {
      commands += 1;
    } else {
      otherTools += 1;
    }
  }

  const hasError = errorCount > 0;
  const totalRealTools = reads + edits + commands + otherTools;

  if (pendingStep) {
    return {
      headline: `正在执行 ${pendingStep.name} · ${pendingStep.summary}`,
      isPending: true,
      hasError,
      errorCount,
      lastErrorText,
    };
  }

  const parts: string[] = [];
  if (reads > 0) parts.push(`读取 ${reads} 个文件`);
  if (commands > 0) parts.push(`运行 ${commands} 条命令`);
  if (edits > 0) parts.push(`修改 ${edits} 处文件`);
  if (otherTools > 0) parts.push(`${otherTools} 项工具`);

  const errSuffix = errorCount > 0 ? ` · 含 ${errorCount} 项失败` : '';

  if (parts.length > 0) {
    return {
      headline: `已执行 ${totalRealTools} 项操作（${parts.join(' · ')}）${errSuffix}`,
      isPending: false,
      hasError,
      errorCount,
      lastErrorText,
    };
  }

  if (thinkingCount > 0) {
    return {
      headline: thinkingCount > 1 ? `已思考（${thinkingCount} 段）` : '已思考',
      isPending: false,
      hasError,
      errorCount,
      lastErrorText,
    };
  }

  return {
    headline: `已执行 ${steps.length} 项内部步骤${errSuffix}`,
    isPending: false,
    hasError,
    errorCount,
    lastErrorText,
  };
}

function collectUserAttachments(
  msg: NormalizedMessage,
  projectPath?: string | null,
): ResolvedUserAttachment[] {
  const rawList: MessageAttachmentItem[] = [
    ...(Array.isArray(msg.images) ? msg.images : []),
    ...(Array.isArray(msg.files) ? msg.files : []),
    ...(Array.isArray(msg.attachments) ? msg.attachments : []),
  ];
  const out: ResolvedUserAttachment[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < rawList.length; i += 1) {
    const entry = rawList[i];
    if (!entry || typeof entry !== 'object') continue;
    const dedupeKey = entry.path || entry.url || entry.data || '';
    if (!dedupeKey || seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const mime = entry.mimeType || entry.mediaType;
    const mediaKind = getMediaKindFromPath(entry.path || entry.name || entry.url, mime);
    const kind: ResolvedUserAttachment['kind'] = mediaKind ?? 'file';
    const src = resolveAttachmentDisplayUrl(entry, projectPath, { inline: true });
    const downloadSrc = resolveAttachmentDisplayUrl(entry, projectPath, { download: true });
    if (!src && !entry.path) continue;

    out.push({
      id: `${msg.id}-att-${i}`,
      kind,
      src,
      downloadSrc: downloadSrc || src,
      rawPath: entry.path,
      name: entry.name || fileNameFromPath(entry.path || entry.url),
      mimeType: mime,
      size: entry.size,
    });
  }

  return out;
}

function extractToolSaid(outputText?: string, isError?: boolean): string | undefined {
  if (!outputText) return undefined;
  const trimmed = outputText.trim();
  if (!trimmed) return undefined;
  if (isError) {
    return trimmed.split('\n')[0].slice(0, 60);
  }
  const lines = trimmed.split('\n').length;
  if (lines > 1) return `${lines} 行输出`;
  return undefined;
}

function extractThinkingTitle(text: string): string {
  const firstLine = text
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').replace(/^\*\*|\*\*$/g, '').trim())
    .find(Boolean);
  if (!firstLine) return '';
  return firstLine.slice(0, 80);
}

function buildRenderBlocks(
  messages: NormalizedMessage[],
  isBusy: boolean,
  projectPath?: string | null,
): RenderBlock[] {
  const blocks: RenderBlock[] = [];
  const toolRefById = new Map<string, ToolStep>();
  const subagentRefByToolId = new Map<string, Extract<RenderBlock, { kind: 'subagent' }>>();
  let lastUserTimestampMs: number | null = null;

  const pushActivity = (step: ActivityStep) => {
    const prev = blocks[blocks.length - 1];
    if (prev && prev.kind === 'activity_group') {
      prev.steps.push(step);
    } else {
      blocks.push({ kind: 'activity_group', id: `grp-${step.id}`, steps: [step] });
    }
  };

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    const msgTs = Date.parse(msg.timestamp || '');
    const validTs = Number.isFinite(msgTs) ? msgTs : undefined;

    if (msg.compact || msg.contextCleared) {
      blocks.push({
        kind: 'compaction',
        id: msg.id,
        compact: msg.compact,
        contextCleared: msg.contextCleared,
        label: msg.displayText ?? msg.content ?? msg.text,
      });
      continue;
    }

    if (msg.isCompactSummary) {
      const summaryBody = (msg.displayText ?? msg.content ?? msg.text ?? '').trim();
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === 'compaction') {
        prev.summaryText = summaryBody;
      } else if (summaryBody) {
        blocks.push({
          kind: 'compaction',
          id: msg.id,
          compact: { phase: 'done' },
          summaryText: summaryBody,
        });
      }
      continue;
    }

    if (msg.kind === 'tool_use') {
      if (msg.subagent) {
        const subBlock: Extract<RenderBlock, { kind: 'subagent' }> = {
          kind: 'subagent',
          id: msg.id,
          subagent: msg.subagent,
          tools: msg.subagentTools,
          resultText: msg.toolResult?.content,
        };
        blocks.push(subBlock);
        if (msg.toolId) subagentRefByToolId.set(msg.toolId, subBlock);
        continue;
      }

      const name = msg.toolName || 'Tool';
      const outputText = msg.toolResult?.content;
      const isError = msg.toolResult?.isError;
      const step: ToolStep = {
        kind: 'tool',
        id: msg.id,
        name,
        summary: summarizeToolInput(name, msg.toolInput),
        said: extractToolSaid(outputText, isError),
        inputText: formatJson(msg.toolInput),
        outputText,
        isError,
        pending: !msg.toolResult && isBusy,
        durationMs: msg.durationMs ?? msg.usage?.durationMs,
        startedAtMs: validTs,
      };
      pushActivity(step);
      if (msg.toolId) toolRefById.set(msg.toolId, step);
      continue;
    }

    if (msg.kind === 'tool_result') {
      const outputText = msg.toolResult?.content ?? msg.content ?? msg.text ?? '';
      const isError = Boolean(msg.toolResult?.isError ?? msg.isError);
      const subTarget = msg.toolId ? subagentRefByToolId.get(msg.toolId) : undefined;
      if (subTarget) {
        subTarget.resultText = outputText;
        if (subTarget.subagent.status === 'running') {
          subTarget.subagent = {
            ...subTarget.subagent,
            status: isError ? 'failed' : 'completed',
          };
        }
        continue;
      }
      const target = msg.toolId ? toolRefById.get(msg.toolId) : undefined;
      if (target) {
        target.outputText = outputText;
        target.isError = isError;
        target.pending = false;
        target.said = extractToolSaid(outputText, isError);
        if (!target.durationMs && target.startedAtMs && validTs && validTs >= target.startedAtMs) {
          target.durationMs = validTs - target.startedAtMs;
        }
      } else if (isError && outputText.trim()) {
        pushActivity({
          kind: 'tool',
          id: msg.id,
          name: msg.toolName || 'Tool',
          summary: outputText.trim().slice(0, 90),
          said: extractToolSaid(outputText, true),
          inputText: '',
          outputText,
          isError: true,
          pending: false,
        });
      }
      continue;
    }

    if (msg.kind === 'thinking') {
      const text = (msg.content ?? msg.text ?? '').trim();
      if (!text) continue;
      const isLast = i === messages.length - 1;
      pushActivity({
        kind: 'thinking',
        id: msg.id,
        text,
        title: extractThinkingTitle(text),
        durationMs: msg.durationMs,
        thinking: isLast && isBusy,
      });
      continue;
    }

    if (msg.kind === 'error') {
      const text = (msg.content ?? msg.text ?? '发生未知错误').trim();
      blocks.push({ kind: 'error', id: msg.id, text });
      continue;
    }

    if (msg.kind === 'text' || msg.kind === 'stream_delta') {
      const text = msg.displayText ?? msg.content ?? msg.text ?? '';
      const attachments = msg.role === 'user' ? collectUserAttachments(msg, projectPath) : [];
      if (!text.trim() && attachments.length === 0) continue;

      if (msg.role === 'user') {
        lastUserTimestampMs = validTs ?? null;
        blocks.push({
          kind: 'user',
          id: msg.id,
          anchorId: msg.transcriptAnchorId,
          text,
          attachments,
          timestamp: msg.timestamp,
        });
      } else {
        const prev = blocks[blocks.length - 1];
        if (prev && prev.kind === 'assistant' && msg.kind === 'stream_delta') {
          prev.text += text;
        } else {
          const turnDuration =
            msg.durationMs ??
            (lastUserTimestampMs && validTs && validTs > lastUserTimestampMs
              ? validTs - lastUserTimestampMs
              : undefined);
          blocks.push({
            kind: 'assistant',
            id: msg.id,
            anchorId: msg.transcriptAnchorId,
            text,
            model: msg.model,
            timestamp: msg.timestamp,
            durationMs: turnDuration,
            costUsd: typeof msg.costUsd === 'number' ? msg.costUsd : undefined,
          });
        }
      }
    }
  }

  return blocks;
}

function SingleToolRow({ step, rail = true }: { step: ToolStep; rail?: boolean }) {
  const [open, setOpen] = useState(false);
  const status = step.pending ? 'running' : step.isError ? 'error' : 'done';
  const durationLabel = formatDurationSpan(step.durationMs);

  return (
    <div className="k-rail-item">
      <div className="k-step" data-rail={rail ? 'true' : 'false'} data-open={open ? 'true' : 'false'} data-status={status}>
        {rail && <i className="k-step__dot" />}
        <button
          type="button"
          className="k-step__head"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {!rail && (
            <ChevronRight
              size={12}
              className="k-step__chevron"
              style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 140ms ease' }}
            />
          )}
          <span className="k-step__icon">
            {step.pending ? (
              <Loader2 size={13} className="k-spin" style={{ color: 'var(--thread-fox)' }} />
            ) : step.isError ? (
              <AlertCircle size={13} style={{ color: 'var(--danger)' }} />
            ) : (
              <Terminal size={13} />
            )}
          </span>
          <span className="k-step__name">{step.name}</span>
          {step.summary && step.summary !== step.name && (
            <span className="k-step__summary">{step.summary}</span>
          )}
          {step.said && <span className="k-step__said">{step.said}</span>}
          {durationLabel && <span className="k-step__time">{durationLabel}</span>}
          {rail && (
            open ? (
              <ChevronUp size={12} className="k-step__chevron" />
            ) : (
              <ChevronDown size={12} className="k-step__chevron" />
            )
          )}
        </button>
      </div>

      {open && (
        <div className="k-step__body" data-rail={rail ? 'true' : 'false'}>
          {step.inputText && (
            <>
              <div className="k-step__body-label">输入参数</div>
              <pre className="k-step__body-pre">{step.inputText}</pre>
            </>
          )}
          {step.outputText !== undefined && (
            <>
              <div className="k-step__body-label" style={{ marginTop: step.inputText ? 10 : 0 }}>
                输出
              </div>
              <pre
                className="k-step__body-pre"
                style={{ color: step.isError ? 'var(--danger)' : undefined }}
              >
                {step.outputText.slice(0, 4000)}
              </pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function SingleThinkingRow({ step, rail = true }: { step: ThinkingStep; rail?: boolean }) {
  const [open, setOpen] = useState(false);
  const durationLabel = formatDurationSpan(step.durationMs);

  return (
    <div className="k-rail-item">
      <div
        className="k-step"
        data-rail={rail ? 'true' : 'false'}
        data-thinking={step.thinking ? 'true' : 'false'}
      >
        {rail && <i className="k-step__dot" />}
        <button
          type="button"
          className="k-step__head"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {!rail && (
            <ChevronRight
              size={12}
              className="k-step__chevron"
              style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 140ms ease' }}
            />
          )}
          <span className="k-step__icon">
            <Brain size={13} />
          </span>
          <span className="k-step__name">{step.thinking ? '思考中' : '思考过程'}</span>
          {step.title && <span className="k-step__summary">{step.title}</span>}
          {durationLabel && <span className="k-step__time">{durationLabel}</span>}
          {rail && (
            open ? (
              <ChevronUp size={12} className="k-step__chevron" />
            ) : (
              <ChevronDown size={12} className="k-step__chevron" />
            )
          )}
        </button>
      </div>
      {open && (
        <div className="k-step__body" data-rail={rail ? 'true' : 'false'}>
          <pre className="k-step__body-pre k-step__body-pre--prose">{step.text}</pre>
        </div>
      )}
    </div>
  );
}

/**
 * Kettu 0.1.108 timeline-rail activity group: single step renders directly on
 * the rail; multiple steps collapse cleanly behind a rail-aligned summary line
 * with live orange halo while running, expanding into a vertical timeline rail.
 */
function CollapsedActivityGroup({
  steps,
  isTailError,
}: {
  steps: ActivityStep[];
  isTailError?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const { headline, isPending, hasError, lastErrorText } = useMemo(
    () => summarizeActivityGroup(steps),
    [steps],
  );

  if (steps.length === 1) {
    const only = steps[0];
    return (
      <div className="k-activity-group k-activity-group--single">
        {only.kind === 'thinking' ? (
          <SingleThinkingRow step={only} rail />
        ) : (
          <SingleToolRow step={only} rail />
        )}
      </div>
    );
  }

  const groupStatus = isPending ? 'running' : hasError ? 'error' : 'done';

  return (
    <div className="k-activity-group">
      <div className="k-step" data-rail="true" data-status={groupStatus}>
        <i className="k-step__dot" />
        <button
          type="button"
          className="k-step__head"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <span className="k-step__icon">
            {isPending ? (
              <Loader2 size={13} className="k-spin" style={{ color: 'var(--thread-fox)' }} />
            ) : hasError ? (
              <AlertCircle size={13} style={{ color: 'var(--danger)' }} />
            ) : (
              <Layers size={13} />
            )}
          </span>
          <span
            className="k-step__name"
            style={hasError ? { color: 'var(--danger)' } : undefined}
          >
            {headline}
          </span>
          {expanded ? (
            <ChevronUp size={12} className="k-step__chevron" />
          ) : (
            <ChevronDown size={12} className="k-step__chevron" />
          )}
        </button>
      </div>

      {isTailError && !expanded && lastErrorText && (
        <div className="k-msg-error" style={{ marginTop: 6, marginLeft: 16, fontSize: 12.5 }}>
          {lastErrorText.slice(0, 260)}
        </div>
      )}

      {expanded && (
        <div className="k-activity-group__rail">
          {steps.map((step) =>
            step.kind === 'thinking' ? (
              <SingleThinkingRow key={step.id} step={step} rail />
            ) : (
              <SingleToolRow key={step.id} step={step} rail />
            ),
          )}
        </div>
      )}
    </div>
  );
}

function CopyReplyButton({ text, size = 14 }: { text: string; size?: number }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="k-footer-btn"
      title={copied ? '已复制' : '复制'}
      aria-label={copied ? '已复制' : '复制'}
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? <Check size={size} /> : <Copy size={size} />}
    </button>
  );
}

const SCROLL_EDGE_THRESHOLD = 40;
const TOP_LOAD_THRESHOLD = 160;
const MAX_INITIAL_AUTO_FILL_PAGES = 3;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
const UPWARD_SCROLL_KEYS = new Set(['ArrowUp', 'PageUp', 'Home']);

export function ThreadView({
  sessionId,
  projectId,
  projectPath,
  sendSeq,
  messages,
  hasMoreMessages = false,
  totalMessages = 0,
  isLoadingOlder = false,
  onLoadOlder,
  streamingText,
  streamingMetrics,
  pendingApprovals,
  workingChanges,
  sideQuestions = [],
  sideDrawerOpen = false,
  isBusy,
  isLoading,
  onResolveApproval,
  onForkFromMessage,
  onEditMessage,
  onAskSideQuestion,
  onDismissSideQuestion,
  onCloseSideDrawer,
  onReviewChanges,
  onRefreshChanges,
  onNotify,
}: {
  sessionId: string;
  projectId?: string | null;
  projectPath?: string | null;
  sendSeq: number;
  messages: NormalizedMessage[];
  hasMoreMessages?: boolean;
  totalMessages?: number;
  isLoadingOlder?: boolean;
  onLoadOlder?: () => Promise<boolean> | void;
  streamingText: string;
  streamingMetrics?: StreamingMetrics;
  pendingApprovals: PendingApproval[];
  workingChanges?: WorkingChangesSummary | null;
  sideQuestions?: SideQuestionItem[];
  sideDrawerOpen?: boolean;
  isBusy: boolean;
  isLoading: boolean;
  onResolveApproval: (requestId: string, allow: boolean, rememberEntry?: unknown) => void;
  onForkFromMessage?: (anchorId?: string) => void;
  onEditMessage?: (messageId: string, nextContent: string) => void;
  onAskSideQuestion?: (question: string) => void;
  onDismissSideQuestion?: (id: string) => void;
  onCloseSideDrawer?: () => void;
  onReviewChanges?: () => void;
  onRefreshChanges?: () => Promise<void> | void;
  onNotify?: (msg: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const followBottomRef = useRef(true);
  const prevScrollTopRef = useRef(0);
  const programmaticScrollRef = useRef(false);
  const prependAnchorRef = useRef<{ prevScrollHeight: number; prevScrollTop: number } | null>(null);
  const loadingOlderLocalRef = useRef(false);
  const autoFillPagesRef = useRef(0);
  const lastSendSeqRef = useRef(sendSeq);
  const initializedSessionRef = useRef<string | null>(null);
  const rafRef = useRef<number | null>(null);
  const [showJump, setShowJump] = useState(false);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const [sideDraft, setSideDraft] = useState('');
  const [viewerState, setViewerState] = useState<{ items: ViewerMediaItem[]; index: number } | null>(null);
  const blocks = useMemo(
    () => buildRenderBlocks(messages, isBusy, projectPath),
    [messages, isBusy, projectPath],
  );

  // Build gallery list of viewable media (images + videos) across user attachments in this thread
  const threadAttachmentGallery = useMemo<ViewerMediaItem[]>(() => {
    const gallery: ViewerMediaItem[] = [];
    for (const block of blocks) {
      if (block.kind !== 'user') continue;
      for (const att of block.attachments) {
        if (att.kind === 'image' || att.kind === 'video') {
          gallery.push({
            id: att.id,
            kind: att.kind,
            src: att.src,
            rawPath: att.rawPath,
            alt: att.name,
            name: att.name,
            mimeType: att.mimeType,
            size: att.size,
          });
        }
      }
    }
    return gallery;
  }, [blocks]);

  const threadAttachmentGalleryRef = useRef<ViewerMediaItem[]>(threadAttachmentGallery);
  useEffect(() => {
    threadAttachmentGalleryRef.current = threadAttachmentGallery;
  }, [threadAttachmentGallery]);

  const handleOpenMedia: MediaOpenHandler = useCallback((item, groupItems) => {
    if (groupItems && groupItems.length > 0) {
      const idx = groupItems.findIndex((x) => x.id === item.id || x.src === item.src);
      setViewerState({ items: groupItems, index: idx >= 0 ? idx : 0 });
      return;
    }
    // If the opened item is part of thread attachments, allow gallery navigation across them
    const gallery = threadAttachmentGalleryRef.current;
    const existingIdx = gallery.findIndex(
      (x) => x.id === item.id || (x.src && x.src === item.src),
    );
    if (existingIdx >= 0) {
      const merged = gallery.map((x, idx) =>
        idx === existingIdx ? { ...x, ...item } : x,
      );
      setViewerState({ items: merged, index: existingIdx });
      return;
    }
    setViewerState({ items: [item], index: 0 });
  }, []);

  const cancelScheduledFollowScroll = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const scrollToEnd = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = scrollRef.current;
    if (!el) return;
    programmaticScrollRef.current = true;
    if (behavior === 'smooth') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    prevScrollTopRef.current = el.scrollTop;
    window.requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
      if (scrollRef.current) {
        prevScrollTopRef.current = scrollRef.current.scrollTop;
      }
    });
  }, []);

  const scheduleFollowScroll = useCallback(() => {
    if (!followBottomRef.current) return;
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      if (followBottomRef.current) {
        scrollToEnd('auto');
      }
    });
  }, [scrollToEnd]);

  const triggerLoadOlder = useCallback(
    (keepAtBottom = false) => {
      if (!onLoadOlder || !hasMoreMessages || isLoadingOlder || loadingOlderLocalRef.current) return;
      const el = scrollRef.current;
      loadingOlderLocalRef.current = true;
      if (!keepAtBottom && el) {
        followBottomRef.current = false;
        cancelScheduledFollowScroll();
        prependAnchorRef.current = {
          prevScrollHeight: el.scrollHeight,
          prevScrollTop: el.scrollTop,
        };
      } else {
        prependAnchorRef.current = null;
      }
      void Promise.resolve(onLoadOlder())
        .then((didLoad) => {
          if (didLoad === false) {
            prependAnchorRef.current = null;
          }
        })
        .finally(() => {
          loadingOlderLocalRef.current = false;
        });
    },
    [cancelScheduledFollowScroll, hasMoreMessages, isLoadingOlder, onLoadOlder],
  );

  // Reset sticky follow state when switching to a different session.
  useLayoutEffect(() => {
    followBottomRef.current = true;
    prevScrollTopRef.current = 0;
    prependAnchorRef.current = null;
    loadingOlderLocalRef.current = false;
    autoFillPagesRef.current = 0;
    initializedSessionRef.current = null;
    setShowJump(false);
    scrollToEnd('auto');
  }, [sessionId, scrollToEnd]);

  // Preserve reading position without jumping when older history is prepended.
  useLayoutEffect(() => {
    const anchor = prependAnchorRef.current;
    const el = scrollRef.current;
    if (!anchor || !el) return;
    const delta = el.scrollHeight - anchor.prevScrollHeight;
    if (delta > 0) {
      programmaticScrollRef.current = true;
      el.scrollTop = anchor.prevScrollTop + delta;
      prevScrollTopRef.current = el.scrollTop;
      window.requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
        if (scrollRef.current) {
          prevScrollTopRef.current = scrollRef.current.scrollTop;
        }
      });
    }
    prependAnchorRef.current = null;
  }, [blocks.length, messages.length]);

  // Land at the bottom immediately once initial history finishes painting.
  useLayoutEffect(() => {
    if (isLoading || blocks.length === 0) return;
    if (initializedSessionRef.current === sessionId) return;
    initializedSessionRef.current = sessionId;
    followBottomRef.current = true;
    setShowJump(false);
    scrollToEnd('auto');
    scheduleFollowScroll();
  }, [sessionId, isLoading, blocks.length, scrollToEnd, scheduleFollowScroll]);

  // Auto-fetch a couple of older pages when tool collapsing makes initial content shorter than viewport.
  useEffect(() => {
    if (isLoading || isLoadingOlder || !hasMoreMessages || !onLoadOlder) return;
    if (initializedSessionRef.current !== sessionId) return;
    if (!followBottomRef.current || autoFillPagesRef.current >= MAX_INITIAL_AUTO_FILL_PAGES) return;
    const el = scrollRef.current;
    if (!el) return;
    if (el.scrollHeight <= el.clientHeight + 48) {
      autoFillPagesRef.current += 1;
      triggerLoadOlder(true);
    }
  }, [blocks.length, hasMoreMessages, isLoading, isLoadingOlder, onLoadOlder, sessionId, triggerLoadOlder]);

  // Kettu j_e pattern: unconditionally re-engage followBottom & jump to end on every user send.
  useLayoutEffect(() => {
    if (sendSeq === lastSendSeqRef.current) return;
    lastSendSeqRef.current = sendSeq;
    followBottomRef.current = true;
    prependAnchorRef.current = null;
    setShowJump(false);
    scrollToEnd('auto');
    scheduleFollowScroll();
  }, [sendSeq, scrollToEnd, scheduleFollowScroll]);

  // Keep pinned to bottom whenever content column grows while followBottom is active
  // (streaming text, new blocks, expanded tools, loaded images, approval cards).
  useEffect(() => {
    const col = contentRef.current;
    if (!col || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (followBottomRef.current) {
        scheduleFollowScroll();
      }
    });
    ro.observe(col);
    return () => {
      ro.disconnect();
      cancelScheduledFollowScroll();
    };
  }, [cancelScheduledFollowScroll, scheduleFollowScroll]);

  // Also trigger follow scroll on message/stream/approval updates.
  useEffect(() => {
    if (followBottomRef.current) {
      scheduleFollowScroll();
    }
  }, [blocks.length, streamingText, pendingApprovals.length, isBusy, scheduleFollowScroll]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const currentTop = el.scrollTop;
    if (programmaticScrollRef.current) {
      prevScrollTopRef.current = currentTop;
      return;
    }
    const scrollingUp = currentTop < prevScrollTopRef.current - 1;
    prevScrollTopRef.current = currentTop;

    const distFromBottom = el.scrollHeight - currentTop - el.clientHeight;
    if (scrollingUp) {
      followBottomRef.current = false;
      cancelScheduledFollowScroll();
    }

    if (distFromBottom <= SCROLL_EDGE_THRESHOLD && !scrollingUp) {
      followBottomRef.current = true;
      setShowJump(false);
    } else if (distFromBottom > SCROLL_EDGE_THRESHOLD) {
      followBottomRef.current = false;
      setShowJump(true);
    }

    if (
      scrollingUp &&
      currentTop <= TOP_LOAD_THRESHOLD &&
      hasMoreMessages &&
      !isLoadingOlder &&
      initializedSessionRef.current === sessionId
    ) {
      triggerLoadOlder(false);
    }
  }, [cancelScheduledFollowScroll, hasMoreMessages, isLoadingOlder, sessionId, triggerLoadOlder]);

  const handleJumpToBottom = useCallback(() => {
    followBottomRef.current = true;
    prependAnchorRef.current = null;
    setShowJump(false);
    scrollToEnd('smooth');
  }, [scrollToEnd]);

  return (
    <div className="k-thread-wrap">
      {sideDrawerOpen && (
        <div className="k-side-q-drawer">
          <div className="k-side-q-drawer__head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 550 }}>
              <MessageSquarePlus size={14} style={{ color: 'var(--accent)' }} />
              旁路小问（不打断当前主任务）
            </span>
            <button type="button" className="k-icon-btn" title="关闭" onClick={onCloseSideDrawer}>
              <X size={14} />
            </button>
          </div>
          {sideQuestions.length > 0 && (
            <div className="k-side-q-drawer__list">
              {sideQuestions.map((sq) => (
                <div key={sq.id} className="k-side-q-card">
                  <div className="k-side-q-card__q">
                    <span>问：{sq.question}</span>
                    {onDismissSideQuestion && (
                      <button
                        type="button"
                        className="k-row-tool"
                        title="关闭此条旁路问答"
                        onClick={() => onDismissSideQuestion(sq.id)}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>
                  <div className="k-side-q-card__a">
                    {sq.status === 'running' && !sq.answer ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--faint)' }}>
                        <Loader2 size={12} className="k-spin" /> 思考中…
                      </span>
                    ) : sq.status === 'error' ? (
                      <span style={{ color: 'var(--danger)' }}>{sq.error || '旁路问答失败'}</span>
                    ) : (
                      <MarkdownRenderer
                        content={sq.answer || '（暂无回答）'}
                        projectPath={projectPath}
                        streaming={sq.status === 'running'}
                        onOpenMedia={handleOpenMedia}
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
          <form
            className="k-side-q-drawer__form"
            onSubmit={(e) => {
              e.preventDefault();
              const q = sideDraft.trim();
              if (!q || !onAskSideQuestion) return;
              onAskSideQuestion(q);
              setSideDraft('');
            }}
          >
            <input
              type="text"
              className="k-side-q-drawer__input"
              value={sideDraft}
              placeholder="基于当前对话顺手问一个问题，不干扰正在执行的任务…"
              onChange={(e) => setSideDraft(e.target.value)}
            />
            <button type="submit" className="k-btn k-btn--primary" disabled={!sideDraft.trim()}>
              <Send size={12} /> 提问
            </button>
          </form>
        </div>
      )}

      <div
        ref={scrollRef}
        className="k-thread"
        onScroll={handleScroll}
        onWheel={(e) => {
          if (e.deltaY < 0) {
            followBottomRef.current = false;
            cancelScheduledFollowScroll();
            const el = scrollRef.current;
            if (
              el &&
              hasMoreMessages &&
              !isLoadingOlder &&
              (el.scrollTop <= TOP_LOAD_THRESHOLD || el.scrollHeight <= el.clientHeight + 8)
            ) {
              triggerLoadOlder(false);
            }
          }
        }}
        onKeyDown={(e) => {
          if (UPWARD_SCROLL_KEYS.has(e.key)) {
            followBottomRef.current = false;
            cancelScheduledFollowScroll();
            const el = scrollRef.current;
            if (el && hasMoreMessages && !isLoadingOlder && el.scrollTop <= TOP_LOAD_THRESHOLD) {
              triggerLoadOlder(false);
            }
          } else if (SCROLL_KEYS.has(e.key)) {
            const el = scrollRef.current;
            if (el && el.scrollHeight - el.scrollTop - el.clientHeight > SCROLL_EDGE_THRESHOLD) {
              followBottomRef.current = false;
            }
          }
        }}
      >
        <div ref={contentRef} className="k-thread__col">
        {isLoadingOlder && (
          <div className="k-load-older-wrap">
            <span className="k-load-older k-load-older--loading">
              <Loader2 size={12.5} className="k-spin" />
              正在加载更早的消息…
            </span>
          </div>
        )}

        {!isLoadingOlder && hasMoreMessages && !isLoading && blocks.length > 0 && (
          <div className="k-load-older-wrap">
            <button
              type="button"
              className="k-load-older"
              onClick={() => triggerLoadOlder(false)}
            >
              加载更早的消息
              {totalMessages > messages.length ? `（已加载 ${messages.length} / ${totalMessages} 条）` : ''}
            </button>
          </div>
        )}
        {isLoading && blocks.length === 0 && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '60px 0', color: 'var(--faint)' }}>
            <Loader2 size={15} className="k-spin" />
            <span>正在加载历史对话…</span>
          </div>
        )}

        {!isLoading && blocks.length === 0 && !streamingText && (
          <div style={{ padding: '72px 0', textAlign: 'center', color: 'var(--faint)', fontSize: 13.5 }}>
            对话已就绪，在下方输入你的指令开始协作。
          </div>
        )}

        {blocks.map((block, blockIdx) => {
          if (block.kind === 'user') {
            const rawText = block.text.trim();
            if (rawText.startsWith('[Airhelm 后台任务完成回执')) {
              const taskLine =
                rawText
                  .split('\n')
                  .find((l) => l.startsWith('- 任务：'))
                  ?.replace(/^- 任务：/, '') || '后台任务已完成';
              const statusLine =
                rawText
                  .split('\n')
                  .find((l) => l.startsWith('- 状态：'))
                  ?.replace(/^- 状态：/, '') || '';
              return (
                <div key={block.id} className="k-bot-receipt-divider">
                  <span className="k-bot-receipt-divider__dot" />
                  <span>
                    后台任务回执：{taskLine}
                    {statusLine ? ` · ${statusLine}` : ''}
                  </span>
                </div>
              );
            }
            const cleanUserText = block.text
              .replace(/^<airhelm-bot-context>[\s\S]*?<\/airhelm-bot-context>\s*/i, '')
              .replace(/^<BOT_ROLE[\s\S]*?<\/BOT_ROLE>\s*(?:<BOT_WORK_CONTEXT[\s\S]*?<\/BOT_WORK_CONTEXT>\s*)?/i, '');
            const isEditing = editingMsgId === block.id;
            const canEdit = Boolean(onEditMessage && !block.id.startsWith('local-') && !isBusy);
            return (
              <div key={block.id} className="k-msg-user">
                <div className="k-msg-user__wrap">
                  {isEditing ? (
                    <div className="k-msg-edit-box">
                      <textarea
                        className="k-msg-edit-box__ta"
                        value={editingDraft}
                        rows={3}
                        autoFocus
                        onChange={(e) => setEditingDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            setEditingMsgId(null);
                          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                            const next = editingDraft.trim();
                            if (next && onEditMessage) {
                              onEditMessage(block.id, next);
                              setEditingMsgId(null);
                            }
                          }
                        }}
                      />
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 6 }}>
                        <button
                          type="button"
                          className="k-btn k-btn--outline"
                          onClick={() => setEditingMsgId(null)}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="k-btn k-btn--primary"
                          disabled={!editingDraft.trim()}
                          onClick={() => {
                            const next = editingDraft.trim();
                            if (next && onEditMessage) {
                              onEditMessage(block.id, next);
                              setEditingMsgId(null);
                            }
                          }}
                        >
                          保存并从此处重跑
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="k-msg-user__bubble">
                        {block.attachments.length > 0 && (() => {
                          const userImages = block.attachments.filter((a) => a.kind === 'image');
                          const userVideos = block.attachments.filter((a) => a.kind === 'video');
                          const userAudios = block.attachments.filter((a) => a.kind === 'audio');
                          const userFiles = block.attachments.filter((a) => a.kind === 'file');

                          return (
                            <div
                              className="k-user-attachments"
                              style={{ marginBottom: cleanUserText ? 8 : 0 }}
                            >
                              {userImages.length >= 2 ? (
                                <LocalImageGrid
                                  items={userImages.map((img) => ({
                                    src: img.src,
                                    rawPath: img.rawPath,
                                    alt: img.name,
                                    mimeType: img.mimeType,
                                  }))}
                                  projectPath={projectPath}
                                  onOpenMedia={handleOpenMedia}
                                />
                              ) : (
                                userImages.map((img) => (
                                  <LocalImageCard
                                    key={img.id}
                                    src={img.src}
                                    rawPath={img.rawPath}
                                    alt={img.name}
                                    mimeType={img.mimeType}
                                    projectPath={projectPath}
                                    compact
                                    onOpenMedia={handleOpenMedia}
                                  />
                                ))
                              )}

                              {userVideos.map((vid) => (
                                <LocalVideoCard
                                  key={vid.id}
                                  src={vid.src}
                                  rawPath={vid.rawPath}
                                  title={vid.name}
                                  mimeType={vid.mimeType}
                                  size={vid.size}
                                  projectPath={projectPath}
                                  onOpenMedia={handleOpenMedia}
                                />
                              ))}

                              {userAudios.map((aud) => (
                                <LocalAudioCard
                                  key={aud.id}
                                  src={aud.src}
                                  rawPath={aud.rawPath}
                                  title={aud.name}
                                  size={aud.size}
                                  projectPath={projectPath}
                                />
                              ))}

                              {userFiles.length > 0 && (
                                <div className="k-user-file-chips">
                                  {userFiles.map((file) => {
                                    const ipc = getDesktopIPC();
                                    return (
                                      <div key={file.id} className="k-user-file-chip" title={file.rawPath || file.name}>
                                        <FileIcon size={13} style={{ flex: 'none', color: 'var(--accent)' }} />
                                        <span className="k-user-file-chip__name">{file.name}</span>
                                        {file.size !== undefined && file.size > 0 && (
                                          <span className="k-user-file-chip__size">
                                            {formatFileSize(file.size)}
                                          </span>
                                        )}
                                        {file.rawPath && ipc?.showInFolder && (
                                          <button
                                            type="button"
                                            className="k-user-file-chip__btn"
                                            onClick={() => void ipc.showInFolder?.(file.rawPath!)}
                                            title="在访达中显示"
                                          >
                                            <FolderOpen size={11.5} />
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          className="k-user-file-chip__btn"
                                          onClick={() => {
                                            if (file.rawPath && ipc?.openFile) {
                                              void ipc.openFile(file.rawPath);
                                            } else if (file.downloadSrc) {
                                              triggerDownload(file.downloadSrc, file.name);
                                            }
                                          }}
                                          title={file.rawPath && ipc?.openFile ? '打开文件' : '下载文件'}
                                        >
                                          {file.rawPath && ipc?.openFile ? (
                                            <ExternalLink size={11.5} />
                                          ) : (
                                            <Download size={11.5} />
                                          )}
                                        </button>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                        {cleanUserText}
                      </div>
                      <div className="k-msg-user__row">
                        <span className="k-msg-user__meta">
                          {block.timestamp && (
                            <span className="k-msg-user__at">{formatRelativeAgo(block.timestamp)}</span>
                          )}
                          {canEdit && (
                            <button
                              type="button"
                              className="k-footer-btn"
                              title="编辑此消息并从此处重新执行"
                              aria-label="编辑消息"
                              onClick={() => {
                                setEditingMsgId(block.id);
                                setEditingDraft(cleanUserText);
                              }}
                            >
                              <Pencil size={13} />
                            </button>
                          )}
                          {cleanUserText && <CopyReplyButton text={cleanUserText} size={13} />}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              </div>
            );
          }

          if (block.kind === 'compaction') {
            return (
              <CompactionDivider
                key={block.id}
                compact={block.compact}
                contextCleared={block.contextCleared}
                label={block.label}
                summaryText={block.summaryText}
              />
            );
          }

          if (block.kind === 'subagent') {
            return (
              <SubagentCard
                key={block.id}
                subagent={block.subagent}
                tools={block.tools}
                resultText={block.resultText}
              />
            );
          }

          if (block.kind === 'activity_group') {
            const isTail = blockIdx === blocks.length - 1 && !isBusy && !streamingText;
            return (
              <CollapsedActivityGroup
                key={block.id}
                steps={block.steps}
                isTailError={isTail}
              />
            );
          }

          if (block.kind === 'error') {
            return (
              <div key={block.id} className="k-msg-error">
                {block.text}
              </div>
            );
          }

          const isLastAssistant = blockIdx === blocks.length - 1 && !streamingText;
          const agoText = formatRelativeAgo(block.timestamp);
          const tookText = formatDurationSpan(block.durationMs);
          return (
            <div key={block.id} className="k-msg-assistant">
              <MarkdownRenderer
                content={block.text}
                projectPath={projectPath}
                streaming={false}
                onOpenMedia={handleOpenMedia}
              />
              <div className="k-msg-footer" data-shown={isLastAssistant ? 'true' : 'false'}>
                <CopyReplyButton text={block.text} size={14} />
                {onForkFromMessage && (
                  <button
                    type="button"
                    className="k-footer-btn"
                    title="从这条回复分叉为新会话 (Fork)"
                    aria-label="分叉会话"
                    onClick={() =>
                      onForkFromMessage(
                        block.anchorId || (block.id.startsWith('local-') ? undefined : block.id),
                      )
                    }
                  >
                    <GitFork size={14} />
                  </button>
                )}
                <span className="k-msg-footer__meta">
                  {agoText && <span>{agoText}</span>}
                  {tookText && <span>· {tookText}</span>}
                  {block.model && <span>· {block.model}</span>}
                  {block.costUsd !== undefined && block.costUsd > 0 && (
                    <span>· ${block.costUsd.toFixed(4)}</span>
                  )}
                </span>
              </div>
            </div>
          );
        })}

        {streamingText && (
          <div className="k-msg-assistant">
            <MarkdownRenderer
              content={streamingText}
              projectPath={projectPath}
              streaming
              onOpenMedia={handleOpenMedia}
            />
          </div>
        )}

        {pendingApprovals.map((req) => (
          <div key={req.requestId} className="k-approval">
            <div className="k-approval__head">
              <div className="k-approval__title">
                <ShieldAlert size={15} />
                <span>请求执行工具：{req.toolName}</span>
              </div>
              <div className="k-approval__actions">
                <button
                  type="button"
                  className="k-btn k-btn--outline"
                  onClick={() => onResolveApproval(req.requestId, false)}
                >
                  <X size={13} /> 拒绝
                </button>
                <button
                  type="button"
                  className="k-btn k-btn--outline"
                  title="允许本次及本会话后续所有工具调用，不再重复弹窗"
                  onClick={() => onResolveApproval(req.requestId, true, '*')}
                >
                  本会话始终允许
                </button>
                <button
                  type="button"
                  className="k-btn k-btn--primary"
                  onClick={() => onResolveApproval(req.requestId, true)}
                >
                  <Check size={13} /> 允许执行
                </button>
              </div>
            </div>
            {req.reason && <div style={{ fontSize: 12.5, color: 'var(--row)' }}>{req.reason}</div>}
            {req.input !== undefined && (
              <pre
                style={{
                  margin: 0,
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'var(--bg-surface)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 12,
                  maxHeight: 160,
                  overflow: 'auto',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {formatJson(req.input)}
              </pre>
            )}
          </div>
        ))}

        {!isBusy && projectId && workingChanges && workingChanges.isRepo && workingChanges.files.length > 0 && (
          <ChangesSummaryCard
            projectId={projectId}
            summary={workingChanges}
            onReviewChanges={onReviewChanges}
            onRefreshChanges={onRefreshChanges}
            onNotify={onNotify}
          />
        )}

        {(isBusy || pendingApprovals.length > 0) && (
          <WorkingStatusLine
            waiting={pendingApprovals.length > 0}
            waitingLabel={
              pendingApprovals.length > 0
                ? `等待确认工具：${pendingApprovals[0].toolName}`
                : undefined
            }
            metrics={
              streamingMetrics ?? {
                startedAt: null,
                lastChunkAt: null,
                tokensPerSec: null,
                outputTokens: null,
                label: '正在处理中…',
              }
            }
          />
        )}
        </div>
      </div>

      {showJump && (
        <FloatingLatestBall
          mark={
            pendingApprovals.length > 0
              ? 'waiting'
              : isBusy
                ? 'running'
                : blocks[blocks.length - 1]?.kind === 'error'
                  ? 'failed'
                  : 'idle'
          }
          onClick={handleJumpToBottom}
        />
      )}

      {viewerState && (
        <MediaViewer
          items={viewerState.items}
          index={viewerState.index}
          projectPath={projectPath}
          onIndexChange={(nextIndex) =>
            setViewerState((prev) => (prev ? { ...prev, index: nextIndex } : null))
          }
          onClose={() => setViewerState(null)}
        />
      )}
    </div>
  );
}
