import type { ChildProcess } from 'node:child_process';
import fsSync from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import spawn from 'cross-spawn';

import {
  getAntigravityHomeDirs,
  readObjectRecord,
  readOptionalString,
  stripAnsiSequences,
} from '@/shared/index.js';

/** Used by `server/modules/usage/index.ts` to expose window quota contracts. */
export type UsageWindowMetric = {
  id: 'session' | 'weekly' | (string & {});
  label: string;
  usedPercent: number;
  remainingPercent: number;
  resetAt?: string;
  windowMinutes?: number;
  usedTokens?: number;
  tokenBudget?: number;
};

/** Used by `server/modules/usage/index.ts` to expose per-provider usage snapshots. */
export type ProviderUsageSnapshot = {
  provider: 'claude' | 'codex' | 'cursor' | 'antigravity';
  displayName: string;
  planLabel: string;
  windows: UsageWindowMetric[];
  sessionsToday: number;
  sessionsWeek: number;
  tokensToday: number;
  tokensWeek: number;
  source: 'provider-rate-limits' | 'local-transcripts' | 'session-index';
  available: boolean;
};

/** Used by `server/modules/usage/index.ts` and `usage.routes.ts` as the `/api/usage/summary` payload. */
export type UsageSummaryReport = {
  checkedAt: string;
  providers: ProviderUsageSnapshot[];
  totalSessionsToday: number;
  totalSessionsWeek: number;
  totalTokensToday: number;
  totalTokensWeek: number;
};

/** Used by `server/modules/usage/index.ts` to adapt persisted session index rows. */
export type UsageSessionIndexEntry = {
  provider: string;
  updatedAt?: string | number | null;
};

/** Parsed Antigravity quota bucket returned by `agy usage --json`. */
export type AntigravityQuotaBucket = {
  id?: string;
  name?: string;
  window?: string;
  remaining_fraction?: number;
  reset_time?: string;
};

/** Parsed Antigravity quota group returned by `agy usage --json`. */
export type AntigravityQuotaGroup = {
  name?: string;
  description?: string;
  buckets?: AntigravityQuotaBucket[];
};

/** Parsed `agy usage --json` quota payload. */
export type AntigravityQuotaPayload = {
  groups: AntigravityQuotaGroup[];
};

/** Used by `server/modules/usage/index.ts` and unit tests to inject host dependencies. */
export type UsageServiceDependencies = {
  getHomeDir?: () => string;
  now?: () => Date;
  listRecentSessions?: () => UsageSessionIndexEntry[];
  fetchAntigravityQuota?: () => Promise<AntigravityQuotaPayload | null>;
  claudeFiveHourTokenBudget?: number;
  claudeWeeklyTokenBudget?: number;
  antigravityQuotaFreshTtlMs?: number;
  antigravityQuotaStaleTtlMs?: number;
};

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * ONE_DAY_MS;
const MINUTE_MS = 60 * 1000;
const DEFAULT_CLAUDE_5H_BUDGET = 2_000_000;
const DEFAULT_CLAUDE_7D_BUDGET = 20_000_000;
const MAX_CLAUDE_CODEX_FILES = 500;
const FILE_SCAN_CONCURRENCY = 16;
const STAT_SCAN_CONCURRENCY = 64;
const READ_CHUNK_BYTES = 1024 * 1024;
const FILE_CACHE_MAX_ENTRIES = 2_500;
const CODEX_NEEDLES = [Buffer.from('token_count'), Buffer.from('rate_limits')];
const CLAUDE_NEEDLES = [Buffer.from('"usage"')];
const ANTIGRAVITY_USER_INPUT_NEEDLE = Buffer.from('"USER_INPUT"');
const ANTIGRAVITY_PLANNER_NEEDLE = Buffer.from('PLANNER_RESPONSE');
const AGY_USAGE_TIMEOUT_MS = 15_000;
const DEFAULT_AGY_QUOTA_FRESH_TTL_MS = 60_000;
const DEFAULT_AGY_QUOTA_STALE_TTL_MS = 10 * 60_000;
const PROVIDER_TIE_BREAK_ORDER: Record<ProviderUsageSnapshot['provider'], number> = {
  antigravity: 0,
  claude: 1,
  codex: 2,
  cursor: 3,
};

type MinuteTokenBucket = {
  minTs: number;
  tokens: number;
};

type CodexRateLimitWindow = {
  used_percent?: unknown;
  window_minutes?: unknown;
  resets_at?: unknown;
};

type CodexRateLimitsPayload = {
  primary?: CodexRateLimitWindow | null;
  secondary?: CodexRateLimitWindow | null;
  plan_type?: unknown;
};

type ParsedTranscriptCacheEntry = {
  maxTs: number;
  hasUserInput: boolean;
  buckets: MinuteTokenBucket[];
  latestRateLimits?: CodexRateLimitsPayload | null;
  latestRateLimitTs?: number;
};

const transcriptParseCache = new Map<string, ParsedTranscriptCacheEntry>();

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

function readFiniteNonNegative(value: unknown): number {
  const num = Number(value ?? 0);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function toTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function getStartOfLocalDayMs(current: Date): number {
  return new Date(current.getFullYear(), current.getMonth(), current.getDate()).getTime();
}

function setCachedTranscript(cacheKey: string, entry: ParsedTranscriptCacheEntry): void {
  if (transcriptParseCache.size >= FILE_CACHE_MAX_ENTRIES) {
    const oldestKey = transcriptParseCache.keys().next().value;
    if (oldestKey !== undefined) {
      transcriptParseCache.delete(oldestKey);
    }
  }
  transcriptParseCache.set(cacheKey, entry);
}

function addToMinuteBuckets(map: Map<number, MinuteTokenBucket>, ts: number, tokens: number): void {
  if (tokens <= 0 || !Number.isFinite(ts)) {
    return;
  }
  const minuteKey = Math.floor(ts / MINUTE_MS) * MINUTE_MS;
  const existing = map.get(minuteKey);
  if (existing) {
    existing.tokens += tokens;
    if (ts < existing.minTs) {
      existing.minTs = ts;
    }
  } else {
    map.set(minuteKey, { minTs: ts, tokens });
  }
}

/**
 * Streams a JSONL file in 1 MiB Buffer chunks and only UTF-8 decodes lines that
 * contain at least one target byte needle. Avoids allocating strings for large
 * unrelated lines (tool outputs, base64 images) and runs ~5x faster than readline.
 */
async function scanMatchingLines(
  filePath: string,
  needles: Buffer[],
  onMatch: (line: string) => void,
  onRawLine?: (lineBuf: Buffer) => void,
): Promise<void> {
  const handle = await fsp.open(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    let offset = 0;
    let carry: Buffer = Buffer.alloc(0);

    const processLine = (lineBuf: Buffer) => {
      onRawLine?.(lineBuf);
      for (const needle of needles) {
        if (lineBuf.includes(needle)) {
          onMatch(lineBuf.toString('utf8'));
          return;
        }
      }
    };

    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      if (bytesRead === 0) {
        break;
      }
      offset += bytesRead;
      const chunk = carry.length > 0
        ? Buffer.concat([carry, buffer.subarray(0, bytesRead)])
        : buffer.subarray(0, bytesRead);
      let start = 0;
      while (true) {
        const newlineIndex = chunk.indexOf(10, start);
        if (newlineIndex === -1) {
          carry = Buffer.from(chunk.subarray(start));
          break;
        }
        processLine(chunk.subarray(start, newlineIndex));
        start = newlineIndex + 1;
      }
    }

    if (carry.length > 0) {
      processLine(carry);
    }
  } finally {
    await handle.close();
  }
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index]);
    }
  });
  await Promise.all(workers);
}

type ScannedFile = {
  filePath: string;
  mtimeMs: number;
  size: number;
};

async function collectRecentJsonlFiles(
  rootDir: string,
  sinceMs: number,
  maxDepth: number,
  limit = MAX_CLAUDE_CODEX_FILES,
): Promise<ScannedFile[]> {
  if (!fsSync.existsSync(rootDir)) {
    return [];
  }
  const found: ScannedFile[] = [];

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth) return;
    let entries: fsSync.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try {
          const stat = await fsp.stat(fullPath);
          if (stat.mtimeMs >= sinceMs) {
            found.push({ filePath: fullPath, mtimeMs: stat.mtimeMs, size: stat.size });
          }
        } catch {
          // Ignore disappeared transient files.
        }
      }
    }
  }

  await walk(rootDir, 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, limit);
}

async function parseCodexTranscriptFile(file: ScannedFile): Promise<ParsedTranscriptCacheEntry> {
  const cacheKey = `codex|${file.filePath}|${file.mtimeMs}|${file.size}`;
  const cached = transcriptParseCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const minuteBuckets = new Map<number, MinuteTokenBucket>();
  let maxTs = 0;
  let latestRateLimits: CodexRateLimitsPayload | null = null;
  let latestRateLimitTs = -1;
  let prevTotalTokens: number | null = null;
  let prevCachedTokens = 0;

  await scanMatchingLines(file.filePath, CODEX_NEEDLES, (line) => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    const payload = readObjectRecord(parsed.payload);
    if (!payload || payload.type !== 'token_count') {
      return;
    }

    const rowTs = toTimestampMs(parsed.timestamp) ?? file.mtimeMs;
    if (rowTs > maxTs) {
      maxTs = rowTs;
    }

    const rateLimits = readObjectRecord(payload.rate_limits) as CodexRateLimitsPayload | null;
    if (rateLimits && (rateLimits.primary || rateLimits.secondary) && rowTs > latestRateLimitTs) {
      latestRateLimits = rateLimits;
      latestRateLimitTs = rowTs;
    }

    const info = readObjectRecord(payload.info);
    if (!info) {
      return;
    }

    const totalUsage = readObjectRecord(info.total_token_usage);
    const lastUsage = readObjectRecord(info.last_token_usage);
    const curTotal = totalUsage ? readFiniteNonNegative(totalUsage.total_tokens) : null;
    const curCached = totalUsage ? readFiniteNonNegative(totalUsage.cached_input_tokens) : 0;

    // Codex emits repeated token_count snapshots for the same turn; skip duplicates
    // where cumulative total_tokens did not advance.
    if (curTotal !== null && prevTotalTokens !== null && curTotal <= prevTotalTokens) {
      return;
    }

    let turnEffectiveTokens = 0;
    if (lastUsage) {
      const input = readFiniteNonNegative(lastUsage.input_tokens);
      const cached = readFiniteNonNegative(lastUsage.cached_input_tokens);
      const nonCachedInput = Math.max(0, input - cached);
      const output = readFiniteNonNegative(lastUsage.output_tokens);
      turnEffectiveTokens = nonCachedInput + output + Math.round(cached * 0.1);
      if (turnEffectiveTokens <= 0) {
        turnEffectiveTokens = readFiniteNonNegative(lastUsage.total_tokens);
      }
    } else if (curTotal !== null) {
      const deltaTotal = prevTotalTokens !== null ? Math.max(0, curTotal - prevTotalTokens) : curTotal;
      const deltaCached = Math.max(0, curCached - prevCachedTokens);
      if (deltaCached > 0 && deltaCached <= deltaTotal) {
        turnEffectiveTokens = (deltaTotal - deltaCached) + Math.round(deltaCached * 0.1);
      } else {
        turnEffectiveTokens = deltaTotal;
      }
    }

    if (curTotal !== null) {
      prevTotalTokens = curTotal;
      prevCachedTokens = curCached;
    }

    addToMinuteBuckets(minuteBuckets, rowTs, turnEffectiveTokens);
  });

  const entry: ParsedTranscriptCacheEntry = {
    maxTs: maxTs > 0 ? maxTs : file.mtimeMs,
    hasUserInput: true,
    buckets: [...minuteBuckets.values()],
    latestRateLimits,
    latestRateLimitTs,
  };
  setCachedTranscript(cacheKey, entry);
  return entry;
}

async function scanCodexUsage(
  homeDir: string,
  nowMs: number,
  todayStartMs: number,
): Promise<ProviderUsageSnapshot> {
  const weekStartMs = nowMs - SEVEN_DAYS_MS;
  const codexRoot = path.join(homeDir, '.codex', 'sessions');
  const files = await collectRecentJsonlFiles(codexRoot, weekStartMs, 4);
  const available = fsSync.existsSync(path.join(homeDir, '.codex'));

  let sessionsToday = 0;
  let sessionsWeek = 0;
  let tokensToday = 0;
  let tokensWeek = 0;
  let latestRateLimits: CodexRateLimitsPayload | null = null;
  let latestRateLimitTs = -1;

  await runWithConcurrency(files, FILE_SCAN_CONCURRENCY, async (file) => {
    let parsed: ParsedTranscriptCacheEntry;
    try {
      parsed = await parseCodexTranscriptFile(file);
    } catch {
      return;
    }

    if (parsed.maxTs >= weekStartMs) {
      sessionsWeek += 1;
      if (parsed.maxTs >= todayStartMs) {
        sessionsToday += 1;
      }
    }

    if (
      parsed.latestRateLimits
      && parsed.latestRateLimitTs !== undefined
      && parsed.latestRateLimitTs > latestRateLimitTs
    ) {
      latestRateLimits = parsed.latestRateLimits;
      latestRateLimitTs = parsed.latestRateLimitTs;
    }

    for (const bucket of parsed.buckets) {
      if (bucket.minTs >= weekStartMs) {
        tokensWeek += bucket.tokens;
      }
      if (bucket.minTs >= todayStartMs) {
        tokensToday += bucket.tokens;
      }
    }
  });

  const windows: UsageWindowMetric[] = [];
  const resolvedRateLimits = latestRateLimits as CodexRateLimitsPayload | null;
  if (resolvedRateLimits?.primary) {
    const used = clampPercent(Number(resolvedRateLimits.primary.used_percent ?? 0));
    const resetMs = toTimestampMs(resolvedRateLimits.primary.resets_at);
    const windowMin = Number(resolvedRateLimits.primary.window_minutes ?? 300);
    windows.push({
      id: 'session',
      label: windowMin >= 60 ? `${Math.round(windowMin / 60)} 小时周期` : '会话周期',
      usedPercent: used,
      remainingPercent: clampPercent(100 - used),
      ...(resetMs ? { resetAt: new Date(resetMs).toISOString() } : {}),
      ...(Number.isFinite(windowMin) ? { windowMinutes: windowMin } : {}),
    });
  }
  if (resolvedRateLimits?.secondary) {
    const used = clampPercent(Number(resolvedRateLimits.secondary.used_percent ?? 0));
    const resetMs = toTimestampMs(resolvedRateLimits.secondary.resets_at);
    const windowMin = Number(resolvedRateLimits.secondary.window_minutes ?? 10080);
    windows.push({
      id: 'weekly',
      label: '7 天周期',
      usedPercent: used,
      remainingPercent: clampPercent(100 - used),
      ...(resetMs ? { resetAt: new Date(resetMs).toISOString() } : {}),
      ...(Number.isFinite(windowMin) ? { windowMinutes: windowMin } : {}),
    });
  }

  const planRaw =
    typeof resolvedRateLimits?.plan_type === 'string' && resolvedRateLimits.plan_type.trim()
      ? `Codex ${resolvedRateLimits.plan_type.trim()}`
      : windows.length > 0
        ? 'Codex 订阅额度'
        : '本地会话统计';

  return {
    provider: 'codex',
    displayName: 'Codex',
    planLabel: planRaw,
    windows,
    sessionsToday,
    sessionsWeek,
    tokensToday,
    tokensWeek,
    source: windows.length > 0 ? 'provider-rate-limits' : 'local-transcripts',
    available,
  };
}

async function parseClaudeTranscriptFile(file: ScannedFile): Promise<ParsedTranscriptCacheEntry> {
  const cacheKey = `claude|${file.filePath}|${file.mtimeMs}|${file.size}`;
  const cached = transcriptParseCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const seenByMessageId = new Map<string, { ts: number; tokens: number }>();
  const anonymousEntries: Array<{ ts: number; tokens: number }> = [];
  let maxTs = 0;

  await scanMatchingLines(file.filePath, CLAUDE_NEEDLES, (line) => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    const message = readObjectRecord(parsed.message);
    const usage = readObjectRecord(message?.usage ?? parsed.usage);
    if (!usage) {
      return;
    }

    const input = readFiniteNonNegative(usage.input_tokens);
    const output = readFiniteNonNegative(usage.output_tokens);
    const cacheRead = readFiniteNonNegative(usage.cache_read_input_tokens);
    const cacheCreate = readFiniteNonNegative(usage.cache_creation_input_tokens);
    // Weight cache reads lightly (0.1x) to reflect effective quota impact while tracking raw volume.
    const effectiveTokens = input + output + cacheCreate + Math.round(cacheRead * 0.1);
    if (effectiveTokens <= 0) {
      return;
    }

    const ts = toTimestampMs(parsed.timestamp) ?? file.mtimeMs;
    if (ts > maxTs) {
      maxTs = ts;
    }

    // Claude Code writes multiple JSONL rows per assistant message (thinking, text, tool_use)
    // sharing the same `message.id` and `message.usage`. Deduplicate by message id, keeping
    // the highest reported token total (the final block has final output_tokens).
    const messageId = readOptionalString(message?.id);
    if (messageId) {
      const existing = seenByMessageId.get(messageId);
      if (!existing || effectiveTokens >= existing.tokens) {
        seenByMessageId.set(messageId, { ts, tokens: effectiveTokens });
      }
    } else {
      anonymousEntries.push({ ts, tokens: effectiveTokens });
    }
  });

  const minuteBuckets = new Map<number, MinuteTokenBucket>();
  for (const item of seenByMessageId.values()) {
    addToMinuteBuckets(minuteBuckets, item.ts, item.tokens);
  }
  for (const item of anonymousEntries) {
    addToMinuteBuckets(minuteBuckets, item.ts, item.tokens);
  }

  const entry: ParsedTranscriptCacheEntry = {
    maxTs: maxTs > 0 ? maxTs : file.mtimeMs,
    hasUserInput: true,
    buckets: [...minuteBuckets.values()],
  };
  setCachedTranscript(cacheKey, entry);
  return entry;
}

function isClaudeSubagentFile(filePath: string): boolean {
  return filePath.split(path.sep).includes('subagents');
}

async function scanClaudeUsage(
  homeDir: string,
  nowMs: number,
  todayStartMs: number,
  fiveHourBudget: number,
  weeklyBudget: number,
): Promise<ProviderUsageSnapshot> {
  const weekStartMs = nowMs - SEVEN_DAYS_MS;
  const fiveHoursStartMs = nowMs - FIVE_HOURS_MS;
  const claudeRoot = path.join(homeDir, '.claude', 'projects');
  const files = await collectRecentJsonlFiles(claudeRoot, weekStartMs, 3);
  const available = fsSync.existsSync(path.join(homeDir, '.claude'));

  let sessionsToday = 0;
  let sessionsWeek = 0;
  let tokens5h = 0;
  let tokensToday = 0;
  let tokensWeek = 0;
  let earliest5hTs: number | null = null;
  let earliest7dTs: number | null = null;

  await runWithConcurrency(files, FILE_SCAN_CONCURRENCY, async (file) => {
    let parsed: ParsedTranscriptCacheEntry;
    try {
      parsed = await parseClaudeTranscriptFile(file);
    } catch {
      return;
    }

    // Subagent transcripts contribute real token consumption, but belong to a parent session.
    if (!isClaudeSubagentFile(file.filePath) && parsed.maxTs >= weekStartMs) {
      sessionsWeek += 1;
      if (parsed.maxTs >= todayStartMs) {
        sessionsToday += 1;
      }
    }

    for (const bucket of parsed.buckets) {
      if (bucket.minTs >= weekStartMs) {
        tokensWeek += bucket.tokens;
        if (earliest7dTs === null || bucket.minTs < earliest7dTs) {
          earliest7dTs = bucket.minTs;
        }
      }
      if (bucket.minTs >= todayStartMs) {
        tokensToday += bucket.tokens;
      }
      if (bucket.minTs >= fiveHoursStartMs) {
        tokens5h += bucket.tokens;
        if (earliest5hTs === null || bucket.minTs < earliest5hTs) {
          earliest5hTs = bucket.minTs;
        }
      }
    }
  });

  const used5h = clampPercent((tokens5h / Math.max(fiveHourBudget, 1)) * 100);
  const used7d = clampPercent((tokensWeek / Math.max(weeklyBudget, 1)) * 100);
  const windows: UsageWindowMetric[] = [
    {
      id: 'session',
      label: '5 小时窗口（估算）',
      usedPercent: used5h,
      remainingPercent: clampPercent(100 - used5h),
      windowMinutes: 300,
      usedTokens: tokens5h,
      tokenBudget: fiveHourBudget,
      ...(earliest5hTs !== null ? { resetAt: new Date(earliest5hTs + FIVE_HOURS_MS).toISOString() } : {}),
    },
    {
      id: 'weekly',
      label: '7 天窗口（估算）',
      usedPercent: used7d,
      remainingPercent: clampPercent(100 - used7d),
      windowMinutes: 10080,
      usedTokens: tokensWeek,
      tokenBudget: weeklyBudget,
      ...(earliest7dTs !== null ? { resetAt: new Date(earliest7dTs + SEVEN_DAYS_MS).toISOString() } : {}),
    },
  ];

  return {
    provider: 'claude',
    displayName: 'Claude Code',
    planLabel: '本地日志滚动估算',
    windows,
    sessionsToday,
    sessionsWeek,
    tokensToday,
    tokensWeek,
    source: 'local-transcripts',
    available,
  };
}

/**
 * Parses `agy usage --json` stdout into a structured quota payload.
 * Exported for unit tests.
 */
export function parseAntigravityQuotaOutput(stdout: string): AntigravityQuotaPayload | null {
  const cleaned = stripAnsiSequences(stdout).replace(/\r\n/g, '\n').trim();
  if (!cleaned) {
    return null;
  }

  const candidates = [cleaned];
  const lines = cleaned.split('\n').map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (line.startsWith('{') && line.endsWith('}')) {
      candidates.push(line);
    }
  }

  for (const candidate of candidates) {
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = readObjectRecord(JSON.parse(candidate));
    } catch {
      continue;
    }
    if (!parsed) {
      continue;
    }
    const command = readObjectRecord(parsed.command);
    const data = readObjectRecord(command?.data ?? parsed.data ?? parsed);
    const rawGroups = data?.groups;
    if (!Array.isArray(rawGroups)) {
      continue;
    }

    const groups: AntigravityQuotaGroup[] = [];
    for (const rawGroup of rawGroups) {
      const groupRecord = readObjectRecord(rawGroup);
      if (!groupRecord) {
        continue;
      }
      const rawBuckets = Array.isArray(groupRecord.buckets) ? groupRecord.buckets : [];
      const buckets: AntigravityQuotaBucket[] = [];
      for (const rawBucket of rawBuckets) {
        const bucketRecord = readObjectRecord(rawBucket);
        if (!bucketRecord) {
          continue;
        }
        const remainingFraction = Number(bucketRecord.remaining_fraction);
        if (!Number.isFinite(remainingFraction)) {
          continue;
        }
        buckets.push({
          id: readOptionalString(bucketRecord.id) ?? undefined,
          name: readOptionalString(bucketRecord.name) ?? undefined,
          window: readOptionalString(bucketRecord.window) ?? undefined,
          remaining_fraction: remainingFraction,
          reset_time: readOptionalString(bucketRecord.reset_time) ?? undefined,
        });
      }
      if (buckets.length > 0) {
        groups.push({
          name: readOptionalString(groupRecord.name) ?? undefined,
          description: readOptionalString(groupRecord.description) ?? undefined,
          buckets,
        });
      }
    }

    if (groups.length > 0) {
      return { groups };
    }
  }

  return null;
}

async function fetchLiveAntigravityQuota(): Promise<AntigravityQuotaPayload | null> {
  return new Promise((resolve) => {
    let settled = false;
    let child: ChildProcess | undefined;

    const finish = (result: AntigravityQuotaPayload | null) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve(result);
    };

    const timeout = setTimeout(() => {
      try {
        child?.kill();
      } catch {
        // Already exited.
      }
      finish(null);
    }, AGY_USAGE_TIMEOUT_MS);
    timeout.unref?.();

    try {
      child = spawn('agy', ['usage', '--json'], {
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, NO_COLOR: '1' },
      });
    } catch {
      finish(null);
      return;
    }

    let stdout = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.on('error', () => finish(null));
    child.on('close', (code) => {
      if (code !== 0) {
        finish(null);
        return;
      }
      finish(parseAntigravityQuotaOutput(stdout));
    });
  });
}

function shortAntigravityGroupPrefix(groupName?: string): string {
  const trimmed = (groupName ?? '').trim();
  if (!trimmed) return '';
  if (/^gemini\b/i.test(trimmed)) return 'Gemini';
  if (/^claude\b/i.test(trimmed)) return 'Claude/GPT';
  return trimmed;
}

function antigravityBucketSortRank(windowKind?: string): number {
  const normalized = (windowKind ?? '').toLowerCase();
  if (normalized === '5h' || normalized === 'session') return 0;
  if (normalized === 'weekly' || normalized === '7d') return 1;
  return 2;
}

function buildAntigravityQuotaWindows(payload: AntigravityQuotaPayload | null): UsageWindowMetric[] {
  if (!payload || payload.groups.length === 0) {
    return [];
  }

  const windows: UsageWindowMetric[] = [];
  const usedIds = new Set<string>();
  const hasMultipleGroups = payload.groups.length > 1;

  for (let groupIndex = 0; groupIndex < payload.groups.length; groupIndex += 1) {
    const group = payload.groups[groupIndex];
    const groupPrefix = shortAntigravityGroupPrefix(group.name);
    const buckets = [...(group.buckets ?? [])].sort(
      (a, b) => antigravityBucketSortRank(a.window) - antigravityBucketSortRank(b.window),
    );

    for (let bucketIndex = 0; bucketIndex < buckets.length; bucketIndex += 1) {
      const bucket = buckets[bucketIndex];
      if (typeof bucket.remaining_fraction !== 'number' || !Number.isFinite(bucket.remaining_fraction)) {
        continue;
      }

      const remainingPercent = clampPercent(bucket.remaining_fraction * 100);
      const usedPercent = clampPercent(100 - remainingPercent);
      const normalizedWindow = (bucket.window ?? '').toLowerCase();
      const isFiveHour = normalizedWindow === '5h' || normalizedWindow === 'session';
      const isWeekly = normalizedWindow === 'weekly' || normalizedWindow === '7d';

      // Preserve canonical 'session' / 'weekly' IDs on the first group for iOS Widget compatibility,
      // while assigning unique IDs to secondary groups so UI lists never suffer key collisions.
      let windowId: UsageWindowMetric['id'];
      if (groupIndex === 0 && isFiveHour && !usedIds.has('session')) {
        windowId = 'session';
      } else if (groupIndex === 0 && isWeekly && !usedIds.has('weekly')) {
        windowId = 'weekly';
      } else {
        const candidate = bucket.id?.trim() || `group-${groupIndex}-${normalizedWindow || bucketIndex}`;
        windowId = usedIds.has(candidate) ? `${candidate}-${groupIndex}-${bucketIndex}` : candidate;
      }
      usedIds.add(windowId);

      const periodLabel = isFiveHour
        ? '5 小时额度'
        : isWeekly
          ? '7 天额度'
          : (bucket.name?.trim() || '周期额度');
      const label = hasMultipleGroups && groupPrefix ? `${groupPrefix} · ${periodLabel}` : periodLabel;
      const resetMs = toTimestampMs(bucket.reset_time);

      windows.push({
        id: windowId,
        label,
        usedPercent,
        remainingPercent,
        ...(resetMs ? { resetAt: new Date(resetMs).toISOString() } : {}),
        ...(isFiveHour ? { windowMinutes: 300 } : isWeekly ? { windowMinutes: 10080 } : {}),
      });
    }
  }

  return windows;
}

async function collectAntigravityTranscriptFiles(
  homeDir: string,
  sinceMs: number,
): Promise<ScannedFile[]> {
  const bySessionId = new Map<string, ScannedFile>();
  const candidateHomes = getAntigravityHomeDirs(homeDir);

  for (const agyHome of candidateHomes) {
    const brainRoot = path.join(agyHome, 'brain');
    if (!fsSync.existsSync(brainRoot)) {
      continue;
    }

    let entries: fsSync.Dirent[];
    try {
      entries = await fsp.readdir(brainRoot, { withFileTypes: true });
    } catch {
      continue;
    }

    await runWithConcurrency(entries, STAT_SCAN_CONCURRENCY, async (entry) => {
      if (!entry.isDirectory()) {
        return;
      }
      const logsDir = path.join(brainRoot, entry.name, '.system_generated', 'logs');
      for (const fileName of ['transcript.jsonl', 'transcript_full.jsonl']) {
        const candidatePath = path.join(logsDir, fileName);
        try {
          const stat = await fsp.stat(candidatePath);
          if (!stat.isFile()) {
            continue;
          }
          if (stat.mtimeMs >= sinceMs) {
            const existing = bySessionId.get(entry.name);
            if (!existing || stat.mtimeMs > existing.mtimeMs) {
              bySessionId.set(entry.name, {
                filePath: candidatePath,
                mtimeMs: stat.mtimeMs,
                size: stat.size,
              });
            }
          }
          break;
        } catch {
          // Try fallback transcript filename.
        }
      }
    });
  }

  return [...bySessionId.values()].sort((a, b) => b.mtimeMs - a.mtimeMs);
}

async function parseAntigravityTranscriptFile(file: ScannedFile): Promise<ParsedTranscriptCacheEntry> {
  const cacheKey = `antigravity|${file.filePath}|${file.mtimeMs}|${file.size}`;
  const cached = transcriptParseCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const minuteBuckets = new Map<number, MinuteTokenBucket>();
  let maxTs = 0;
  let hasUserInput = false;

  await scanMatchingLines(
    file.filePath,
    [ANTIGRAVITY_PLANNER_NEEDLE],
    (line) => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }

      if (parsed.type !== 'PLANNER_RESPONSE') {
        return;
      }

      const input = readFiniteNonNegative(parsed.input_tokens);
      const output = readFiniteNonNegative(parsed.output_tokens);
      const cacheRead = readFiniteNonNegative(parsed.cache_read_tokens);
      const effectiveTokens = input + output + Math.round(cacheRead * 0.1);
      const ts = toTimestampMs(parsed.created_at) ?? file.mtimeMs;
      if (ts > maxTs) {
        maxTs = ts;
      }
      addToMinuteBuckets(minuteBuckets, ts, effectiveTokens);
    },
    (lineBuf) => {
      if (!hasUserInput && lineBuf.includes(ANTIGRAVITY_USER_INPUT_NEEDLE)) {
        hasUserInput = true;
      }
    },
  );

  const entry: ParsedTranscriptCacheEntry = {
    maxTs: maxTs > 0 ? maxTs : file.mtimeMs,
    hasUserInput,
    buckets: [...minuteBuckets.values()],
  };
  setCachedTranscript(cacheKey, entry);
  return entry;
}

function summarizeIndexedProvider(
  provider: 'cursor' | 'antigravity',
  displayName: string,
  entries: UsageSessionIndexEntry[],
  nowMs: number,
  todayStartMs: number,
  dirExists: boolean,
): ProviderUsageSnapshot {
  const weekStartMs = nowMs - SEVEN_DAYS_MS;
  let sessionsToday = 0;
  let sessionsWeek = 0;
  for (const entry of entries) {
    if (entry.provider.toLowerCase() !== provider) continue;
    const ts = toTimestampMs(entry.updatedAt);
    if (ts !== null && ts >= weekStartMs) {
      sessionsWeek += 1;
      if (ts >= todayStartMs) {
        sessionsToday += 1;
      }
    }
  }

  return {
    provider,
    displayName,
    planLabel: '本地会话活跃度',
    windows: [],
    sessionsToday,
    sessionsWeek,
    tokensToday: 0,
    tokensWeek: 0,
    source: 'session-index',
    available: dirExists || sessionsWeek > 0,
  };
}

function sortProvidersForDisplay(providers: ProviderUsageSnapshot[]): ProviderUsageSnapshot[] {
  return [...providers].sort((a, b) => {
    const aActiveToday = a.sessionsToday > 0 || a.tokensToday > 0 ? 1 : 0;
    const bActiveToday = b.sessionsToday > 0 || b.tokensToday > 0 ? 1 : 0;
    if (aActiveToday !== bActiveToday) {
      return bActiveToday - aActiveToday;
    }
    if (a.sessionsToday !== b.sessionsToday) {
      return b.sessionsToday - a.sessionsToday;
    }
    const aHasRealQuota = a.source === 'provider-rate-limits' && a.windows.length > 0 ? 1 : 0;
    const bHasRealQuota = b.source === 'provider-rate-limits' && b.windows.length > 0 ? 1 : 0;
    if (aHasRealQuota !== bHasRealQuota) {
      return bHasRealQuota - aHasRealQuota;
    }
    const aHasWindows = a.windows.length > 0 ? 1 : 0;
    const bHasWindows = b.windows.length > 0 ? 1 : 0;
    if (aHasWindows !== bHasWindows) {
      return bHasWindows - aHasWindows;
    }
    if (a.sessionsWeek !== b.sessionsWeek) {
      return b.sessionsWeek - a.sessionsWeek;
    }
    return PROVIDER_TIE_BREAK_ORDER[a.provider] - PROVIDER_TIE_BREAK_ORDER[b.provider];
  });
}

/**
 * Creates the multi-provider usage & quota aggregation service.
 * Used by `server/modules/usage/index.ts`, `usage.routes.ts`, and `usage.test.ts`.
 */
export function createUsageService(dependencies: UsageServiceDependencies = {}) {
  const getHomeDir = dependencies.getHomeDir ?? (() => os.homedir());
  const now = dependencies.now ?? (() => new Date());
  const listRecentSessions = dependencies.listRecentSessions ?? (() => []);
  const customFetchAntigravityQuota = dependencies.fetchAntigravityQuota;
  const fetchAntigravityQuota = customFetchAntigravityQuota ?? fetchLiveAntigravityQuota;
  const claudeFiveHourBudget = dependencies.claudeFiveHourTokenBudget ?? DEFAULT_CLAUDE_5H_BUDGET;
  const claudeWeeklyBudget = dependencies.claudeWeeklyTokenBudget ?? DEFAULT_CLAUDE_7D_BUDGET;
  const quotaFreshTtlMs = dependencies.antigravityQuotaFreshTtlMs ?? DEFAULT_AGY_QUOTA_FRESH_TTL_MS;
  const quotaStaleTtlMs = dependencies.antigravityQuotaStaleTtlMs ?? DEFAULT_AGY_QUOTA_STALE_TTL_MS;

  let cachedQuota: { payload: AntigravityQuotaPayload | null; fetchedAtMs: number } | null = null;
  let inFlightQuota: Promise<AntigravityQuotaPayload | null> | null = null;

  const refreshAntigravityQuota = (): Promise<AntigravityQuotaPayload | null> => {
    inFlightQuota ??= fetchAntigravityQuota()
      .catch(() => null)
      .then((payload) => {
        // Keep the last known good quota on transient CLI errors when a previous snapshot exists.
        if (payload || !cachedQuota) {
          cachedQuota = { payload, fetchedAtMs: now().getTime() };
        } else {
          cachedQuota = { payload: cachedQuota.payload, fetchedAtMs: now().getTime() };
        }
        return cachedQuota.payload;
      })
      .finally(() => {
        inFlightQuota = null;
      });
    return inFlightQuota;
  };

  const getCachedAntigravityQuota = async (
    shouldQueryLive: boolean,
    nowMs: number,
  ): Promise<AntigravityQuotaPayload | null> => {
    if (!shouldQueryLive) {
      return null;
    }
    if (cachedQuota) {
      const ageMs = nowMs - cachedQuota.fetchedAtMs;
      if (ageMs < quotaFreshTtlMs) {
        return cachedQuota.payload;
      }
      if (ageMs < quotaStaleTtlMs) {
        // Return stale snapshot immediately while refreshing in the background.
        void refreshAntigravityQuota();
        return cachedQuota.payload;
      }
    }
    return refreshAntigravityQuota();
  };

  const scanAntigravityUsage = async (
    homeDir: string,
    nowMs: number,
    todayStartMs: number,
    indexedEntries: UsageSessionIndexEntry[],
  ): Promise<ProviderUsageSnapshot> => {
    const weekStartMs = nowMs - SEVEN_DAYS_MS;
    const antigravityDirs = getAntigravityHomeDirs(homeDir);
    const dirExists =
      fsSync.existsSync(path.join(homeDir, '.gemini'))
      || antigravityDirs.some((dir) => fsSync.existsSync(dir));
    const shouldQueryLive = Boolean(customFetchAntigravityQuota) || dirExists;

    const [transcriptFiles, quotaPayload] = await Promise.all([
      collectAntigravityTranscriptFiles(homeDir, weekStartMs),
      getCachedAntigravityQuota(shouldQueryLive, nowMs),
    ]);

    let sessionsToday = 0;
    let sessionsWeek = 0;
    let fallbackSessionsToday = 0;
    let fallbackSessionsWeek = 0;
    let tokensToday = 0;
    let tokensWeek = 0;

    await runWithConcurrency(transcriptFiles, FILE_SCAN_CONCURRENCY, async (file) => {
      let parsed: ParsedTranscriptCacheEntry;
      try {
        parsed = await parseAntigravityTranscriptFile(file);
      } catch {
        return;
      }

      if (parsed.maxTs >= weekStartMs) {
        fallbackSessionsWeek += 1;
        if (parsed.hasUserInput) {
          sessionsWeek += 1;
        }
        if (parsed.maxTs >= todayStartMs) {
          fallbackSessionsToday += 1;
          if (parsed.hasUserInput) {
            sessionsToday += 1;
          }
        }
      }

      for (const bucket of parsed.buckets) {
        if (bucket.minTs >= weekStartMs) {
          tokensWeek += bucket.tokens;
        }
        if (bucket.minTs >= todayStartMs) {
          tokensToday += bucket.tokens;
        }
      }
    });

    if (transcriptFiles.length > 0 && sessionsWeek === 0 && fallbackSessionsWeek > 0) {
      // Synthetic/legacy transcripts without USER_INPUT rows still count as active sessions.
      sessionsWeek = fallbackSessionsWeek;
      sessionsToday = fallbackSessionsToday;
    } else if (transcriptFiles.length === 0) {
      const indexed = summarizeIndexedProvider(
        'antigravity',
        'Antigravity / Gemini',
        indexedEntries,
        nowMs,
        todayStartMs,
        dirExists,
      );
      sessionsToday = indexed.sessionsToday;
      sessionsWeek = indexed.sessionsWeek;
    }

    const windows = buildAntigravityQuotaWindows(quotaPayload);
    const hasLiveQuota = windows.length > 0;
    const planLabel = hasLiveQuota
      ? 'Antigravity 订阅额度'
      : transcriptFiles.length > 0
        ? '本地会话统计'
        : '本地会话活跃度';
    const source: ProviderUsageSnapshot['source'] = hasLiveQuota
      ? 'provider-rate-limits'
      : transcriptFiles.length > 0
        ? 'local-transcripts'
        : 'session-index';

    return {
      provider: 'antigravity',
      displayName: 'Antigravity / Gemini',
      planLabel,
      windows,
      sessionsToday,
      sessionsWeek,
      tokensToday,
      tokensWeek,
      source,
      available: dirExists || sessionsWeek > 0 || hasLiveQuota,
    };
  };

  let inFlightSummary: Promise<UsageSummaryReport> | null = null;

  const computeUsageSummary = async (): Promise<UsageSummaryReport> => {
    const current = now();
    const nowMs = current.getTime();
    const todayStartMs = getStartOfLocalDayMs(current);
    const homeDir = getHomeDir();

    let indexed: UsageSessionIndexEntry[] = [];
    try {
      indexed = listRecentSessions();
    } catch {
      indexed = [];
    }

    const [claude, codex, antigravity] = await Promise.all([
      scanClaudeUsage(homeDir, nowMs, todayStartMs, claudeFiveHourBudget, claudeWeeklyBudget),
      scanCodexUsage(homeDir, nowMs, todayStartMs),
      scanAntigravityUsage(homeDir, nowMs, todayStartMs, indexed),
    ]);

    const cursor = summarizeIndexedProvider(
      'cursor',
      'Cursor CLI',
      indexed,
      nowMs,
      todayStartMs,
      fsSync.existsSync(path.join(homeDir, '.cursor')),
    );

    const providers = sortProvidersForDisplay([claude, codex, antigravity, cursor]);
    return {
      checkedAt: current.toISOString(),
      providers,
      totalSessionsToday: providers.reduce((sum, p) => sum + p.sessionsToday, 0),
      totalSessionsWeek: providers.reduce((sum, p) => sum + p.sessionsWeek, 0),
      totalTokensToday: providers.reduce((sum, p) => sum + p.tokensToday, 0),
      totalTokensWeek: providers.reduce((sum, p) => sum + p.tokensWeek, 0),
    };
  };

  const getUsageSummary = async (): Promise<UsageSummaryReport> => {
    inFlightSummary ??= computeUsageSummary().finally(() => {
      inFlightSummary = null;
    });
    return inFlightSummary;
  };

  return {
    /** Pre-warms transcript caches and Antigravity live quota in the background at startup. */
    warmup(): void {
      void getUsageSummary().catch(() => undefined);
    },

    getUsageSummary,
  };
}
