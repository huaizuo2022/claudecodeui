import type { ChatMessage, TurnPhase, TurnPhaseSnapshot } from '@/shared/types';

const SCROLLER_SELECTOR = '[data-slot="message-scroller-viewport"]';
const STICKY_GROUP_SELECTOR = '.k-tcc-group[data-open="true"][data-sticky="true"]';
const MAX_THOUGHT_TITLE_CHARS = 96;
const ANCHOR_MARGIN_PX = 12;
const TURN_SCAN_LIMIT = 64;

const READ_TOOLS = new Set(['Read', 'View', 'NotebookRead', 'ListDir', 'LS']);
const SEARCH_TOOLS = new Set(['Grep', 'Glob', 'Search', 'WebSearch', 'FindFiles', 'Ripgrep']);
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'ApplyPatch', 'NotebookEdit', 'DeleteFile', 'MoveFile']);
const EXECUTE_TOOLS = new Set(['Bash', 'RunCommand', 'Shell', 'Terminal', 'Command']);
const FETCH_TOOLS = new Set(['WebFetch', 'Fetch', 'HttpRequest', 'ReadUrl']);

/**
 * Extracts a concise single-line semantic title from the start of a reasoning
 * markdown block, mirroring Kettu's thought-title parser (`el`).
 */
export function extractThoughtTitle(markdown: string | null | undefined): string | null {
  if (typeof markdown !== 'string') return null;
  const trimmed = markdown.trimStart();
  if (!trimmed) return null;

  const lines = trimmed.split(/\r?\n/);
  for (const rawLine of lines) {
    const cleaned = rawLine
      .trim()
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s+/, '')
      .replace(/^(?:[-*+]|\d+\.)\s+/, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();

    if (!cleaned) continue;
    if (cleaned.length <= MAX_THOUGHT_TITLE_CHARS) {
      return cleaned;
    }
    return `${cleaned.slice(0, MAX_THOUGHT_TITLE_CHARS - 1).trimEnd()}…`;
  }

  return null;
}

/**
 * Estimates token count from reasoning text (CJK characters ~1.4 chars/token,
 * Latin/ASCII ~4 chars/token) so mobile status rows can reflect active thinking
 * volume even when providers omit explicit `thinkingTokens`.
 */
export function estimateThinkingTokens(markdown: string | null | undefined): number {
  if (typeof markdown !== 'string' || !markdown.trim()) return 0;
  let cjkChars = 0;
  let otherChars = 0;
  for (let index = 0; index < markdown.length; index += 1) {
    const code = markdown.charCodeAt(index);
    if (code >= 0x3000 && code <= 0x9fff) {
      cjkChars += 1;
    } else if (code > 32) {
      otherChars += 1;
    }
  }
  return Math.max(1, Math.round(cjkChars / 1.4 + otherChars / 4));
}

/** Maps a tool name to Kettu's coarse turn phase bucket for dot-matrix animations. */
export function classifyToolPhase(toolName: string | undefined): TurnPhase {
  if (!toolName) return 'working';
  if (READ_TOOLS.has(toolName)) return 'read';
  if (SEARCH_TOOLS.has(toolName)) return 'search';
  if (EDIT_TOOLS.has(toolName)) return 'edit';
  if (EXECUTE_TOOLS.has(toolName)) return 'execute';
  if (FETCH_TOOLS.has(toolName)) return 'fetch';
  const lower = toolName.toLowerCase();
  if (lower.includes('read') || lower.includes('view')) return 'read';
  if (lower.includes('grep') || lower.includes('glob') || lower.includes('search') || lower.includes('find')) return 'search';
  if (lower.includes('edit') || lower.includes('write') || lower.includes('patch')) return 'edit';
  if (lower.includes('bash') || lower.includes('exec') || lower.includes('shell') || lower.includes('command')) return 'execute';
  if (lower.includes('fetch') || lower.includes('http') || lower.includes('url')) return 'fetch';
  return 'working';
}

/**
 * Derives the active turn's semantic phase, concurrent tool count, latest
 * thought title, and estimated thinking tokens from the tail of the transcript.
 */
export function deriveTurnPhase(
  messages: readonly ChatMessage[],
  options: {
    isProcessing: boolean;
    hasPendingApproval: boolean;
    isBackground?: boolean;
  },
): TurnPhaseSnapshot {
  if (options.hasPendingApproval) {
    return { phase: 'approval', count: 1, thinkingTokens: 0, activeThoughtTitle: null };
  }
  if (!options.isProcessing) {
    if (options.isBackground) {
      return { phase: 'waiting_background', count: 1, thinkingTokens: 0, activeThoughtTitle: null };
    }
    return { phase: 'idle', count: 0, thinkingTokens: 0, activeThoughtTitle: null };
  }

  let thinkingTokens = 0;
  let activeThoughtTitle: string | null = null;
  const runningToolPhases: TurnPhase[] = [];
  let latestPhase: TurnPhase | null = null;

  const start = Math.max(0, messages.length - TURN_SCAN_LIMIT);
  for (let index = messages.length - 1; index >= start; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    if (message.type === 'user') break;

    if (message.compact?.phase === 'running') {
      latestPhase ??= 'compacting';
      continue;
    }

    if (message.isThinking) {
      thinkingTokens += estimateThinkingTokens(message.content);
      if (!activeThoughtTitle) {
        activeThoughtTitle = extractThoughtTitle(message.content);
      }
      if (message.isStreaming) {
        latestPhase ??= 'thinking';
      }
      continue;
    }

    if (message.reasoning) {
      thinkingTokens += estimateThinkingTokens(message.reasoning);
      if (!activeThoughtTitle) {
        activeThoughtTitle = extractThoughtTitle(message.reasoning);
      }
      if (message.isStreaming && !String(message.content || '').trim()) {
        latestPhase ??= 'thinking';
      }
    }

    if (message.isToolUse) {
      const isToolRunning =
        message.toolStatus === 'running'
        || message.taskStatus?.status === 'running'
        || (!message.toolResult && message.toolStatus !== 'error' && message.toolStatus !== 'cancelled' && message.toolStatus !== 'completed');
      if (isToolRunning) {
        runningToolPhases.push(classifyToolPhase(message.toolName));
      }
      continue;
    }

    if (message.type === 'assistant' && message.isStreaming && String(message.content || '').trim()) {
      latestPhase ??= 'writing';
    }
  }

  if (runningToolPhases.length > 0) {
    const dominant = runningToolPhases[0];
    const count = runningToolPhases.filter((phase) => phase === dominant).length;
    return { phase: dominant, count, thinkingTokens, activeThoughtTitle };
  }

  return {
    phase: latestPhase ?? 'thinking',
    count: 1,
    thinkingTokens,
    activeThoughtTitle,
  };
}

/** Finds the nearest scrollable viewport container for a transcript element. */
export function findMessageScroller(element: HTMLElement | null): HTMLElement | null {
  if (!element) return null;
  const explicit = element.closest<HTMLElement>(SCROLLER_SELECTOR);
  if (explicit) return explicit;

  let parent = element.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const overflowY = window.getComputedStyle(parent).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
}

/** Measures the sticky header height of any enclosing open tool group so nested anchors clear it. */
export function getParentStickyOffset(element: HTMLElement | null): number {
  const group = element?.parentElement?.closest<HTMLElement>(STICKY_GROUP_SELECTOR);
  if (!group) return 0;
  const header = group.querySelector<HTMLElement>(':scope > [data-sticky-header="true"]');
  if (!header) return 0;
  const height = header.offsetHeight;
  return Number.isFinite(height) && height > 0 ? Math.round(height) : 0;
}

function clampNumber(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(value, min), max) : min;
}

function scrollInstant(scroller: HTMLElement, top: number): void {
  if (typeof scroller.scrollTo === 'function') {
    scroller.scrollTo({ top, behavior: 'instant' as ScrollBehavior });
  } else {
    scroller.scrollTop = top;
  }
}

/**
 * Mirrors Kettu's collapse scroll-anchor keeper (`ea` / `pi` / `mi`): when the
 * user collapses a tall reasoning or tool block whose top has already scrolled
 * above the viewport, anchors the collapsed header back to the top of the
 * viewport across two animation frames and yields immediately on user touch or
 * wheel input.
 */
export function preserveCollapseScrollAnchor(blockElement: HTMLElement | null): () => void {
  if (!blockElement || typeof window === 'undefined') return () => {};
  const scroller = findMessageScroller(blockElement);
  if (!scroller) return () => {};

  const stickyTopOffset = getParentStickyOffset(blockElement);
  const scrollerRect = scroller.getBoundingClientRect();
  const blockRect = blockElement.getBoundingClientRect();
  const relativeTop = blockRect.top - scrollerRect.top;

  // Already comfortably inside the viewport — collapsing won't jump reading position.
  if (relativeTop >= stickyTopOffset - 1) {
    return () => {};
  }

  const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const initialTarget = clampNumber(
    Math.round(scroller.scrollTop + relativeTop - stickyTopOffset - ANCHOR_MARGIN_PX),
    0,
    maxScrollTop,
  );

  if (Math.abs(initialTarget - scroller.scrollTop) <= 1) {
    return () => {};
  }

  // Disengage stick-to-bottom listeners before adjusting scroll position.
  if (typeof WheelEvent === 'function') {
    scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
  }
  scrollInstant(scroller, initialTarget);

  let cancelled = false;
  let frameId = 0;
  let framesDone = 0;

  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    if (frameId !== 0 && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(frameId);
      frameId = 0;
    }
    scroller.removeEventListener('wheel', cancel);
    scroller.removeEventListener('touchstart', cancel);
    scroller.removeEventListener('touchmove', cancel);
    scroller.removeEventListener('pointerdown', onPointerDown);
    scroller.removeEventListener('keydown', cancel);
  };

  const onPointerDown = (event: Event) => {
    if (event.target === scroller) cancel();
  };

  const settle = () => {
    frameId = 0;
    if (cancelled || !blockElement.isConnected || !scroller.isConnected) {
      cancel();
      return;
    }
    const currentOffset = getParentStickyOffset(blockElement) + ANCHOR_MARGIN_PX;
    const drift = blockElement.getBoundingClientRect().top - scroller.getBoundingClientRect().top - currentOffset;
    if (Math.abs(drift) > 2) {
      const currentMax = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const corrected = clampNumber(Math.round(scroller.scrollTop + drift), 0, currentMax);
      if (Math.abs(corrected - scroller.scrollTop) > 1) {
        scrollInstant(scroller, corrected);
      }
    }
    framesDone += 1;
    if (framesDone < 2 && typeof requestAnimationFrame === 'function') {
      frameId = requestAnimationFrame(settle);
    } else {
      cancel();
    }
  };

  scroller.addEventListener('wheel', cancel, { passive: true });
  scroller.addEventListener('touchstart', cancel, { passive: true });
  scroller.addEventListener('touchmove', cancel, { passive: true });
  scroller.addEventListener('pointerdown', onPointerDown, { passive: true });
  scroller.addEventListener('keydown', cancel, { passive: true });

  if (typeof requestAnimationFrame === 'function') {
    frameId = requestAnimationFrame(settle);
  }

  return cancel;
}
