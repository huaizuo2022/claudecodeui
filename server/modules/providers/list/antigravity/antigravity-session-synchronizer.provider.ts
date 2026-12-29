import fsSync from 'node:fs';
import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

import { sessionsDb } from '@/modules/database/index.js';
import { unwrapAntigravityUserPrompt } from '@/modules/providers/list/antigravity/antigravity-sessions.provider.js';
import type { IProviderSessionSynchronizer } from '@/shared/interfaces.js';
import {
  extractFirstValidJsonlData,
  getAntigravityHomeDirs,
  isUntitledSessionName,
  normalizeSessionName,
  parseTimestampMillis,
  readFileTimestamps,
  readObjectRecord,
  readOptionalString,
} from '@/shared/utils.js';

type HistoryMetadata = {
  workspace: string;
  display?: string;
};

type SummaryMetadata = {
  workspace?: string;
  title?: string;
  lastModifiedAt?: string;
  isSubagent: boolean;
};

type ConversationSummaryRow = {
  conversation_id: string;
  title: string | null;
  workspace_uris: string | null;
  parent_conversation_id: string | null;
  nesting_depth: number | null;
  agent_name?: string | null;
  last_modified_time?: string | null;
};

const UUID_LIKE_PATTERN = /^[a-zA-Z0-9._-]{8,120}$/;
const SUMMARY_DB_FILENAME = 'conversation_summaries.db';
const SUMMARY_DB_WAL_FILENAME = 'conversation_summaries.db-wal';
// Fail fast instead of blocking the Node.js event loop synchronously while
// Antigravity holds a write lock; the watcher will re-sync on the next event.
const SUMMARY_DB_BUSY_TIMEOUT_MS = 0;
const FALLBACK_SESSION_NAME = 'Untitled Antigravity Session';

function isSummaryDbPath(filePath: string, homeDir: string): boolean {
  const resolvedFile = path.resolve(filePath);
  const resolvedHome = path.resolve(homeDir);
  return (
    resolvedFile === path.join(resolvedHome, SUMMARY_DB_FILENAME)
    || resolvedFile === path.join(resolvedHome, SUMMARY_DB_WAL_FILENAME)
  );
}

const TRANSCRIPT_RESOLVE_BATCH_SIZE = 24;

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function resolveTranscriptFileForSession(homeDir: string, sessionId: string): Promise<string | null> {
  const logsDir = path.join(homeDir, 'brain', sessionId, '.system_generated', 'logs');
  const fullPath = path.join(logsDir, 'transcript_full.jsonl');
  if (await pathExists(fullPath)) {
    return fullPath;
  }
  const compactPath = path.join(logsDir, 'transcript.jsonl');
  if (await pathExists(compactPath)) {
    return compactPath;
  }
  return null;
}

function shouldAdoptAntigravitySummaryTitle(
  existing: ReturnType<typeof sessionsDb.getSessionById>,
  normalizedSummaryTitle: string,
  summaryUpdatedAt?: string,
): boolean {
  if (!normalizedSummaryTitle || isUntitledSessionName(normalizedSummaryTitle)) {
    return false;
  }
  if (!existing) {
    return true;
  }
  const existingName = existing.custom_name;
  if (!existingName || isUntitledSessionName(existingName)) {
    return true;
  }
  if (existingName === normalizedSummaryTitle) {
    return false;
  }
  // If we previously recorded the provider title and it changed in Antigravity,
  // adopt the new title immediately (same baseline reconciliation as Claude).
  if (existing.provider_title) {
    return existing.provider_title !== normalizedSummaryTitle;
  }
  // Legacy rows without `provider_title`: if the user never renamed the row in
  // Airhelm, or Antigravity's metadata timestamp is newer than Airhelm's rename,
  // adopt Antigravity's title.
  const localRenameMs = parseTimestampMillis(existing.custom_name_updated_at);
  if (localRenameMs <= 0) {
    return true;
  }
  const summaryMs = parseTimestampMillis(summaryUpdatedAt);
  return summaryMs > localRenameMs;
}

function parseWorkspaceUri(candidate: unknown): string | undefined {
  const raw = readOptionalString(candidate);
  if (!raw) {
    return undefined;
  }

  if (raw.startsWith('file://')) {
    try {
      return readOptionalString(fileURLToPath(raw));
    } catch {
      return undefined;
    }
  }

  return raw;
}

/**
 * Extracts the primary filesystem workspace path from Antigravity's
 * `conversation_summaries.workspace_uris` column (typically a JSON array of
 * `file://` URIs such as `["file:///Users/alice/app"]`).
 *
 * Exported for unit tests in `antigravity-provider.test.ts`.
 */
export function parseAntigravityWorkspaceUris(rawWorkspaceUris: string | null | undefined): string | undefined {
  const trimmed = readOptionalString(rawWorkspaceUris);
  if (!trimmed) {
    return undefined;
  }

  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          const workspace = parseWorkspaceUri(entry);
          if (workspace) {
            return workspace;
          }
        }
        return undefined;
      }
    } catch {
      return undefined;
    }
  }

  return parseWorkspaceUri(trimmed);
}

function hasSummaryColumn(db: Database.Database, columnName: string): boolean {
  const columns = db.prepare('PRAGMA table_info(conversation_summaries)').all() as Array<{ name?: string }>;
  return columns.some((column) => column.name === columnName);
}

function buildSummarySelectSql(db: Database.Database): string {
  const agentNameSelect = hasSummaryColumn(db, 'agent_name')
    ? 'agent_name'
    : "'' AS agent_name";
  const lastModifiedSelect = hasSummaryColumn(db, 'last_modified_time')
    ? 'last_modified_time'
    : 'NULL AS last_modified_time';
  return `
      SELECT
        conversation_id,
        title,
        workspace_uris,
        parent_conversation_id,
        nesting_depth,
        ${agentNameSelect},
        ${lastModifiedSelect}
      FROM conversation_summaries
    `;
}

function parseSummaryTimestampIso(rawValue: string | null | undefined): string | undefined {
  const trimmed = readOptionalString(rawValue);
  if (!trimmed) {
    return undefined;
  }
  // ISO parsing keeps Antigravity's year-1 sentinel from being read as 2001.
  const millis = parseTimestampMillis(trimmed.replace(' ', 'T'));
  return millis > 0 ? new Date(millis).toISOString() : undefined;
}

function pickLatestIsoTimestamp(left?: string, right?: string): string | undefined {
  const leftMs = parseTimestampMillis(left);
  const rightMs = parseTimestampMillis(right);
  if (leftMs <= 0 && rightMs <= 0) {
    return left ?? right;
  }
  return rightMs > leftMs ? new Date(rightMs).toISOString() : new Date(leftMs).toISOString();
}

function toSummaryMetadata(row: ConversationSummaryRow): SummaryMetadata {
  const hasParent = Boolean(readOptionalString(row.parent_conversation_id));
  const hasAgentName = Boolean(readOptionalString(row.agent_name));
  const nestingDepth = typeof row.nesting_depth === 'number' ? row.nesting_depth : 0;
  return {
    workspace: parseAntigravityWorkspaceUris(row.workspace_uris),
    title: readOptionalString(row.title),
    lastModifiedAt: parseSummaryTimestampIso(row.last_modified_time),
    isSubagent: hasParent || hasAgentName || nestingDepth > 0,
  };
}

function readConversationSummaryLookup(homeDir: string): Map<string, SummaryMetadata> {
  const lookup = new Map<string, SummaryMetadata>();
  const dbPath = path.join(homeDir, SUMMARY_DB_FILENAME);
  if (!fsSync.existsSync(dbPath)) {
    return lookup;
  }

  let db: Database.Database | undefined;
  try {
    db = new Database(dbPath, {
      readonly: true,
      fileMustExist: true,
      timeout: SUMMARY_DB_BUSY_TIMEOUT_MS,
    });
    const rows = db.prepare(buildSummarySelectSql(db)).all() as ConversationSummaryRow[];

    for (const row of rows) {
      const conversationId = readOptionalString(row.conversation_id);
      if (!conversationId) {
        continue;
      }
      lookup.set(conversationId, toSummaryMetadata(row));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes('SQLITE_BUSY') && !message.includes('database is locked')) {
      console.warn('[AntigravityProvider] Failed to read conversation_summaries.db:', message);
    }
  } finally {
    db?.close();
  }

  return lookup;
}

function readConversationSummaryById(homeDir: string, sessionId: string): SummaryMetadata | undefined {
  const dbPath = path.join(homeDir, SUMMARY_DB_FILENAME);
  if (!fsSync.existsSync(dbPath)) {
    return undefined;
  }

  let db: Database.Database | undefined;
  try {
    db = new Database(dbPath, {
      readonly: true,
      fileMustExist: true,
      timeout: SUMMARY_DB_BUSY_TIMEOUT_MS,
    });
    const row = db.prepare(`
      ${buildSummarySelectSql(db)}
      WHERE conversation_id = ?
      LIMIT 1
    `).get(sessionId) as ConversationSummaryRow | undefined;

    return row ? toSummaryMetadata(row) : undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes('SQLITE_BUSY') && !message.includes('database is locked')) {
      console.warn('[AntigravityProvider] Failed to query conversation_summaries.db:', message);
    }
    return undefined;
  } finally {
    db?.close();
  }
}

async function readHistoryLookup(homeDir: string): Promise<Map<string, HistoryMetadata>> {
  const lookup = new Map<string, HistoryMetadata>();
  const historyPath = path.join(homeDir, 'history.jsonl');

  let content: string;
  try {
    content = await readFile(historyPath, 'utf8');
  } catch {
    return lookup;
  }

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }

    try {
      const entry = readObjectRecord(JSON.parse(trimmed));
      const conversationId = readOptionalString(entry?.conversationId);
      const workspace = readOptionalString(entry?.workspace);
      if (!conversationId || !workspace) {
        continue;
      }

      if (!lookup.has(conversationId)) {
        lookup.set(conversationId, {
          workspace,
          display: readOptionalString(entry?.display),
        });
      }
    } catch {
      // Skip malformed lines.
    }
  }

  return lookup;
}

function extractSessionIdFromTranscriptPath(filePath: string, brainDir: string): string | null {
  const baseName = path.basename(filePath);
  if (baseName !== 'transcript_full.jsonl' && baseName !== 'transcript.jsonl') {
    return null;
  }

  const relative = path.relative(path.resolve(brainDir), path.resolve(filePath));
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return null;
  }

  const segments = relative.split(path.sep);
  // Expected: <sessionId>/.system_generated/logs/transcript_full.jsonl
  if (segments.length !== 4 || segments[1] !== '.system_generated' || segments[2] !== 'logs') {
    return null;
  }

  const sessionId = segments[0];
  return UUID_LIKE_PATTERN.test(sessionId) ? sessionId : null;
}

async function readFirstUserPromptSummary(transcriptPath: string): Promise<string | null> {
  return extractFirstValidJsonlData(transcriptPath, (rawData) => {
    const record = readObjectRecord(rawData);
    if (readOptionalString(record?.type) !== 'USER_INPUT') {
      return null;
    }
    const content = typeof record?.content === 'string' ? record.content : '';
    const unwrapped = unwrapAntigravityUserPrompt(content);
    const firstLine = unwrapped.text.split('\n').map((line) => line.trim()).find(Boolean);
    return firstLine || null;
  });
}

function normalizeHomeDirs(homeDirs: string | string[]): string[] {
  const rawList = Array.isArray(homeDirs) ? homeDirs : [homeDirs];
  const unique = new Set<string>();
  for (const dir of rawList) {
    const resolved = path.resolve(dir);
    unique.add(resolved);
  }
  return [...unique];
}

/**
 * Session indexer for Antigravity CLI and desktop app transcripts under
 * `~/.gemini/{antigravity-cli,antigravity}/brain/<id>/.system_generated/logs/transcript_full.jsonl`.
 *
 * Workspace and title metadata are read from each home directory's
 * `conversation_summaries.db` with a fallback to legacy `history.jsonl`.
 *
 * Used by `AntigravityProvider` and `sessionSynchronizerService`.
 */
export class AntigravitySessionSynchronizer implements IProviderSessionSynchronizer {
  private readonly provider = 'antigravity' as const;
  private readonly homeDirs: string[];
  private readonly lastSummarySignatureByHome = new Map<string, Map<string, string>>();

  constructor(homeDirs: string | string[] = getAntigravityHomeDirs()) {
    this.homeDirs = normalizeHomeDirs(homeDirs);
  }

  async synchronize(since?: Date): Promise<number> {
    const seenSessionIds = new Set<string>();
    let processed = 0;

    for (const homeDir of this.homeDirs) {
      const brainDir = path.join(homeDir, 'brain');
      let entries: import('node:fs').Dirent[];
      try {
        entries = await readdir(brainDir, { withFileTypes: true });
      } catch {
        continue;
      }

      const summaryLookup = readConversationSummaryLookup(homeDir);
      const historyLookup = await readHistoryLookup(homeDir);
      const seededSignatures = new Map<string, string>();
      for (const [conversationId, summaryMeta] of summaryLookup) {
        seededSignatures.set(
          conversationId,
          `${summaryMeta.isSubagent ? '1' : '0'}\0${summaryMeta.title ?? ''}\0${summaryMeta.workspace ?? ''}\0${summaryMeta.lastModifiedAt ?? ''}`,
        );
      }
      this.lastSummarySignatureByHome.set(homeDir, seededSignatures);

      for (const [conversationId, summaryMeta] of summaryLookup) {
        if (summaryMeta.isSubagent) {
          this.pruneIndexedSubagent(conversationId);
        }
      }

      const candidateSessionIds: string[] = [];
      for (const entry of entries) {
        if (!entry.isDirectory() || !UUID_LIKE_PATTERN.test(entry.name) || seenSessionIds.has(entry.name)) {
          continue;
        }
        if (summaryLookup.get(entry.name)?.isSubagent) {
          continue;
        }
        candidateSessionIds.push(entry.name);
      }

      for (let i = 0; i < candidateSessionIds.length; i += TRANSCRIPT_RESOLVE_BATCH_SIZE) {
        const batch = candidateSessionIds.slice(i, i + TRANSCRIPT_RESOLVE_BATCH_SIZE);
        const resolvedBatch = await Promise.all(
          batch.map(async (sessionId) => {
            const transcriptPath = await resolveTranscriptFileForSession(homeDir, sessionId);
            if (!transcriptPath) {
              return null;
            }
            const timestamps = await readFileTimestamps(transcriptPath);
            return { sessionId, transcriptPath, timestamps };
          }),
        );

        for (const resolved of resolvedBatch) {
          if (!resolved || seenSessionIds.has(resolved.sessionId)) {
            continue;
          }

          const { sessionId, transcriptPath, timestamps } = resolved;
          const summaryMeta = summaryLookup.get(sessionId);
          const existing = sessionsDb.getSessionByProviderSessionId(sessionId)
            ?? sessionsDb.getSessionById(sessionId);
          const effectiveUpdatedAt = pickLatestIsoTimestamp(timestamps.updatedAt, summaryMeta?.lastModifiedAt);
          const normalizedSummaryTitle = summaryMeta?.title
            ? normalizeSessionName(summaryMeta.title, FALLBACK_SESSION_NAME)
            : '';
          const titleChanged = shouldAdoptAntigravitySummaryTitle(
            existing,
            normalizedSummaryTitle,
            summaryMeta?.lastModifiedAt,
          );
          // Skip unchanged already-indexed sessions (including archived rows),
          // while still syncing sessions whose Antigravity title changed or whose
          // mtime is newer than `since`.
          if (existing && !titleChanged && since && effectiveUpdatedAt && new Date(effectiveUpdatedAt) < since) {
            seenSessionIds.add(sessionId);
            continue;
          }

          const synced = await this.upsertTranscript(
            sessionId,
            transcriptPath,
            summaryMeta,
            historyLookup.get(sessionId),
            timestamps,
            existing,
          );
          if (synced) {
            seenSessionIds.add(sessionId);
            processed += 1;
          }
        }
      }
    }

    return processed;
  }

  async synchronizeFile(filePath: string): Promise<string | null> {
    const batch = await this.synchronizeFileBatch(filePath);
    return batch[0] ?? null;
  }

  async synchronizeFileBatch(filePath: string): Promise<string[]> {
    // 1. Handle Antigravity's conversation_summaries.db (or -wal) changing:
    //    renames, workspace updates, subagent flags, and metadata updates live here.
    for (const homeDir of this.homeDirs) {
      if (isSummaryDbPath(filePath, homeDir)) {
        return this.synchronizeSummaryDb(homeDir);
      }
    }

    // 2. Handle individual brain/<id>/.system_generated/logs/transcript*.jsonl updates.
    let matchedHomeDir: string | null = null;
    let sessionId: string | null = null;

    for (const homeDir of this.homeDirs) {
      const candidate = extractSessionIdFromTranscriptPath(filePath, path.join(homeDir, 'brain'));
      if (candidate) {
        matchedHomeDir = homeDir;
        sessionId = candidate;
        break;
      }
    }

    if (!matchedHomeDir || !sessionId) {
      return [];
    }

    // Prefer transcript_full.jsonl when both files exist to avoid double-indexing the compact mirror.
    if (path.basename(filePath) === 'transcript.jsonl') {
      const fullPath = path.join(path.dirname(filePath), 'transcript_full.jsonl');
      if (fsSync.existsSync(fullPath)) {
        return [];
      }
    }

    const summaryMeta = readConversationSummaryById(matchedHomeDir, sessionId);
    if (summaryMeta?.isSubagent) {
      this.pruneIndexedSubagent(sessionId);
      return [];
    }

    const historyMeta = summaryMeta?.workspace
      ? undefined
      : (await readHistoryLookup(matchedHomeDir)).get(sessionId);
    const existing = sessionsDb.getSessionByProviderSessionId(sessionId)
      ?? sessionsDb.getSessionById(sessionId);
    const timestamps = await readFileTimestamps(filePath);
    const synced = await this.upsertTranscript(sessionId, filePath, summaryMeta, historyMeta, timestamps, existing);
    return synced ? [synced] : [];
  }

  private async synchronizeSummaryDb(homeDir: string): Promise<string[]> {
    const summaryLookup = readConversationSummaryLookup(homeDir);
    if (summaryLookup.size === 0) {
      return [];
    }

    const previousSignatures = this.lastSummarySignatureByHome.get(homeDir);
    const nextSignatures = new Map<string, string>();
    const changedIds: string[] = [];

    for (const [conversationId, summaryMeta] of summaryLookup) {
      const signature = `${summaryMeta.isSubagent ? '1' : '0'}\0${summaryMeta.title ?? ''}\0${summaryMeta.workspace ?? ''}\0${summaryMeta.lastModifiedAt ?? ''}`;
      nextSignatures.set(conversationId, signature);

      // Fast path: skip rows unchanged since the last summary DB pass so a
      // 1,700+ row database never triggers thousands of disk/SQLite lookups on
      // every WAL flush.
      if (previousSignatures && previousSignatures.get(conversationId) === signature) {
        continue;
      }

      if (summaryMeta.isSubagent) {
        this.pruneIndexedSubagent(conversationId);
        continue;
      }

      const transcriptPath = await resolveTranscriptFileForSession(homeDir, conversationId);
      if (!transcriptPath) {
        continue;
      }

      const existing = sessionsDb.getSessionByProviderSessionId(conversationId)
        ?? sessionsDb.getSessionById(conversationId);
      const normalizedSummaryTitle = summaryMeta.title
        ? normalizeSessionName(summaryMeta.title, FALLBACK_SESSION_NAME)
        : '';
      const titleChanged = shouldAdoptAntigravitySummaryTitle(
        existing,
        normalizedSummaryTitle,
        summaryMeta.lastModifiedAt,
      );
      const workspaceChanged = Boolean(
        summaryMeta.workspace && existing && existing.project_path !== summaryMeta.workspace,
      );
      const existingUpdatedMs = parseTimestampMillis(existing?.updated_at);
      const summaryUpdatedMs = parseTimestampMillis(summaryMeta.lastModifiedAt);
      const timestampAdvanced = summaryUpdatedMs > existingUpdatedMs + 1_000;

      if (existing && !titleChanged && !workspaceChanged && !timestampAdvanced) {
        continue;
      }

      const timestamps = await readFileTimestamps(transcriptPath);
      const synced = await this.upsertTranscript(
        conversationId,
        transcriptPath,
        summaryMeta,
        undefined,
        timestamps,
        existing,
      );
      if (synced) {
        changedIds.push(synced);
      }
    }

    this.lastSummarySignatureByHome.set(homeDir, nextSignatures);
    return changedIds;
  }

  private pruneIndexedSubagent(sessionId: string): void {
    if (sessionsDb.deleteSessionByProviderSessionId(sessionId, this.provider)) {
      return;
    }
    const existing = sessionsDb.getSessionById(sessionId);
    if (existing?.provider === this.provider) {
      sessionsDb.deleteSessionById(existing.session_id);
    }
  }

  private async upsertTranscript(
    sessionId: string,
    transcriptPath: string,
    summaryMeta: SummaryMetadata | undefined,
    historyMeta: HistoryMetadata | undefined,
    timestamps: { createdAt?: string; updatedAt?: string },
    existing: ReturnType<typeof sessionsDb.getSessionById>,
  ): Promise<string | null> {
    if (summaryMeta?.isSubagent) {
      return null;
    }

    const projectPath = summaryMeta?.workspace ?? historyMeta?.workspace ?? existing?.project_path ?? null;
    if (!projectPath) {
      return null;
    }

    const normalizedSummaryTitle = summaryMeta?.title
      ? normalizeSessionName(summaryMeta.title, FALLBACK_SESSION_NAME)
      : '';
    const adoptSummaryTitle = shouldAdoptAntigravitySummaryTitle(
      existing,
      normalizedSummaryTitle,
      summaryMeta?.lastModifiedAt,
    );

    const existingName = existing?.custom_name;
    let sessionName: string;
    if (adoptSummaryTitle) {
      sessionName = normalizedSummaryTitle;
    } else if (existingName && !isUntitledSessionName(existingName)) {
      sessionName = existingName;
    } else {
      const rawTitle = summaryMeta?.title
        ?? (await readFirstUserPromptSummary(transcriptPath))
        ?? historyMeta?.display
        ?? '';
      sessionName = normalizeSessionName(rawTitle, FALLBACK_SESSION_NAME);
    }

    const effectiveUpdatedAt = pickLatestIsoTimestamp(timestamps.updatedAt, summaryMeta?.lastModifiedAt);
    const sessionRowId = sessionsDb.createSession(
      sessionId,
      this.provider,
      projectPath,
      sessionName,
      timestamps.createdAt,
      effectiveUpdatedAt,
      transcriptPath,
    );

    if (normalizedSummaryTitle && !isUntitledSessionName(normalizedSummaryTitle)) {
      if (adoptSummaryTitle && existing && existing.custom_name !== normalizedSummaryTitle) {
        sessionsDb.updateSessionCustomName(
          sessionRowId,
          normalizedSummaryTitle,
          summaryMeta?.lastModifiedAt ?? effectiveUpdatedAt ?? new Date().toISOString(),
        );
      }
      if (existing?.provider_title !== normalizedSummaryTitle) {
        sessionsDb.updateSessionProviderTitle(sessionRowId, normalizedSummaryTitle);
      }
    }

    return sessionRowId;
  }
}
