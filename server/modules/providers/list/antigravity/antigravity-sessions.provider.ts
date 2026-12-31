import fsSync from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  isImageAttachmentDescriptor,
  parseFilesInputTag,
  parseImagesInputTag,
  toPosixPath,
} from '@/shared/image-attachments.js';
import type { IProviderSessions } from '@/shared/interfaces.js';
import type {
  AnyRecord,
  FetchHistoryOptions,
  FetchHistoryResult,
  NormalizedMessage,
} from '@/shared/types.js';
import {
  createNormalizedMessage,
  generateMessageId,
  getAntigravityHomeDirs,
  normalizeProviderTimestamp,
  readObjectRecord,
  readOptionalString,
  sanitizeLeafDirectoryName,
  sliceTailPage,
} from '@/shared/utils.js';

const PROVIDER = 'antigravity';

const DEFAULT_CONTEXT_WINDOW = 1_048_576;

type AntigravityMediaAttachment = {
  path?: string;
  data?: string;
  name?: string;
};

function normalizeMediaPath(rawUri: string): string {
  const trimmed = rawUri.trim();
  if (!trimmed) {
    return '';
  }
  if (/^file:\/\//i.test(trimmed)) {
    try {
      return toPosixPath(fileURLToPath(trimmed));
    } catch {
      return toPosixPath(trimmed.replace(/^file:\/\//i, ''));
    }
  }
  return toPosixPath(trimmed);
}

function isImageMediaItem(mimeType: string | null | undefined, itemPath: string): boolean {
  if (mimeType && mimeType.toLowerCase().startsWith('image/')) {
    return true;
  }
  if (!itemPath) {
    return false;
  }
  return isImageAttachmentDescriptor({ path: itemPath });
}

function mergeUniqueAttachments(
  ...lists: Array<AntigravityMediaAttachment[] | undefined>
): AntigravityMediaAttachment[] | undefined {
  const merged: AntigravityMediaAttachment[] = [];
  const seenKeys = new Set<string>();

  for (const list of lists) {
    if (!list) {
      continue;
    }
    for (const item of list) {
      const key = item.path ? `p:${item.path}` : item.data ? `d:${item.data}` : '';
      if (!key || seenKeys.has(key)) {
        continue;
      }
      seenKeys.add(key);
      merged.push(item);
    }
  }

  return merged.length > 0 ? merged : undefined;
}

/**
 * Extracts image paths Antigravity lists inside `<ADDITIONAL_METADATA>` under
 * `The user has uploaded N image(s):` when `entry.media` is omitted.
 */
function extractUploadedImagesFromMetadata(rawContent: string): Array<{ path: string; name?: string }> {
  const match = rawContent.match(/<ADDITIONAL_METADATA>([\s\S]*?)<\/ADDITIONAL_METADATA>/);
  if (!match) {
    return [];
  }

  const block = match[1];
  const headerIndex = block.indexOf('The user has uploaded');
  if (headerIndex < 0) {
    return [];
  }

  const results: Array<{ path: string; name?: string }> = [];
  const lines = block.slice(headerIndex).split('\n').slice(1);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      break;
    }
    const bullet = line.match(/^[-*]\s+(.+)$/);
    if (!bullet) {
      break;
    }
    const normalizedPath = normalizeMediaPath(bullet[1]);
    if (normalizedPath && isImageMediaItem(null, normalizedPath)) {
      results.push({
        path: normalizedPath,
        name: path.basename(normalizedPath) || undefined,
      });
    }
  }
  return results;
}

/**
 * Parses Antigravity's `USER_INPUT.media` array (`[{ mime_type, uri }]`) into
 * CloudCLI `images` and non-image `files` attachments.
 */
function extractAntigravityMediaAttachments(rawMedia: unknown): {
  images?: AntigravityMediaAttachment[];
  files?: AntigravityMediaAttachment[];
} {
  if (!Array.isArray(rawMedia)) {
    return {};
  }

  const images: AntigravityMediaAttachment[] = [];
  const files: AntigravityMediaAttachment[] = [];

  for (const entry of rawMedia) {
    const record = readObjectRecord(entry);
    if (!record) {
      continue;
    }
    const mimeType = readOptionalString(record.mime_type) ?? readOptionalString(record.mimeType);
    const rawUri = readOptionalString(record.uri)
      ?? readOptionalString(record.path)
      ?? readOptionalString(record.file_path);
    const rawData = readOptionalString(record.data);
    const rawName = readOptionalString(record.name);

    if (rawData && rawData.startsWith('data:image/')) {
      images.push({ data: rawData, ...(rawName ? { name: rawName } : {}) });
      continue;
    }
    if (!rawUri) {
      continue;
    }

    const normalizedPath = normalizeMediaPath(rawUri);
    if (!normalizedPath) {
      continue;
    }
    const name = rawName ?? (path.basename(normalizedPath) || undefined);
    const attachment: AntigravityMediaAttachment = {
      path: normalizedPath,
      ...(name ? { name } : {}),
    };

    if (isImageMediaItem(mimeType, normalizedPath)) {
      images.push(attachment);
    } else {
      files.push(attachment);
    }
  }

  return {
    images: images.length > 0 ? images : undefined,
    files: files.length > 0 ? files : undefined,
  };
}

/**
 * Extracts user-written prompt text from Antigravity's `<USER_REQUEST>...</USER_REQUEST>`
 * wrapper and strips any `<images_input>` / `<files_input>` attachment tags.
 *
 * Used by `antigravity-sessions.provider.ts` and `antigravity-session-synchronizer.provider.ts`.
 */
export function unwrapAntigravityUserPrompt(rawContent: string): {
  text: string;
  images?: Array<{ path: string; name?: string }>;
  files?: Array<{ path: string; name?: string }>;
} {
  let inner = rawContent;
  const openTag = '<USER_REQUEST>';
  const closeTag = '</USER_REQUEST>';
  const openIndex = rawContent.indexOf(openTag);
  if (openIndex >= 0) {
    const afterOpen = rawContent.slice(openIndex + openTag.length);
    const closeIndex = afterOpen.indexOf(closeTag);
    inner = (closeIndex >= 0 ? afterOpen.slice(0, closeIndex) : afterOpen).trim();
  } else {
    inner = rawContent
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
      .trim();
  }

  const parsedImages = parseImagesInputTag(inner);
  const parsedFiles = parseFilesInputTag(parsedImages.text);
  const metadataImages = extractUploadedImagesFromMetadata(rawContent);
  const images = mergeUniqueAttachments(parsedImages.attachments, metadataImages) as
    | Array<{ path: string; name?: string }>
    | undefined;
  return {
    text: parsedFiles.text,
    images,
    files: parsedFiles.attachments.length > 0 ? parsedFiles.attachments : undefined,
  };
}

function readAcpMetaToolName(record: AnyRecord): string | null {
  const meta = readObjectRecord(record._meta);
  if (!meta) {
    return null;
  }
  return readOptionalString(meta.toolName)
    ?? readOptionalString(readObjectRecord(meta.antigravity)?.toolName)
    ?? readOptionalString(readObjectRecord(meta.claudeCode)?.toolName)
    ?? null;
}

function isAntigravityPlanToolName(name: string | null | undefined, title?: string | null): boolean {
  const normalizedName = name?.trim().toLowerCase() ?? '';
  if (normalizedName === 'update_steps' || normalizedName === 'run update_steps') {
    return true;
  }
  const normalizedTitle = title?.trim().toLowerCase() ?? '';
  return normalizedTitle === 'update_steps' || normalizedTitle === 'run update_steps';
}

function mapAntigravityPlanStatus(status: unknown): 'pending' | 'in_progress' | 'completed' | 'failed' {
  const normalized = readOptionalString(status)?.trim().toLowerCase() ?? '';
  switch (normalized) {
    case 'done':
    case 'completed':
    case 'skipped':
      return 'completed';
    case 'in_progress':
    case 'inprogress':
      return 'in_progress';
    case 'failed':
    case 'error':
      return 'failed';
    default:
      return 'pending';
  }
}

function extractAntigravityPlanTodos(raw: unknown): Array<{ content: string; status: string }> | null {
  let payload: AnyRecord | null = null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{')) {
      try {
        payload = readObjectRecord(JSON.parse(trimmed));
      } catch {
        return null;
      }
    }
  } else {
    payload = readObjectRecord(raw);
  }
  if (!payload) {
    return null;
  }
  const list = payload.steps ?? payload.entries ?? payload.todos ?? payload.plan;
  if (!Array.isArray(list) || list.length === 0) {
    return null;
  }
  const todos: Array<{ content: string; status: string }> = [];
  for (const item of list) {
    const step = readObjectRecord(item);
    if (!step) {
      continue;
    }
    const rawContent = readOptionalString(step.title)
      ?? readOptionalString(step.content)
      ?? readOptionalString(step.step)
      ?? readOptionalString(step.text)
      ?? '';
    const content = rawContent.replace(/\s+/g, ' ').trim();
    if (!content) {
      continue;
    }
    todos.push({
      content,
      status: mapAntigravityPlanStatus(step.status),
    });
  }
  return todos.length > 0 ? todos : null;
}

/**
 * Maps Antigravity built-in tool names and argument shapes onto CloudCLI's
 * standard tool card conventions (`Bash`, `Read`, `Edit`, `Write`, `TodoWrite`)
 * while preserving native names and raw arguments for all other tools.
 *
 * Used by `antigravity-sessions.provider.ts` and `antigravity-runtime.provider.ts`.
 */
export function mapAntigravityToolCall(
  rawName: string,
  rawArgs: unknown,
): { toolName: string; toolInput: unknown } {
  const args = readObjectRecord(rawArgs) ?? {};
  const normalizedName = rawName.trim();

  if (isAntigravityPlanToolName(normalizedName)) {
    return {
      toolName: 'TodoWrite',
      toolInput: {
        todos: extractAntigravityPlanTodos(rawArgs) ?? [],
      },
    };
  }

  if (normalizedName === 'run_command') {
    const command = readOptionalString(args.CommandLine) ?? readOptionalString(args.command) ?? '';
    const description = readOptionalString(args.toolSummary) ?? readOptionalString(args.description);
    return {
      toolName: 'Bash',
      toolInput: {
        ...args,
        command,
        ...(description ? { description } : {}),
      },
    };
  }

  if (normalizedName === 'read_file') {
    const filePath = readOptionalString(args.Path) ?? readOptionalString(args.file_path) ?? '';
    return {
      toolName: 'Read',
      toolInput: {
        ...args,
        ...(filePath ? { file_path: filePath } : {}),
      },
    };
  }

  if (normalizedName === 'edit_file') {
    const filePath = readOptionalString(args.Path) ?? readOptionalString(args.file_path) ?? '';
    const oldString = typeof args.Target === 'string' ? args.Target : args.old_string;
    const newString = typeof args.Replacement === 'string' ? args.Replacement : args.new_string;
    return {
      toolName: 'Edit',
      toolInput: {
        ...args,
        ...(filePath ? { file_path: filePath } : {}),
        ...(typeof oldString === 'string' ? { old_string: oldString } : {}),
        ...(typeof newString === 'string' ? { new_string: newString } : {}),
      },
    };
  }

  if (normalizedName === 'write_file') {
    const filePath = readOptionalString(args.Path) ?? readOptionalString(args.file_path) ?? '';
    const content = typeof args.Content === 'string' ? args.Content : args.content;
    return {
      toolName: 'Write',
      toolInput: {
        ...args,
        ...(filePath ? { file_path: filePath } : {}),
        ...(typeof content === 'string' ? { content } : {}),
      },
    };
  }

  return {
    toolName: normalizedName || 'Tool',
    toolInput: rawArgs ?? {},
  };
}

function formatAcpToolOutput(update: AnyRecord): { content: string; isError: boolean } {
  const isError = update.status === 'failed' || update.status === 'error';

  if (Array.isArray(update.content)) {
    const parts: string[] = [];
    for (const item of update.content) {
      const record = readObjectRecord(item);
      if (!record) {
        continue;
      }
      if (typeof record.text === 'string') {
        parts.push(record.text);
        continue;
      }
      const nested = readObjectRecord(record.content);
      if (typeof nested?.text === 'string') {
        parts.push(nested.text);
      }
    }
    if (parts.length > 0) {
      return { content: parts.join('\n'), isError };
    }
  }

  const rawOutput = update.rawOutput;
  if (typeof rawOutput === 'string') {
    return { content: rawOutput, isError };
  }

  const outputRecord = readObjectRecord(rawOutput);
  if (outputRecord) {
    const directText = typeof outputRecord.output === 'string'
      ? outputRecord.output
      : typeof outputRecord.error === 'string'
        ? outputRecord.error
        : typeof outputRecord.message === 'string'
          ? outputRecord.message
          : undefined;
    if (directText !== undefined) {
      return {
        content: directText,
        isError: isError || outputRecord.exit_code !== undefined && outputRecord.exit_code !== 0,
      };
    }
    try {
      return { content: JSON.stringify(outputRecord, null, 2), isError };
    } catch {
      return { content: String(outputRecord), isError };
    }
  }

  return { content: '', isError };
}

function resolveTranscriptPath(sessionId: string, indexedPath?: string | null): string | null {
  if (indexedPath && fsSync.existsSync(indexedPath)) {
    return indexedPath;
  }

  let safeSessionId: string;
  try {
    safeSessionId = sanitizeLeafDirectoryName(sessionId, 'antigravity session id');
  } catch {
    return null;
  }

  for (const homeDir of getAntigravityHomeDirs()) {
    const brainRoot = path.join(homeDir, 'brain');
    const logsDir = path.join(brainRoot, safeSessionId, '.system_generated', 'logs');
    const resolvedRoot = path.resolve(brainRoot);

    for (const fileName of ['transcript_full.jsonl', 'transcript.jsonl']) {
      const candidate = path.resolve(logsDir, fileName);
      const relative = path.relative(resolvedRoot, candidate);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        continue;
      }
      if (fsSync.existsSync(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

/**
 * Extracts latest token usage from parsed Antigravity transcript rows.
 *
 * Used by `antigravity-sessions.provider.ts` and `provider-token-usage.service.ts`.
 */
export function summarizeAntigravityTokenUsage(
  entries: AnyRecord[],
  reportedContextWindow?: number,
): {
  used: number;
  total: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  breakdown: { input: number; output: number };
} | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry?.type !== 'PLANNER_RESPONSE') {
      continue;
    }
    const inputTokens = Number(entry.input_tokens ?? 0);
    const outputTokens = Number(entry.output_tokens ?? 0);
    const cacheReadTokens = Number(entry.cache_read_tokens ?? 0);
    if (!Number.isFinite(inputTokens) || !Number.isFinite(outputTokens)) {
      continue;
    }
    const used = inputTokens + outputTokens;
    if (used <= 0) {
      continue;
    }

    const total = reportedContextWindow && reportedContextWindow > 0
      ? reportedContextWindow
      : DEFAULT_CONTEXT_WINDOW;

    return {
      used,
      total,
      inputTokens,
      outputTokens,
      cacheReadTokens: Number.isFinite(cacheReadTokens) ? cacheReadTokens : 0,
      breakdown: {
        input: inputTokens,
        output: outputTokens,
      },
    };
  }

  return undefined;
}

/**
 * Session normalization and history reader for Antigravity (`agy acp` live events
 * and `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl`).
 *
 * Used by `AntigravityProvider`, `sessionsService`, and `antigravity-runtime.provider.ts`.
 */
export class AntigravitySessionsProvider implements IProviderSessions {
  normalizeMessage(raw: unknown, sessionId: string | null): NormalizedMessage[] {
    const eventSessionId = sessionId ?? 'unknown';

    if (typeof raw === 'string') {
      if (!raw) {
        return [];
      }
      return [createNormalizedMessage({
        sessionId: eventSessionId,
        provider: PROVIDER,
        kind: 'stream_delta',
        content: raw,
      })];
    }

    const record = readObjectRecord(raw);
    if (!record) {
      return [];
    }

    const updateType = readOptionalString(record.sessionUpdate);
    const timestamp = normalizeProviderTimestamp(record.timestamp);

    if (updateType === 'agent_message_chunk') {
      const contentBlock = readObjectRecord(record.content);
      const text = typeof contentBlock?.text === 'string' ? contentBlock.text : '';
      if (!text) {
        return [];
      }
      return [createNormalizedMessage({
        sessionId: eventSessionId,
        timestamp,
        provider: PROVIDER,
        kind: 'stream_delta',
        content: text,
      })];
    }

    if (updateType === 'agent_thought_chunk') {
      const contentBlock = readObjectRecord(record.content);
      const text = typeof contentBlock?.text === 'string' ? contentBlock.text : '';
      if (!text) {
        return [];
      }
      return [createNormalizedMessage({
        sessionId: eventSessionId,
        timestamp,
        provider: PROVIDER,
        kind: 'thinking',
        content: text,
      })];
    }

    if (updateType === 'plan') {
      const todos = extractAntigravityPlanTodos(record);
      if (!todos) {
        return [];
      }
      return [createNormalizedMessage({
        id: generateMessageId(PROVIDER),
        sessionId: eventSessionId,
        timestamp,
        provider: PROVIDER,
        kind: 'tool_use',
        toolId: `plan:${eventSessionId}`,
        toolName: 'TodoWrite',
        toolInput: { todos },
        toolResult: {
          content: 'Plan updated',
          isError: false,
        },
      })];
    }

    if (updateType === 'tool_call' || updateType === 'tool_call_update') {
      const toolId = readOptionalString(record.toolCallId) ?? generateMessageId(PROVIDER);
      const rawTitle = readOptionalString(record.title);
      const rawName = readOptionalString(record.name) ?? readAcpMetaToolName(record) ?? rawTitle ?? 'Tool';
      const rawArgs = record.rawInput ?? record.args ?? {};

      if (isAntigravityPlanToolName(rawName, rawTitle)) {
        const todos = extractAntigravityPlanTodos(rawArgs);
        if (!todos) {
          return [];
        }
        return [createNormalizedMessage({
          id: `${toolId}:use`,
          sessionId: eventSessionId,
          timestamp,
          provider: PROVIDER,
          kind: 'tool_use',
          toolId,
          toolName: 'TodoWrite',
          toolInput: { todos },
          toolResult: {
            content: 'Steps updated',
            isError: false,
          },
        })];
      }

      const { toolName, toolInput } = mapAntigravityToolCall(rawName, rawArgs);
      const status = readOptionalString(record.status);

      if (updateType === 'tool_call_update' && (status === 'completed' || status === 'failed' || status === 'error')) {
        const result = formatAcpToolOutput(record);
        return [createNormalizedMessage({
          id: `${toolId}:result`,
          sessionId: eventSessionId,
          timestamp,
          provider: PROVIDER,
          kind: 'tool_result',
          toolId,
          toolName,
          content: result.content,
          isError: result.isError,
        })];
      }

      if (updateType === 'tool_call') {
        const messages: NormalizedMessage[] = [
          createNormalizedMessage({
            id: `${toolId}:use`,
            sessionId: eventSessionId,
            timestamp,
            provider: PROVIDER,
            kind: 'tool_use',
            toolId,
            toolName,
            toolInput,
          }),
        ];

        if (status === 'completed' || status === 'failed' || status === 'error') {
          const result = formatAcpToolOutput(record);
          messages.push(createNormalizedMessage({
            id: `${toolId}:result`,
            sessionId: eventSessionId,
            timestamp,
            provider: PROVIDER,
            kind: 'tool_result',
            toolId,
            toolName,
            content: result.content,
            isError: result.isError,
          }));
        }

        return messages;
      }

      return [];
    }

    if (updateType === 'usage_update') {
      const used = Number(record.used ?? 0);
      const size = Number(record.size ?? DEFAULT_CONTEXT_WINDOW);
      if (!Number.isFinite(used) || used <= 0) {
        return [];
      }
      return [createNormalizedMessage({
        sessionId: eventSessionId,
        timestamp,
        provider: PROVIDER,
        kind: 'status',
        text: 'token_budget',
        tokenBudget: {
          used,
          total: Number.isFinite(size) && size > 0 ? size : DEFAULT_CONTEXT_WINDOW,
        },
      })];
    }

    return [];
  }

  async fetchHistory(sessionId: string, options: FetchHistoryOptions = {}): Promise<FetchHistoryResult> {
    const limit = options.limit === undefined ? null : options.limit;
    const offset = Math.max(0, options.offset ?? 0);

    const providerSessionId = options.providerSessionId ?? sessionId;
    const transcriptPath = resolveTranscriptPath(providerSessionId, options.transcriptPath);
    if (!transcriptPath) {
      return {
        messages: [],
        total: 0,
        hasMore: false,
        offset,
        limit,
      };
    }

    let rawContent: string;
    try {
      rawContent = await readFile(transcriptPath, 'utf8');
    } catch {
      return {
        messages: [],
        total: 0,
        hasMore: false,
        offset,
        limit,
      };
    }

    const entries: AnyRecord[] = [];
    for (const line of rawContent.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      try {
        const parsed = readObjectRecord(JSON.parse(trimmed));
        if (parsed) {
          entries.push(parsed);
        }
      } catch {
        // Skip malformed or in-progress lines.
      }
    }

    const messages: NormalizedMessage[] = [];
    const pendingToolCalls: Array<{ toolId: string; toolName: string; suppressed?: boolean }> = [];

    // Resuming a checkpoint may append repeated step numbers. Count before
    // pagination to keep earlier IDs stable across reads and appends.
    const stepOccurrences = new Map<number, number>();
    const toolIds = new Set<string>();
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      const stepIndex = typeof entry.step_index === 'number' ? entry.step_index : index;
      const occurrence = (stepOccurrences.get(stepIndex) ?? 0) + 1;
      stepOccurrences.set(stepIndex, occurrence);
      const stepId = occurrence === 1 ? String(stepIndex) : `${stepIndex}:repeat-${occurrence}`;
      const timestamp = normalizeProviderTimestamp(entry.created_at);
      const entryType = readOptionalString(entry.type);

      if (entryType === 'USER_INPUT') {
        pendingToolCalls.length = 0;
        const content = typeof entry.content === 'string' ? entry.content : '';
        const unwrapped = unwrapAntigravityUserPrompt(content);
        const media = extractAntigravityMediaAttachments(entry.media);
        const images = mergeUniqueAttachments(media.images, unwrapped.images);
        const files = mergeUniqueAttachments(media.files, unwrapped.files);
        if (!unwrapped.text && !images && !files) {
          continue;
        }
        messages.push(createNormalizedMessage({
          id: `${sessionId}:step-${stepId}:user`,
          sessionId,
          timestamp,
          provider: PROVIDER,
          kind: 'text',
          role: 'user',
          content: unwrapped.text,
          ...(images ? { images } : {}),
          ...(files ? { files } : {}),
        }));
        continue;
      }

      if (entryType === 'PLANNER_RESPONSE') {
        const model = readOptionalString(entry.model);
        const thinking = typeof entry.thinking === 'string' ? entry.thinking.trim() : '';
        if (thinking) {
          messages.push(createNormalizedMessage({
            id: `${sessionId}:step-${stepId}:thinking`,
            sessionId,
            timestamp,
            provider: PROVIDER,
            kind: 'thinking',
            content: thinking,
            ...(model ? { model } : {}),
          }));
        }

        const text = typeof entry.content === 'string' ? entry.content : '';
        if (text.trim()) {
          messages.push(createNormalizedMessage({
            id: `${sessionId}:step-${stepId}:assistant`,
            sessionId,
            timestamp,
            provider: PROVIDER,
            kind: 'text',
            role: 'assistant',
            content: text,
            ...(model ? { model } : {}),
          }));
        }

        if (Array.isArray(entry.tool_calls)) {
          for (let toolIdx = 0; toolIdx < entry.tool_calls.length; toolIdx += 1) {
            const rawCall = readObjectRecord(entry.tool_calls[toolIdx]);
            if (!rawCall) {
              continue;
            }
            const rawName = readOptionalString(rawCall.name) ?? 'Tool';
            const { toolName, toolInput } = mapAntigravityToolCall(rawName, rawCall.args);
            const fallbackId = `${sessionId}:step-${stepId}:tool-${toolIdx}`;
            const nativeId = readOptionalString(rawCall.id);
            const toolId = nativeId && !toolIds.has(nativeId) ? nativeId : fallbackId;
            toolIds.add(toolId);
            if (toolName === 'TodoWrite') {
              const todos = (readObjectRecord(toolInput)?.todos as unknown[] | undefined) ?? [];
              pendingToolCalls.push({ toolId, toolName, suppressed: true });
              if (todos.length > 0) {
                messages.push(createNormalizedMessage({
                  id: `${toolId}:use`,
                  sessionId,
                  timestamp,
                  provider: PROVIDER,
                  kind: 'tool_use',
                  toolId,
                  toolName,
                  toolInput,
                  toolResult: {
                    content: 'Steps updated',
                    isError: false,
                  },
                  ...(model ? { model } : {}),
                }));
              }
              continue;
            }
            pendingToolCalls.push({ toolId, toolName });
            messages.push(createNormalizedMessage({
              id: `${toolId}:use`,
              sessionId,
              timestamp,
              provider: PROVIDER,
              kind: 'tool_use',
              toolId,
              toolName,
              toolInput,
              ...(model ? { model } : {}),
            }));
          }
        }
        continue;
      }

      if (entryType === 'GENERIC' && entry.source === 'MODEL') {
        const output = typeof entry.content === 'string' ? entry.content : '';
        const matchedCall = pendingToolCalls.shift();
        if (matchedCall?.suppressed) {
          continue;
        }
        if (!matchedCall && !output.trim()) {
          continue;
        }
        const toolId = matchedCall?.toolId ?? `${sessionId}:step-${stepId}:tool`;
        messages.push(createNormalizedMessage({
          id: `${toolId}:result:${stepIndex}`,
          sessionId,
          timestamp,
          provider: PROVIDER,
          kind: 'tool_result',
          toolId,
          toolName: matchedCall?.toolName,
          content: output,
          isError: false,
        }));
      }
    }

    const tokenUsage = summarizeAntigravityTokenUsage(entries);
    const sliced = sliceTailPage(messages, limit, offset);
    return {
      messages: sliced.page,
      total: messages.length,
      hasMore: sliced.hasMore,
      offset,
      limit,
      ...(tokenUsage ? { tokenUsage } : {}),
    };
  }
}
