import crypto from 'node:crypto';
import fsSync from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  AntigravityAcpClient,
  type AcpPermissionOption,
  type AcpPermissionRequestParams,
  type AcpPromptContentBlock,
  type AcpSessionInfo,
} from '@/modules/providers/list/antigravity/antigravity-acp.client.js';
import { splitAntigravityModelSlug } from '@/modules/providers/list/antigravity/antigravity-models.provider.js';
import { mapAntigravityToolCall } from '@/modules/providers/list/antigravity/antigravity-sessions.provider.js';
import { rememberAntigravityContextWindow } from '@/modules/providers/services/provider-token-usage.service.js';
import {
  notifyRunFailed,
  notifyRunStopped,
} from '@/modules/notifications/index.js';
import {
  appendFilesInputTag,
  appendImagesInputTag,
  normalizeAttachmentDescriptors,
} from '@/shared/image-attachments.js';
import type { IProviderRuntime } from '@/shared/interfaces.js';
import type {
  AnyRecord,
  ProviderPermissionDecision,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
} from '@/shared/types.js';
import {
  createCompleteMessage,
  createNormalizedMessage,
  getAntigravityAppHomeDir,
  getAntigravityCliHomeDir,
  readObjectRecord,
  readOptionalString,
  sanitizeLeafDirectoryName,
} from '@/shared/utils.js';

const PROVIDER = 'antigravity';

const NOT_INSTALLED_MESSAGE = 'Antigravity CLI (agy) is not installed. Install it from https://antigravity.google/docs/install';

const reportRunStopped = notifyRunStopped as (input: AnyRecord) => void;
const reportRunFailed = notifyRunFailed as (input: AnyRecord) => void;

const readTimeoutFromEnv = (name: string, fallback: number): number => {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

const TOOL_APPROVAL_TIMEOUT_MS = readTimeoutFromEnv('ANTIGRAVITY_TOOL_APPROVAL_TIMEOUT_MS', 55_000);
const MAX_REMEMBERED_APPROVAL_SESSIONS = 500;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

type AntigravityTurn = {
  key: string;
  client: AntigravityAcpClient;
  providerSessionId: string | null;
  aborted: boolean;
  abortFinished: Promise<void> | null;
};

type PendingAntigravityPrompt = {
  requestId: string;
  sessionId: string | null;
  toolName: string;
  input: unknown;
  context: AnyRecord;
  receivedAt: Date;
  timer: ReturnType<typeof setTimeout> | undefined;
  answer(decision: ProviderPermissionDecision): void;
  settle(reason?: string): void;
};

const activeTurns = new Map<string, AntigravityTurn>();
const pendingPrompts = new Map<string, PendingAntigravityPrompt>();
const rememberedApprovals = new Map<string, Set<string>>();

let exitHookInstalled = false;

function installExitHook(): void {
  if (exitHookInstalled) {
    return;
  }
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const turn of activeTurns.values()) {
      void turn.client.close();
    }
  });
}

function rememberToolApproval(key: string, toolName: string): void {
  let set = rememberedApprovals.get(key);
  if (!set) {
    set = new Set();
    rememberedApprovals.set(key, set);
    if (rememberedApprovals.size > MAX_REMEMBERED_APPROVAL_SESSIONS) {
      const oldestKey = rememberedApprovals.keys().next().value;
      if (oldestKey !== undefined) {
        rememberedApprovals.delete(oldestKey);
      }
    }
  }
  set.add(toolName);
}

/**
 * Maps CloudCLI permission mode names to `agy acp`'s `mode` config option.
 * Exported for unit tests.
 */
export function mapPermissionModeToAcpMode(permissionMode: unknown): string {
  switch (permissionMode) {
    case 'acceptEdits':
      return 'accept-edits';
    case 'auto':
    case 'bypassPermissions':
      return 'auto';
    case 'plan':
      return 'plan';
    case 'default':
    default:
      return 'default';
  }
}

function pickPermissionOption(
  options: AcpPermissionOption[],
  decision: ProviderPermissionDecision,
): AcpPermissionOption | undefined {
  if (decision.allow) {
    if (decision.rememberEntry) {
      return options.find((option) => option.kind === 'allow_always')
        ?? options.find((option) => option.kind === 'allow_once')
        ?? options[0];
    }
    return options.find((option) => option.kind === 'allow_once')
      ?? options.find((option) => option.kind === 'allow_always')
      ?? options[0];
  }

  return options.find((option) => option.kind === 'reject_once')
    ?? options.find((option) => option.kind === 'reject_always');
}

function resolveModelAndThoughtLevel(
  { configOptions, models }: AcpSessionInfo,
  requestedModel: string | undefined,
  requestedEffort: string | undefined,
): { model?: string; thoughtLevel?: string } {
  const modelOption = configOptions?.find((option) => option.id === 'model');
  const thoughtOption = configOptions?.find((option) => option.id === 'thought_level');
  const validModels = new Set((modelOption?.options ?? []).map((entry) => entry.value));
  const validThoughts = new Set((thoughtOption?.options ?? []).map((entry) => entry.value));

  const normalizedEffort = requestedEffort && requestedEffort !== 'default'
    ? requestedEffort.trim().toLowerCase()
    : undefined;

  let resolvedModel = requestedModel?.trim() || undefined;
  let resolvedThought = normalizedEffort;

  if (resolvedModel && !validModels.has(resolvedModel)) {
    // ACP groups some gateway models under display-derived IDs. Use the advertised
    // provider/model:effort instead, without validating against the previous model's levels.
    const variants = models?.availableModels?.filter(({ modelId }) =>
      modelId.startsWith(`${resolvedModel}:`) && splitAntigravityModelSlug(modelId).baseModel === resolvedModel,
    );
    if (variants?.length) {
      const match = variants.find(({ modelId }) => splitAntigravityModelSlug(modelId).effort === normalizedEffort);
      return { model: (match ?? variants[0]).modelId };
    }

    const split = splitAntigravityModelSlug(resolvedModel);
    if (validModels.has(split.baseModel)) {
      resolvedModel = split.baseModel;
      if (!resolvedThought && split.effort) {
        resolvedThought = split.effort;
      }
    }
  }

  if (resolvedThought && validThoughts.size > 0 && !validThoughts.has(resolvedThought)) {
    resolvedThought = undefined;
  }

  return {
    ...(resolvedModel ? { model: resolvedModel } : {}),
    ...(resolvedThought ? { thoughtLevel: resolvedThought } : {}),
  };
}

async function buildPromptBlocks(
  command: string,
  images: unknown,
  files: unknown,
): Promise<AcpPromptContentBlock[]> {
  const imageDescriptors = normalizeAttachmentDescriptors(images);
  const fileDescriptors = normalizeAttachmentDescriptors(files);

  const imageBlocks: AcpPromptContentBlock[] = [];
  const fallbackImages: typeof imageDescriptors = [];

  for (const descriptor of imageDescriptors) {
    const ext = path.extname(descriptor.path).toLowerCase();
    const mimeType = IMAGE_MIME_BY_EXT[ext];
    if (!mimeType) {
      fallbackImages.push(descriptor);
      continue;
    }

    try {
      const bytes = await readFile(descriptor.path);
      imageBlocks.push({
        type: 'image',
        data: bytes.toString('base64'),
        mimeType,
      });
    } catch {
      fallbackImages.push(descriptor);
    }
  }

  const promptText = appendFilesInputTag(
    fallbackImages.length > 0 ? appendImagesInputTag(command || '', fallbackImages) : (command || ''),
    fileDescriptors,
  );

  const blocks: AcpPromptContentBlock[] = [];
  if (promptText.trim() || imageBlocks.length === 0) {
    blocks.push({ type: 'text', text: promptText });
  }
  blocks.push(...imageBlocks);
  return blocks;
}

function resolveAppDataDirForResume(providerSessionId: string | null): string | null {
  if (!providerSessionId) {
    return null;
  }

  let safeSessionId: string;
  try {
    safeSessionId = sanitizeLeafDirectoryName(providerSessionId, 'antigravity session id');
  } catch {
    return null;
  }

  const cliHomeDir = getAntigravityCliHomeDir();
  if (
    fsSync.existsSync(path.join(cliHomeDir, 'brain', safeSessionId))
    || fsSync.existsSync(path.join(cliHomeDir, 'conversations', `${safeSessionId}.db`))
  ) {
    return null;
  }

  const appHomeDir = getAntigravityAppHomeDir();
  if (
    fsSync.existsSync(path.join(appHomeDir, 'brain', safeSessionId))
    || fsSync.existsSync(path.join(appHomeDir, 'conversations', `${safeSessionId}.db`))
  ) {
    return path.basename(appHomeDir);
  }

  return null;
}

type AntigravityRuntimeDependencies = {
  createClient: (options: ConstructorParameters<typeof AntigravityAcpClient>[0]) => AntigravityAcpClient;
};

const defaultDependencies: AntigravityRuntimeDependencies = {
  createClient: (options) => new AntigravityAcpClient(options),
};

/**
 * Creates the Antigravity ACP runtime adapter. Exported for focused unit tests
 * that inject a fake ACP client.
 */
export function createAntigravityRuntime(
  dependencyOverrides: Partial<AntigravityRuntimeDependencies> = {},
): IProviderRuntime {
  const dependencies = { ...defaultDependencies, ...dependencyOverrides };

  const run = async (
    command: string,
    options: AnyRecord = {},
    writer: ProviderRuntimeWriter,
    context: ProviderRuntimeContext,
  ): Promise<void> => {
    const appSessionId = readOptionalString(options.sessionId) ?? null;
    const resumeSessionId = context.resolveProviderSessionId(appSessionId);
    const resolvedModel = await context.resolveResumeModel(appSessionId ?? undefined, options.model);
    const workingDir = readOptionalString(options.cwd)
      ?? readOptionalString(options.projectPath)
      ?? process.cwd();
    const toolsSettings = readObjectRecord(options.toolsSettings);
    const permissionMode = readOptionalString(options.permissionMode) ?? 'default';
    const bypassPermissions = permissionMode === 'bypassPermissions'
      || Boolean(options.skipPermissions)
      || Boolean(toolsSettings?.skipPermissions);
    const requestedEffort = readOptionalString(options.effort);
    const sessionSummary = readOptionalString(options.sessionSummary);
    const userId = writer.userId ?? null;

    const turnKey = appSessionId ?? resumeSessionId ?? crypto.randomUUID();
    let isLoadingHistory = false;
    let hasOpenStream = false;
    let completeSent = false;
    let turnEnded = false;
    let terminalNotificationSent = false;
    const emittedToolIds = new Set<string>();
    const turnPromptIds = new Set<string>();

    const turnSessionId = () => appSessionId ?? turn.providerSessionId ?? turnKey;
    const approvalsKey = () => appSessionId ?? turn.providerSessionId ?? turnKey;

    const flushOpenStream = () => {
      if (!hasOpenStream) {
        return;
      }
      hasOpenStream = false;
      writer.send(createNormalizedMessage({
        kind: 'stream_end',
        sessionId: turnSessionId(),
        provider: PROVIDER,
      }));
    };

    const notifyTerminalState = ({ exitCode = 0, error = null, aborted = false }: {
      exitCode?: number | null;
      error?: string | null;
      aborted?: boolean;
    }) => {
      if (terminalNotificationSent) {
        return;
      }
      terminalNotificationSent = true;
      const finalSessionId = turnSessionId();

      if (aborted) {
        reportRunStopped({
          userId,
          provider: PROVIDER,
          sessionId: finalSessionId,
          sessionName: sessionSummary,
          stopReason: 'aborted',
        });
        return;
      }

      if (exitCode === 0 && !error) {
        reportRunStopped({
          userId,
          provider: PROVIDER,
          sessionId: finalSessionId,
          sessionName: sessionSummary,
          stopReason: 'completed',
        });
        return;
      }

      reportRunFailed({
        userId,
        provider: PROVIDER,
        sessionId: finalSessionId,
        sessionName: sessionSummary,
        error: error || `Antigravity ACP run failed (exit code ${exitCode ?? 'unknown'})`,
      });
    };

    const handlePermissionRequest = async (
      params: AcpPermissionRequestParams,
    ): Promise<{ outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } }> => {
      const optionsList = Array.isArray(params.options) ? params.options : [];
      if (turn.aborted || turnEnded) {
        return { outcome: { outcome: 'cancelled' } };
      }

      const toolCall = readObjectRecord(params.toolCall) ?? {};
      const rawToolName = readOptionalString(toolCall.name) ?? readOptionalString(toolCall.title) ?? 'Tool';
      const rawInput = toolCall.rawInput ?? toolCall.args ?? {};
      const { toolName, toolInput } = mapAntigravityToolCall(rawToolName, rawInput);

      const isRemembered = rememberedApprovals.get(approvalsKey())?.has(toolName) ?? false;
      if (bypassPermissions || isRemembered) {
        const allowOption = pickPermissionOption(optionsList, { allow: true });
        if (allowOption) {
          return { outcome: { outcome: 'selected', optionId: allowOption.optionId } };
        }
      }

      flushOpenStream();
      const requestId = `agy_${crypto.randomUUID()}`;

      return new Promise((resolve) => {
        let settled = false;

        const finish = (
          response: { outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } },
          cancelReason?: string,
        ) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(pending.timer);
          pendingPrompts.delete(requestId);
          turnPromptIds.delete(requestId);
          writer.send(createNormalizedMessage({
            kind: cancelReason ? 'permission_cancelled' : 'permission_resolved',
            requestId,
            ...(cancelReason ? { reason: cancelReason } : {}),
            sessionId: turnSessionId(),
            provider: PROVIDER,
          }));
          resolve(response);
        };

        const pending: PendingAntigravityPrompt = {
          requestId,
          sessionId: appSessionId ?? turn.providerSessionId,
          toolName,
          input: toolInput,
          context: {
            toolCallId: readOptionalString(toolCall.toolCallId),
            title: readOptionalString(toolCall.title),
          },
          receivedAt: new Date(),
          timer: undefined,
          answer: (decision) => {
            if (decision.allow && decision.rememberEntry) {
              rememberToolApproval(approvalsKey(), toolName);
            }
            const chosen = pickPermissionOption(optionsList, decision);
            if (chosen) {
              finish({ outcome: { outcome: 'selected', optionId: chosen.optionId } });
            } else {
              finish({ outcome: { outcome: 'cancelled' } });
            }
          },
          settle: (reason) => {
            finish({ outcome: { outcome: 'cancelled' } }, reason ?? 'cancelled');
          },
        };

        pendingPrompts.set(requestId, pending);
        turnPromptIds.add(requestId);

        if (TOOL_APPROVAL_TIMEOUT_MS > 0) {
          pending.timer = setTimeout(() => {
            pending.settle('timeout');
          }, TOOL_APPROVAL_TIMEOUT_MS);
          pending.timer.unref?.();
        }

        writer.send(createNormalizedMessage({
          kind: 'permission_request',
          requestId,
          toolName,
          input: toolInput,
          context: pending.context,
          sessionId: turnSessionId(),
          provider: PROVIDER,
        }));
      });
    };

    const handleSessionUpdate = (_sessionId: string | null, update: AnyRecord) => {
      if (isLoadingHistory || turn.aborted || turnEnded) {
        return;
      }

      const updateType = readOptionalString(update.sessionUpdate);
      if (updateType === 'usage_update') {
        const size = Number(update.size ?? 0);
        if (turn.providerSessionId && Number.isFinite(size) && size > 0) {
          rememberAntigravityContextWindow(turn.providerSessionId, size);
        }
      }

      if (updateType === 'tool_call') {
        const toolId = readOptionalString(update.toolCallId);
        if (toolId) {
          if (emittedToolIds.has(toolId)) {
            return;
          }
          emittedToolIds.add(toolId);
        }
      }

      const normalized = context.normalizeMessage(update, turnSessionId());
      if (normalized.length === 0) {
        return;
      }

      for (const message of normalized) {
        if (message.kind === 'stream_delta') {
          hasOpenStream = true;
          writer.send(message);
          continue;
        }

        if (message.kind !== 'status') {
          flushOpenStream();
        }
        writer.send(message);
      }
    };

    const resumeAppDataDir = resolveAppDataDirForResume(resumeSessionId);
    const extraArgs = [
      ...(bypassPermissions ? ['--dangerously-skip-permissions'] : []),
      ...(resumeAppDataDir ? ['--app-data-dir', resumeAppDataDir] : []),
    ];
    const client = dependencies.createClient({
      cwd: workingDir,
      extraArgs,
      onSessionUpdate: handleSessionUpdate,
      onPermissionRequest: handlePermissionRequest,
    });

    const turn: AntigravityTurn = {
      key: turnKey,
      client,
      providerSessionId: resumeSessionId,
      aborted: false,
      abortFinished: null,
    };

    activeTurns.set(turn.key, turn);
    installExitHook();

    try {
      await client.initialize();

      let sessionInfo;
      if (resumeSessionId) {
        isLoadingHistory = true;
        try {
          sessionInfo = await client.loadSession(resumeSessionId, workingDir);
        } finally {
          isLoadingHistory = false;
        }
      } else {
        sessionInfo = await client.newSession(workingDir);
        turn.providerSessionId = sessionInfo.sessionId;
        if (!appSessionId && turn.key !== sessionInfo.sessionId) {
          activeTurns.delete(turn.key);
          turn.key = sessionInfo.sessionId;
          activeTurns.set(turn.key, turn);
        }
        writer.setSessionId?.(sessionInfo.sessionId);
        writer.send(createNormalizedMessage({
          kind: 'session_created',
          newSessionId: sessionInfo.sessionId,
          sessionId: sessionInfo.sessionId,
          provider: PROVIDER,
        }));
      }

      const activeProviderSessionId = turn.providerSessionId ?? sessionInfo.sessionId;
      turn.providerSessionId = activeProviderSessionId;

      // Apply permission mode, model, and thinking level on the live ACP session.
      const targetAcpMode = mapPermissionModeToAcpMode(permissionMode);
      const currentMode = sessionInfo.modes?.currentModeId
        ?? sessionInfo.configOptions?.find((option) => option.id === 'mode')?.currentValue;
      if (targetAcpMode && targetAcpMode !== currentMode) {
        await client.setConfigOption(activeProviderSessionId, 'mode', targetAcpMode).catch((error) => {
          console.warn('[Antigravity] Failed to set ACP mode:', error instanceof Error ? error.message : String(error));
        });
      }

      const { model: targetModel, thoughtLevel: targetThought } = resolveModelAndThoughtLevel(
        sessionInfo,
        resolvedModel,
        requestedEffort,
      );

      let latestConfigOptions = sessionInfo.configOptions;
      if (targetModel) {
        const currentModel = latestConfigOptions?.find((option) => option.id === 'model')?.currentValue;
        if (targetModel !== currentModel) {
          const updatedOptions = await client.setConfigOption(activeProviderSessionId, 'model', targetModel);
          if (updatedOptions.length > 0) {
            latestConfigOptions = updatedOptions;
          }
        }
      }

      if (targetThought) {
        const thoughtOption = latestConfigOptions?.find((option) => option.id === 'thought_level');
        const currentThought = thoughtOption?.currentValue;
        const supportsTargetThought = !thoughtOption?.options?.length
          || thoughtOption.options.some((entry) => entry.value === targetThought);
        if (supportsTargetThought && targetThought !== currentThought) {
          await client.setConfigOption(activeProviderSessionId, 'thought_level', targetThought).catch((error) => {
            console.warn('[Antigravity] Failed to set ACP thought_level:', error instanceof Error ? error.message : String(error));
          });
        }
      }

      const promptBlocks = await buildPromptBlocks(command, options.images, options.files);
      const result = await client.prompt(activeProviderSessionId, promptBlocks);

      flushOpenStream();

      if (result.usage) {
        const inputTokens = Number(result.usage.inputTokens ?? 0);
        const outputTokens = Number(result.usage.outputTokens ?? 0);
        const used = Number(result.usage.totalTokens ?? 0) || (inputTokens + outputTokens);
        if (used > 0) {
          writer.send(createNormalizedMessage({
            kind: 'status',
            text: 'token_budget',
            tokenBudget: {
              used,
              total: 1_048_576,
              inputTokens,
              outputTokens,
              breakdown: { input: inputTokens, output: outputTokens },
            },
            sessionId: turnSessionId(),
            provider: PROVIDER,
          }));
        }
      }

      if (!completeSent && !turn.aborted) {
        completeSent = true;
        writer.send(createCompleteMessage({
          provider: PROVIDER,
          sessionId: turnSessionId(),
          exitCode: 0,
        }));
      }

      notifyTerminalState({ exitCode: 0, aborted: turn.aborted });
    } catch (error) {
      flushOpenStream();

      if (turn.aborted) {
        notifyTerminalState({ exitCode: 0, aborted: true });
        return;
      }

      const installed = await context.isProviderInstalled();
      const message = !installed
        ? NOT_INSTALLED_MESSAGE
        : (error instanceof Error ? error.message : String(error));

      writer.send(createNormalizedMessage({
        kind: 'error',
        content: message,
        sessionId: turnSessionId(),
        provider: PROVIDER,
      }));

      if (!completeSent) {
        completeSent = true;
        writer.send(createCompleteMessage({
          provider: PROVIDER,
          sessionId: turnSessionId(),
          exitCode: 1,
        }));
      }

      notifyTerminalState({ exitCode: 1, error: message, aborted: false });
      throw error;
    } finally {
      turnEnded = true;
      for (const promptId of Array.from(turnPromptIds)) {
        pendingPrompts.get(promptId)?.settle('cancelled');
      }
      if (activeTurns.get(turn.key) === turn) {
        activeTurns.delete(turn.key);
      }
      await client.close();
    }
  };

  const abort = async (sessionId: string): Promise<boolean> => {
    const turn = activeTurns.get(sessionId);
    if (!turn) {
      return false;
    }

    if (turn.aborted) {
      await turn.abortFinished;
      return true;
    }

    turn.aborted = true;
    turn.abortFinished = (async () => {
      for (const prompt of Array.from(pendingPrompts.values())) {
        if (prompt.sessionId === sessionId || prompt.sessionId === turn.providerSessionId) {
          prompt.settle('cancelled');
        }
      }

      if (turn.providerSessionId) {
        turn.client.cancelSession(turn.providerSessionId);
      }
      await turn.client.close();
    })();

    await turn.abortFinished;
    return true;
  };

  const steer = async (sessionId: string, command: string, options: AnyRecord): Promise<boolean> => {
    const turn = activeTurns.get(sessionId);
    if (!turn || turn.aborted || !turn.providerSessionId) {
      return false;
    }

    const blocks = await buildPromptBlocks(command, options.images, options.files);
    // ACP handles a concurrent session/prompt on an active session as steering.
    void turn.client.prompt(turn.providerSessionId, blocks).catch((error) => {
      if (!turn.aborted) {
        console.warn('[Antigravity] Steering prompt failed:', error instanceof Error ? error.message : String(error));
      }
    });
    return true;
  };

  return {
    run,
    abort,
    steer,
    permissions: {
      resolve(requestId: string, decision: ProviderPermissionDecision): void {
        pendingPrompts.get(requestId)?.answer(decision);
      },
      listPending(sessionId: string) {
        return Array.from(pendingPrompts.values())
          .filter((prompt) => prompt.sessionId === sessionId)
          .map((prompt) => ({
            requestId: prompt.requestId,
            toolName: prompt.toolName,
            input: prompt.input,
            context: prompt.context,
            sessionId,
            receivedAt: prompt.receivedAt,
          }));
      },
    },
  };
}

/** Used by `AntigravityProvider` to execute live `agy acp` sessions. */
export const antigravityRuntime: IProviderRuntime = createAntigravityRuntime();
