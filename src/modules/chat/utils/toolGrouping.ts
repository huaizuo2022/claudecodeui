import type { ChatMessage, ToolGroupItem } from '@/shared/types';
import { getToolConfig } from '@/modules/chat/tools/configs/toolConfigs';
import { extractThoughtTitle } from '@/modules/chat/utils/reasoningPresentation';

export const TOOL_GROUP_THRESHOLD = 2;

/** How many of a group's tool inputs the collapsed summary line spells out. */
const PREVIEWED_TOOL_COUNT = 2;


export type MessageListItem = ChatMessage | ToolGroupItem;

/** A run of consecutive tool rows, already narrowed to the ones that can group. */
type GroupableToolRun = (ChatMessage & { toolName: string })[];

type CachedToolGroup = {
  /** The exact run the group was built from; reused only while every row keeps its identity. */
  run: ChatMessage[];
  /** Hidden reasoning both joins runs and changes what the preview names, so it is part of the key. */
  showThinking: boolean;
  /** Whether the run was collapsed as a mixed tool+thinking activity summary. */
  hideToolActivity: boolean;
  group: ToolGroupItem;
};

// Chat rows keep their identity across a stream tick (useChatMessages' own
// projection cache), but grouping re-runs on every tick over a fresh array.
// Without this cache each collapsed run gets a brand-new group object, so
// `memo(ToolGroupContainer)` cannot bail and every group on screen re-renders
// ~10 times a second while only the streaming row actually changed. Keyed
// weakly on the run's first row so entries disappear with the rows themselves.
const toolGroupCache = new WeakMap<ChatMessage, CachedToolGroup>();

function isSameRun(cachedRun: ChatMessage[], run: ChatMessage[]): boolean {
  return cachedRun.length === run.length
    && cachedRun.every((message, index) => message === run[index]);
}

function isMessageRunning(message: ChatMessage): boolean {
  return Boolean(
    message.isStreaming
    || message.toolStatus === 'running'
    || message.taskStatus?.status === 'running',
  );
}

/** Finds the latest non-empty extracted thought title inside a cluster of steps. */
function findLastThoughtTitle(messages: ChatMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message.isThinking) continue;
    const title = extractThoughtTitle(message.content);
    if (title) return title;
  }
  return undefined;
}

/**
 * Builds Kettu-style live progress text while a step in the group is running
 * (e.g. `Read App.tsx · 已完成 3 步` or `思考：检查移动端滚动 · 已完成 2 步`).
 */
function buildActiveGroupPreview(messages: ChatMessage[], lastThoughtTitle?: string): string | undefined {
  let runningStep: ChatMessage | null = null;
  let completedCount = 0;

  for (const message of messages) {
    if (isMessageRunning(message)) {
      runningStep = message;
    } else {
      completedCount += 1;
    }
  }

  if (!runningStep) return undefined;

  let activeLabel: string;
  if (runningStep.isThinking) {
    const title = extractThoughtTitle(runningStep.content) || lastThoughtTitle;
    activeLabel = title ? `思考：${title}` : '正在思考…';
  } else {
    const label = runningStep.toolName
      ? (getToolConfig(runningStep.toolName).input.label || runningStep.toolName)
      : 'Tool';
    const target = getToolInputPreview(runningStep);
    activeLabel = target ? `${label} ${target}` : label;
  }

  return completedCount > 0 ? `${activeLabel} · 已完成 ${completedCount} 步` : activeLabel;
}

/** The group object for a run, reused unchanged while the run's rows are unchanged. */
function getToolGroup(run: GroupableToolRun, showThinking: boolean): ToolGroupItem {
  const first = run[0];
  const cached = toolGroupCache.get(first);
  if (
    cached
    && !cached.hideToolActivity
    && cached.showThinking === showThinking
    && isSameRun(cached.run, run)
  ) {
    return cached.group;
  }

  const hasRunning = run.some(isMessageRunning);
  const group: ToolGroupItem = {
    _isGroup: true,
    toolName: first.toolName,
    messages: run,
    timestamp: first.timestamp,
    preview: buildGroupPreview(run),
    hasRunning,
    activePreview: hasRunning ? buildActiveGroupPreview(run) : undefined,
  };
  toolGroupCache.set(first, { run, showThinking, hideToolActivity: false, group });
  return group;
}

/** Whether a transcript row belongs to intermediate tool/thinking process activity. */
function isToolActivityRow(message: ChatMessage): boolean {
  if (message.isThinking) {
    return true;
  }
  return Boolean(
    message.isToolUse
    && !message.isSubagentContainer
    && message.toolName !== 'Workflow',
  );
}

/** Builds a concise summary like `已隐藏 5 步过程（思考 · Read · Bash）` matching Airhelm mobile. */
function buildActivitySummaryPreview(messages: ChatMessage[]): string {
  let thinkingCount = 0;
  const toolCounts = new Map<string, number>();

  for (const message of messages) {
    if (message.isThinking) {
      thinkingCount += 1;
      continue;
    }
    const label = message.toolName
      ? (getToolConfig(message.toolName).input.label || message.toolName)
      : 'Tool';
    toolCounts.set(label, (toolCounts.get(label) ?? 0) + 1);
  }

  const parts: string[] = [];
  if (thinkingCount > 0) {
    parts.push(thinkingCount > 1 ? `思考 ×${thinkingCount}` : '思考');
  }
  const MAX_NAMED_TOOLS = 3;
  let addedTools = 0;
  for (const [label, count] of toolCounts.entries()) {
    if (addedTools >= MAX_NAMED_TOOLS) {
      parts.push(`+${toolCounts.size - addedTools} 项`);
      break;
    }
    parts.push(count > 1 ? `${label} ×${count}` : label);
    addedTools += 1;
  }

  const detail = parts.length > 0 ? `（${parts.join(' · ')}）` : '';
  return `已隐藏 ${messages.length} 步过程${detail}`;
}

function getActivitySummaryGroup(run: ChatMessage[], showThinking: boolean): ToolGroupItem {
  const first = run[0];
  const cached = toolGroupCache.get(first);
  if (
    cached
    && cached.hideToolActivity
    && cached.showThinking === showThinking
    && isSameRun(cached.run, run)
  ) {
    return cached.group;
  }

  const hasRunning = run.some(isMessageRunning);
  const lastThoughtTitle = findLastThoughtTitle(run);
  const group: ToolGroupItem = {
    _isGroup: true,
    isActivitySummary: true,
    toolName: '__activity__',
    messages: run,
    timestamp: first.timestamp,
    preview: buildActivitySummaryPreview(run),
    hasRunning,
    lastThoughtTitle,
    activePreview: hasRunning ? buildActiveGroupPreview(run, lastThoughtTitle) : undefined,
  };
  toolGroupCache.set(first, { run, showThinking, hideToolActivity: true, group });
  return group;
}

export function isToolGroupItem(item: MessageListItem): item is ToolGroupItem {
  return '_isGroup' in item && (item as ToolGroupItem)._isGroup === true;
}

// An agent's or a workflow's row is its whole card — status, timeline, result —
// so it never folds into a collapsed run with its neighbours.
function isGroupableToolMessage(message: ChatMessage): message is ChatMessage & { toolName: string } {
  return Boolean(message.isToolUse && message.toolName && !message.isSubagentContainer && message.toolName !== 'Workflow');
}

// Messages that render nothing (e.g. reasoning hidden when showThinking is off)
// shouldn't split an otherwise-continuous run of the same tool — providers like
// Codex interleave hidden reasoning between consecutive tool calls.
function rendersNothing(message: ChatMessage, showThinking: boolean): boolean {
  return Boolean(message.isThinking && !showThinking);
}

function parseToolInput(toolInput: unknown): unknown {
  if (typeof toolInput !== 'string') {
    return toolInput;
  }

  try {
    return JSON.parse(toolInput);
  } catch {
    return toolInput;
  }
}

function getToolInputPreview(message: ChatMessage): string {
  const config = getToolConfig(message.toolName || 'UnknownTool').input;
  const parsedInput = parseToolInput(message.toolInput);
  const title = typeof config.title === 'function' ? config.title(parsedInput) : config.title;
  const value = config.getValue?.(parsedInput);

  return String(value || title || message.displayText || message.content || '').trim();
}

/**
 * Builds the collapsed group's summary line.
 *
 * Computed here rather than in the component so it happens once per grouping
 * pass instead of once per group render, and skipped entirely for runs the tool
 * group cache above can reuse — a run's preview depends on the whole run, which
 * is exactly what that cache compares.
 */
function buildGroupPreview(messages: ChatMessage[]): string {
  const named = messages
    .slice(0, PREVIEWED_TOOL_COUNT)
    .map(getToolInputPreview)
    .filter(Boolean);

  const previewText = named.join(', ');
  // Subtracted from the previews actually printed, not from the two slots the
  // line reserves, so that named + extraCount === messages.length for every
  // input. A tool whose input yields no text — a Read with no file_path, an
  // input still arriving as partial JSON — is genuinely not named, so it
  // belongs in the remainder. Counting slots instead makes a group of three
  // whose first preview is empty render "/b.ts, +1 more" beside an x3 badge.
  const extraCount = messages.length - named.length;

  if (!previewText) {
    return extraCount > 0 ? `+${extraCount} more` : '';
  }

  return extraCount > 0 ? `${previewText}, +${extraCount} more` : previewText;
}

export function groupConsecutiveTools(
  messages: ChatMessage[],
  showThinking: boolean = true,
  hideToolActivity: boolean = false,
): MessageListItem[] {
  if (hideToolActivity) {
    const items: MessageListItem[] = [];
    let index = 0;

    while (index < messages.length) {
      const message = messages[index];
      if (!isToolActivityRow(message)) {
        items.push(message);
        index += 1;
        continue;
      }

      const cluster: ChatMessage[] = [message];
      index += 1;
      while (index < messages.length && isToolActivityRow(messages[index])) {
        cluster.push(messages[index]);
        index += 1;
      }
      items.push(getActivitySummaryGroup(cluster, showThinking));
    }

    return items;
  }

  const items: MessageListItem[] = [];
  let index = 0;

  while (index < messages.length) {
    const message = messages[index];

    if (!isGroupableToolMessage(message)) {
      items.push(message);
      index += 1;
      continue;
    }

    const run: GroupableToolRun = [message];
    let nextIndex = index + 1;

    while (nextIndex < messages.length) {
      const candidate = messages[nextIndex];

      // Skip invisible interleaved messages so they don't break the run.
      if (rendersNothing(candidate, showThinking)) {
        nextIndex += 1;
        continue;
      }

      if (isGroupableToolMessage(candidate) && candidate.toolName === message.toolName) {
        run.push(candidate);
        nextIndex += 1;
        continue;
      }

      break;
    }

    if (run.length >= TOOL_GROUP_THRESHOLD) {
      items.push(getToolGroup(run, showThinking));
    } else {
      items.push(...run);
    }

    index = nextIndex;
  }

  return items;
}
