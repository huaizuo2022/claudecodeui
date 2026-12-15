import fsSync from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface UsageWindowMetric {
  id: 'session' | 'weekly';
  label: string;
  usedPercent: number;
  remainingPercent: number;
  resetAt?: string;
  windowMinutes?: number;
  usedTokens?: number;
  tokenBudget?: number;
}

export interface ProviderUsageSnapshot {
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
}

export interface UsageSummaryReport {
  checkedAt: string;
  providers: ProviderUsageSnapshot[];
  totalSessionsToday: number;
  totalSessionsWeek: number;
  totalTokensToday: number;
  totalTokensWeek: number;
}

export interface UsageSessionIndexEntry {
  provider: string;
  updatedAt?: string | number | null;
}

export interface UsageServiceDependencies {
  getHomeDir?: () => string;
  now?: () => Date;
  listRecentSessions?: () => UsageSessionIndexEntry[];
  claudeFiveHourTokenBudget?: number;
  claudeWeeklyTokenBudget?: number;
}

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * ONE_DAY_MS;
const DEFAULT_CLAUDE_5H_BUDGET = 2_000_000;
const DEFAULT_CLAUDE_7D_BUDGET = 20_000_000;
const MAX_FILES_PER_PROVIDER = 40;
const MAX_TAIL_BYTES = 512 * 1024;

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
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

async function collectRecentJsonlFiles(
  rootDir: string,
  sinceMs: number,
  maxDepth: number,
): Promise<Array<{ filePath: string; mtimeMs: number }>> {
  if (!fsSync.existsSync(rootDir)) {
    return [];
  }
  const found: Array<{ filePath: string; mtimeMs: number }> = [];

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
            found.push({ filePath: fullPath, mtimeMs: stat.mtimeMs });
          }
        } catch {
          // Ignore disappeared transient files.
        }
      }
    }
  }

  await walk(rootDir, 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, MAX_FILES_PER_PROVIDER);
}

async function readTailText(filePath: string, maxBytes: number): Promise<string> {
  const handle = await fsp.open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    if (size <= maxBytes) {
      return await handle.readFile({ encoding: 'utf8' });
    }
    const buffer = Buffer.alloc(maxBytes);
    await handle.read(buffer, 0, maxBytes, size - maxBytes);
    const raw = buffer.toString('utf8');
    const firstNl = raw.indexOf('\n');
    return firstNl === -1 ? '' : raw.slice(firstNl + 1);
  } finally {
    await handle.close();
  }
}

interface CodexRateLimitWindow {
  used_percent?: unknown;
  window_minutes?: unknown;
  resets_at?: unknown;
}

interface CodexRateLimitsPayload {
  primary?: CodexRateLimitWindow | null;
  secondary?: CodexRateLimitWindow | null;
  plan_type?: unknown;
}

async function scanCodexUsage(homeDir: string, nowMs: number): Promise<ProviderUsageSnapshot> {
  const codexRoot = path.join(homeDir, '.codex', 'sessions');
  const files = await collectRecentJsonlFiles(codexRoot, nowMs - SEVEN_DAYS_MS, 4);
  const available = fsSync.existsSync(path.join(homeDir, '.codex'));

  let sessionsToday = 0;
  let sessionsWeek = 0;
  let tokensToday = 0;
  let tokensWeek = 0;
  let latestRateLimits: CodexRateLimitsPayload | null = null;
  let latestRateLimitTs = -1;

  for (const file of files) {
    sessionsWeek += 1;
    if (file.mtimeMs >= nowMs - ONE_DAY_MS) {
      sessionsToday += 1;
    }

    let content = '';
    try {
      content = await readTailText(file.filePath, MAX_TAIL_BYTES);
    } catch {
      continue;
    }

    let sessionMaxTokens = 0;
    const lines = content.split('\n');
    for (const line of lines) {
      if (!line.includes('token_count') && !line.includes('rate_limits')) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      const payload = parsed.payload as Record<string, unknown> | undefined;
      if (!payload || payload.type !== 'token_count') continue;

      const info = payload.info as Record<string, unknown> | undefined;
      const totalUsage = info?.total_token_usage as Record<string, unknown> | undefined;
      const totalTokens = Number(totalUsage?.total_tokens ?? 0);
      if (Number.isFinite(totalTokens) && totalTokens > sessionMaxTokens) {
        sessionMaxTokens = totalTokens;
      }

      const rateLimits = payload.rate_limits as CodexRateLimitsPayload | undefined;
      const hasWindow = rateLimits && (rateLimits.primary || rateLimits.secondary);
      const rowTs = toTimestampMs(parsed.timestamp) ?? file.mtimeMs;
      if (hasWindow && rowTs > latestRateLimitTs) {
        latestRateLimits = rateLimits;
        latestRateLimitTs = rowTs;
      }
    }

    tokensWeek += sessionMaxTokens;
    if (file.mtimeMs >= nowMs - ONE_DAY_MS) {
      tokensToday += sessionMaxTokens;
    }
  }

  const windows: UsageWindowMetric[] = [];
  if (latestRateLimits?.primary) {
    const used = clampPercent(Number(latestRateLimits.primary.used_percent ?? 0));
    const resetMs = toTimestampMs(latestRateLimits.primary.resets_at);
    const windowMin = Number(latestRateLimits.primary.window_minutes ?? 300);
    windows.push({
      id: 'session',
      label: windowMin >= 60 ? `${Math.round(windowMin / 60)} 小时周期` : '会话周期',
      usedPercent: used,
      remainingPercent: clampPercent(100 - used),
      ...(resetMs ? { resetAt: new Date(resetMs).toISOString() } : {}),
      ...(Number.isFinite(windowMin) ? { windowMinutes: windowMin } : {}),
    });
  }
  if (latestRateLimits?.secondary) {
    const used = clampPercent(Number(latestRateLimits.secondary.used_percent ?? 0));
    const resetMs = toTimestampMs(latestRateLimits.secondary.resets_at);
    const windowMin = Number(latestRateLimits.secondary.window_minutes ?? 10080);
    windows.push({
      id: 'weekly',
      label: '7 天周期',
      usedPercent: used,
      remainingPercent: clampPercent(100 - used),
      ...(resetMs ? { resetAt: new Date(resetMs).toISOString() } : {}),
      ...(Number.isFinite(windowMin) ? { windowMinutes: windowMin } : {}),
    });
  }

  const planRaw = typeof latestRateLimits?.plan_type === 'string' && latestRateLimits.plan_type.trim()
    ? `Codex ${latestRateLimits.plan_type.trim()}`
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

async function scanClaudeUsage(
  homeDir: string,
  nowMs: number,
  fiveHourBudget: number,
  weeklyBudget: number,
): Promise<ProviderUsageSnapshot> {
  const claudeRoot = path.join(homeDir, '.claude', 'projects');
  const files = await collectRecentJsonlFiles(claudeRoot, nowMs - SEVEN_DAYS_MS, 3);
  const available = fsSync.existsSync(path.join(homeDir, '.claude'));

  let sessionsToday = 0;
  let sessionsWeek = 0;
  let tokens5h = 0;
  let tokensToday = 0;
  let tokensWeek = 0;
  let earliest5hTs: number | null = null;
  let earliest7dTs: number | null = null;

  for (const file of files) {
    sessionsWeek += 1;
    if (file.mtimeMs >= nowMs - ONE_DAY_MS) {
      sessionsToday += 1;
    }

    let content = '';
    try {
      content = await readTailText(file.filePath, MAX_TAIL_BYTES);
    } catch {
      continue;
    }

    for (const line of content.split('\n')) {
      if (!line.includes('"usage"')) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      const message = parsed.message as Record<string, unknown> | undefined;
      const usage = (message?.usage ?? parsed.usage) as Record<string, unknown> | undefined;
      if (!usage) continue;

      const input = Number(usage.input_tokens ?? 0);
      const output = Number(usage.output_tokens ?? 0);
      const cacheRead = Number(usage.cache_read_input_tokens ?? 0);
      const cacheCreate = Number(usage.cache_creation_input_tokens ?? 0);
      // Weight cache reads lightly (0.1x) to reflect effective quota impact while tracking raw volume.
      const effectiveTokens =
        (Number.isFinite(input) ? input : 0) +
        (Number.isFinite(output) ? output : 0) +
        (Number.isFinite(cacheCreate) ? cacheCreate : 0) +
        Math.round((Number.isFinite(cacheRead) ? cacheRead : 0) * 0.1);
      if (effectiveTokens <= 0) continue;

      const ts = toTimestampMs(parsed.timestamp) ?? file.mtimeMs;
      if (ts >= nowMs - SEVEN_DAYS_MS) {
        tokensWeek += effectiveTokens;
        if (earliest7dTs === null || ts < earliest7dTs) {
          earliest7dTs = ts;
        }
      }
      if (ts >= nowMs - ONE_DAY_MS) {
        tokensToday += effectiveTokens;
      }
      if (ts >= nowMs - FIVE_HOURS_MS) {
        tokens5h += effectiveTokens;
        if (earliest5hTs === null || ts < earliest5hTs) {
          earliest5hTs = ts;
        }
      }
    }
  }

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
      ...(earliest5hTs ? { resetAt: new Date(earliest5hTs + FIVE_HOURS_MS).toISOString() } : {}),
    },
    {
      id: 'weekly',
      label: '7 天窗口（估算）',
      usedPercent: used7d,
      remainingPercent: clampPercent(100 - used7d),
      windowMinutes: 10080,
      usedTokens: tokensWeek,
      tokenBudget: weeklyBudget,
      ...(earliest7dTs ? { resetAt: new Date(earliest7dTs + SEVEN_DAYS_MS).toISOString() } : {}),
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

function summarizeIndexedProvider(
  provider: 'cursor' | 'antigravity',
  displayName: string,
  entries: UsageSessionIndexEntry[],
  nowMs: number,
  dirExists: boolean,
): ProviderUsageSnapshot {
  let sessionsToday = 0;
  let sessionsWeek = 0;
  for (const entry of entries) {
    if (entry.provider.toLowerCase() !== provider) continue;
    const ts = toTimestampMs(entry.updatedAt);
    if (ts !== null && ts >= nowMs - SEVEN_DAYS_MS) {
      sessionsWeek += 1;
      if (ts >= nowMs - ONE_DAY_MS) {
        sessionsToday += 1;
      }
    }
  }

  return {
    provider,
    displayName,
    planLabel: '本地会话活跃度',
    windows: constEmptyWindows(),
    sessionsToday,
    sessionsWeek,
    tokensToday: 0,
    tokensWeek: 0,
    source: 'session-index',
    available: dirExists || sessionsWeek > 0,
  };
}

function constEmptyWindows(): UsageWindowMetric[] {
  return [];
}

/** Creates the multi-provider usage & quota aggregation service. */
export function createUsageService(dependencies: UsageServiceDependencies = {}) {
  const getHomeDir = dependencies.getHomeDir ?? (() => os.homedir());
  const now = dependencies.now ?? (() => new Date());
  const listRecentSessions = dependencies.listRecentSessions ?? (() => []);
  const claudeFiveHourBudget = dependencies.claudeFiveHourTokenBudget ?? DEFAULT_CLAUDE_5H_BUDGET;
  const claudeWeeklyBudget = dependencies.claudeWeeklyTokenBudget ?? DEFAULT_CLAUDE_7D_BUDGET;

  return {
    async getUsageSummary(): Promise<UsageSummaryReport> {
      const current = now();
      const nowMs = current.getTime();
      const homeDir = getHomeDir();

      const [claude, codex] = await Promise.all([
        scanClaudeUsage(homeDir, nowMs, claudeFiveHourBudget, claudeWeeklyBudget),
        scanCodexUsage(homeDir, nowMs),
      ]);

      let indexed: UsageSessionIndexEntry[] = [];
      try {
        indexed = listRecentSessions();
      } catch {
        indexed = [];
      }

      const antigravity = summarizeIndexedProvider(
        'antigravity',
        'Antigravity / Gemini',
        indexed,
        nowMs,
        fsSync.existsSync(path.join(homeDir, '.gemini')),
      );
      const cursor = summarizeIndexedProvider(
        'cursor',
        'Cursor CLI',
        indexed,
        nowMs,
        fsSync.existsSync(path.join(homeDir, '.cursor')),
      );

      const providers = [claude, codex, antigravity, cursor];
      return {
        checkedAt: current.toISOString(),
        providers,
        totalSessionsToday: providers.reduce((sum, p) => sum + p.sessionsToday, 0),
        totalSessionsWeek: providers.reduce((sum, p) => sum + p.sessionsWeek, 0),
        totalTokensToday: providers.reduce((sum, p) => sum + p.tokensToday, 0),
        totalTokensWeek: providers.reduce((sum, p) => sum + p.tokensWeek, 0),
      };
    },
  };
}
