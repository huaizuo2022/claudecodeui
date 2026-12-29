import os from 'node:os';
import path from 'node:path';
import { promises as fsPromises } from 'node:fs';

import chokidar, { type FSWatcher } from 'chokidar';

import { prewarmAntigravityRuntime } from '@/modules/providers/list/antigravity/antigravity-runtime.provider.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { sessionSynchronizerService } from '@/modules/providers/services/session-synchronizer.service.js';
import { broadcastSessionUpsertedBatch } from '@/modules/websocket/index.js';
import type { LLMProvider } from '@/shared/types.js';
import { getAntigravityHomeDirs } from '@/shared/utils.js';

type WatcherEventType = 'add' | 'change';

const PROVIDER_WATCH_PATHS: Array<{ provider: LLMProvider; rootPath: string }> = [
  {
    provider: 'claude',
    rootPath: path.join(os.homedir(), '.claude', 'projects'),
  },
  {
    provider: 'cursor',
    rootPath: path.join(os.homedir(), '.cursor', 'projects'),
  },
  {
    provider: 'codex',
    rootPath: path.join(os.homedir(), '.codex', 'sessions'),
  },
  {
    provider: 'opencode',
    rootPath: path.join(os.homedir(), '.local', 'share', 'opencode'),
  },
  ...getAntigravityHomeDirs().map((homeDir) => ({
    provider: 'antigravity' as const,
    rootPath: path.join(homeDir, 'brain'),
  })),
];

/**
 * What the watcher never descends into or reports. These used to be glob
 * strings, which chokidar v4 no longer understands: it takes a path, a RegExp
 * or a function, so the globs matched nothing and every file under every
 * provider root was watched and, with polling, stat()ed every interval (#1156).
 */
const IGNORED_DIRECTORY_NAMES = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  // Claude writes a subagent's transcript and large tool outputs here. The
  // synchronizer skips them already (#880); ignoring them here keeps the
  // watcher from walking them at all.
  'subagents',
  'tool-results',
]);
const IGNORED_FILE_NAMES = new Set(['.DS_Store']);
const IGNORED_FILE_SUFFIXES = ['.tmp', '.swp'];

const ANTIGRAVITY_TRANSCRIPT_FILE_NAMES = new Set(['transcript_full.jsonl', 'transcript.jsonl']);
const ANTIGRAVITY_SUMMARY_DB_FILE_NAMES = new Set([
  'conversation_summaries.db',
  'conversation_summaries.db-wal',
]);

function isIgnoredAntigravityPath(segments: string[]): boolean {
  // Expected transcript layout under brain/:
  //   <sessionId>/.system_generated/logs/transcript_full.jsonl (or transcript.jsonl)
  // Ignore sibling trees like scratch/, .user_uploaded/, steps/, chunks/, and media/
  // so polling never walks thousands of artifacts and step outputs.
  if (segments.length === 1) {
    return segments[0] === 'tempmediaStorage';
  }
  if (segments.length === 2) {
    return segments[1] !== '.system_generated';
  }
  if (segments.length === 3) {
    return segments[2] !== 'logs';
  }
  if (segments.length === 4) {
    return !ANTIGRAVITY_TRANSCRIPT_FILE_NAMES.has(segments[3]);
  }
  return true;
}

/**
 * Builds chokidar's `ignored` matcher for one watch root.
 *
 * Only the part of the path below `rootPath` is checked, so a home directory
 * that happens to sit under `/build` or `/dist` cannot hide a whole provider.
 *
 * Exported for the providers module's tests, which run it against chokidar on
 * a real directory tree.
 */
export function createWatcherIgnoredMatcher(
  rootPath: string,
  provider?: LLMProvider,
): (filePath: string) => boolean {
  return (filePath: string) => {
    const relativePath = path.relative(rootPath, filePath);
    // Outside the root is `..` as a whole component, or an absolute result
    // (another drive on Windows). A child called `..archive` is still inside.
    const isOutsideRoot = relativePath === '..'
      || relativePath.startsWith(`..${path.sep}`)
      || path.isAbsolute(relativePath);
    if (!relativePath || isOutsideRoot) {
      return false;
    }

    const segments = relativePath.split(path.sep);
    const baseName = segments[segments.length - 1];
    if (IGNORED_FILE_NAMES.has(baseName) || IGNORED_FILE_SUFFIXES.some((suffix) => baseName.endsWith(suffix))) {
      return true;
    }

    if (segments.some((segment) => IGNORED_DIRECTORY_NAMES.has(segment))) {
      return true;
    }

    if (provider === 'antigravity') {
      return isIgnoredAntigravityPath(segments);
    }

    return false;
  };
}

const PROJECTS_UPDATE_DEBOUNCE_MS = 500;
const PROJECTS_UPDATE_MAX_WAIT_MS = 2_000;
const SUMMARY_DB_SYNC_DEBOUNCE_MS = 2_500;
const TRANSCRIPT_SYNC_DEBOUNCE_MS = 1_000;

type PendingFileSync = {
  eventType: WatcherEventType;
  provider: LLMProvider;
  filePath: string;
};

type FileSyncScheduler = {
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
};

/**
 * Coalesces rapid per-file watcher events (such as SQLite WAL bursts or streaming
 * transcript writes) before running file synchronization, and ensures at most one
 * synchronization runs per file path at a time with a single trailing rerun.
 *
 * Exported for `server/modules/providers/tests/sessions-watcher.test.ts` to verify
 * debounce and in-flight coalescing behavior deterministically.
 */
export function createCoalescedFileSyncQueue(
  runSync: (item: PendingFileSync) => Promise<void>,
  getDebounceMs: (item: PendingFileSync) => number,
  scheduler: FileSyncScheduler = { setTimeout, clearTimeout },
): {
  schedule: (item: PendingFileSync) => void;
  clear: () => void;
} {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const inFlight = new Set<string>();
  const trailing = new Map<string, PendingFileSync>();

  const execute = async (key: string, item: PendingFileSync): Promise<void> => {
    inFlight.add(key);
    try {
      await runSync(item);
    } finally {
      inFlight.delete(key);
      const next = trailing.get(key);
      if (next) {
        trailing.delete(key);
        schedule(next);
      }
    }
  };

  const schedule = (item: PendingFileSync): void => {
    const key = `${item.provider}:${item.filePath}`;
    if (inFlight.has(key)) {
      trailing.set(key, item);
      return;
    }

    const existingTimer = timers.get(key);
    if (existingTimer) {
      scheduler.clearTimeout(existingTimer);
    }

    const delayMs = Math.max(0, getDebounceMs(item));
    const timer = scheduler.setTimeout(() => {
      timers.delete(key);
      void execute(key, item);
    }, delayMs);
    timers.set(key, timer);
  };

  const clear = (): void => {
    for (const timer of timers.values()) {
      scheduler.clearTimeout(timer);
    }
    timers.clear();
    trailing.clear();
  };

  return { schedule, clear };
}

function resolveFileSyncDebounceMs(item: PendingFileSync): number {
  if (
    item.provider === 'antigravity'
    && ANTIGRAVITY_SUMMARY_DB_FILE_NAMES.has(path.basename(item.filePath))
  ) {
    return SUMMARY_DB_SYNC_DEBOUNCE_MS;
  }
  return TRANSCRIPT_SYNC_DEBOUNCE_MS;
}

function shouldUsePollingForDirectoryTrees(): boolean {
  const override = process.env.CHOKIDAR_USEPOLLING?.trim().toLowerCase();
  if (override === 'true' || override === '1') {
    return true;
  }
  if (override === 'false' || override === '0') {
    return false;
  }
  // Chokidar v4 removed native fsevents and opens one kqueue fd per watched
  // directory when polling is disabled, which hits EMFILE on large provider
  // trees (e.g. ~/.gemini/antigravity/brain and ~/.claude/projects). Polling
  // with `ignored` pruning keeps open fds minimal across macOS, WSL, and Linux.
  return true;
}

function shouldUsePollingForSummaryFiles(): boolean {
  const override = process.env.CHOKIDAR_USEPOLLING?.trim().toLowerCase();
  if (override === 'true' || override === '1') {
    return true;
  }
  if (override === 'false' || override === '0') {
    return false;
  }
  // The summary DB watcher tracks only two files per home directory, so native
  // fs.watch on macOS uses negligible fds while delivering instant updates.
  return process.platform !== 'darwin';
}

const watchers: FSWatcher[] = [];

type PendingWatcherUpdate = {
  providers: Set<LLMProvider>;
  changeTypes: Set<WatcherEventType>;
  /**
   * Provider-native session ids reported by the synchronizers. They are
   * translated back to app-facing session rows at flush time, because the
   * transcript file names on disk only ever contain provider ids.
   */
  updatedSessionIds: Set<string>;
};

let pendingWatcherUpdate: PendingWatcherUpdate | null = null;
let pendingWatcherUpdateStartedAt: number | null = null;
let pendingWatcherFlushTimer: ReturnType<typeof setTimeout> | null = null;
let watcherRefreshInFlight = false;
let watcherRescheduleAfterRefresh = false;

/**
 * Filters watcher events to provider-specific session artifact file types.
 */
function isWatcherTargetFile(provider: LLMProvider, filePath: string): boolean {
  if (provider === 'opencode') {
    return path.basename(filePath) === 'opencode.db';
  }
  if (provider === 'antigravity') {
    const baseName = path.basename(filePath);
    return (
      ANTIGRAVITY_TRANSCRIPT_FILE_NAMES.has(baseName)
      || ANTIGRAVITY_SUMMARY_DB_FILE_NAMES.has(baseName)
    );
  }

  return filePath.endsWith('.jsonl');
}

function clearPendingWatcherFlushTimer(): void {
  if (pendingWatcherFlushTimer) {
    clearTimeout(pendingWatcherFlushTimer);
    pendingWatcherFlushTimer = null;
  }
}

function schedulePendingWatcherFlush(): void {
  if (!pendingWatcherUpdate) {
    return;
  }

  const now = Date.now();
  if (pendingWatcherUpdateStartedAt === null) {
    pendingWatcherUpdateStartedAt = now;
  }

  const elapsed = now - pendingWatcherUpdateStartedAt;
  const remainingMaxWait = Math.max(0, PROJECTS_UPDATE_MAX_WAIT_MS - elapsed);
  const delay = Math.min(PROJECTS_UPDATE_DEBOUNCE_MS, remainingMaxWait);

  clearPendingWatcherFlushTimer();
  pendingWatcherFlushTimer = setTimeout(() => {
    void flushPendingWatcherUpdate();
  }, delay);
}

function queuePendingWatcherUpdate(
  eventType: WatcherEventType,
  provider: LLMProvider,
  updatedSessionIds: string[]
): void {
  if (!pendingWatcherUpdate) {
    pendingWatcherUpdate = {
      providers: new Set<LLMProvider>(),
      changeTypes: new Set<WatcherEventType>(),
      updatedSessionIds: new Set<string>(),
    };
  }

  pendingWatcherUpdate.providers.add(provider);
  pendingWatcherUpdate.changeTypes.add(eventType);
  for (const updatedSessionId of updatedSessionIds) {
    if (updatedSessionId) {
      pendingWatcherUpdate.updatedSessionIds.add(updatedSessionId);
    }
  }

  schedulePendingWatcherFlush();
}

async function flushPendingWatcherUpdate(): Promise<void> {
  clearPendingWatcherFlushTimer();

  if (!pendingWatcherUpdate) {
    return;
  }

  if (watcherRefreshInFlight) {
    watcherRescheduleAfterRefresh = true;
    return;
  }

  const queuedUpdate = pendingWatcherUpdate;
  pendingWatcherUpdate = null;
  pendingWatcherUpdateStartedAt = null;
  watcherRefreshInFlight = true;

  try {
    // Per-session deltas instead of full project snapshots: an upsert of one
    // session can never clobber unrelated client state, so the frontend needs
    // no "suppress updates while a run is active" protection logic.
    await broadcastSessionUpsertedBatch(queuedUpdate.updatedSessionIds);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('Session watcher refresh failed while broadcasting session_upserted', { error: message });
  } finally {
    watcherRefreshInFlight = false;

    if (pendingWatcherUpdate || watcherRescheduleAfterRefresh) {
      watcherRescheduleAfterRefresh = false;
      schedulePendingWatcherFlush();
    }
  }
}

/**
 * Handles file watcher updates and triggers provider file-level synchronization.
 */
async function onUpdate(
  eventType: WatcherEventType,
  filePath: string,
  provider: LLMProvider
): Promise<void> {
  if (!isWatcherTargetFile(provider, filePath)) {
    return;
  }

  try {
    const result = await sessionSynchronizerService.synchronizeProviderFile(provider, filePath);
    if (!result.indexed) {
      return;
    }

    if (process.env.DEBUG_SESSIONS_WATCHER === '1') {
      console.log(`Session synchronization triggered by ${eventType} event for provider "${provider}"`, {
        filePath,
        sessionId: result.sessionId,
        ...(result.sessionIds.length > 1 ? { sessionCount: result.sessionIds.length } : {}),
      });
    }
    queuePendingWatcherUpdate(eventType, provider, result.sessionIds);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Session watcher sync failed for provider "${provider}"`, {
      eventType,
      filePath,
      error: message,
    });
  }
}

const fileSyncQueue = createCoalescedFileSyncQueue(
  async ({ eventType, filePath, provider }) => {
    await onUpdate(eventType, filePath, provider);
  },
  resolveFileSyncDebounceMs,
);

function enqueueUpdate(
  eventType: WatcherEventType,
  filePath: string,
  provider: LLMProvider,
): void {
  if (!isWatcherTargetFile(provider, filePath)) {
    return;
  }
  fileSyncQueue.schedule({ eventType, filePath, provider });
}

/**
 * Starts provider filesystem watchers and performs initial DB synchronization.
 */
export async function initializeSessionsWatcher(): Promise<void> {
  console.log('Setting up session watchers');

  const initialSync = await sessionSynchronizerService.synchronizeSessions();
  console.log('Initial session synchronization complete', {
    processedByProvider: initialSync.processedByProvider,
    prunedOrphans: initialSync.prunedOrphans,
    failures: initialSync.failures,
  });

  const usePollingForTrees = shouldUsePollingForDirectoryTrees();
  const usePollingForSummaries = shouldUsePollingForSummaryFiles();

  for (const { provider, rootPath } of PROVIDER_WATCH_PATHS) {
    try {
      await fsPromises.mkdir(rootPath, { recursive: true });

      const watcher = chokidar.watch(rootPath, {
        ignored: createWatcherIgnoredMatcher(rootPath, provider),
        persistent: true,
        ignoreInitial: true,
        followSymlinks: false,
        depth: 6,
        usePolling: usePollingForTrees,
        interval: 10_000,
        binaryInterval: 10_000,
      });

      watcher
        .on('add', (filePath: string) => {
          enqueueUpdate('add', filePath, provider);
        })
        .on('change', (filePath: string) => {
          enqueueUpdate('change', filePath, provider);
        })
        .on('error', (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`Session watcher error for provider "${provider}"`, { error: message });
        });

      watchers.push(watcher);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Failed to initialize session watcher for provider "${provider}"`, {
        rootPath,
        error: message,
      });
    }
  }

  // Also watch Antigravity's conversation_summaries.db (and its WAL) directly so
  // renames, workspace changes, and metadata updates made in Antigravity IDE/CLI
  // sync to Airhelm in real time without touching transcript_full.jsonl.
  for (const homeDir of getAntigravityHomeDirs()) {
    const dbTargets = [
      path.join(homeDir, 'conversation_summaries.db'),
      path.join(homeDir, 'conversation_summaries.db-wal'),
    ];
    try {
      await fsPromises.mkdir(homeDir, { recursive: true });
      const summaryWatcher = chokidar.watch(dbTargets, {
        persistent: true,
        ignoreInitial: true,
        followSymlinks: false,
        usePolling: usePollingForSummaries,
        interval: 6_000,
        binaryInterval: 6_000,
      });

      summaryWatcher
        .on('add', (filePath: string) => {
          enqueueUpdate('add', filePath, 'antigravity');
        })
        .on('change', (filePath: string) => {
          enqueueUpdate('change', filePath, 'antigravity');
        })
        .on('error', (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          console.error('Antigravity summary DB watcher error', { homeDir, error: message });
        });

      watchers.push(summaryWatcher);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Failed to initialize Antigravity summary DB watcher', { homeDir, error: message });
    }
  }

  // Warm Antigravity's model catalog and default shared ACP worker in the
  // background so the first UI switch and turn skip ~6-10s of cold startup.
  if (
    process.env.ANTIGRAVITY_PREWARM !== 'false'
    && process.env.NODE_ENV !== 'test'
    && !process.env.NODE_TEST_CONTEXT
  ) {
    void providerRegistry
      .resolveProvider('antigravity')
      .models
      .getSupportedModels()
      .catch(() => undefined);
    void prewarmAntigravityRuntime();
  }
}

/**
 * Stops all active provider session watchers.
 */
export async function closeSessionsWatcher(): Promise<void> {
  fileSyncQueue.clear();
  clearPendingWatcherFlushTimer();

  await Promise.all(
    watchers.map(async (watcher) => {
      try {
        await watcher.close();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('Failed to close session watcher', { error: message });
      }
    })
  );
  watchers.length = 0;
  pendingWatcherUpdate = null;
  pendingWatcherUpdateStartedAt = null;
  watcherRefreshInFlight = false;
  watcherRescheduleAfterRefresh = false;
}
