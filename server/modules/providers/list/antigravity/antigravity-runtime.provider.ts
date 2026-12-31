import crypto from 'node:crypto';
import fsSync from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  AntigravityAcpClient,
  type AcpConfigOption,
  type AcpMcpServer,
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

// 0 = wait indefinitely for user approval (matching Kettu) so turns never
// silently abort while the user is away from the window. Override with
// ANTIGRAVITY_TOOL_APPROVAL_TIMEOUT_MS if a bounded timeout is desired.
const TOOL_APPROVAL_TIMEOUT_MS = readTimeoutFromEnv('ANTIGRAVITY_TOOL_APPROVAL_TIMEOUT_MS', 0);
const DEFAULT_IDLE_SESSION_TTL_MS = readTimeoutFromEnv('ANTIGRAVITY_SESSION_IDLE_TTL_MS', 20 * 60_000);
const MAX_POOLED_SESSIONS = 12;
const MAX_SHARED_WORKERS = 4;
const MAX_SESSIONS_PER_SHARED_WORKER = 64;
const MAX_REMEMBERED_APPROVAL_SESSIONS = 500;
const SESSION_WILDCARD_APPROVAL = '*';

const AGY_TRANSIENT_NOT_FOUND_RE = /\bNOT_FOUND\s*\(\s*code\s*404\s*\)\s*:\s*Requested entity was not found\.?|404[^\n]*Requested entity was not found/i;
const DEFAULT_NOT_FOUND_RETRY_DELAYS_MS = [1_000, 2_500];
const DEFAULT_NOT_FOUND_MAX_RETRIES_PER_TURN = 6;
const AGY_TRANSIENT_NOT_FOUND_CONTINUE_PROMPT =
  'The previous model request failed with a transient 404 error. Continue from where you left off without repeating completed work.';

const DEFAULT_POISON_RETRY_BACKOFF_MS = [2_000, 5_000];
const RETRYABLE_ZERO_OUTPUT_ERROR_RE =
  /Antigravity ACP server exited|Antigravity ACP client (?:is )?closed|Unknown model ID|timed out after|EPIPE|ECONNRESET/i;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

type AntigravityTurn = {
  key: string;
  client: AntigravityAcpClient | null;
  sharedWorker: SharedAcpWorker | null;
  providerSessionId: string | null;
  aborted: boolean;
  abortFinished: Promise<void> | null;
  wakeRetryWait: (() => void) | null;
  setPermissionMode: ((permissionMode: string) => boolean) | null;
};

type PooledAcpSession = {
  key: string;
  client: AntigravityAcpClient;
  providerSessionId: string;
  workingDir: string;
  bypassPermissions: boolean;
  resumeAppDataDir: string | null;
  contextFingerprint: string;
  sessionInfo: {
    sessionId: string;
    modes?: { currentModeId?: string };
    configOptions?: AcpConfigOption[];
  };
  busy: boolean;
  lastActiveAt: number;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
};

type SharedSessionEntry = {
  providerSessionId: string;
  workingDir: string;
  contextFingerprint: string;
  sessionInfo: PooledAcpSession['sessionInfo'];
  lastActiveAt: number;
};

type SharedAcpWorker = {
  key: string;
  client: AntigravityAcpClient;
  bypassPermissions: boolean;
  resumeAppDataDir: string | null;
  initPromise: Promise<void>;
  sessions: Map<string, SharedSessionEntry>;
  activeTurns: number;
  lastActiveAt: number;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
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
const allPooledClients = new Set<AntigravityAcpClient>();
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
      void turn.client?.close();
    }
    for (const client of allPooledClients) {
      void client.close();
    }
    allPooledClients.clear();
  });
}

function isAgyTransientNotFoundError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return AGY_TRANSIENT_NOT_FOUND_RE.test(message);
}

function isRetryableZeroOutputError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return RETRYABLE_ZERO_OUTPUT_ERROR_RE.test(message);
}

function supportsPersistentPooling(client: AntigravityAcpClient): boolean {
  return typeof client.setHandlers === 'function' && typeof client.isClosed === 'function';
}

function supportsMultiplexedSharing(client: AntigravityAcpClient): boolean {
  return typeof client.registerSessionHandlers === 'function'
    && typeof client.addCloseListener === 'function'
    && typeof client.isClosed === 'function';
}

function buildSharedWorkerKey(bypassPermissions: boolean, resumeAppDataDir: string | null): string {
  return `${bypassPermissions ? 'bypass' : 'interactive'}:${resumeAppDataDir ?? 'cli'}`;
}

function waitForTurnDelay(turn: AntigravityTurn, delayMs: number): Promise<boolean> {
  if (turn.aborted) {
    return Promise.resolve(false);
  }
  if (delayMs <= 0) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      if (turn.wakeRetryWait === done) {
        turn.wakeRetryWait = null;
      }
      resolve(!turn.aborted);
    };
    const timer = setTimeout(done, delayMs);
    turn.wakeRetryWait = done;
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
  idleSessionTtlMs?: number;
  notFoundRetryDelaysMs?: number[];
  notFoundMaxRetriesPerTurn?: number;
  poisonRetryBackoffMs?: number[];
};

const defaultDependencies: AntigravityRuntimeDependencies = {
  createClient: (options) => new AntigravityAcpClient(options),
  idleSessionTtlMs: DEFAULT_IDLE_SESSION_TTL_MS,
  notFoundRetryDelaysMs: DEFAULT_NOT_FOUND_RETRY_DELAYS_MS,
  notFoundMaxRetriesPerTurn: DEFAULT_NOT_FOUND_MAX_RETRIES_PER_TURN,
  poisonRetryBackoffMs: DEFAULT_POISON_RETRY_BACKOFF_MS,
};

/**
 * Creates the Antigravity ACP runtime adapter. Exported for focused unit tests
 * that inject a fake ACP client.
 */
export function createAntigravityRuntime(
  dependencyOverrides: Partial<AntigravityRuntimeDependencies> = {},
): IProviderRuntime {
  return createAntigravityRuntimeInternal(dependencyOverrides).runtime;
}

function createAntigravityRuntimeInternal(
  dependencyOverrides: Partial<AntigravityRuntimeDependencies> = {},
): {
  runtime: IProviderRuntime;
  prewarm: () => Promise<void>;
} {
  const dependencies = { ...defaultDependencies, ...dependencyOverrides };
  const idleSessionTtlMs = dependencies.idleSessionTtlMs ?? DEFAULT_IDLE_SESSION_TTL_MS;
  const notFoundRetryDelaysMs = dependencies.notFoundRetryDelaysMs ?? DEFAULT_NOT_FOUND_RETRY_DELAYS_MS;
  const notFoundMaxRetriesPerTurn = dependencies.notFoundMaxRetriesPerTurn ?? DEFAULT_NOT_FOUND_MAX_RETRIES_PER_TURN;
  const poisonRetryBackoffMs = dependencies.poisonRetryBackoffMs ?? DEFAULT_POISON_RETRY_BACKOFF_MS;
  const sessionPool = new Map<string, PooledAcpSession>();
  const sharedWorkers = new Map<string, SharedAcpWorker>();

  const scheduleSharedWorkerIdleEviction = (worker: SharedAcpWorker): void => {
    clearTimeout(worker.idleTimer);
    if (worker.activeTurns > 0) {
      return;
    }
    if (worker.client.isClosed() || idleSessionTtlMs <= 0) {
      void evictSharedWorker(worker.key, worker.client);
      return;
    }
    worker.lastActiveAt = Date.now();
    worker.idleTimer = setTimeout(() => {
      if (worker.activeTurns === 0 && sharedWorkers.get(worker.key) === worker) {
        void evictSharedWorker(worker.key, worker.client);
      }
    }, idleSessionTtlMs);
    worker.idleTimer.unref?.();
  };

  const evictSharedWorker = async (key: string, expectedClient?: AntigravityAcpClient): Promise<void> => {
    const worker = sharedWorkers.get(key);
    if (!worker) {
      return;
    }
    if (expectedClient && worker.client !== expectedClient) {
      return;
    }
    clearTimeout(worker.idleTimer);
    sharedWorkers.delete(key);
    allPooledClients.delete(worker.client);
    worker.sessions.clear();
    await worker.client.close();
  };

  const evictOldestIdleSharedWorkerIfFull = async (): Promise<void> => {
    if (sharedWorkers.size < MAX_SHARED_WORKERS) {
      return;
    }
    let oldestIdle: SharedAcpWorker | null = null;
    for (const worker of sharedWorkers.values()) {
      if (worker.activeTurns > 0) {
        continue;
      }
      if (!oldestIdle || worker.lastActiveAt < oldestIdle.lastActiveAt) {
        oldestIdle = worker;
      }
    }
    if (oldestIdle) {
      await evictSharedWorker(oldestIdle.key, oldestIdle.client);
    }
  };

  const recordSharedSession = (worker: SharedAcpWorker, key: string, entry: SharedSessionEntry): void => {
    worker.sessions.delete(key);
    worker.sessions.set(key, entry);
    if (worker.sessions.size > MAX_SESSIONS_PER_SHARED_WORKER) {
      const oldestKey = worker.sessions.keys().next().value;
      if (oldestKey !== undefined) {
        worker.sessions.delete(oldestKey);
      }
    }
  };

  const acquireSharedWorker = async (
    bypassPermissions: boolean,
    resumeAppDataDir: string | null,
    extraArgs: string[],
    initialCwd: string,
    fallbackHandlers?: {
      onSessionUpdate?: (sessionId: string | null, update: AnyRecord) => void;
      onPermissionRequest?: (
        params: AcpPermissionRequestParams,
      ) => Promise<{ outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } }>;
      onClose?: (error: Error) => void;
    },
  ): Promise<{ worker: SharedAcpWorker | null; fallbackClient: AntigravityAcpClient | null }> => {
    if (idleSessionTtlMs <= 0) {
      return { worker: null, fallbackClient: null };
    }

    const workerKey = buildSharedWorkerKey(bypassPermissions, resumeAppDataDir);
    const existing = sharedWorkers.get(workerKey);
    if (existing && !existing.client.isClosed()) {
      clearTimeout(existing.idleTimer);
      try {
        await existing.initPromise;
      } catch {
        // Initialization failed; fall through to create a fresh worker.
      }
      if (sharedWorkers.get(workerKey) === existing && !existing.client.isClosed()) {
        return { worker: existing, fallbackClient: null };
      }
    } else if (existing) {
      await evictSharedWorker(workerKey, existing.client);
    }

    if (sharedWorkers.size >= MAX_SHARED_WORKERS) {
      await evictOldestIdleSharedWorkerIfFull();
      const createdWhileEvicting = sharedWorkers.get(workerKey);
      if (createdWhileEvicting && !createdWhileEvicting.client.isClosed()) {
        clearTimeout(createdWhileEvicting.idleTimer);
        try {
          await createdWhileEvicting.initPromise;
        } catch {
          // Fall through to spawn a fresh worker if the concurrent init failed.
        }
        if (sharedWorkers.get(workerKey) === createdWhileEvicting && !createdWhileEvicting.client.isClosed()) {
          return { worker: createdWhileEvicting, fallbackClient: null };
        }
      }
    }
    installExitHook();

    const client = dependencies.createClient({
      cwd: initialCwd,
      extraArgs,
      ...(fallbackHandlers ?? {}),
    });

    if (!supportsMultiplexedSharing(client)) {
      return { worker: null, fallbackClient: client };
    }

    // Shared workers route every session's updates and permission requests via
    // `registerSessionHandlers`, so clear any one-turn fallback callbacks.
    client.setHandlers?.({});

    const worker: SharedAcpWorker = {
      key: workerKey,
      client,
      bypassPermissions,
      resumeAppDataDir,
      initPromise: Promise.resolve(),
      sessions: new Map(),
      activeTurns: 0,
      lastActiveAt: Date.now(),
      idleTimer: undefined,
    };

    sharedWorkers.set(workerKey, worker);
    allPooledClients.add(client);
    client.addCloseListener(() => {
      if (sharedWorkers.get(workerKey) === worker) {
        clearTimeout(worker.idleTimer);
        sharedWorkers.delete(workerKey);
        allPooledClients.delete(client);
        worker.sessions.clear();
      }
    });

    worker.initPromise = client.initialize()
      .then(() => undefined)
      .catch(async (error) => {
        await evictSharedWorker(workerKey, client);
        throw error;
      });

    await worker.initPromise;
    return { worker, fallbackClient: null };
  };

  const evictPooledEntry = async (key: string, expectedClient?: AntigravityAcpClient): Promise<void> => {
    const entry = sessionPool.get(key);
    if (!entry) {
      return;
    }
    if (expectedClient && entry.client !== expectedClient) {
      return;
    }
    clearTimeout(entry.idleTimer);
    sessionPool.delete(key);
    allPooledClients.delete(entry.client);
    await entry.client.close();
  };

  const evictOldestIdleSessionIfFull = async (): Promise<void> => {
    if (sessionPool.size < MAX_POOLED_SESSIONS) {
      return;
    }
    let oldestIdle: PooledAcpSession | null = null;
    for (const entry of sessionPool.values()) {
      if (entry.busy) {
        continue;
      }
      if (!oldestIdle || entry.lastActiveAt < oldestIdle.lastActiveAt) {
        oldestIdle = entry;
      }
    }
    if (oldestIdle) {
      await evictPooledEntry(oldestIdle.key, oldestIdle.client);
    }
  };

  const releasePooledEntry = (entry: PooledAcpSession): void => {
    if (entry.client.isClosed() || idleSessionTtlMs <= 0) {
      void evictPooledEntry(entry.key, entry.client);
      return;
    }
    entry.busy = false;
    entry.lastActiveAt = Date.now();
    entry.client.setHandlers({
      onClose: () => {
        if (sessionPool.get(entry.key) === entry) {
          clearTimeout(entry.idleTimer);
          sessionPool.delete(entry.key);
          allPooledClients.delete(entry.client);
        }
      },
    });
    clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => {
      if (!entry.busy && sessionPool.get(entry.key) === entry) {
        void evictPooledEntry(entry.key, entry.client);
      }
    }, idleSessionTtlMs);
    entry.idleTimer.unref?.();
  };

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
    let bypassPermissions = permissionMode === 'bypassPermissions'
      || Boolean(options.skipPermissions)
      || Boolean(toolsSettings?.skipPermissions);
    const requestedEffort = readOptionalString(options.effort);
    const sessionSummary = readOptionalString(options.sessionSummary);
    const systemPromptAppend = readOptionalString(options.systemPromptAppend);
    const mcpServers: AcpMcpServer[] = [];
    if (Array.isArray(options.mcpServers)) {
      for (const raw of options.mcpServers as Array<{
        type?: string;
        name?: string;
        url?: string;
        headers?: Array<{ name: string; value: string }>;
        command?: string;
        args?: string[];
        env?: Record<string, string> | Array<{ name: string; value: string }>;
      }>) {
        if (!raw || typeof raw.name !== 'string' || !raw.name) continue;
        if (raw.type === 'http' && typeof raw.url === 'string' && raw.url) {
          mcpServers.push({
            type: 'http',
            name: raw.name,
            url: raw.url,
            ...(Array.isArray(raw.headers) ? { headers: raw.headers } : {}),
          });
        } else if (raw.type === 'stdio' && typeof raw.command === 'string' && raw.command) {
          const envArr: Array<{ name: string; value: string }> = Array.isArray(raw.env)
            ? raw.env
            : raw.env && typeof raw.env === 'object'
              ? Object.entries(raw.env).map(([name, value]) => ({ name, value: String(value) }))
              : [];
          mcpServers.push({
            name: raw.name,
            command: raw.command,
            args: Array.isArray(raw.args) ? raw.args : [],
            env: envArr,
          });
        }
      }
    }
    const contextFingerprint = crypto
      .createHash('sha256')
      .update(JSON.stringify({ systemPromptAppend: systemPromptAppend ?? '', mcpServers }))
      .digest('hex');
    const userId = writer.userId ?? null;

    const turnKey = appSessionId ?? resumeSessionId ?? crypto.randomUUID();
    let isLoadingHistory = false;
    let hasOpenStream = false;
    let completeSent = false;
    let turnEnded = false;
    let terminalNotificationSent = false;
    const emittedToolIds = new Set<string>();
    const updateStepsToolIds = new Set<string>();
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

      const rememberedSet = rememberedApprovals.get(approvalsKey());
      const isRemembered = Boolean(
        rememberedSet?.has(SESSION_WILDCARD_APPROVAL) || rememberedSet?.has(toolName),
      );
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
              const targetKey = decision.rememberEntry === SESSION_WILDCARD_APPROVAL || decision.rememberEntry === '__session__'
                ? SESSION_WILDCARD_APPROVAL
                : toolName;
              rememberToolApproval(approvalsKey(), targetKey);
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

      const toolId = readOptionalString(update.toolCallId);
      const rawName = readOptionalString(update.name);
      const rawTitle = readOptionalString(update.title);
      const meta = readObjectRecord(update._meta);
      const metaToolName = readOptionalString(meta?.toolName)
        ?? readOptionalString(readObjectRecord(meta?.antigravity)?.toolName)
        ?? readOptionalString(readObjectRecord(meta?.claudeCode)?.toolName);
      const normalizedCandidate = (rawName ?? metaToolName ?? '').trim().toLowerCase();
      const normalizedTitle = (rawTitle ?? '').trim().toLowerCase();
      const isUpdateSteps = normalizedCandidate === 'update_steps'
        || normalizedCandidate === 'run update_steps'
        || normalizedTitle === 'update_steps'
        || normalizedTitle === 'run update_steps';

      let effectiveUpdate = update;
      if (updateType === 'tool_call') {
        if (isUpdateSteps) {
          if (toolId) {
            updateStepsToolIds.add(toolId);
          }
        } else if (toolId) {
          if (emittedToolIds.has(toolId)) {
            return;
          }
          emittedToolIds.add(toolId);
        }
      } else if (updateType === 'tool_call_update' && toolId && (isUpdateSteps || updateStepsToolIds.has(toolId))) {
        updateStepsToolIds.add(toolId);
        if (!rawName) {
          effectiveUpdate = { ...update, name: 'update_steps' };
        }
      }

      const normalized = context.normalizeMessage(effectiveUpdate, turnSessionId());
      if (normalized.length === 0) {
        return;
      }

      turnSawProgress = true;
      notFoundConsecutiveRetries = 0;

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

    const turn: AntigravityTurn = {
      key: turnKey,
      client: null,
      sharedWorker: null,
      providerSessionId: resumeSessionId,
      aborted: false,
      abortFinished: null,
      wakeRetryWait: null,
      setPermissionMode: (nextMode: string) => {
        if (turn.aborted || turnEnded) {
          return false;
        }
        bypassPermissions = nextMode === 'bypassPermissions'
          || Boolean(options.skipPermissions)
          || Boolean(toolsSettings?.skipPermissions);
        if (bypassPermissions) {
          for (const promptId of Array.from(turnPromptIds)) {
            pendingPrompts.get(promptId)?.answer({ allow: true });
          }
        }
        return true;
      },
    };

    let turnSawProgress = false;
    let notFoundConsecutiveRetries = 0;
    let notFoundTotalRetries = 0;
    let poisonRetries = 0;
    const poolRef: { current: PooledAcpSession | null } = { current: null };
    const sharedWorkerRef: { current: SharedAcpWorker | null } = { current: null };
    let unregisterSessionHandlers: (() => void) | null = null;
    let unregisterCloseListener: (() => void) | null = null;
    let shouldCloseClientOnFinish = false;

    const detachSharedTurnHandlers = () => {
      unregisterSessionHandlers?.();
      unregisterSessionHandlers = null;
      unregisterCloseListener?.();
      unregisterCloseListener = null;
    };

    const releaseSharedTurn = (options: { evictWorker?: boolean; dropSessionCache?: boolean } = {}) => {
      detachSharedTurnHandlers();
      const worker = sharedWorkerRef.current;
      if (!worker) {
        return;
      }
      sharedWorkerRef.current = null;
      if (turn.sharedWorker === worker) {
        turn.sharedWorker = null;
      }
      worker.activeTurns = Math.max(0, worker.activeTurns - 1);
      if (options.dropSessionCache) {
        worker.sessions.delete(turn.key);
      }
      if (options.evictWorker && (worker.client.isClosed() || worker.activeTurns === 0)) {
        void evictSharedWorker(worker.key, worker.client);
      } else {
        scheduleSharedWorkerIdleEviction(worker);
      }
    };

    const cancelPendingTurnPrompts = (reason: string) => {
      for (const promptId of Array.from(turnPromptIds)) {
        pendingPrompts.get(promptId)?.settle(reason);
      }
    };

    const spawnAndPrepareClient = async (): Promise<{
      client: AntigravityAcpClient;
      activeProviderSessionId: string;
      sessionInfo: PooledAcpSession['sessionInfo'];
      reused: boolean;
    }> => {
      const sessionOpenOpts = {
        ...(mcpServers.length > 0 ? { mcpServers } : {}),
        ...(systemPromptAppend ? { systemPromptAppend } : {}),
      };
      const hasSessionOpenOpts = mcpServers.length > 0 || Boolean(systemPromptAppend);
      const effectiveResumeId = turn.providerSessionId ?? resumeSessionId;

      // Fast path: reuse or create a shared multiplexed `agy acp` worker keyed
      // by process-level flags (`bypassPermissions`, `resumeAppDataDir`) so new
      // sessions skip the multi-second subprocess + MCP cold start.
      let fallbackClient: AntigravityAcpClient | null = null;
      if (!sessionPool.has(turn.key) && idleSessionTtlMs > 0) {
        const acquired = await acquireSharedWorker(
          bypassPermissions,
          resumeAppDataDir,
          extraArgs,
          workingDir,
          {
            onSessionUpdate: handleSessionUpdate,
            onPermissionRequest: handlePermissionRequest,
            onClose: () => cancelPendingTurnPrompts('transport_closed'),
          },
        );
        fallbackClient = acquired.fallbackClient;

        if (acquired.worker) {
          const worker = acquired.worker;
          worker.activeTurns += 1;
          clearTimeout(worker.idleTimer);
          sharedWorkerRef.current = worker;
          turn.sharedWorker = worker;
          turn.client = worker.client;
          unregisterCloseListener = worker.client.addCloseListener(() => {
            cancelPendingTurnPrompts('transport_closed');
          });

          try {
            const cachedSession = worker.sessions.get(turn.key);
            if (
              cachedSession
              && cachedSession.workingDir === workingDir
              && cachedSession.contextFingerprint === contextFingerprint
              && (!effectiveResumeId || cachedSession.providerSessionId === effectiveResumeId)
            ) {
              cachedSession.lastActiveAt = Date.now();
              turn.providerSessionId = cachedSession.providerSessionId;
              unregisterSessionHandlers = worker.client.registerSessionHandlers(cachedSession.providerSessionId, {
                onSessionUpdate: handleSessionUpdate,
                onPermissionRequest: handlePermissionRequest,
              });
              return {
                client: worker.client,
                activeProviderSessionId: cachedSession.providerSessionId,
                sessionInfo: cachedSession.sessionInfo,
                reused: true,
              };
            }

            let sessionInfo: PooledAcpSession['sessionInfo'] | undefined;
            if (effectiveResumeId) {
              isLoadingHistory = true;
              unregisterSessionHandlers = worker.client.registerSessionHandlers(effectiveResumeId, {
                onSessionUpdate: handleSessionUpdate,
                onPermissionRequest: handlePermissionRequest,
              });
              try {
                sessionInfo = hasSessionOpenOpts
                  ? await worker.client.loadSession(effectiveResumeId, workingDir, sessionOpenOpts)
                  : await worker.client.loadSession(effectiveResumeId, workingDir);
              } catch (loadError) {
                const loadMsg = loadError instanceof Error ? loadError.message : String(loadError);
                if (appSessionId && effectiveResumeId === appSessionId && /session not found/i.test(loadMsg)) {
                  console.warn(`[Antigravity] Dangling session ${effectiveResumeId} not found in ACP; creating fresh session.`);
                  unregisterSessionHandlers?.();
                  unregisterSessionHandlers = null;
                } else {
                  throw loadError;
                }
              } finally {
                isLoadingHistory = false;
              }
            }

            if (!sessionInfo) {
              sessionInfo = hasSessionOpenOpts
                ? await worker.client.newSession(workingDir, sessionOpenOpts)
                : await worker.client.newSession(workingDir);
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

            if (!unregisterSessionHandlers) {
              unregisterSessionHandlers = worker.client.registerSessionHandlers(activeProviderSessionId, {
                onSessionUpdate: handleSessionUpdate,
                onPermissionRequest: handlePermissionRequest,
              });
            }

            recordSharedSession(worker, turn.key, {
              providerSessionId: activeProviderSessionId,
              workingDir,
              contextFingerprint,
              sessionInfo,
              lastActiveAt: Date.now(),
            });

            return {
              client: worker.client,
              activeProviderSessionId,
              sessionInfo,
              reused: false,
            };
          } catch (error) {
            releaseSharedTurn({ evictWorker: worker.client.isClosed(), dropSessionCache: true });
            if (turn.client === worker.client) {
              turn.client = null;
            }
            throw error;
          }
        }
      }

      // Compatibility path: single-session pool (or ephemeral client) when the
      // injected client does not support per-session multiplexing or pooling is disabled.
      const existing = sessionPool.get(turn.key);
      if (
        existing
        && !existing.busy
        && !existing.client.isClosed()
        && existing.workingDir === workingDir
        && existing.bypassPermissions === bypassPermissions
        && existing.resumeAppDataDir === resumeAppDataDir
        && existing.contextFingerprint === contextFingerprint
        && (!resumeSessionId || existing.providerSessionId === resumeSessionId)
      ) {
        clearTimeout(existing.idleTimer);
        existing.busy = true;
        existing.lastActiveAt = Date.now();
        existing.client.setHandlers({
          onSessionUpdate: handleSessionUpdate,
          onPermissionRequest: handlePermissionRequest,
          onClose: () => cancelPendingTurnPrompts('transport_closed'),
        });
        poolRef.current = existing;
        turn.client = existing.client;
        turn.providerSessionId = existing.providerSessionId;
        return {
          client: existing.client,
          activeProviderSessionId: existing.providerSessionId,
          sessionInfo: existing.sessionInfo,
          reused: true,
        };
      }

      if (existing) {
        await evictPooledEntry(turn.key, existing.client);
      }
      await evictOldestIdleSessionIfFull();

      const client = fallbackClient ?? dependencies.createClient({
        cwd: workingDir,
        extraArgs,
        onSessionUpdate: handleSessionUpdate,
        onPermissionRequest: handlePermissionRequest,
        onClose: () => cancelPendingTurnPrompts('transport_closed'),
      });
      if (fallbackClient && typeof fallbackClient.setHandlers === 'function') {
        fallbackClient.setHandlers({
          onSessionUpdate: handleSessionUpdate,
          onPermissionRequest: handlePermissionRequest,
          onClose: () => cancelPendingTurnPrompts('transport_closed'),
        });
      }
      turn.client = client;

      try {
        await client.initialize();

        let sessionInfo: PooledAcpSession['sessionInfo'] | undefined;
        if (effectiveResumeId) {
          isLoadingHistory = true;
          try {
            sessionInfo = hasSessionOpenOpts
              ? await client.loadSession(effectiveResumeId, workingDir, sessionOpenOpts)
              : await client.loadSession(effectiveResumeId, workingDir);
          } catch (loadError) {
            const loadMsg = loadError instanceof Error ? loadError.message : String(loadError);
            // Self-heal dangling app sessions (e.g. provider_session_id mistakenly equal
            // to appSessionId with no ACP transcript on disk) by starting a fresh ACP session.
            if (appSessionId && effectiveResumeId === appSessionId && /session not found/i.test(loadMsg)) {
              console.warn(`[Antigravity] Dangling session ${effectiveResumeId} not found in ACP; creating fresh session.`);
            } else {
              throw loadError;
            }
          } finally {
            isLoadingHistory = false;
          }
        }
        if (!sessionInfo) {
          sessionInfo = hasSessionOpenOpts
            ? await client.newSession(workingDir, sessionOpenOpts)
            : await client.newSession(workingDir);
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

        if (supportsPersistentPooling(client) && idleSessionTtlMs > 0) {
          const entry: PooledAcpSession = {
            key: turn.key,
            client,
            providerSessionId: activeProviderSessionId,
            workingDir,
            bypassPermissions,
            resumeAppDataDir,
            contextFingerprint,
            sessionInfo,
            busy: true,
            lastActiveAt: Date.now(),
            idleTimer: undefined,
          };
          sessionPool.set(turn.key, entry);
          allPooledClients.add(client);
          poolRef.current = entry;
        } else {
          poolRef.current = null;
        }

        return {
          client,
          activeProviderSessionId,
          sessionInfo,
          reused: false,
        };
      } catch (error) {
        await client.close();
        if (turn.client === client) {
          turn.client = null;
        }
        throw error;
      }
    };

    const syncSessionConfig = async (
      client: AntigravityAcpClient,
      activeProviderSessionId: string,
      sessionInfo: PooledAcpSession['sessionInfo'],
    ): Promise<void> => {
      const targetAcpMode = mapPermissionModeToAcpMode(permissionMode);
      const currentMode = sessionInfo.modes?.currentModeId
        ?? sessionInfo.configOptions?.find((option) => option.id === 'mode')?.currentValue;
      if (targetAcpMode && targetAcpMode !== currentMode) {
        const updated = await client.setConfigOption(activeProviderSessionId, 'mode', targetAcpMode).catch((error) => {
          console.warn('[Antigravity] Failed to set ACP mode:', error instanceof Error ? error.message : String(error));
          return [] as AcpConfigOption[];
        });
        if (updated.length > 0) {
          sessionInfo.configOptions = updated;
        }
        if (sessionInfo.modes) {
          sessionInfo.modes.currentModeId = targetAcpMode;
        } else {
          sessionInfo.modes = { currentModeId: targetAcpMode };
        }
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
            sessionInfo.configOptions = updatedOptions;
          }
        }
      }

      if (targetThought) {
        const thoughtOption = latestConfigOptions?.find((option) => option.id === 'thought_level');
        const currentThought = thoughtOption?.currentValue;
        const supportsTargetThought = !thoughtOption?.options?.length
          || thoughtOption.options.some((entry) => entry.value === targetThought);
        if (supportsTargetThought && targetThought !== currentThought) {
          const updatedOptions = await client.setConfigOption(
            activeProviderSessionId,
            'thought_level',
            targetThought,
          ).catch((error) => {
            console.warn('[Antigravity] Failed to set ACP thought_level:', error instanceof Error ? error.message : String(error));
            return [] as AcpConfigOption[];
          });
          if (updatedOptions.length > 0) {
            sessionInfo.configOptions = updatedOptions;
          }
        }
      }
    };

    activeTurns.set(turn.key, turn);
    installExitHook();

    try {
      const initialPromptBlocks = await buildPromptBlocks(command, options.images, options.files);
      let nextPromptBlocks = initialPromptBlocks;
      let prepared: Awaited<ReturnType<typeof spawnAndPrepareClient>> | null = null;
      let result: Awaited<ReturnType<AntigravityAcpClient['prompt']>>;

      for (;;) {
        try {
          if (!prepared || (prepared.client.isClosed?.() ?? false)) {
            prepared = await spawnAndPrepareClient();
            if (turn.aborted) {
              throw new Error('Antigravity turn aborted before prompt.');
            }
            await syncSessionConfig(prepared.client, prepared.activeProviderSessionId, prepared.sessionInfo);
          }
          if (turn.aborted) {
            throw new Error('Antigravity turn aborted before prompt.');
          }
          result = await prepared.client.prompt(prepared.activeProviderSessionId, nextPromptBlocks);
          break;
        } catch (attemptError) {
          if (turn.aborted) {
            throw attemptError;
          }

          // 1. Kettu-style transient upstream 404 continuation retry (mid-turn safe).
          if (
            isAgyTransientNotFoundError(attemptError)
            && notFoundConsecutiveRetries < notFoundRetryDelaysMs.length
            && notFoundTotalRetries < notFoundMaxRetriesPerTurn
          ) {
            const delayMs = notFoundRetryDelaysMs[notFoundConsecutiveRetries];
            notFoundConsecutiveRetries += 1;
            notFoundTotalRetries += 1;
            console.warn(
              `[Antigravity] Transient 404 on session ${turnSessionId()}, retrying (${notFoundTotalRetries}/${notFoundMaxRetriesPerTurn}) in ${delayMs}ms`,
            );
            const shouldContinue = await waitForTurnDelay(turn, delayMs);
            if (!shouldContinue) {
              throw attemptError;
            }
            nextPromptBlocks = [{ type: 'text', text: AGY_TRANSIENT_NOT_FOUND_CONTINUE_PROMPT }];
            continue;
          }

          // 2. Kettu-style zero-output poisoned/crashed process eviction & respawn retry.
          if (
            !turnSawProgress
            && poisonRetries < poisonRetryBackoffMs.length
            && isRetryableZeroOutputError(attemptError)
          ) {
            const delayMs = poisonRetryBackoffMs[poisonRetries];
            poisonRetries += 1;
            console.warn(
              `[Antigravity] Zero-output ACP failure on session ${turnSessionId()}, evicting process and retrying (${poisonRetries}/${poisonRetryBackoffMs.length}) in ${delayMs}ms:`,
              attemptError instanceof Error ? attemptError.message : String(attemptError),
            );
            if (sharedWorkerRef.current) {
              releaseSharedTurn({ evictWorker: true, dropSessionCache: true });
            } else if (poolRef.current) {
              await evictPooledEntry(poolRef.current.key, poolRef.current.client);
              poolRef.current = null;
            } else if (turn.client) {
              await turn.client.close();
            }
            prepared = null;
            turn.client = null;
            const shouldContinue = await waitForTurnDelay(turn, delayMs);
            if (!shouldContinue) {
              throw attemptError;
            }
            nextPromptBlocks = initialPromptBlocks;
            continue;
          }

          shouldCloseClientOnFinish = true;
          throw attemptError;
        }
      }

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
        shouldCloseClientOnFinish = true;
        notifyTerminalState({ exitCode: 0, aborted: true });
        return;
      }

      shouldCloseClientOnFinish = true;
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
      cancelPendingTurnPrompts('cancelled');
      if (activeTurns.get(turn.key) === turn) {
        activeTurns.delete(turn.key);
      }

      const clientToFinish = turn.client;
      const pooledEntry = poolRef.current;
      if (sharedWorkerRef.current) {
        const transportDead = Boolean(clientToFinish?.isClosed?.());
        releaseSharedTurn({
          evictWorker: transportDead,
          dropSessionCache: shouldCloseClientOnFinish || turn.aborted || transportDead,
        });
      } else if (pooledEntry && !shouldCloseClientOnFinish && !turn.aborted && clientToFinish && !(clientToFinish.isClosed?.() ?? false)) {
        releasePooledEntry(pooledEntry);
      } else if (pooledEntry) {
        await evictPooledEntry(pooledEntry.key, pooledEntry.client);
      } else if (clientToFinish) {
        await clientToFinish.close();
      }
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
    turn.wakeRetryWait?.();
    turn.abortFinished = (async () => {
      for (const prompt of Array.from(pendingPrompts.values())) {
        if (prompt.sessionId === sessionId || prompt.sessionId === turn.providerSessionId) {
          prompt.settle('cancelled');
        }
      }

      if (turn.providerSessionId && turn.client) {
        turn.client.cancelSession(turn.providerSessionId);
      }

      // On a shared multiplexed worker, `session/cancel` stops only this
      // session without disrupting concurrent turns running on the same process.
      if (turn.sharedWorker) {
        turn.sharedWorker.sessions.delete(turn.key);
        return;
      }

      await evictPooledEntry(turn.key);
      if (turn.client) {
        await turn.client.close();
      }
    })();

    await turn.abortFinished;
    return true;
  };

  const steer = async (sessionId: string, command: string, options: AnyRecord): Promise<boolean> => {
    const turn = activeTurns.get(sessionId);
    if (!turn || turn.aborted || !turn.providerSessionId || !turn.client) {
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

  const setPermissionMode = (sessionId: string, permissionMode: string): boolean => {
    const turn = activeTurns.get(sessionId);
    if (!turn || turn.aborted || !turn.setPermissionMode) {
      return false;
    }
    return turn.setPermissionMode(permissionMode);
  };

  const prewarm = async (): Promise<void> => {
    if (idleSessionTtlMs <= 0) {
      return;
    }
    try {
      const { worker, fallbackClient } = await acquireSharedWorker(
        true,
        null,
        ['--dangerously-skip-permissions'],
        os.homedir(),
      );
      if (worker) {
        scheduleSharedWorkerIdleEviction(worker);
      } else if (fallbackClient) {
        await fallbackClient.close();
      }
    } catch {
      // Best-effort prewarm: ignore if `agy` is unavailable or unauthenticated.
    }
  };

  return {
    prewarm,
    runtime: {
      run,
      abort,
      steer,
      setPermissionMode,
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
    },
  };
}

const defaultAntigravityRuntimeController = createAntigravityRuntimeInternal();

/** Used by `AntigravityProvider` to execute live `agy acp` sessions. */
export const antigravityRuntime: IProviderRuntime = defaultAntigravityRuntimeController.runtime;

/**
 * Warms the default shared `agy acp` worker in the background so the first
 * Antigravity turn skips subprocess spawn + handshake overhead.
 *
 * Used by `sessions-watcher.service.ts` on server startup.
 */
export function prewarmAntigravityRuntime(): Promise<void> {
  if (
    process.env.ANTIGRAVITY_PREWARM === 'false'
    || process.env.NODE_ENV === 'test'
    || Boolean(process.env.NODE_TEST_CONTEXT)
  ) {
    return Promise.resolve();
  }
  return defaultAntigravityRuntimeController.prewarm();
}
