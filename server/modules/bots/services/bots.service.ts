import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fsSync from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  botsDb,
  projectsDb,
  sessionsDb,
  type BotAccessRequestRow,
  type BotAccessRequestStatus,
  type BotChannelsConfig,
  type BotChatThread,
  type BotDeliveryCheck,
  type BotDeliveryReport,
  type BotDeliveryStep,
  type BotGrantLevel,
  type BotLimits,
  type BotProjectGrant,
  type BotRoutineReportPolicy,
  type BotRoutineRow,
  type BotRoutineScheduleKind,
  type BotRow,
  type BotToolsConfig,
  type BotWorkRunRow,
  type BotWorkSourceKind,
  type BotWorkStatus,
  type BotWorkVisibility,
} from '@/modules/database/index.js';
import { createProject } from '@/modules/projects/index.js';
import {
  providerCapabilitiesService,
  providerRuntimeService,
  providerSkillsService,
  sessionsService,
} from '@/modules/providers/index.js';
import {
  broadcastSessionUpserted,
  broadcastToConnectedClients,
  chatRunRegistry,
  onRunSettled,
  runDetachedChatTurn,
  type RuntimeOptionsEnricher,
} from '@/modules/websocket/index.js';
import type { AnyRecord, LLMProvider } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import {
  botChannelsService,
  type BotChannelTarget,
  type InboundBotChannelEvent,
} from './bot-channels.service.js';
import { botSpaceService, type BotNoteEntry } from './bot-space.service.js';

const execFileAsync = promisify(execFile);

const DEFAULT_MAX_UNATTENDED_ROUNDS = 6;
const ROUTINE_POLL_INTERVAL_MS = 30_000;
const WORK_STALL_NOTICE_MS = 180_000;

const VALID_PROVIDERS = new Set<LLMProvider>(['claude', 'codex', 'cursor', 'opencode', 'antigravity']);
const VALID_AVATARS = new Set([
  'fox', 'cat', 'owl', 'bear', 'rabbit', 'wolf',
  'panda', 'deer', 'whale', 'crane', 'shiba', 'penguin',
  'elephant', 'lion', 'turtle', 'snail', 'bat', 'lamb',
]);
const VALID_PALETTES = new Set([
  'amber', 'indigo', 'emerald', 'rose', 'sky', 'violet', 'coral', 'slate',
  'fox', 'sage', 'cyan', 'plum',
]);
const VALID_GRANT_LEVELS = new Set<BotGrantLevel>(['read', 'write', 'commands', 'full']);
const GRANT_RANK: Record<BotGrantLevel, number> = {
  read: 0,
  write: 1,
  commands: 2,
  full: 3,
};

type BotRuntimeConfig = {
  getServerBaseUrl: () => string;
  getMcpToken: () => string;
};

type WakeQueueItem = {
  botId: string;
  sessionId: string;
  userId: string | number | null;
  text: string;
  enqueuedAt: number;
};

type PendingDispatchPayload = {
  projectPath: string;
  title: string;
  prompt: string;
  useWorktree?: boolean;
  provider?: LLMProvider;
  model?: string | null;
  effort?: string | null;
  afterWorkId?: string | null;
  visibility?: BotWorkVisibility;
  chatSessionId?: string | null;
  userId?: string | number | null;
};

type HandoffTrailRef = {
  callerBotId: string | null;
  callerChatSessionId: string | null;
  chain: string[];
  userId: string | number | null;
};

/** Used by `bots.routes.ts` and `bot-mcp.service.ts` to expose discovered local projects and grant status. */
export type BotTargetProjectView = {
  projectId: string | null;
  displayName: string;
  projectPath: string;
  isGitRepo: boolean;
  granted: boolean;
  grantLevel: BotGrantLevel | null;
  onceGrantLevel: BotGrantLevel | null;
};

/** Used by `bots.routes.ts` to serialize inline authorization and escalation cards. */
export type BotAccessRequestView = {
  requestId: string;
  botId: string;
  chatSessionId: string | null;
  workId: string | null;
  kind: 'target_access' | 'work_escalation';
  targetPath: string | null;
  isRegisteredProject: boolean;
  requestedLevel: BotGrantLevel;
  title: string;
  reason: string;
  hasPendingWork: boolean;
  status: BotAccessRequestStatus;
  resolutionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
};

/** Used by `bots.routes.ts` to serialize scheduled Bot Routines. */
export type BotRoutineView = {
  routineId: string;
  botId: string;
  name: string;
  prompt: string;
  projectPath: string | null;
  scheduleKind: BotRoutineScheduleKind;
  intervalMinutes: number | null;
  dailyTime: string | null;
  nextRunAt: string;
  reportPolicy: BotRoutineReportPolicy;
  notifyChannel: string | null;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastSummary: string | null;
  lastWorkId: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Used by `bots.routes.ts` to serialize a dispatched Bot work run. */
export type BotWorkRunView = {
  workId: string;
  botId: string;
  chatSessionId: string | null;
  sessionId: string;
  provider: LLMProvider;
  model: string | null;
  effort: string | null;
  projectPath: string;
  worktreePath: string | null;
  branchName: string | null;
  grantLevel: BotGrantLevel;
  visibility: BotWorkVisibility;
  waitsForWorkId: string | null;
  sourceKind: BotWorkSourceKind;
  title: string;
  prompt: string;
  status: BotWorkStatus;
  delivery: BotDeliveryReport | null;
  startedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Used by `bots.routes.ts` to serialize the complete view of an Airhelm Bot. */
export type BotView = {
  botId: string;
  handle: string;
  name: string;
  description: string;
  avatarPreset: string;
  avatarPalette: string;
  provider: LLMProvider;
  model: string | null;
  effort: string | null;
  mainSessionId: string | null;
  chats: BotChatThread[];
  workspaceDir: string;
  grants: BotProjectGrant[];
  tools: BotToolsConfig;
  channels: BotChannelsConfig;
  channelTargets: BotChannelTarget[];
  webhookPath: string | null;
  limits: BotLimits;
  paused: boolean;
  roleMarkdown: string;
  notes: BotNoteEntry[];
  workRuns: BotWorkRunView[];
  accessRequests: BotAccessRequestView[];
  routines: BotRoutineView[];
  createdAt: string;
  updatedAt: string;
};

/** Used by `bots.routes.ts` for portable Bot `.json` export and import packages. */
export type BotExportPackage = {
  format: 'airhelm-bot-package';
  version: 1;
  exportedAt: string;
  bot: {
    name: string;
    handle: string;
    description: string;
    avatarPreset: string;
    avatarPalette: string;
    provider: LLMProvider;
    model: string | null;
    effort: string | null;
    roleMarkdown: string;
    grants: BotProjectGrant[];
    tools: BotToolsConfig;
    channels: BotChannelsConfig;
    limits: BotLimits;
    notes: Array<{ name: string; content: string }>;
    routines: Array<{
      name: string;
      prompt: string;
      projectPath: string | null;
      scheduleKind: BotRoutineScheduleKind;
      intervalMinutes: number | null;
      dailyTime: string | null;
      reportPolicy: BotRoutineReportPolicy;
      notifyChannel: string | null;
    }>;
  };
};

let runtimeConfig: BotRuntimeConfig | null = null;
let unsubscribeRunSettledHook: (() => void) | null = null;
let routinePollTimer: ReturnType<typeof setInterval> | null = null;
const routinesInFlight = new Set<string>();

/** Per-session FIFO wake queue so completed background work reports are NEVER dropped while main chat is busy. */
const wakeQueuesBySession = new Map<string, WakeQueueItem[]>();
const drainingWakeSessions = new Set<string>();

/** Tracks consecutive autonomous wake turns per Bot chat session; resets to 0 on any human turn. */
const unattendedRoundsBySession = new Map<string, number>();

/** Single-use `Just Once` target grants (`botId::resolvedPath -> grantLevel`). */
const onceGrantsByKey = new Map<string, BotGrantLevel>();

/** Active runtime timers enforcing `limits.timeLimitMinutes` and stall notices on running work sessions. */
const workTimeoutTimers = new Map<string, ReturnType<typeof setTimeout>>();
const workStallTimers = new Map<string, ReturnType<typeof setTimeout>>();
const queuedWorkExecutors = new Map<string, typeof runDetachedChatTurn>();
let customWakeTurnExecutor: typeof runDetachedChatTurn | null = null;

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeProvider(raw: unknown, fallback: LLMProvider = 'antigravity'): LLMProvider {
  if (typeof raw === 'string' && VALID_PROVIDERS.has(raw as LLMProvider)) {
    return raw as LLMProvider;
  }
  return fallback;
}

function normalizeGrantLevel(raw: unknown, fallback: BotGrantLevel = 'commands'): BotGrantLevel {
  if (typeof raw === 'string' && VALID_GRANT_LEVELS.has(raw as BotGrantLevel)) {
    return raw as BotGrantLevel;
  }
  return fallback;
}

function minGrantLevel(a: BotGrantLevel, b: BotGrantLevel): BotGrantLevel {
  return GRANT_RANK[a] <= GRANT_RANK[b] ? a : b;
}

function deriveBotHandle(rawHandle: string | null | undefined, name: string, botId: string): string {
  const candidate = (rawHandle || name || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const base = candidate || botId.replace(/^bot-/, 'bot').slice(0, 12);
  let slug = base;
  let suffix = 2;
  while (true) {
    const conflict = botsDb.getBotByHandle(slug);
    if (!conflict || conflict.bot_id === botId) {
      return slug;
    }
    slug = `${base}-${suffix}`;
    suffix += 1;
  }
}

function expandGrantPath(rawPath: string): string {
  let cleaned = rawPath.trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned) return '';
  if (cleaned === '~') return os.homedir();
  if (cleaned.startsWith('~/')) return path.join(os.homedir(), cleaned.slice(2));
  return cleaned;
}

function normalizeGrants(raw: unknown): BotProjectGrant[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: BotProjectGrant[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const rawPath = typeof rec.projectPath === 'string' ? rec.projectPath.trim() : '';
    if (!rawPath) continue;
    const expanded = expandGrantPath(rawPath);
    if (!expanded) continue;
    if (!path.isAbsolute(expanded)) {
      throw new AppError(`Grant projectPath "${rawPath}" must be an absolute path.`, {
        code: 'INVALID_GRANT_PATH',
        statusCode: 400,
      });
    }
    const resolved = path.resolve(expanded);
    if (seen.has(resolved)) continue;
    const level = normalizeGrantLevel(rec.level, 'commands');
    const kind = rec.kind === 'folder' ? 'folder' : 'project';
    seen.add(resolved);
    out.push({ projectPath: resolved, level, kind });
  }
  return out;
}

function normalizeLimits(raw: unknown): BotLimits {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const rec = raw as Record<string, unknown>;
  const positiveIntOrNull = (val: unknown): number | null | undefined => {
    if (val === null) return null;
    if (val === undefined || val === '') return undefined;
    const num = Number(val);
    if (!Number.isFinite(num) || num <= 0) return null;
    return Math.floor(num);
  };
  return {
    maxConcurrent: positiveIntOrNull(rec.maxConcurrent) ?? null,
    maxDaily: positiveIntOrNull(rec.maxDaily) ?? null,
    timeLimitMinutes: positiveIntOrNull(rec.timeLimitMinutes) ?? null,
    maxUnattendedRounds: positiveIntOrNull(rec.maxUnattendedRounds) ?? null,
  };
}

function normalizeToolsConfig(raw: unknown): BotToolsConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const rec = raw as Record<string, unknown>;
  const ownSkills = Array.isArray(rec.ownSkills)
    ? rec.ownSkills
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim())
        .slice(0, 60)
    : [];
  const ownMcpServers = Array.isArray(rec.ownMcpServers)
    ? rec.ownMcpServers
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          name: String(item.name ?? '').trim(),
          transport: (item.transport === 'stdio' ? 'stdio' : 'http') as 'http' | 'stdio',
          ...(typeof item.url === 'string' && item.url.trim() ? { url: item.url.trim() } : {}),
          ...(item.headers && typeof item.headers === 'object' && !Array.isArray(item.headers)
            ? { headers: item.headers as Record<string, string> }
            : {}),
          ...(typeof item.command === 'string' && item.command.trim() ? { command: item.command.trim() } : {}),
          ...(Array.isArray(item.args)
            ? { args: item.args.filter((a): a is string => typeof a === 'string') }
            : {}),
          ...(item.env && typeof item.env === 'object' && !Array.isArray(item.env)
            ? { env: item.env as Record<string, string> }
            : {}),
          enabled: item.enabled !== false,
        }))
        .filter((item) => item.name.length > 0 && item.name !== 'airhelm-bot')
        .slice(0, 30)
    : [];
  return {
    ownSkills,
    ownMcpServers,
    useInstalledTools: rec.useInstalledTools !== false,
  };
}

function normalizeChannelsConfig(raw: unknown, existing?: BotChannelsConfig): BotChannelsConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return existing ?? {};
  }
  const rec = raw as Record<string, unknown>;
  const out: BotChannelsConfig = { ...(existing ?? {}) };

  if (rec.feishu && typeof rec.feishu === 'object') {
    const f = rec.feishu as Record<string, unknown>;
    out.feishu = {
      enabled: Boolean(f.enabled),
      webhookUrl: typeof f.webhookUrl === 'string' ? f.webhookUrl.trim() : existing?.feishu?.webhookUrl,
      signSecret: typeof f.signSecret === 'string' ? f.signSecret.trim() : existing?.feishu?.signSecret,
      verificationToken:
        typeof f.verificationToken === 'string'
          ? f.verificationToken.trim()
          : existing?.feishu?.verificationToken || randomBytes(12).toString('hex'),
      defaultProjectPath:
        f.defaultProjectPath === null
          ? null
          : typeof f.defaultProjectPath === 'string' && f.defaultProjectPath.trim()
            ? expandGrantPath(f.defaultProjectPath)
            : (existing?.feishu?.defaultProjectPath ?? null),
    };
  }

  if (rec.telegram && typeof rec.telegram === 'object') {
    const t = rec.telegram as Record<string, unknown>;
    out.telegram = {
      enabled: Boolean(t.enabled),
      botToken: typeof t.botToken === 'string' ? t.botToken.trim() : existing?.telegram?.botToken,
      defaultChatId:
        typeof t.defaultChatId === 'string' ? t.defaultChatId.trim() : existing?.telegram?.defaultChatId,
      allowedChatIds: Array.isArray(t.allowedChatIds)
        ? t.allowedChatIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim())
        : (existing?.telegram?.allowedChatIds ?? []),
      pollInbound: Boolean(t.pollInbound),
      lastUpdateId: existing?.telegram?.lastUpdateId,
      defaultProjectPath:
        t.defaultProjectPath === null
          ? null
          : typeof t.defaultProjectPath === 'string' && t.defaultProjectPath.trim()
            ? expandGrantPath(t.defaultProjectPath)
            : (existing?.telegram?.defaultProjectPath ?? null),
    };
  }

  if (rec.webhook && typeof rec.webhook === 'object') {
    const w = rec.webhook as Record<string, unknown>;
    const providedSecret = typeof w.secretToken === 'string' ? w.secretToken.trim() : '';
    out.webhook = {
      enabled: Boolean(w.enabled),
      secretToken: providedSecret || existing?.webhook?.secretToken || `whk_${randomBytes(16).toString('hex')}`,
      outboundUrl: typeof w.outboundUrl === 'string' ? w.outboundUrl.trim() : existing?.webhook?.outboundUrl,
      defaultProjectPath:
        w.defaultProjectPath === null
          ? null
          : typeof w.defaultProjectPath === 'string' && w.defaultProjectPath.trim()
            ? expandGrantPath(w.defaultProjectPath)
            : (existing?.webhook?.defaultProjectPath ?? null),
      grantCeiling: normalizeGrantLevel(w.grantCeiling, existing?.webhook?.grantCeiling ?? 'commands'),
    };
  }

  return out;
}

function mapGrantLevelToPermissionMode(level: BotGrantLevel): string {
  switch (level) {
    case 'read':
      return 'plan';
    case 'write':
      return 'acceptEdits';
    case 'commands':
    case 'full':
    default:
      return 'bypassPermissions';
  }
}

function isInternalBotWorkspacePath(candidatePath: string): boolean {
  const normalized = candidatePath.replace(/\\/g, '/');
  if (normalized.includes('/.cloudcli/bots/') || normalized.endsWith('/.cloudcli/bots')) {
    return true;
  }
  const customRoot = process.env.AIRHELM_BOTS_DIR?.trim();
  if (customRoot) {
    const resolvedRoot = path.resolve(customRoot).replace(/\\/g, '/');
    if (normalized === resolvedRoot || normalized.startsWith(`${resolvedRoot}/`)) {
      return true;
    }
  }
  return false;
}

function broadcastBotEvent(kind: string, payload: Record<string, unknown>): void {
  try {
    broadcastToConnectedClients(
      JSON.stringify({
        kind,
        ...payload,
        timestamp: new Date().toISOString(),
      }),
    );
  } catch {
    // Non-fatal: polling clients catch up on next refresh.
  }
}

function broadcastBotUpdated(botId: string): void {
  broadcastBotEvent('bot_updated', { botId });
}

function buildBotMcpServerEntries(
  bot: BotRow,
  role: 'main' | 'work',
  contextIds: { sessionId?: string | null; workId?: string | null } = {},
): AnyRecord[] {
  const entries: AnyRecord[] = [];
  if (runtimeConfig) {
    const baseUrl = runtimeConfig.getServerBaseUrl().replace(/\/+$/, '');
    const token = runtimeConfig.getMcpToken();
    if (baseUrl && token) {
      const qs = new URLSearchParams({ role });
      if (contextIds.sessionId) qs.set('sessionId', contextIds.sessionId);
      if (contextIds.workId) qs.set('workId', contextIds.workId);
      entries.push({
        type: 'http',
        name: 'airhelm-bot',
        url: `${baseUrl}/mcp/bot/${encodeURIComponent(bot.bot_id)}?${qs.toString()}`,
        headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
      });
    }
  }

  const tools = parseJsonSafe<BotToolsConfig>(bot.tools_json, {});
  for (const custom of tools.ownMcpServers ?? []) {
    if (custom.enabled === false || !custom.name || custom.name === 'airhelm-bot') continue;
    if (custom.transport === 'stdio' && custom.command) {
      entries.push({
        type: 'stdio',
        name: custom.name,
        command: custom.command,
        args: custom.args ?? [],
        ...(custom.env ? { env: custom.env } : {}),
      });
    } else if (custom.transport === 'http' && custom.url) {
      const headerArr = custom.headers
        ? Object.entries(custom.headers).map(([name, value]) => ({ name, value }))
        : [];
      entries.push({
        type: 'http',
        name: custom.name,
        url: custom.url,
        ...(headerArr.length > 0 ? { headers: headerArr } : {}),
      });
    }
  }

  return entries;
}

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout.trim();
}

async function isGitRepository(dir: string): Promise<boolean> {
  try {
    if (!dir || !fsSync.existsSync(dir)) return false;
    const out = await runGit(dir, ['rev-parse', '--is-inside-work-tree']);
    return out === 'true';
  } catch {
    return false;
  }
}

function getCanonicalChats(row: BotRow): BotChatThread[] {
  const stored = parseJsonSafe<BotChatThread[]>(row.chats_json, []);
  if (stored.length > 0) {
    // Keep main thread synced with `main_session_id` if present.
    if (row.main_session_id && !stored.some((c) => c.sessionId === row.main_session_id)) {
      const mainIdx = stored.findIndex((c) => c.kind === 'main');
      if (mainIdx >= 0) {
        stored[mainIdx] = { ...stored[mainIdx], sessionId: row.main_session_id };
      } else {
        stored.unshift({
          chatId: 'main',
          kind: 'main',
          sessionId: row.main_session_id,
          title: '主对话',
          archived: false,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }
    }
    return stored;
  }
  return [
    {
      chatId: 'main',
      kind: 'main',
      sessionId: row.main_session_id,
      title: '主对话',
      archived: false,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
  ];
}

function listDiscoveredTargetsForBot(bot: BotRow): BotTargetProjectView[] {
  const grants = parseJsonSafe<BotProjectGrant[]>(bot.grants_json, []);
  const grantMap = new Map(grants.map((g) => [path.resolve(g.projectPath), g.level]));
  const projectRows = projectsDb
    .getProjectPaths()
    .filter((p) => !p.isArchived && p.project_path && !isInternalBotWorkspacePath(p.project_path));

  const seenPaths = new Set<string>();
  const views: BotTargetProjectView[] = [];

  for (const row of projectRows) {
    const resolved = path.resolve(row.project_path);
    if (seenPaths.has(resolved)) continue;
    seenPaths.add(resolved);
    const grantLevel = grantMap.get(resolved) ?? null;
    const onceLevel = onceGrantsByKey.get(`${bot.bot_id}::${resolved}`) ?? null;
    const displayName = row.custom_project_name?.trim() || path.basename(resolved) || resolved;
    const isGit = fsSync.existsSync(path.join(resolved, '.git'));
    views.push({
      projectId: row.project_id,
      displayName,
      projectPath: resolved,
      isGitRepo: isGit,
      granted: Boolean(grantLevel || onceLevel),
      grantLevel,
      onceGrantLevel: onceLevel,
    });
  }

  for (const grant of grants) {
    const resolved = path.resolve(grant.projectPath);
    if (seenPaths.has(resolved)) continue;
    seenPaths.add(resolved);
    const isGit = fsSync.existsSync(path.join(resolved, '.git'));
    views.push({
      projectId: null,
      displayName: path.basename(resolved) || resolved,
      projectPath: resolved,
      isGitRepo: isGit,
      granted: true,
      grantLevel: grant.level,
      onceGrantLevel: onceGrantsByKey.get(`${bot.bot_id}::${resolved}`) ?? null,
    });
  }

  return views;
}

function toWorkRunView(row: BotWorkRunRow, fallbackProvider: LLMProvider = 'antigravity'): BotWorkRunView {
  return {
    workId: row.work_id,
    botId: row.bot_id,
    chatSessionId: row.chat_session_id ?? null,
    sessionId: row.session_id,
    provider: normalizeProvider(row.provider, fallbackProvider),
    model: row.model ?? null,
    effort: row.effort ?? null,
    projectPath: row.project_path,
    worktreePath: row.worktree_path,
    branchName: row.branch_name,
    grantLevel: normalizeGrantLevel(row.grant_level, 'commands'),
    visibility: row.visibility === 'project' ? 'project' : 'bot_private',
    waitsForWorkId: row.waits_for_work_id ?? null,
    sourceKind: (['main', 'handoff', 'routine', 'webhook', 'channel'].includes(row.source_kind)
      ? row.source_kind
      : 'main') as BotWorkSourceKind,
    title: row.title,
    prompt: row.prompt,
    status: row.status,
    delivery: parseJsonSafe<BotDeliveryReport | null>(row.delivery_json, null),
    startedAt: row.started_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toAccessRequestView(row: BotAccessRequestRow): BotAccessRequestView {
  const registered = row.target_path ? Boolean(projectsDb.getProjectPath(row.target_path)) : false;
  return {
    requestId: row.request_id,
    botId: row.bot_id,
    chatSessionId: row.chat_session_id,
    workId: row.work_id,
    kind: row.kind === 'work_escalation' ? 'work_escalation' : 'target_access',
    targetPath: row.target_path,
    isRegisteredProject: registered,
    requestedLevel: normalizeGrantLevel(row.requested_level, 'commands'),
    title: row.title,
    reason: row.reason,
    hasPendingWork: Boolean(row.pending_payload_json),
    status: row.status,
    resolutionNote: row.resolution_note,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
}

function toRoutineView(row: BotRoutineRow): BotRoutineView {
  return {
    routineId: row.routine_id,
    botId: row.bot_id,
    name: row.name,
    prompt: row.prompt,
    projectPath: row.project_path,
    scheduleKind: row.schedule_kind,
    intervalMinutes: row.interval_minutes,
    dailyTime: row.daily_time,
    nextRunAt: row.next_run_at,
    reportPolicy: row.report_policy,
    notifyChannel: row.notify_channel,
    enabled: Boolean(row.enabled),
    lastRunAt: row.last_run_at,
    lastStatus: row.last_status,
    lastSummary: row.last_summary,
    lastWorkId: row.last_work_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function computeNextRoutineRunAt(
  scheduleKind: BotRoutineScheduleKind,
  intervalMinutes: number | null | undefined,
  dailyTime: string | null | undefined,
  fromDate: Date = new Date(),
): string {
  if (scheduleKind === 'daily') {
    const match = /^(\d{1,2}):(\d{2})$/.exec((dailyTime || '09:00').trim());
    const hours = match ? Math.min(23, Math.max(0, Number(match[1]))) : 9;
    const mins = match ? Math.min(59, Math.max(0, Number(match[2]))) : 0;
    const next = new Date(fromDate);
    next.setSeconds(0, 0);
    next.setHours(hours, mins, 0, 0);
    if (next.getTime() <= fromDate.getTime()) {
      next.setDate(next.getDate() + 1);
    }
    return next.toISOString();
  }
  const mins = Math.max(1, Math.floor(Number(intervalMinutes) || 60));
  return new Date(fromDate.getTime() + mins * 60_000).toISOString();
}

async function resolveBotOwnSkillBlocks(bot: BotRow): Promise<string> {
  const tools = parseJsonSafe<BotToolsConfig>(bot.tools_json, {});
  const wanted = new Set((tools.ownSkills ?? []).map((s) => s.toLowerCase()));
  if (wanted.size === 0) return '';
  try {
    const provider = normalizeProvider(bot.provider);
    const allSkills = await providerSkillsService.listProviderSkills(provider, {
      workspacePath: botSpaceService.getBotDir(bot.bot_id),
    });
    const matched = allSkills.filter(
      (s) => wanted.has(s.name.toLowerCase()) || (s.command && wanted.has(s.command.replace(/^\//, '').toLowerCase())),
    );
    if (matched.length === 0) {
      return `\n## Bot-Attached Skills\n${[...wanted].map((s) => `- ${s}`).join('\n')}`;
    }
    return [
      '\n## Bot-Attached Skills (Prioritize When Relevant)',
      ...matched.map((s) => `- **${s.name}**: ${s.description || 'Attached specialized skill'}`),
    ].join('\n');
  } catch {
    return `\n## Bot-Attached Skills\n${[...wanted].map((s) => `- ${s}`).join('\n')}`;
  }
}

async function buildMainContextPreamble(bot: BotRow, chatSessionId: string): Promise<string> {
  const [roleMarkdown, notes, skillBlocks] = await Promise.all([
    botSpaceService.readRole(bot.bot_id),
    botSpaceService.listNotes(bot.bot_id),
    resolveBotOwnSkillBlocks(bot),
  ]);
  const handle = bot.handle || deriveBotHandle(null, bot.name, bot.bot_id);
  const botDir = botSpaceService.getBotDir(bot.bot_id);
  const chats = getCanonicalChats(bot);
  const currentChat = chats.find((c) => c.sessionId === chatSessionId) ?? null;
  const targets = listDiscoveredTargetsForBot(bot);
  const workRuns = botsDb.listWorkRunsByBot(bot.bot_id, 14);
  const pendingRequests = botsDb
    .listAccessRequestsByBot(bot.bot_id, 10)
    .filter((r) => r.status === 'pending');
  const routines = botsDb.listRoutinesByBot(bot.bot_id).filter((r) => Boolean(r.enabled));
  const channelTargets = botChannelsService.listVerifiedTargets(bot).filter((t) => t.enabled);

  const targetLines =
    targets.length > 0
      ? targets.map((t) => {
          const statusLabel = t.grantLevel
            ? `granted: ${t.grantLevel}`
            : t.onceGrantLevel
              ? `granted-once: ${t.onceGrantLevel}`
              : 'not yet granted — call dispatch_work or request_bot_target_access to pop an inline authorization card';
          return `- ${t.displayName} [${t.projectPath}] (${t.isGitRepo ? 'git' : 'folder'}, ${statusLabel})`;
        })
      : ['- (no registered sidebar projects yet — you can pass any absolute local path to request_bot_target_access or dispatch_work, or omit projectPath to work in your own workspace)'];

  // Kettu-style structured memory index: always show 1-line index of all notes, plus pinned MEMORY.md and recent high-signal notes within budget.
  const indexLines = notes.map((n) => `- \`${n.name}\`: ${n.description}`);
  let excerptBudget = 3200;
  const pinnedExcerpts: string[] = [];
  const prioritizedNotes = [
    ...notes.filter((n) => n.name.toLowerCase() === 'memory.md'),
    ...notes.filter((n) => n.name.toLowerCase() !== 'memory.md').slice(0, 3),
  ];
  for (const note of prioritizedNotes) {
    if (excerptBudget <= 0) break;
    const slice = note.content.trim().slice(0, Math.min(1200, excerptBudget));
    if (!slice) continue;
    excerptBudget -= slice.length;
    pinnedExcerpts.push(`### ${note.name}\n${slice}`);
  }

  const workLines = workRuns.map((w) => {
    const delivery = parseJsonSafe<BotDeliveryReport | null>(w.delivery_json, null);
    const targetName = w.project_path ? path.basename(w.project_path) : 'Bot Workspace';
    const branchPart = w.branch_name ? `, branch=${w.branch_name}` : '';
    const afterPart = w.waits_for_work_id ? `, waitsFor=${w.waits_for_work_id}` : '';
    const providerPart = w.provider && w.provider !== bot.provider ? `, agent=${w.provider}` : '';
    const summaryPart = delivery?.summary ? ` — ${delivery.summary}` : '';
    return `- [${w.work_id}](airhelm://work/${w.work_id}) "${w.title}" (${targetName}${providerPart}, status=${w.status}${branchPart}${afterPart})${summaryPart}`;
  });

  const chatLine =
    currentChat && currentChat.kind === 'topic'
      ? `This is sibling topic chat "${currentChat.title}"${currentChat.brief ? ` (brief: ${currentChat.brief})` : ''}. It has its own thread history while sharing your ROLE.md, memory, grants, and work ledger. Work dispatched here reports back here.`
      : currentChat && currentChat.kind === 'channel'
        ? `This chat bridges external channel "${currentChat.channelKey}" (chatId=${currentChat.externalChatId ?? 'default'}). Keep replies concise and actionable; work dispatched here reports back to this channel.`
        : 'This is your primary coordinator chat. You can split distinct topics into parallel sibling chats with `open_bot_chat`.';

  return [
    '<airhelm-bot-context>',
    `You are Airhelm Digital Employee (Long-Lived Coordinator Bot) "${bot.name}" (@${handle}, id=${bot.bot_id}).`,
    bot.description ? `Summary: ${bot.description}` : '',
    chatLine,
    `Your current working directory is your dedicated Bot workspace (${botDir}), with notes/ for durable memory, inbox/ for memos, and tmp/ for scratch files (stale tmp/ items >7 days are swept automatically when idle).`,
    '',
    '## Coordinator Operating Rules',
    '- Follow your ROLE.md instructions and durable notes.',
    '- Do NOT edit external project repositories directly from this coordinator chat. Use `dispatch_work` to run coding, debugging, or multi-step repo tasks in isolated Git Worktree sub-sessions (you can even choose a different `provider`/`model`, chain sequential tasks with `afterWorkId`, steer running tasks with `send_work_message`, or stop them with `stop_work`).',
    '- For general research, script execution, or server/ops tasks that belong to NO project repository, call `dispatch_work` with `projectPath` omitted (or `null`) so it runs cleanly in your own Bot workspace!',
    '- **Zero-Dead-End Target Authorization**: Look at "Computers & Registered Projects" below. If the user asks you to work on a project or local folder that is NOT yet granted, DO NOT tell the user to manually open settings! Immediately call `dispatch_work` (or `request_bot_target_access`) with that path — Airhelm will pop an interactive one-click Authorization Card (`仅允许本次 / 加入长期授权 / 注册项目并允许`) right inside this chat and automatically launch the task once clicked!',
    '- When a work sub-session pauses on an escalated question (`status=awaiting_approval`), answer it yourself with `answer_work_request` if you know the answer, or explain briefly to the user so they can click the inline card.',
    '- Reference dispatched tasks as `[标题](airhelm://work/<workId>)` so the user gets live status.',
    '- Use `remember` (with 1-line index description + Undo support) or `read_bot_note` / `write_bot_note` to save durable facts; use `handoff_to_bot` to pass specialized tickets to peer `@bots` (their isolated ticket answer comes back to you automatically); use `create_bot_routine` when the user asks for recurring scheduled checks.',
    channelTargets.length > 0
      ? `- Paired outbound channels available (${channelTargets.map((c) => `${c.channelKey}:${c.targetId}`).join(', ')}): call \`send_bot_channel_message\` ONLY when the user asks you to push a report externally.`
      : '',
    roleMarkdown.trim() ? `\n## Role Instructions (ROLE.md)\n${roleMarkdown.trim()}` : '',
    skillBlocks,
    indexLines.length > 0
      ? `\n## Bot Memory Index (notes/ — call read_bot_note for full text)\n${indexLines.join('\n')}${pinnedExcerpts.length > 0 ? `\n\n${pinnedExcerpts.join('\n\n')}` : ''}`
      : '',
    `\n## Computers & Registered Projects (list_targets)\n${targetLines.join('\n')}`,
    pendingRequests.length > 0
      ? `\n## Pending Inline Cards Waiting Resolution\n${pendingRequests.map((r) => `- [${r.request_id}] (${r.kind}) ${r.title}: ${r.reason}`).join('\n')}`
      : '',
    routines.length > 0
      ? `\n## Active Scheduled Routines\n${routines.map((r) => `- [${r.routine_id}] ${r.name} (${r.schedule_kind}, next=${r.next_run_at})`).join('\n')}`
      : '',
    workLines.length > 0 ? `\n## Active & Recent Work Ledger\n${workLines.join('\n')}` : '',
    '</airhelm-bot-context>',
  ]
    .filter(Boolean)
    .join('\n');
}

async function buildWorkContextPreamble(bot: BotRow, run: BotWorkRunRow): Promise<string> {
  const [roleMarkdown, skillBlocks] = await Promise.all([
    botSpaceService.readRole(bot.bot_id),
    resolveBotOwnSkillBlocks(bot),
  ]);
  const grantLevel = normalizeGrantLevel(run.grant_level, 'commands');
  const isWorkspaceTask = !run.project_path || isInternalBotWorkspacePath(run.project_path);

  const levelHint =
    grantLevel === 'read'
      ? 'You hold READ-ONLY permission. Do NOT modify files or run mutating commands; analyze thoroughly and call `report_delivery` with your summary.'
      : isWorkspaceTask
        ? `You are executing a standalone workspace job inside Bot "${bot.name}"'s workspace. Complete the task and call \`report_delivery\` with your summary.`
        : run.branch_name
          ? `You are working inside an isolated Git Worktree branch ("${run.branch_name}") for "${path.basename(run.project_path)}". Edit files safely, run the verification checks required by ROLE.md (typecheck / unit tests / build), and MUST call \`report_delivery\` with your \`checks\` array before finishing! Note: \`report_delivery\` rejects delivery if any check has \`ok: false\` — fix failing checks before delivering.`
          : `You are executing a task on "${path.basename(run.project_path)}" (grant: ${grantLevel}). Run verification checks and call \`report_delivery\` when done.`;

  return [
    '<airhelm-bot-work-context>',
    `You are executing work ticket "${run.title}" (workId=${run.work_id}) for Airhelm Bot "${bot.name}" (id=${bot.bot_id}).`,
    levelHint,
    '- If you hit a genuine ambiguity, missing requirement, or need permission above your grant ceiling, call `escalate_work_request` to wake the coordinator Bot / user.',
    roleMarkdown.trim() ? `\n## Bot Role & Delivery Rules (ROLE.md)\n${roleMarkdown.trim()}` : '',
    skillBlocks,
    '</airhelm-bot-work-context>',
  ]
    .filter(Boolean)
    .join('\n');
}

async function readWorkSessionFinalReply(sessionId: string): Promise<string> {
  try {
    const history = await sessionsService.fetchHistory(sessionId, { limit: 25, offset: 0 });
    for (let i = history.messages.length - 1; i >= 0; i -= 1) {
      const msg = history.messages[i];
      if (msg.role === 'assistant' && msg.kind === 'text' && typeof msg.content === 'string' && msg.content.trim()) {
        return msg.content.trim();
      }
    }
  } catch {
    // Transcript might not be available on immediate failure.
  }
  return '';
}

async function createIsolatedWorktree(
  botId: string,
  workId: string,
  projectPath: string,
  title: string,
): Promise<{ worktreePath: string; branchName: string } | null> {
  if (!(await isGitRepository(projectPath))) {
    return null;
  }
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'task';
  const shortId = workId.replace(/^work-/, '').slice(0, 8);
  const branchName = `bot/${botId.replace(/^bot-/, '')}-${slug}-${shortId}`;
  const worktreePath = path.join(botSpaceService.getBotDir(botId), 'worktrees', workId);
  await mkdir(path.dirname(worktreePath), { recursive: true });
  await runGit(projectPath, ['worktree', 'add', '-b', branchName, worktreePath, 'HEAD']);
  return { worktreePath, branchName };
}

async function collectDeliverySnapshot(
  projectPath: string,
  worktreePath: string | null,
  branchName: string | null,
  error: string | null,
  existingReport: BotDeliveryReport | null = null,
): Promise<BotDeliveryReport> {
  const targetDir =
    worktreePath && fsSync.existsSync(worktreePath)
      ? worktreePath
      : projectPath && fsSync.existsSync(projectPath)
        ? projectPath
        : '';
  let filesChanged: string[] = [];
  let diffStat = '';
  let commitCount = 0;

  try {
    if (targetDir && (await isGitRepository(targetDir))) {
      const statusOut = await runGit(targetDir, ['status', '--short']);
      filesChanged = statusOut
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      diffStat = await runGit(targetDir, ['diff', '--stat']).catch(() => '');
      if (worktreePath && branchName && projectPath) {
        const countOut = await runGit(projectPath, ['rev-list', '--count', `HEAD..${branchName}`]).catch(() => '0');
        commitCount = Number.parseInt(countOut, 10) || 0;
        if (!diffStat && commitCount > 0) {
          diffStat = await runGit(projectPath, ['diff', '--stat', `HEAD...${branchName}`]).catch(() => '');
        }
      }
    }
  } catch {
    // Non-git workspace or git unavailable.
  }

  const summaryParts: string[] = [];
  if (error) {
    summaryParts.push(`执行异常：${error}`);
  } else if (existingReport?.summary) {
    summaryParts.push(existingReport.summary);
  } else if (commitCount > 0 || filesChanged.length > 0) {
    if (commitCount > 0) summaryParts.push(`新增 ${commitCount} 个提交`);
    if (filesChanged.length > 0) summaryParts.push(`${filesChanged.length} 个未提交变更`);
  } else {
    summaryParts.push('任务已完成，工作区无代码变更');
  }

  return {
    summary: summaryParts.join(' · '),
    filesChanged: filesChanged.length > 0 ? filesChanged : (existingReport?.filesChanged ?? []),
    diffStat: diffStat || existingReport?.diffStat || '',
    commitCount: commitCount || existingReport?.commitCount || 0,
    checks: existingReport?.checks,
    checksDurationSec: existingReport?.checksDurationSec ?? null,
    steps: existingReport?.steps,
    rule: existingReport?.rule ?? null,
    prUrl: existingReport?.prUrl ?? null,
    verifiedByTool: existingReport?.verifiedByTool ?? false,
    error,
    reportedAt: new Date().toISOString(),
  };
}

function clearWorkRuntimeTimers(workId: string): void {
  const timeoutTimer = workTimeoutTimers.get(workId);
  if (timeoutTimer) {
    clearTimeout(timeoutTimer);
    workTimeoutTimers.delete(workId);
  }
  const stallTimer = workStallTimers.get(workId);
  if (stallTimer) {
    clearTimeout(stallTimer);
    workStallTimers.delete(workId);
  }
}

/**
 * Enqueues an autonomous wake message (work completion receipt, stall notice,
 * routine alert, or handoff ticket reply) for a Bot chat session, draining FIFO
 * whenever the session is idle and respecting `maxUnattendedRounds`.
 */
function enqueueBotWakeTurn(item: WakeQueueItem): void {
  const queue = wakeQueuesBySession.get(item.sessionId) ?? [];
  queue.push(item);
  wakeQueuesBySession.set(item.sessionId, queue);
  void drainBotWakeQueue(item.sessionId);
}

async function drainBotWakeQueue(sessionId: string): Promise<void> {
  if (drainingWakeSessions.has(sessionId)) return;
  if (chatRunRegistry.isProcessing(sessionId)) return;
  const queue = wakeQueuesBySession.get(sessionId);
  if (!queue || queue.length === 0) return;

  const owner = botsDb.getBotByChatSessionId(sessionId);
  if (!owner || owner.bot.paused) return;
  const bot = owner.bot;
  if (!sessionsDb.getSessionById(sessionId)) {
    wakeQueuesBySession.delete(sessionId);
    return;
  }

  const limits = parseJsonSafe<BotLimits>(bot.limits_json, {});
  const maxUnattended = limits.maxUnattendedRounds ?? DEFAULT_MAX_UNATTENDED_ROUNDS;
  const currentRounds = unattendedRoundsBySession.get(sessionId) ?? 0;
  if (maxUnattended > 0 && currentRounds >= maxUnattended) {
    console.warn(
      `[Bots] Session ${sessionId} reached maxUnattendedRounds (${maxUnattended}); holding wake notices until user turn.`,
    );
    broadcastBotEvent('bot_unattended_cap_reached', {
      botId: bot.bot_id,
      sessionId,
      maxUnattendedRounds: maxUnattended,
    });
    wakeQueuesBySession.delete(sessionId);
    return;
  }

  // Coalesce all pending wake notices for this chat session into a single crisp turn!
  const batch = queue.splice(0, queue.length);
  if (queue.length === 0) wakeQueuesBySession.delete(sessionId);

  const combinedText =
    batch.length === 1
      ? batch[0].text
      : [
          `[Airhelm 后台批量通知 — 共 ${batch.length} 项更新，请合并向用户简洁汇报]`,
          '',
          ...batch.map((entry, idx) => `### 通知 #${idx + 1}\n${entry.text}`),
        ].join('\n\n');

  drainingWakeSessions.add(sessionId);
  try {
    unattendedRoundsBySession.set(sessionId, currentRounds + 1);
    const botDir = botSpaceService.getBotDir(bot.bot_id);
    const wakeRunner = customWakeTurnExecutor ?? runDetachedChatTurn;
    const res = await wakeRunner(
      {
        sessionId,
        userId: batch[0].userId,
        content: combinedText,
        options: {
          cwd: botDir,
          projectPath: botDir,
          model: bot.model ?? undefined,
          effort: bot.effort ?? undefined,
          permissionMode: 'bypassPermissions',
        },
      },
      { runtime: providerRuntimeService },
    );

    if (!res.started && res.error?.includes('already in progress')) {
      // Session became busy right before reservation; put batch back at front so `onRunSettled` drains it!
      unattendedRoundsBySession.set(sessionId, currentRounds);
      const existing = wakeQueuesBySession.get(sessionId) ?? [];
      wakeQueuesBySession.set(sessionId, [...batch, ...existing]);
    }
  } catch (err) {
    console.warn('[Bots] Wake turn failed:', err);
  } finally {
    drainingWakeSessions.delete(sessionId);
  }
}

async function buildBotView(row: BotRow): Promise<BotView> {
  const [roleMarkdown, notes] = await Promise.all([
    botSpaceService.readRole(row.bot_id),
    botSpaceService.listNotes(row.bot_id),
  ]);
  const provider = normalizeProvider(row.provider);
  const handle = row.handle || deriveBotHandle(null, row.name, row.bot_id);
  if (!row.handle) {
    botsDb.updateBot(row.bot_id, { handle });
  }
  const chats = getCanonicalChats(row);
  const tools = parseJsonSafe<BotToolsConfig>(row.tools_json, {});
  const channels = botChannelsService.parseChannels(row);
  const channelTargets = botChannelsService.listVerifiedTargets(row);
  const webhookSecret = channels.webhook?.secretToken || channels.feishu?.verificationToken || null;
  const webhookPath = webhookSecret
    ? `/api/bot-webhooks/${encodeURIComponent(row.bot_id)}/${encodeURIComponent(webhookSecret)}`
    : null;
  const workRuns = botsDb.listWorkRunsByBot(row.bot_id, 40).map((w) => toWorkRunView(w, provider));
  const accessRequests = botsDb.listAccessRequestsByBot(row.bot_id, 25).map(toAccessRequestView);
  const routines = botsDb.listRoutinesByBot(row.bot_id).map(toRoutineView);

  return {
    botId: row.bot_id,
    handle,
    name: row.name,
    description: row.description,
    avatarPreset: row.avatar_preset,
    avatarPalette: row.avatar_palette,
    provider,
    model: row.model,
    effort: row.effort,
    mainSessionId: row.main_session_id,
    chats,
    workspaceDir: botSpaceService.getBotDir(row.bot_id),
    grants: parseJsonSafe<BotProjectGrant[]>(row.grants_json, []),
    tools,
    channels,
    channelTargets,
    webhookPath,
    limits: parseJsonSafe<BotLimits>(row.limits_json, {}),
    paused: Boolean(row.paused),
    roleMarkdown,
    notes,
    workRuns,
    accessRequests,
    routines,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function buildStarterRoleMarkdown(name: string, description: string): string {
  return [
    `# ${name}`,
    '',
    description || '你的专属长期协调数字员工，负责跨项目统筹调研、派发隔离分支编码、跑通测试门禁并汇报交付。',
    '',
    '## 工作与交付原则',
    '- 将复杂需求拆分为清晰的子任务，通过 `dispatch_work` 在隔离 Git Worktree 中执行，不在主对话直接改业务仓库。',
    '- 涉及代码改动的子任务必须运行类型检查或相关单测，并通过 `report_delivery` 提交校验结果后才可交付。',
    '- 关键架构约定与用户偏好用 `remember` 沉淀到长期记忆，供跨话题与定时巡检复用。',
    '',
  ].join('\n');
}

function buildWorkPrompt(
  bot: BotRow,
  roleMarkdown: string,
  taskPrompt: string,
  grantLevel: BotGrantLevel,
  isWorkspaceOnly: boolean,
): string {
  const levelHint =
    grantLevel === 'read'
      ? '当前仅拥有【只读】权限，严禁修改文件或执行破坏性命令，完成后调用 `report_delivery` 提交分析摘要。'
      : isWorkspaceOnly
        ? '当前运行在 Bot 独立工作空间中（无外部仓库绑定），完成后调用 `report_delivery` 提交结论。'
        : '你正运行在独立隔离的 Git Worktree 分支中，可放心修改代码并运行测试/类型检查验证；验证全部通过后务必调用 `report_delivery` 提交 `checks` 清单与改动摘要。';

  return [
    `<BOT_ROLE name="${bot.name}">`,
    roleMarkdown.trim(),
    '</BOT_ROLE>',
    `<BOT_WORK_CONTEXT grant="${grantLevel}">`,
    levelHint,
    '</BOT_WORK_CONTEXT>',
    '',
    taskPrompt.trim(),
  ].join('\n');
}

/**
 * Core application service for Airhelm Bots (P0 + P1 + P2 Kettu-grade coordinator architecture):
 * - `@handle`, `ROLE.md`, indexed Markdown memory (`remember` + `.undo`), multi-chat `chats[]` (`open_bot_chat`)
 * - All-5-providers dynamic MCP & `systemPromptAppend` injection (`antigravity`, `claude`, `codex`, `opencode`, `cursor`)
 * - Live target discovery (`list_targets`) + inline Target Access & Work Escalation cards (`OnceGrant` / `Add to Grants` / `Register Project`)
 * - Unified work supervision (`dispatch_work` with optional `projectPath`, cross-provider dispatch, `afterWorkId` DAG queue, `send_work_message`, `stop_work`, `set_work_visibility`, `BotLimits` & stall detection)
 * - Mandatory `report_delivery` quality gate + dirty-checkout-safe `merge` / `keep_branch` / `push_pr`
 * - Ticket-style peer `handoff_to_bot` with cycle detection
 * - Bot-scoped Scheduled Routines (`bot_routines`), Feishu / Telegram / Webhook external switchboard, Bot-dedicated Skills/MCP (`ownTools`), and `.json` package Import/Export.
 *
 * Used by `bots.routes.ts`, `bot-mcp.service.ts`, `bot-webhooks.routes.ts`, and `server/index.ts`.
 */
export const botsService = {
  configureRuntime(config: BotRuntimeConfig): void {
    runtimeConfig = config;
    botChannelsService.registerInboundHandler((event) => this.handleInboundChannelEvent(event));
  },

  /** Overrides the background wake-turn executor in tests so detached wakeups remain fast and hermetic. */
  setWakeTurnExecutor(executor: typeof runDetachedChatTurn | null): void {
    customWakeTurnExecutor = executor;
  },

  /** Starts the `onRunSettled` wake/queue drainer, Routine scheduler poll, and Telegram inbound pollers. */
  startBackgroundSchedulers(): void {
    if (!unsubscribeRunSettledHook) {
      unsubscribeRunSettledHook = onRunSettled((appSessionId) => {
        void drainBotWakeQueue(appSessionId);
        void this.pumpQueuedWorkRuns();
      });
    }
    if (!routinePollTimer) {
      routinePollTimer = setInterval(() => {
        void this.pollDueRoutines();
      }, ROUTINE_POLL_INTERVAL_MS);
      routinePollTimer.unref?.();
    }
    botChannelsService.syncTelegramPollers();
    void this.pollDueRoutines();
  },

  /** Cleanly stops background Routine and Telegram timers during server shutdown or test teardown. */
  stopBackgroundSchedulers(): void {
    if (unsubscribeRunSettledHook) {
      unsubscribeRunSettledHook();
      unsubscribeRunSettledHook = null;
    }
    if (routinePollTimer) {
      clearInterval(routinePollTimer);
      routinePollTimer = null;
    }
    for (const timer of workTimeoutTimers.values()) clearTimeout(timer);
    workTimeoutTimers.clear();
    for (const timer of workStallTimers.values()) clearTimeout(timer);
    workStallTimers.clear();
    queuedWorkExecutors.clear();
    botChannelsService.stopAllPollers();
  },

  /**
   * Turn-level enricher registered with the WebSocket chat gateway so EVERY
   * message sent into any of a Bot's chat threads (`main`, `topic`, `channel`)
   * or `bot_work` sub-sessions carries live `ROLE.md`, memory index, project
   * discovery, work ledger, and scoped MCP tools across all 5 providers.
   */
  async enrichRuntimeOptions(
    ctx: Parameters<RuntimeOptionsEnricher>[0],
  ): Promise<{ command?: string; runtimeOptions?: AnyRecord } | void> {
    const chatOwner = botsDb.getBotByChatSessionId(ctx.sessionId);
    if (chatOwner) {
      const { bot } = chatOwner;
      // Human interactive send resets the unattended-round counter for this chat session!
      if (!ctx.command.startsWith('[Airhelm ')) {
        unattendedRoundsBySession.set(ctx.sessionId, 0);
      }

      const preamble = await buildMainContextPreamble(bot, ctx.sessionId);
      const mcpEntries = buildBotMcpServerEntries(bot, 'main', { sessionId: ctx.sessionId });
      const existingMcp = Array.isArray(ctx.runtimeOptions.mcpServers)
        ? (ctx.runtimeOptions.mcpServers as AnyRecord[])
        : [];
      const mergedMcp = [...existingMcp, ...mcpEntries];

      if (ctx.provider === 'cursor' && mergedMcp.length > 0) {
        const botDir = await botSpaceService.ensureSpace(bot.bot_id);
        await botSpaceService.syncCursorMcpConfig(botDir, mergedMcp as never).catch(() => {});
      }

      const supportsNativeSystemPrompt =
        ctx.provider === 'antigravity' ||
        ctx.provider === 'claude' ||
        ctx.provider === 'codex' ||
        ctx.provider === 'opencode';

      const nextOptions: AnyRecord = {
        ...ctx.runtimeOptions,
        permissionMode: ctx.runtimeOptions.permissionMode || 'bypassPermissions',
        ...(bot.model && !ctx.runtimeOptions.model ? { model: bot.model } : {}),
        ...(bot.effort && !ctx.runtimeOptions.effort ? { effort: bot.effort } : {}),
        ...(supportsNativeSystemPrompt ? { systemPromptAppend: preamble } : {}),
        ...(mergedMcp.length > 0 ? { mcpServers: mergedMcp } : {}),
      };

      const nextCommand = !supportsNativeSystemPrompt ? `${preamble}\n\n${ctx.command}` : undefined;

      return {
        ...(nextCommand !== undefined ? { command: nextCommand } : {}),
        runtimeOptions: nextOptions,
      };
    }

    const workRun = botsDb.getWorkRunBySessionId(ctx.sessionId);
    if (workRun) {
      const bot = botsDb.getBotById(workRun.bot_id);
      if (!bot) return;
      const preamble = await buildWorkContextPreamble(bot, workRun);
      const mcpEntries = buildBotMcpServerEntries(bot, 'work', {
        sessionId: ctx.sessionId,
        workId: workRun.work_id,
      });
      const existingMcp = Array.isArray(ctx.runtimeOptions.mcpServers)
        ? (ctx.runtimeOptions.mcpServers as AnyRecord[])
        : [];
      const mergedMcp = [...existingMcp, ...mcpEntries];

      if (ctx.provider === 'cursor' && mergedMcp.length > 0 && workRun.worktree_path) {
        await botSpaceService.syncCursorMcpConfig(workRun.worktree_path, mergedMcp as never).catch(() => {});
      }

      const supportsNativeSystemPrompt =
        ctx.provider === 'antigravity' ||
        ctx.provider === 'claude' ||
        ctx.provider === 'codex' ||
        ctx.provider === 'opencode';

      return {
        ...(!supportsNativeSystemPrompt && !ctx.providerSessionId
          ? { command: `${preamble}\n\n${ctx.command}` }
          : {}),
        runtimeOptions: {
          ...ctx.runtimeOptions,
          ...(supportsNativeSystemPrompt ? { systemPromptAppend: preamble } : {}),
          ...(mergedMcp.length > 0 ? { mcpServers: mergedMcp } : {}),
        },
      };
    }
  },

  async listBots(): Promise<BotView[]> {
    const rows = botsDb.listBots();
    return Promise.all(rows.map(buildBotView));
  },

  async getBot(botId: string): Promise<BotView> {
    const row = botsDb.getBotById(botId) ?? botsDb.getBotByHandle(botId);
    if (!row) {
      throw new AppError(`Bot "${botId}" was not found.`, {
        code: 'BOT_NOT_FOUND',
        statusCode: 404,
      });
    }
    return buildBotView(row);
  },

  /** Lists all discovered local projects on this computer with this Bot's effective grant status. */
  listTargets(botId: string): {
    projects: BotTargetProjectView[];
    providers: Array<{ provider: string; defaultPermissionMode?: string }>;
    workspaceDir: string;
  } {
    const bot = botsDb.getBotById(botId);
    if (!bot) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    let providers: Array<{ provider: string; defaultPermissionMode?: string }> = [];
    try {
      const caps = providerCapabilitiesService.listAllProviderCapabilities() as unknown as Array<{
        provider: string;
        defaultPermissionMode?: string;
      }>;
      if (Array.isArray(caps)) {
        providers = caps.map((c) => ({
          provider: c.provider,
          defaultPermissionMode: c.defaultPermissionMode,
        }));
      }
    } catch {
      providers = [...VALID_PROVIDERS].map((p) => ({ provider: p }));
    }
    return {
      projects: listDiscoveredTargetsForBot(bot),
      providers,
      workspaceDir: botSpaceService.getBotDir(botId),
    };
  },

  async createBot(input: {
    name: string;
    handle?: string | null;
    description?: string;
    avatarPreset?: string;
    avatarPalette?: string;
    provider?: string;
    model?: string | null;
    effort?: string | null;
    grants?: BotProjectGrant[];
    tools?: BotToolsConfig;
    channels?: BotChannelsConfig;
    limits?: BotLimits;
    roleMarkdown?: string;
  }): Promise<BotView> {
    const name = input.name?.trim();
    if (!name) {
      throw new AppError('Bot name is required.', { code: 'INVALID_BOT_NAME', statusCode: 400 });
    }

    const botId = `bot-${randomBytes(5).toString('hex')}`;
    const handle = deriveBotHandle(input.handle, name, botId);
    const description = (input.description ?? '').trim();
    const avatarPreset = VALID_AVATARS.has(input.avatarPreset ?? '') ? input.avatarPreset! : 'fox';
    const avatarPalette = VALID_PALETTES.has(input.avatarPalette ?? '') ? input.avatarPalette! : 'fox';
    const provider = normalizeProvider(input.provider);
    const grants = normalizeGrants(input.grants);
    const tools = normalizeToolsConfig(input.tools);
    const channels = normalizeChannelsConfig(input.channels);
    const limits = normalizeLimits(input.limits);
    const roleMarkdown = input.roleMarkdown?.trim()
      ? input.roleMarkdown
      : buildStarterRoleMarkdown(name, description);

    await botSpaceService.ensureSpace(botId, roleMarkdown);

    const now = new Date().toISOString();
    const initialChats: BotChatThread[] = [
      {
        chatId: 'main',
        kind: 'main',
        sessionId: null,
        title: '主对话',
        archived: false,
        createdAt: now,
        updatedAt: now,
      },
    ];

    const row = botsDb.createBot({
      botId,
      handle,
      name,
      description,
      avatarPreset,
      avatarPalette,
      provider,
      model: input.model ?? null,
      effort: input.effort ?? null,
      mainSessionId: null,
      chats: initialChats,
      grants,
      tools,
      channels,
      limits,
    });

    botChannelsService.syncTelegramPollers();
    broadcastBotUpdated(botId);
    return buildBotView(row);
  },

  async updateBot(
    botId: string,
    patch: {
      name?: string;
      handle?: string | null;
      description?: string;
      avatarPreset?: string;
      avatarPalette?: string;
      provider?: string;
      model?: string | null;
      effort?: string | null;
      grants?: BotProjectGrant[];
      tools?: BotToolsConfig;
      channels?: BotChannelsConfig;
      limits?: BotLimits;
      paused?: boolean;
      roleMarkdown?: string;
    },
  ): Promise<BotView> {
    const existing = botsDb.getBotById(botId);
    if (!existing) {
      throw new AppError(`Bot "${botId}" was not found.`, {
        code: 'BOT_NOT_FOUND',
        statusCode: 404,
      });
    }

    if (typeof patch.roleMarkdown === 'string') {
      await botSpaceService.writeRole(botId, patch.roleMarkdown);
    }

    const existingChannels = botChannelsService.parseChannels(existing);
    const nextHandle =
      patch.handle !== undefined
        ? deriveBotHandle(patch.handle, patch.name?.trim() || existing.name, botId)
        : undefined;

    const updated = botsDb.updateBot(botId, {
      ...(nextHandle !== undefined ? { handle: nextHandle } : {}),
      ...(patch.name?.trim() ? { name: patch.name.trim() } : {}),
      ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
      ...(patch.avatarPreset && VALID_AVATARS.has(patch.avatarPreset) ? { avatarPreset: patch.avatarPreset } : {}),
      ...(patch.avatarPalette && VALID_PALETTES.has(patch.avatarPalette) ? { avatarPalette: patch.avatarPalette } : {}),
      ...(patch.provider ? { provider: normalizeProvider(patch.provider) } : {}),
      ...(patch.model !== undefined ? { model: patch.model } : {}),
      ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
      ...(patch.grants !== undefined ? { grants: normalizeGrants(patch.grants) } : {}),
      ...(patch.tools !== undefined ? { tools: normalizeToolsConfig(patch.tools) } : {}),
      ...(patch.channels !== undefined
        ? { channels: normalizeChannelsConfig(patch.channels, existingChannels) }
        : {}),
      ...(patch.limits !== undefined ? { limits: normalizeLimits(patch.limits) } : {}),
      ...(patch.paused !== undefined ? { paused: Boolean(patch.paused) } : {}),
    });

    if (!updated) {
      throw new AppError(`Bot "${botId}" was not found.`, {
        code: 'BOT_NOT_FOUND',
        statusCode: 404,
      });
    }

    botChannelsService.syncTelegramPollers();
    broadcastBotUpdated(botId);
    return buildBotView(updated);
  },

  async deleteBot(botId: string): Promise<boolean> {
    const existing = botsDb.getBotById(botId);
    if (!existing) {
      return false;
    }
    const runs = botsDb.listWorkRunsByBot(botId, 100);
    for (const run of runs) {
      clearWorkRuntimeTimers(run.work_id);
      if (run.worktree_path && run.project_path && fsSync.existsSync(run.worktree_path)) {
        await runGit(run.project_path, ['worktree', 'remove', '--force', run.worktree_path]).catch(() => {});
      }
    }
    const deleted = botsDb.deleteBot(botId);
    botChannelsService.syncTelegramPollers();
    await botSpaceService.removeSpace(botId).catch(() => {});
    broadcastBotUpdated(botId);
    return deleted;
  },

  async ensureMainSession(
    botId: string,
    chatId = 'main',
  ): Promise<{ chatId: string; sessionId: string; provider: LLMProvider; projectPath: string }> {
    const bot = botsDb.getBotById(botId);
    if (!bot) {
      throw new AppError(`Bot "${botId}" was not found.`, {
        code: 'BOT_NOT_FOUND',
        statusCode: 404,
      });
    }
    const provider = normalizeProvider(bot.provider);
    const botDir = await botSpaceService.ensureSpace(botId);
    const chats = getCanonicalChats(bot);
    let targetChat = chats.find((c) => c.chatId === chatId) ?? chats[0];
    if (!targetChat) {
      const now = new Date().toISOString();
      targetChat = {
        chatId: 'main',
        kind: 'main',
        sessionId: null,
        title: '主对话',
        archived: false,
        createdAt: now,
        updatedAt: now,
      };
      chats.unshift(targetChat);
    }

    const existingSession = targetChat.sessionId ? sessionsDb.getSessionById(targetChat.sessionId) : null;
    if (existingSession && existingSession.provider === provider) {
      if (targetChat.kind === 'main' && bot.main_session_id !== existingSession.session_id) {
        botsDb.updateBot(botId, { mainSessionId: existingSession.session_id, chats });
      }
      return {
        chatId: targetChat.chatId,
        sessionId: existingSession.session_id,
        provider,
        projectPath: botDir,
      };
    }

    const newSessionId = randomUUID();
    const label = targetChat.kind === 'main' ? `${bot.name} · 主对话` : `${bot.name} · ${targetChat.title}`;
    sessionsDb.createAppSession(newSessionId, provider, botDir, label);
    if (bot.model) sessionsDb.setSessionModel(newSessionId, bot.model);
    if (bot.effort) sessionsDb.setSessionEffort(newSessionId, bot.effort);
    sessionsDb.setSessionPermissionMode(newSessionId, 'bypassPermissions');

    targetChat.sessionId = newSessionId;
    targetChat.updatedAt = new Date().toISOString();
    botsDb.updateBot(botId, {
      ...(targetChat.kind === 'main' ? { mainSessionId: newSessionId } : {}),
      chats,
    });
    await broadcastSessionUpserted(newSessionId);
    broadcastBotUpdated(botId);
    return { chatId: targetChat.chatId, sessionId: newSessionId, provider, projectPath: botDir };
  },

  /** Opens an independent parallel sibling topic chat under the same Bot (shared ROLE.md, notes, and grants). */
  async openBotChat(
    botId: string,
    input: {
      title: string;
      brief?: string | null;
      startTurn?: boolean;
      kind?: 'topic' | 'channel';
      channelKey?: 'feishu' | 'telegram' | 'webhook' | null;
      externalChatId?: string | null;
      userId?: string | number | null;
    },
  ): Promise<BotChatThread> {
    const bot = botsDb.getBotById(botId);
    if (!bot) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    const title = input.title.trim() || '新话题';
    const provider = normalizeProvider(bot.provider);
    const botDir = await botSpaceService.ensureSpace(botId);
    const chats = getCanonicalChats(bot);

    if (input.kind === 'channel' && input.channelKey && input.externalChatId) {
      const existingChannelChat = chats.find(
        (c) =>
          c.kind === 'channel' &&
          !c.archived &&
          c.channelKey === input.channelKey &&
          c.externalChatId === input.externalChatId,
      );
      if (existingChannelChat && existingChannelChat.sessionId) {
        return existingChannelChat;
      }
    }

    const chatId = `chat-${randomBytes(4).toString('hex')}`;
    const sessionId = randomUUID();
    const now = new Date().toISOString();
    sessionsDb.createAppSession(sessionId, provider, botDir, `${bot.name} · ${title}`);
    if (bot.model) sessionsDb.setSessionModel(sessionId, bot.model);
    if (bot.effort) sessionsDb.setSessionEffort(sessionId, bot.effort);
    sessionsDb.setSessionPermissionMode(sessionId, 'bypassPermissions');

    const thread: BotChatThread = {
      chatId,
      kind: input.kind ?? 'topic',
      sessionId,
      title,
      brief: input.brief?.trim() || null,
      archived: false,
      channelKey: input.channelKey ?? null,
      externalChatId: input.externalChatId ?? null,
      createdAt: now,
      updatedAt: now,
    };
    chats.push(thread);
    botsDb.updateBot(botId, { chats });
    await broadcastSessionUpserted(sessionId);
    broadcastBotUpdated(botId);

    if (input.startTurn && thread.brief) {
      void runDetachedChatTurn(
        {
          sessionId,
          userId: input.userId ?? null,
          content: thread.brief,
          options: {
            cwd: botDir,
            projectPath: botDir,
            model: bot.model ?? undefined,
            effort: bot.effort ?? undefined,
            permissionMode: 'bypassPermissions',
          },
        },
        { runtime: providerRuntimeService },
      ).catch(() => {});
    }

    return thread;
  },

  async archiveBotChat(botId: string, chatId: string): Promise<BotView> {
    const bot = botsDb.getBotById(botId);
    if (!bot) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    if (chatId === 'main') {
      throw new AppError('Primary main chat cannot be archived; use reset-session instead.', {
        code: 'CANNOT_ARCHIVE_MAIN_CHAT',
        statusCode: 400,
      });
    }
    const chats = getCanonicalChats(bot).map((c) =>
      c.chatId === chatId ? { ...c, archived: true, updatedAt: new Date().toISOString() } : c,
    );
    const updated = botsDb.updateBot(botId, { chats })!;
    broadcastBotUpdated(botId);
    return buildBotView(updated);
  },

  /** Starts a fresh main conversation for a Bot while keeping its ROLE.md, notes, sibling chats, and grants intact. */
  async resetMainSession(botId: string): Promise<{ sessionId: string; provider: LLMProvider; projectPath: string }> {
    const bot = botsDb.getBotById(botId);
    if (!bot) {
      throw new AppError(`Bot "${botId}" was not found.`, {
        code: 'BOT_NOT_FOUND',
        statusCode: 404,
      });
    }
    const provider = normalizeProvider(bot.provider);
    const botDir = await botSpaceService.ensureSpace(botId);
    const mainSessionId = randomUUID();
    sessionsDb.createAppSession(mainSessionId, provider, botDir, `${bot.name} · 主对话`);
    if (bot.model) sessionsDb.setSessionModel(mainSessionId, bot.model);
    if (bot.effort) sessionsDb.setSessionEffort(mainSessionId, bot.effort);
    sessionsDb.setSessionPermissionMode(mainSessionId, 'bypassPermissions');

    const chats = getCanonicalChats(bot);
    const now = new Date().toISOString();
    const mainIdx = chats.findIndex((c) => c.chatId === 'main' || c.kind === 'main');
    if (mainIdx >= 0) {
      chats[mainIdx] = { ...chats[mainIdx], sessionId: mainSessionId, archived: false, updatedAt: now };
    } else {
      chats.unshift({
        chatId: 'main',
        kind: 'main',
        sessionId: mainSessionId,
        title: '主对话',
        archived: false,
        createdAt: now,
        updatedAt: now,
      });
    }

    botsDb.updateBot(botId, { mainSessionId, chats });
    await broadcastSessionUpserted(mainSessionId);
    broadcastBotUpdated(botId);
    return { sessionId: mainSessionId, provider, projectPath: botDir };
  },

  // ---- Structured Memory (notes + remember + undo) ----

  async listNotes(botId: string): Promise<BotNoteEntry[]> {
    if (!botsDb.getBotById(botId)) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    return botSpaceService.listNotes(botId);
  },

  async saveNote(botId: string, fileName: string, content: string): Promise<BotNoteEntry> {
    if (!botsDb.getBotById(botId)) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    const note = await botSpaceService.writeNote(botId, fileName, content);
    broadcastBotUpdated(botId);
    return note;
  },

  /** Kettu-style `remember` helper writing a structured Markdown memory entry with 1-line index description + Undo backup. */
  async rememberFact(
    botId: string,
    input: { title: string; description: string; body: string; fileName?: string },
  ): Promise<BotNoteEntry> {
    if (!botsDb.getBotById(botId)) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    const slug =
      (input.fileName?.trim() || input.title.trim())
        .replace(/\.md$/i, '')
        .replace(/[^a-zA-Z0-9._\u4e00-\u9fff-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64) || `memory-${Date.now()}`;
    const formatted = [
      `# ${input.description.trim() || input.title.trim()}`,
      '',
      `> 主题：${input.title.trim()}`,
      '',
      input.body.trim(),
      '',
    ].join('\n');
    const saved = await botSpaceService.writeNote(botId, `${slug}.md`, formatted);
    broadcastBotUpdated(botId);
    return saved;
  },

  async undoNote(
    botId: string,
    fileName: string,
  ): Promise<{ restored: boolean; deleted: boolean; note: BotNoteEntry | null }> {
    if (!botsDb.getBotById(botId)) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    const res = await botSpaceService.undoNote(botId, fileName);
    broadcastBotUpdated(botId);
    return res;
  },

  async deleteNote(botId: string, fileName: string): Promise<boolean> {
    if (!botsDb.getBotById(botId)) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    const deleted = await botSpaceService.deleteNote(botId, fileName);
    broadcastBotUpdated(botId);
    return deleted;
  },

  // ---- Inline Target Authorization & Work Escalation Cards ----

  /** Creates an inline Target Authorization Card in the Bot chat instead of dead-ending on ungranted paths. */
  requestTargetAccess(
    botId: string,
    input: {
      targetPath: string;
      requestedLevel?: BotGrantLevel;
      reason: string;
      title?: string;
      chatSessionId?: string | null;
      pendingDispatch?: PendingDispatchPayload | null;
    },
  ): BotAccessRequestView {
    const bot = botsDb.getBotById(botId);
    if (!bot) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    const expanded = expandGrantPath(input.targetPath);
    if (!expanded || !path.isAbsolute(expanded)) {
      throw new AppError(`Target path "${input.targetPath}" must be an absolute path.`, {
        code: 'INVALID_GRANT_PATH',
        statusCode: 400,
      });
    }
    const resolvedPath = path.resolve(expanded);
    const level = normalizeGrantLevel(input.requestedLevel, 'commands');

    // Deduplicate identical pending target access cards for the same path.
    const existingPending = botsDb
      .listAccessRequestsByBot(botId, 20)
      .find(
        (r) =>
          r.status === 'pending' &&
          r.kind === 'target_access' &&
          r.target_path &&
          path.resolve(r.target_path) === resolvedPath,
      );
    if (existingPending && !input.pendingDispatch) {
      return toAccessRequestView(existingPending);
    }

    const requestId = `req-${randomBytes(5).toString('hex')}`;
    const row = botsDb.createAccessRequest({
      requestId,
      botId,
      chatSessionId: input.chatSessionId ?? bot.main_session_id ?? null,
      kind: 'target_access',
      targetPath: resolvedPath,
      requestedLevel: level,
      title: input.title?.trim() || `请求访问项目「${path.basename(resolvedPath)}」`,
      reason: input.reason.trim() || `数字员工「${bot.name}」申请 ${level} 权限以执行任务`,
      pendingPayloadJson: input.pendingDispatch ? JSON.stringify(input.pendingDispatch) : null,
    });

    broadcastBotEvent('bot_access_requested', {
      botId,
      request: toAccessRequestView(row),
    });
    broadcastBotUpdated(botId);
    return toAccessRequestView(row);
  },

  /** Called by a running `work` sub-session when blocked on an ambiguity or extra permission. */
  escalateWorkRequest(
    botId: string,
    workId: string,
    input: { question: string; requestedLevel?: BotGrantLevel; needsUser?: boolean },
  ): BotAccessRequestView {
    const bot = botsDb.getBotById(botId);
    const run = botsDb.getWorkRunById(workId);
    if (!bot || !run || run.bot_id !== botId) {
      throw new AppError(`Work run "${workId}" was not found.`, { code: 'WORK_NOT_FOUND', statusCode: 404 });
    }

    botsDb.updateWorkRun(workId, { status: 'awaiting_approval' });
    const requestId = `req-${randomBytes(5).toString('hex')}`;
    const targetSession = run.chat_session_id || bot.main_session_id;
    const row = botsDb.createAccessRequest({
      requestId,
      botId,
      chatSessionId: targetSession,
      workId,
      kind: 'work_escalation',
      targetPath: run.project_path || null,
      requestedLevel: normalizeGrantLevel(input.requestedLevel, normalizeGrantLevel(run.grant_level)),
      title: `任务追问/审批：${run.title}`,
      reason: input.question.trim(),
    });

    broadcastBotUpdated(botId);

    if (targetSession) {
      enqueueBotWakeTurn({
        botId,
        sessionId: targetSession,
        userId: null,
        enqueuedAt: Date.now(),
        text: [
          `[Airhelm 子任务请求协助 — requestId=${requestId}, workId=${workId}]`,
          `- 子任务：${run.title}`,
          `- 问题 / 申请：${input.question.trim()}`,
          input.needsUser
            ? '该请求标记为需要用户决策：聊天界面已向用户展示确认卡片，请用一句话向用户说明背景。'
            : '如果你根据上下文或 ROLE.md 已知答案，请直接调用 `answer_work_request` 回复子会话继续执行；若必须用户拍板，请向用户说明并等待用户点击卡片回复。',
        ].join('\n'),
      });
    }

    return toAccessRequestView(row);
  },

  /**
   * Resolves an inline Target Access Card (`once` | `grant` | `register` | `deny`) or
   * Work Escalation Card (`answer` | `deny`), automatically launching or resuming suspended work!
   */
  async resolveAccessRequest(
    botId: string,
    requestId: string,
    input: {
      action: 'once' | 'grant' | 'register' | 'answer' | 'deny';
      level?: BotGrantLevel;
      answerText?: string;
      userId?: string | number | null;
      executeTurn?: typeof runDetachedChatTurn;
    },
  ): Promise<{ request: BotAccessRequestView; launchedWork: BotWorkRunView | null }> {
    const bot = botsDb.getBotById(botId);
    const reqRow = botsDb.getAccessRequestById(requestId);
    if (!bot || !reqRow || reqRow.bot_id !== botId) {
      throw new AppError(`Access request "${requestId}" was not found.`, {
        code: 'ACCESS_REQUEST_NOT_FOUND',
        statusCode: 404,
      });
    }
    if (reqRow.status !== 'pending') {
      return { request: toAccessRequestView(reqRow), launchedWork: null };
    }

    const effectiveLevel = normalizeGrantLevel(input.level, normalizeGrantLevel(reqRow.requested_level, 'commands'));

    if (input.action === 'deny') {
      const denied = botsDb.resolveAccessRequest(requestId, 'denied', input.answerText?.trim() || '用户已拒绝')!;
      if (reqRow.work_id) {
        botsDb.updateWorkRun(reqRow.work_id, { status: 'running' });
        await this.sendWorkMessage(botId, reqRow.work_id, {
          text: `[系统通知] 你的升级请求 (${requestId}) 已被拒绝：${input.answerText?.trim() || '请在现有权限内完成或结束汇报。'}`,
          userId: input.userId ?? null,
          executeTurn: input.executeTurn,
        }).catch(() => {});
      }
      broadcastBotUpdated(botId);
      return { request: toAccessRequestView(denied), launchedWork: null };
    }

    if (reqRow.kind === 'work_escalation') {
      const reply = input.answerText?.trim() || '已批准，请继续执行。';
      const answered = botsDb.resolveAccessRequest(requestId, 'answered', reply)!;
      if (reqRow.work_id) {
        botsDb.updateWorkRun(reqRow.work_id, { status: 'running' });
        await this.sendWorkMessage(botId, reqRow.work_id, {
          text: `[主控协调员 / 用户批复 (${requestId})]\n${reply}`,
          userId: input.userId ?? null,
          executeTurn: input.executeTurn,
        });
      }
      broadcastBotUpdated(botId);
      return { request: toAccessRequestView(answered), launchedWork: null };
    }

    // Target access resolution (`once` | `grant` | `register`)
    const targetPath = reqRow.target_path ? path.resolve(reqRow.target_path) : '';
    if (!targetPath) {
      throw new AppError('Access request has no targetPath.', { code: 'INVALID_GRANT_PATH', statusCode: 400 });
    }

    let nextStatus: BotAccessRequestStatus = 'approved_grant';
    if (input.action === 'once') {
      nextStatus = 'approved_once';
      onceGrantsByKey.set(`${botId}::${targetPath}`, effectiveLevel);
    } else {
      if (input.action === 'register') {
        nextStatus = 'approved_register';
        await createProject({ projectPath: targetPath }).catch(() => {
          projectsDb.createProjectPath(targetPath);
        });
      }
      const existingGrants = parseJsonSafe<BotProjectGrant[]>(bot.grants_json, []);
      const isRegistered = Boolean(projectsDb.getProjectPath(targetPath));
      const updatedGrants: BotProjectGrant[] = [
        ...existingGrants.filter((g) => path.resolve(g.projectPath) !== targetPath),
        {
          projectPath: targetPath,
          level: effectiveLevel,
          kind: isRegistered ? 'project' : 'folder',
        },
      ];
      botsDb.updateBot(botId, { grants: updatedGrants });
    }

    const resolvedRow = botsDb.resolveAccessRequest(
      requestId,
      nextStatus,
      `已授予 ${effectiveLevel} (${input.action})`,
    )!;

    let launchedWork: BotWorkRunView | null = null;
    const pendingPayload = parseJsonSafe<PendingDispatchPayload | null>(reqRow.pending_payload_json, null);
    if (pendingPayload) {
      launchedWork = await this.dispatchWork(botId, {
        ...pendingPayload,
        projectPath: targetPath,
        userId: input.userId ?? pendingPayload.userId ?? null,
        askIfUngranted: false,
        executeTurn: input.executeTurn,
      });
    } else if (reqRow.chat_session_id) {
      enqueueBotWakeTurn({
        botId,
        sessionId: reqRow.chat_session_id,
        userId: input.userId ?? null,
        enqueuedAt: Date.now(),
        text: `[Airhelm 授权已生效] 用户已批准对 \`${targetPath}\` 的 ${effectiveLevel} 访问权限（方式：${input.action}）。如当前仍有待办任务，请继续执行。`,
      });
    }

    broadcastBotUpdated(botId);
    return { request: toAccessRequestView(resolvedRow), launchedWork };
  },

  // ---- Unified Work Dispatch, Queueing, Supervision & Quality-Gated Delivery ----

  /**
   * Dispatches an isolated `bot_work` task (either in a granted project's Git Worktree
   * or in the Bot's own workspace when `projectPath` is null/empty).
   *
   * Supports cross-provider dispatch, `afterWorkId` dependency chaining, `maxConcurrent`
   * slot queueing, `maxDaily` & `timeLimitMinutes` guardrails, and automatic inline
   * authorization card creation when `askIfUngranted` is enabled!
   */
  async dispatchWork(
    botId: string,
    input: {
      projectPath?: string | null;
      title: string;
      prompt: string;
      useWorktree?: boolean;
      provider?: string | null;
      model?: string | null;
      effort?: string | null;
      mode?: BotGrantLevel | null;
      afterWorkId?: string | null;
      visibility?: BotWorkVisibility;
      chatSessionId?: string | null;
      sourceKind?: BotWorkSourceKind;
      sourceRef?: string | null;
      askIfUngranted?: boolean;
      userId?: string | number | null;
      executeTurn?: typeof runDetachedChatTurn;
    },
  ): Promise<BotWorkRunView> {
    const bot = botsDb.getBotById(botId);
    if (!bot) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    if (bot.paused) {
      throw new AppError(`Bot "${bot.name}" is paused.`, { code: 'BOT_PAUSED', statusCode: 409 });
    }

    const title = input.title.trim() || input.prompt.trim().slice(0, 48) || 'Bot 任务';
    const prompt = input.prompt.trim();
    if (!prompt) {
      throw new AppError('Work prompt is required.', { code: 'PROMPT_REQUIRED', statusCode: 400 });
    }

    // Enforce `limits.maxDaily`
    const limits = parseJsonSafe<BotLimits>(bot.limits_json, {});
    if (limits.maxDaily && limits.maxDaily > 0) {
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const todayCount = botsDb.countWorkRunsSince(botId, startOfDay.toISOString());
      if (todayCount >= limits.maxDaily) {
        throw new AppError(
          `Bot "${bot.name}" reached its daily work limit (${limits.maxDaily} runs/day).`,
          { code: 'BOT_DAILY_LIMIT_REACHED', statusCode: 429 },
        );
      }
    }

    const rawProject = typeof input.projectPath === 'string' ? input.projectPath.trim() : '';
    const isWorkspaceTask = !rawProject;
    let resolvedProjectPath = '';
    let effectiveGrantLevel: BotGrantLevel = 'commands';

    if (!isWorkspaceTask) {
      // Allow matching by project basename against registered or granted projects.
      const grants = parseJsonSafe<BotProjectGrant[]>(bot.grants_json, []);
      let candidatePath = expandGrantPath(rawProject);
      if (!path.isAbsolute(candidatePath)) {
        const byGrantName = grants.find(
          (g) => path.basename(g.projectPath).toLowerCase() === rawProject.toLowerCase(),
        );
        const byProjectName = listDiscoveredTargetsForBot(bot).find(
          (p) =>
            p.displayName.toLowerCase() === rawProject.toLowerCase() ||
            path.basename(p.projectPath).toLowerCase() === rawProject.toLowerCase(),
        );
        if (byGrantName) candidatePath = byGrantName.projectPath;
        else if (byProjectName) candidatePath = byProjectName.projectPath;
      }

      if (!path.isAbsolute(candidatePath)) {
        throw new AppError(`Project path "${rawProject}" must be an absolute path or known project name.`, {
          code: 'INVALID_GRANT_PATH',
          statusCode: 400,
        });
      }
      resolvedProjectPath = path.resolve(candidatePath);

      const matchedGrant = grants.find((g) => path.resolve(g.projectPath) === resolvedProjectPath);
      const onceKey = `${botId}::${resolvedProjectPath}`;
      const onceLevel = onceGrantsByKey.get(onceKey);

      if (!matchedGrant && !onceLevel) {
        if (input.askIfUngranted) {
          const card = this.requestTargetAccess(botId, {
            targetPath: resolvedProjectPath,
            requestedLevel: input.mode ?? 'commands',
            title: `授权访问「${path.basename(resolvedProjectPath)}」以执行：${title}`,
            reason: prompt.slice(0, 240),
            chatSessionId: input.chatSessionId ?? bot.main_session_id,
            pendingDispatch: {
              projectPath: resolvedProjectPath,
              title,
              prompt,
              useWorktree: input.useWorktree,
              provider: input.provider ? normalizeProvider(input.provider, normalizeProvider(bot.provider)) : undefined,
              model: input.model,
              effort: input.effort,
              afterWorkId: input.afterWorkId,
              visibility: input.visibility,
              chatSessionId: input.chatSessionId ?? bot.main_session_id,
              userId: input.userId ?? null,
            },
          });
          throw new AppError(
            `TARGET_ACCESS_CARD_CREATED:${card.requestId}:已在当前对话弹出对「${path.basename(resolvedProjectPath)}」的一键授权卡片，用户点击允许后将自动启动任务。`,
            { code: 'BOT_GRANT_REQUESTED', statusCode: 202, details: { requestId: card.requestId } },
          );
        }
        throw new AppError(`Bot "${bot.name}" does not have permission grant for "${resolvedProjectPath}".`, {
          code: 'BOT_GRANT_DENIED',
          statusCode: 403,
        });
      }

      if (!matchedGrant && onceLevel) {
        onceGrantsByKey.delete(onceKey);
        effectiveGrantLevel = onceLevel;
      } else if (matchedGrant) {
        effectiveGrantLevel = matchedGrant.level;
      }
    }

    if (input.mode && VALID_GRANT_LEVELS.has(input.mode)) {
      effectiveGrantLevel = minGrantLevel(effectiveGrantLevel, input.mode);
    }

    // Check `afterWorkId` dependency & `maxConcurrent` slot availability
    let waitsForWorkId: string | null = null;
    let shouldQueue = false;
    if (input.afterWorkId?.trim()) {
      const dep = botsDb.getWorkRunById(input.afterWorkId.trim());
      if (!dep || dep.bot_id !== botId) {
        throw new AppError(`Dependency work "${input.afterWorkId}" was not found for this Bot.`, {
          code: 'DEPENDENCY_WORK_NOT_FOUND',
          statusCode: 404,
        });
      }
      if (dep.status === 'failed' || dep.status === 'cancelled' || dep.status === 'discarded') {
        throw new AppError(
          `Cannot start task after "${dep.work_id}" because that task ended with status="${dep.status}".`,
          { code: 'DEPENDENCY_WORK_FAILED', statusCode: 409 },
        );
      }
      waitsForWorkId = dep.work_id;
      if (dep.status === 'queued' || dep.status === 'running' || dep.status === 'awaiting_approval') {
        shouldQueue = true;
      }
    }

    if (!shouldQueue && limits.maxConcurrent && limits.maxConcurrent > 0 && !input.executeTurn) {
      const activeCount = botsDb.countActiveWorkRuns(botId);
      if (activeCount >= limits.maxConcurrent) {
        shouldQueue = true;
      }
    }

    const workId = `work-${randomBytes(5).toString('hex')}`;
    const provider = normalizeProvider(input.provider, normalizeProvider(bot.provider));
    const model = input.model !== undefined ? input.model : bot.model;
    const effort = input.effort !== undefined ? input.effort : bot.effort;
    const visibility: BotWorkVisibility = input.visibility === 'project' ? 'project' : 'bot_private';
    const workSessionId = randomUUID();
    const permissionMode = mapGrantLevelToPermissionMode(effectiveGrantLevel);

    const botDir = await botSpaceService.ensureSpace(botId);
    const shouldUseWorktree = !isWorkspaceTask && effectiveGrantLevel !== 'read' && input.useWorktree !== false;
    const worktree =
      !shouldQueue && shouldUseWorktree
        ? await createIsolatedWorktree(botId, workId, resolvedProjectPath, title).catch(() => null)
        : null;

    const workspaceTaskDir = isWorkspaceTask ? path.join(botDir, 'tmp', workId) : '';
    if (isWorkspaceTask) {
      await mkdir(workspaceTaskDir, { recursive: true });
    }

    const sessionProjectPath =
      visibility === 'project' && resolvedProjectPath
        ? resolvedProjectPath
        : (worktree?.worktreePath ?? (resolvedProjectPath || botDir));

    sessionsDb.createAppSession(workSessionId, provider, sessionProjectPath, `${bot.name} · ${title}`);
    if (model) sessionsDb.setSessionModel(workSessionId, model);
    if (effort) sessionsDb.setSessionEffort(workSessionId, effort);
    sessionsDb.setSessionPermissionMode(workSessionId, permissionMode);

    const workRow = botsDb.createWorkRun({
      workId,
      botId,
      chatSessionId: input.chatSessionId ?? bot.main_session_id ?? null,
      sessionId: workSessionId,
      provider,
      model,
      effort,
      projectPath: resolvedProjectPath,
      worktreePath: worktree?.worktreePath ?? (isWorkspaceTask ? workspaceTaskDir : null),
      branchName: worktree?.branchName ?? null,
      grantLevel: effectiveGrantLevel,
      visibility,
      waitsForWorkId,
      sourceKind: input.sourceKind ?? 'main',
      sourceRef: input.sourceRef ?? null,
      title,
      prompt,
      status: shouldQueue ? 'queued' : 'running',
    });

    await broadcastSessionUpserted(workSessionId);
    broadcastBotUpdated(botId);

    if (!shouldQueue) {
      void this.launchWorkExecution(bot, workRow, {
        shouldUseWorktree,
        userId: input.userId ?? null,
        executeTurn: input.executeTurn,
      });
    } else if (input.executeTurn) {
      queuedWorkExecutors.set(workId, input.executeTurn);
    }

    return toWorkRunView(workRow, provider);
  },

  /** Pumps any `'queued'` work runs whose `waits_for_work_id` completed and `maxConcurrent` has capacity. */
  async pumpQueuedWorkRuns(): Promise<void> {
    const queued = botsDb.listQueuedWorkRuns();
    for (const run of queued) {
      const bot = botsDb.getBotById(run.bot_id);
      if (!bot || bot.paused) continue;

      if (run.waits_for_work_id) {
        const dep = botsDb.getWorkRunById(run.waits_for_work_id);
        if (!dep) continue;
        if (dep.status === 'queued' || dep.status === 'running' || dep.status === 'awaiting_approval') {
          continue;
        }
        if (dep.status === 'failed' || dep.status === 'cancelled' || dep.status === 'discarded') {
          botsDb.updateWorkRun(run.work_id, {
            status: 'failed',
            delivery: {
              summary: `前置依赖任务 ${dep.work_id} 未成功完成 (${dep.status})，已自动跳过`,
              filesChanged: [],
              diffStat: '',
              commitCount: 0,
              error: `Dependency ${dep.work_id} ended with ${dep.status}`,
              reportedAt: new Date().toISOString(),
            },
          });
          broadcastBotUpdated(bot.bot_id);
          continue;
        }
      }

      const limits = parseJsonSafe<BotLimits>(bot.limits_json, {});
      if (limits.maxConcurrent && limits.maxConcurrent > 0) {
        if (botsDb.countActiveWorkRuns(bot.bot_id) >= limits.maxConcurrent) {
          continue;
        }
      }

      const grantLevel = normalizeGrantLevel(run.grant_level, 'commands');
      const isWorkspaceTask = !run.project_path;
      const worktree =
        !isWorkspaceTask && grantLevel !== 'read' && !run.worktree_path
          ? await createIsolatedWorktree(bot.bot_id, run.work_id, run.project_path, run.title).catch(() => null)
          : null;

      const updated = botsDb.updateWorkRun(run.work_id, {
        status: 'running',
        startedAt: new Date().toISOString(),
        ...(worktree ? { worktreePath: worktree.worktreePath, branchName: worktree.branchName } : {}),
      });
      if (updated) {
        broadcastBotUpdated(bot.bot_id);
        const queuedRunner = queuedWorkExecutors.get(run.work_id);
        queuedWorkExecutors.delete(run.work_id);
        void this.launchWorkExecution(bot, updated, {
          shouldUseWorktree: Boolean(worktree),
          userId: null,
          executeTurn: queuedRunner,
        });
      }
    }
  },

  async launchWorkExecution(
    bot: BotRow,
    workRow: BotWorkRunRow,
    opts: {
      shouldUseWorktree: boolean;
      userId: string | number | null;
      executeTurn?: typeof runDetachedChatTurn;
    },
  ): Promise<void> {
    const { work_id: workId, session_id: workSessionId } = workRow;
    const isWorkspaceTask = !workRow.project_path;
    const effectiveCwd =
      workRow.worktree_path || workRow.project_path || botSpaceService.getBotDir(bot.bot_id);
    const grantLevel = normalizeGrantLevel(workRow.grant_level, 'commands');
    const permissionMode = mapGrantLevelToPermissionMode(grantLevel);
    const roleMarkdown = await botSpaceService.readRole(bot.bot_id);
    const fullPrompt = buildWorkPrompt(bot, roleMarkdown, workRow.prompt, grantLevel, isWorkspaceTask);
    const runner = opts.executeTurn ?? runDetachedChatTurn;
    const isCustomTestRunner = Boolean(opts.executeTurn);

    // Arm `limits.timeLimitMinutes` watchdog if configured
    const limits = parseJsonSafe<BotLimits>(bot.limits_json, {});
    if (!isCustomTestRunner && limits.timeLimitMinutes && limits.timeLimitMinutes > 0) {
      const timeoutMs = limits.timeLimitMinutes * 60_000;
      const timer = setTimeout(() => {
        void this.stopWork(bot.bot_id, workId, `超过单任务最大执行时长 (${limits.timeLimitMinutes} 分钟)`).catch(
          () => {},
        );
      }, timeoutMs);
      timer.unref?.();
      workTimeoutTimers.set(workId, timer);
    }

    // Arm non-destructive stall notice monitor
    if (!isCustomTestRunner) {
      const stallTimer = setTimeout(() => {
        const current = botsDb.getWorkRunById(workId);
        if (!current || current.status !== 'running') return;
        const targetChat = current.chat_session_id || bot.main_session_id;
        if (targetChat) {
          enqueueBotWakeTurn({
            botId: bot.bot_id,
            sessionId: targetChat,
            userId: opts.userId,
            enqueuedAt: Date.now(),
            text: [
              `[Bot 子任务长时间运行提醒 — 非中断通知]`,
              `- 任务：[${current.title}](airhelm://work/${workId}) (${workId}) 仍在后台运行中（已超过 ${Math.round(WORK_STALL_NOTICE_MS / 60_000)} 分钟）。`,
              '可调用 `get_bot_work` 查看其最新进展，若子任务卡在残留进程或方向偏离，可调用 `send_work_message` 追问或 `stop_work` 终止。',
            ].join('\n'),
          });
        }
      }, WORK_STALL_NOTICE_MS);
      stallTimer.unref?.();
      workStallTimers.set(workId, stallTimer);
    }

    try {
      const outcome = await runner(
        {
          sessionId: workSessionId,
          userId: opts.userId,
          content: fullPrompt,
          options: {
            cwd: effectiveCwd,
            projectPath: effectiveCwd,
            model: workRow.model ?? bot.model ?? undefined,
            effort: workRow.effort ?? bot.effort ?? undefined,
            permissionMode,
          },
        },
        { runtime: providerRuntimeService },
      );

      clearWorkRuntimeTimers(workId);
      const latestRow = botsDb.getWorkRunById(workId) ?? workRow;
      if (latestRow.status === 'cancelled' || latestRow.status === 'discarded' || latestRow.status === 'merged') {
        void this.pumpQueuedWorkRuns();
        return;
      }

      const existingDelivery = parseJsonSafe<BotDeliveryReport | null>(latestRow.delivery_json, null);
      const delivery = await collectDeliverySnapshot(
        latestRow.project_path,
        latestRow.worktree_path,
        latestRow.branch_name,
        outcome.error,
        existingDelivery,
      );
      const workerReply = isCustomTestRunner ? '' : await readWorkSessionFinalReply(workSessionId);
      if (
        !outcome.error &&
        !existingDelivery?.verifiedByTool &&
        delivery.filesChanged.length === 0 &&
        delivery.commitCount === 0 &&
        workerReply
      ) {
        delivery.summary = workerReply.split('\n').find((l) => l.trim())?.slice(0, 140) || delivery.summary;
      }
      const finalStatus: BotWorkStatus = outcome.error ? 'failed' : 'delivered';
      botsDb.updateWorkRun(workId, {
        status: finalStatus,
        delivery,
      });

      await botSpaceService.writeInboxMemo(
        bot.bot_id,
        `delivery-${workId}`,
        [
          `# 交付汇报：${latestRow.title}`,
          `- 状态：${outcome.error ? '失败' : '已交付'}`,
          `- 项目：${latestRow.project_path || 'Bot Workspace'}`,
          ...(latestRow.branch_name ? [`- 分支：\`${latestRow.branch_name}\``] : []),
          `- 摘要：${delivery.summary}`,
          ...(delivery.checks?.length
            ? [
                '- 校验项：',
                ...delivery.checks.map((c) => `  - [${c.ok ? 'PASS' : 'FAIL'}] ${c.name}${c.detail ? `: ${c.detail}` : ''}`),
              ]
            : []),
          ...(delivery.diffStat ? ['', '```', delivery.diffStat, '```'] : []),
          ...(workerReply ? ['', '## 执行回复', workerReply.slice(0, 3000)] : []),
        ].join('\n'),
      );

      // Sweep >7d scratch items when no active runs remain
      if (botsDb.countActiveWorkRuns(bot.bot_id) === 0) {
        void botSpaceService.sweepStaleTmp(bot.bot_id).catch(() => {});
      }

      broadcastBotUpdated(bot.bot_id);
      void this.pumpQueuedWorkRuns();

      if (!isCustomTestRunner || customWakeTurnExecutor) {
        await this.routeCompletedWorkReport(bot, latestRow, finalStatus, delivery, workerReply, opts.userId);
      }
    } catch (error) {
      clearWorkRuntimeTimers(workId);
      const message = error instanceof Error ? error.message : String(error);
      const failedDelivery: BotDeliveryReport = {
        summary: `后台执行异常：${message}`,
        filesChanged: [],
        diffStat: '',
        commitCount: 0,
        error: message,
        reportedAt: new Date().toISOString(),
      };
      botsDb.updateWorkRun(workId, {
        status: 'failed',
        delivery: failedDelivery,
      });
      broadcastBotUpdated(bot.bot_id);
      void this.pumpQueuedWorkRuns();
    }
  },

  async routeCompletedWorkReport(
    bot: BotRow,
    run: BotWorkRunRow,
    status: 'delivered' | 'failed',
    delivery: BotDeliveryReport,
    workerReply: string,
    userId: string | number | null,
  ): Promise<void> {
    // 1. Ticket-style cross-Bot handoff: return ONLY this ticket's answer & files back to the calling Bot chat!
    if (run.source_kind === 'handoff' && run.source_ref) {
      const trail = parseJsonSafe<HandoffTrailRef | null>(run.source_ref, null);
      if (trail?.callerBotId && trail.callerChatSessionId) {
        enqueueBotWakeTurn({
          botId: trail.callerBotId,
          sessionId: trail.callerChatSessionId,
          userId: trail.userId ?? userId,
          enqueuedAt: Date.now(),
          text: [
            `[跨 Bot 协同工单回执 — 来自 @${bot.handle || bot.name}]`,
            `- 工单：${run.title} (${run.work_id})`,
            `- 状态：${status === 'delivered' ? '已完成' : '执行失败'}`,
            `- 交付摘要：${delivery.summary}`,
            ...(delivery.filesChanged.length > 0
              ? [`- 产出/修改文件：${delivery.filesChanged.slice(0, 12).join(', ')}`]
              : []),
            ...(workerReply ? [`- 协同结论：\n${workerReply.slice(0, 2400)}`] : []),
            '',
            '请基于上述协同回执继续推进任务或向用户汇总。',
          ].join('\n'),
        });
        return;
      }
    }

    // 2. Routine runs follow their routine's `report_policy` & `notify_channel` in `executeRoutine`, skipping duplicate wake here.
    if (run.source_kind === 'routine') {
      return;
    }

    // 3. Normal main/topic/channel work: enqueue reliably into the originating chat session!
    const targetSessionId = run.chat_session_id || bot.main_session_id;
    if (!targetSessionId) return;

    const checksLine = delivery.checks?.length
      ? `- 质量校验：${delivery.checks.map((c) => `${c.name}(${c.ok ? '通过' : '失败'})`).join(', ')}`
      : '';

    enqueueBotWakeTurn({
      botId: bot.bot_id,
      sessionId: targetSessionId,
      userId,
      enqueuedAt: Date.now(),
      text: [
        `[Airhelm 后台任务完成回执 — 请用简洁自然的话向用户汇报结果]`,
        `- 任务：[${run.title}](airhelm://work/${run.work_id}) (${run.work_id})`,
        `- 目标：${run.project_path ? `${path.basename(run.project_path)} (${run.project_path})` : 'Bot 独立空间'}`,
        `- 状态：${status === 'delivered' ? '已完成待验收' : '执行失败'}`,
        ...(run.branch_name ? [`- 隔离分支：${run.branch_name}`] : []),
        `- 改动与交付：${delivery.summary}`,
        ...(checksLine ? [checksLine] : []),
        ...(delivery.filesChanged.length > 0 ? [`- 涉及文件：${delivery.filesChanged.slice(0, 12).join(', ')}`] : []),
        ...(delivery.diffStat ? [`- Diff 统计：\n${delivery.diffStat.slice(0, 1200)}`] : []),
        ...(workerReply ? [`- 执行会话最终回复摘要：\n${workerReply.slice(0, 2000)}`] : []),
        '',
        '请直接面向用户总结执行结果；如果有代码改动，提醒用户可在聊天底部交付条或右侧「任务」抽屉查看 Diff 并合并。',
      ].join('\n'),
    });
  },

  /**
   * Quality-gated `report_delivery` invoked by `work` sub-sessions.
   * Rejects delivery whenever any check in `checks` reports `ok: false`!
   */
  async reportWorkDelivery(
    botId: string,
    workId: string,
    input: {
      summary: string;
      checks?: BotDeliveryCheck[];
      checksDurationSec?: number | null;
      steps?: BotDeliveryStep[];
      rule?: string | null;
      prUrl?: string | null;
    },
  ): Promise<{ accepted: boolean; message: string; delivery?: BotDeliveryReport }> {
    const run = botsDb.getWorkRunById(workId);
    if (!run || run.bot_id !== botId) {
      throw new AppError(`Work run "${workId}" was not found.`, { code: 'WORK_NOT_FOUND', statusCode: 404 });
    }
    const summary = input.summary?.trim();
    if (!summary) {
      throw new AppError('Delivery summary is required.', { code: 'SUMMARY_REQUIRED', statusCode: 400 });
    }

    const checks: BotDeliveryCheck[] = (input.checks ?? []).slice(0, 10).map((c) => ({
      name: String(c.name ?? 'check').trim().slice(0, 80) || 'check',
      ok: Boolean(c.ok),
      detail: c.detail ? String(c.detail).slice(0, 240) : null,
    }));

    const failedChecks = checks.filter((c) => !c.ok);
    if (failedChecks.length > 0) {
      return {
        accepted: false,
        message: `质量门禁未通过（${failedChecks.map((c) => c.name).join(', ')} 为失败状态），本次改动尚未交付。请先修复失败的检查项并重新验证通过后再调用 report_delivery，或调用 escalate_work_request 说明阻塞原因。`,
      };
    }

    const steps: BotDeliveryStep[] = (input.steps ?? []).slice(0, 6).map((s) => ({
      kind: (['push', 'pr', 'ci', 'merge', 'cleanup'].includes(s.kind) ? s.kind : 'merge') as BotDeliveryStep['kind'],
      state: (['todo', 'running', 'done', 'failed'].includes(s.state) ? s.state : 'todo') as BotDeliveryStep['state'],
      url: s.url ? String(s.url).slice(0, 400) : null,
      detail: s.detail ? String(s.detail).slice(0, 200) : null,
    }));

    const snapshot = await collectDeliverySnapshot(
      run.project_path,
      run.worktree_path,
      run.branch_name,
      null,
      {
        summary,
        filesChanged: [],
        diffStat: '',
        commitCount: 0,
        checks,
        checksDurationSec:
          typeof input.checksDurationSec === 'number' && Number.isFinite(input.checksDurationSec)
            ? input.checksDurationSec
            : null,
        steps,
        rule: input.rule?.trim() || null,
        prUrl: input.prUrl?.trim() || null,
        verifiedByTool: true,
        reportedAt: new Date().toISOString(),
      },
    );

    botsDb.updateWorkRun(workId, { delivery: snapshot });
    broadcastBotUpdated(botId);
    return {
      accepted: true,
      message: '交付报告已通过质量门禁并记录到交付卡片，现在可以结束当前执行回合。',
      delivery: snapshot,
    };
  },

  /** Sends a follow-up instruction or live interrupt (`interrupt: true`) to a Bot's work sub-session. */
  async sendWorkMessage(
    botId: string,
    workId: string,
    input: {
      text: string;
      interrupt?: boolean;
      userId?: string | number | null;
      executeTurn?: typeof runDetachedChatTurn;
    },
  ): Promise<{ started: boolean; error: string | null }> {
    const bot = botsDb.getBotById(botId);
    const run = botsDb.getWorkRunById(workId);
    if (!bot || !run || run.bot_id !== botId) {
      throw new AppError(`Work run "${workId}" was not found.`, { code: 'WORK_NOT_FOUND', statusCode: 404 });
    }
    const cleanText = input.text.trim();
    if (!cleanText) {
      throw new AppError('Message text is required.', { code: 'MESSAGE_REQUIRED', statusCode: 400 });
    }

    const effectiveCwd = run.worktree_path || run.project_path || botSpaceService.getBotDir(botId);
    const grantLevel = normalizeGrantLevel(run.grant_level, 'commands');
    const permissionMode = mapGrantLevelToPermissionMode(grantLevel);

    if (run.status !== 'running') {
      botsDb.updateWorkRun(workId, { status: 'running' });
      broadcastBotUpdated(botId);
    }

    const runner = input.executeTurn ?? runDetachedChatTurn;
    const res = await runner(
      {
        sessionId: run.session_id,
        userId: input.userId ?? null,
        content: cleanText,
        interruptActiveRun: Boolean(input.interrupt),
        options: {
          cwd: effectiveCwd,
          projectPath: effectiveCwd,
          model: run.model ?? bot.model ?? undefined,
          effort: run.effort ?? bot.effort ?? undefined,
          permissionMode,
        },
      },
      { runtime: providerRuntimeService },
    );

    if (res.started) {
      const updated = botsDb.getWorkRunById(workId);
      if (updated) {
        const snapshot = await collectDeliverySnapshot(
          updated.project_path,
          updated.worktree_path,
          updated.branch_name,
          res.error,
          parseJsonSafe<BotDeliveryReport | null>(updated.delivery_json, null),
        );
        botsDb.updateWorkRun(workId, {
          status: res.error ? 'failed' : 'delivered',
          delivery: snapshot,
        });
        broadcastBotUpdated(botId);
      }
    }

    return res;
  },

  /** Immediately aborts an active or queued work sub-session. */
  async stopWork(botId: string, workId: string, reason = '已手动停止'): Promise<BotWorkRunView> {
    const bot = botsDb.getBotById(botId);
    const run = botsDb.getWorkRunById(workId);
    if (!bot || !run || run.bot_id !== botId) {
      throw new AppError(`Work run "${workId}" was not found.`, { code: 'WORK_NOT_FOUND', statusCode: 404 });
    }
    clearWorkRuntimeTimers(workId);

    const activeRun = chatRunRegistry.getRun(run.session_id);
    if (activeRun && activeRun.status === 'running') {
      const aborted = await providerRuntimeService.abort(activeRun.provider, run.session_id).catch(() => false);
      chatRunRegistry.completeRunIfCurrent(activeRun, {
        exitCode: aborted ? 0 : 1,
        aborted: true,
      });
    }

    const existingDelivery = parseJsonSafe<BotDeliveryReport | null>(run.delivery_json, null);
    const updated = botsDb.updateWorkRun(workId, {
      status: 'cancelled',
      delivery: {
        summary: `任务已停止：${reason}`,
        filesChanged: existingDelivery?.filesChanged ?? [],
        diffStat: existingDelivery?.diffStat ?? '',
        commitCount: existingDelivery?.commitCount ?? 0,
        error: reason,
        reportedAt: new Date().toISOString(),
      },
    })!;

    broadcastBotUpdated(botId);
    void this.pumpQueuedWorkRuns();
    return toWorkRunView(updated, normalizeProvider(bot.provider));
  },

  /** Toggles a work run's visibility between `'bot_private'` and `'project'`. */
  async setWorkVisibility(
    botId: string,
    workId: string,
    visibility: BotWorkVisibility,
  ): Promise<BotWorkRunView> {
    const bot = botsDb.getBotById(botId);
    const run = botsDb.getWorkRunById(workId);
    if (!bot || !run || run.bot_id !== botId) {
      throw new AppError(`Work run "${workId}" was not found.`, { code: 'WORK_NOT_FOUND', statusCode: 404 });
    }
    const nextVis: BotWorkVisibility = visibility === 'project' ? 'project' : 'bot_private';
    const updated = botsDb.updateWorkRun(workId, { visibility: nextVis })!;
    await broadcastSessionUpserted(run.session_id);
    broadcastBotUpdated(botId);
    return toWorkRunView(updated, normalizeProvider(bot.provider));
  },

  async getWorkDiff(
    botId: string,
    workId: string,
  ): Promise<{ status: string; diff: string; branchName: string | null }> {
    const run = botsDb.getWorkRunById(workId);
    if (!run || run.bot_id !== botId) {
      throw new AppError(`Work run "${workId}" was not found.`, { code: 'WORK_NOT_FOUND', statusCode: 404 });
    }
    const targetDir =
      run.worktree_path && fsSync.existsSync(run.worktree_path)
        ? run.worktree_path
        : run.project_path && fsSync.existsSync(run.project_path)
          ? run.project_path
          : '';
    if (!targetDir) {
      return { status: '', diff: '', branchName: run.branch_name };
    }

    const status = await runGit(targetDir, ['status', '--short']).catch(() => '');
    const sections: string[] = [];

    const workingDiff = await runGit(targetDir, ['diff', 'HEAD']).catch(() =>
      runGit(targetDir, ['diff']).catch(() => ''),
    );
    if (workingDiff.trim()) {
      sections.push(workingDiff.trimEnd());
    } else if (run.branch_name && run.project_path) {
      const branchDiff = await runGit(run.project_path, ['diff', `HEAD...${run.branch_name}`]).catch(() => '');
      if (branchDiff.trim()) {
        sections.push(branchDiff.trimEnd());
      }
    }

    const untrackedRaw = await runGit(targetDir, ['ls-files', '--others', '--exclude-standard']).catch(() => '');
    const untrackedFiles = untrackedRaw
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 20);
    let untrackedBytes = 0;
    for (const relPath of untrackedFiles) {
      if (untrackedBytes > 64 * 1024) break;
      const absPath = path.join(targetDir, relPath);
      try {
        const stat = fsSync.statSync(absPath);
        if (!stat.isFile() || stat.size > 32 * 1024) {
          sections.push(`diff --git a/${relPath} b/${relPath}\nnew file (${stat.size} bytes, omitted)`);
          continue;
        }
        const raw = fsSync.readFileSync(absPath);
        if (raw.includes(0)) {
          sections.push(`diff --git a/${relPath} b/${relPath}\nBinary file (${stat.size} bytes)`);
          continue;
        }
        const text = raw.toString('utf8');
        untrackedBytes += raw.length;
        const lines = text.replace(/\r\n/g, '\n').split('\n');
        if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
        const body = lines.map((l) => `+${l}`).join('\n');
        sections.push(
          [
            `diff --git a/${relPath} b/${relPath}`,
            'new file mode 100644',
            '--- /dev/null',
            `+++ b/${relPath}`,
            `@@ -0,0 +1,${lines.length} @@`,
            body,
          ].join('\n'),
        );
      } catch {
        // Ignore unreadable transient files.
      }
    }

    return { status, diff: sections.join('\n\n'), branchName: run.branch_name };
  },

  /**
   * Resolves a completed work run's delivery:
   * - `merge`: commits worktree edits, safely autostashes dirty main checkouts around `--no-ff` merge,
   *   aborts cleanly on conflict, and cleans up the temporary worktree & branch;
   * - `keep_branch`: commits worktree edits and removes only the worktree folder so the branch stays for manual review;
   * - `push_pr`: commits worktree edits, pushes `branch_name` to `origin`, and opens a GitHub PR via `gh pr create`;
   * - `discard`: refuses while still running (`WORK_STILL_RUNNING`), otherwise removes worktree & branch.
   */
  async resolveWorkDelivery(
    botId: string,
    workId: string,
    action: 'merge' | 'keep_branch' | 'push_pr' | 'discard',
  ): Promise<BotWorkRunView> {
    const bot = botsDb.getBotById(botId);
    const run = botsDb.getWorkRunById(workId);
    if (!bot || !run || run.bot_id !== botId) {
      throw new AppError(`Work run "${workId}" was not found.`, { code: 'WORK_NOT_FOUND', statusCode: 404 });
    }

    if (run.status === 'running' || run.status === 'awaiting_approval') {
      throw new AppError('该子任务仍在运行或等待审批中，请先停止任务再执行合并或丢弃。', {
        code: 'WORK_STILL_RUNNING',
        statusCode: 409,
      });
    }

    const commitWorktreeIfDirty = async () => {
      if (run.worktree_path && fsSync.existsSync(run.worktree_path)) {
        const dirty = await runGit(run.worktree_path, ['status', '--porcelain']).catch(() => '');
        if (dirty.trim()) {
          await runGit(run.worktree_path, ['add', '-A']);
          await runGit(run.worktree_path, ['commit', '-m', `bot(${bot.handle || botId}): ${run.title}`]);
        }
      }
    };

    if (action === 'keep_branch') {
      await commitWorktreeIfDirty();
      if (run.worktree_path && run.project_path && fsSync.existsSync(run.worktree_path)) {
        await runGit(run.project_path, ['worktree', 'remove', '--force', run.worktree_path]).catch(() => {});
      }
      const existingDelivery = parseJsonSafe<BotDeliveryReport | null>(run.delivery_json, null);
      const updated = botsDb.updateWorkRun(workId, {
        status: 'merged',
        worktreePath: null,
        delivery: existingDelivery
          ? { ...existingDelivery, summary: `${existingDelivery.summary} · 已保留分支 ${run.branch_name ?? ''}` }
          : null,
      })!;
      broadcastBotUpdated(botId);
      return toWorkRunView(updated, normalizeProvider(bot.provider));
    }

    if (action === 'push_pr') {
      if (!run.worktree_path || !run.branch_name || !run.project_path) {
        throw new AppError('当前任务没有独立 Git 分支，无法推送 PR。', {
          code: 'NO_WORKTREE_BRANCH',
          statusCode: 400,
        });
      }
      await commitWorktreeIfDirty();
      const targetCwd = fsSync.existsSync(run.worktree_path) ? run.worktree_path : run.project_path;
      await runGit(targetCwd, ['push', '-u', 'origin', run.branch_name]);
      let prUrl: string | null = null;
      try {
        const { stdout } = await execFileAsync(
          'gh',
          ['pr', 'create', '--title', run.title, '--body', `Automated PR by Airhelm Bot **${bot.name}**.\n\n${run.prompt}`, '--head', run.branch_name],
          { cwd: targetCwd, maxBuffer: 2 * 1024 * 1024 },
        );
        prUrl = stdout.trim().split('\n').pop()?.trim() || null;
      } catch {
        // Branch was pushed; `gh` CLI might not be installed or authenticated.
      }
      const existingDelivery = parseJsonSafe<BotDeliveryReport | null>(run.delivery_json, null);
      const nextSteps: BotDeliveryStep[] = [
        { kind: 'push', state: 'done' },
        { kind: 'pr', state: prUrl ? 'done' : 'todo', url: prUrl },
      ];
      const updated = botsDb.updateWorkRun(workId, {
        delivery: {
          ...(existingDelivery ?? {
            summary: run.title,
            filesChanged: [],
            diffStat: '',
            commitCount: 1,
            reportedAt: new Date().toISOString(),
          }),
          prUrl,
          steps: nextSteps,
          summary: prUrl
            ? `已推送分支并创建 PR：${prUrl}`
            : `已推送远程分支 origin/${run.branch_name}（可手动创建 PR）`,
        },
      })!;
      broadcastBotUpdated(botId);
      return toWorkRunView(updated, normalizeProvider(bot.provider));
    }

    if (action === 'merge') {
      if (!run.worktree_path || !run.branch_name || !run.project_path) {
        const updated = botsDb.updateWorkRun(workId, { status: 'merged' })!;
        broadcastBotUpdated(botId);
        return toWorkRunView(updated, normalizeProvider(bot.provider));
      }

      await commitWorktreeIfDirty();

      // Safely autostash dirty main working tree so local uncommitted edits don't crash `git merge`!
      const mainDirty = await runGit(run.project_path, ['status', '--porcelain']).catch(() => '');
      let stashed = false;
      if (mainDirty.trim()) {
        const stashOut = await runGit(run.project_path, [
          'stash',
          'push',
          '-u',
          '-m',
          `airhelm-bot-autostash-${workId}`,
        ]).catch(() => '');
        stashed = Boolean(stashOut && !stashOut.includes('No local changes'));
      }

      try {
        await runGit(run.project_path, [
          'merge',
          '--no-ff',
          run.branch_name,
          '-m',
          `Merge ${run.branch_name}: ${run.title}`,
        ]);
      } catch (mergeErr) {
        await runGit(run.project_path, ['merge', '--abort']).catch(() => {});
        if (stashed) {
          await runGit(run.project_path, ['stash', 'pop']).catch(() => {});
        }
        const errMsg = mergeErr instanceof Error ? mergeErr.message : String(mergeErr);
        throw new AppError(
          `合并分支 ${run.branch_name} 时发生冲突，已安全回滚主工作区。你可点击「保留分支」手动处理或推送 PR。详情：${errMsg.slice(0, 240)}`,
          { code: 'BOT_MERGE_CONFLICT', statusCode: 409 },
        );
      }

      if (stashed) {
        await runGit(run.project_path, ['stash', 'pop']).catch(() => {
          // If stash pop has minor overlap, leave stash entry intact so user loses zero work.
        });
      }

      if (fsSync.existsSync(run.worktree_path)) {
        await runGit(run.project_path, ['worktree', 'remove', '--force', run.worktree_path]).catch(() => {});
      }
      await runGit(run.project_path, ['branch', '-d', run.branch_name]).catch(() => {});

      const updated = botsDb.updateWorkRun(workId, { status: 'merged', worktreePath: null })!;
      broadcastBotUpdated(botId);
      return toWorkRunView(updated, normalizeProvider(bot.provider));
    }

    // Discard worktree & branch cleanly.
    if (run.worktree_path) {
      if (fsSync.existsSync(run.worktree_path)) {
        if (run.project_path) {
          await runGit(run.project_path, ['worktree', 'remove', '--force', run.worktree_path]).catch(async () => {
            await rm(run.worktree_path!, { recursive: true, force: true });
          });
        } else {
          await rm(run.worktree_path, { recursive: true, force: true });
        }
      }
    }
    if (run.branch_name && run.project_path) {
      await runGit(run.project_path, ['branch', '-D', run.branch_name]).catch(() => {});
    }

    const updated = botsDb.updateWorkRun(workId, { status: 'discarded', worktreePath: null })!;
    broadcastBotUpdated(botId);
    return toWorkRunView(updated, normalizeProvider(bot.provider));
  },

  /**
   * Kettu ticket-style Bot-to-Bot handoff:
   * - Validates `chain` to prevent `A -> B -> A` loops;
   * - Runs the delegated job in an **isolated ticket session** under `targetBot` (never polluting `targetBot`'s personal `mainSession`);
   * - Automatically returns the ticket's summary & changed files back to `sourceBot`'s chat session upon completion!
   */
  async handoffToBot(
    sourceBotId: string,
    targetBotIdOrHandle: string,
    brief: string,
    options: {
      title?: string;
      projectPath?: string | null;
      callerChatSessionId?: string | null;
      existingChain?: string[];
      userId?: string | number | null;
      executeTurn?: typeof runDetachedChatTurn;
    } = {},
  ): Promise<{ workId: string; targetBotId: string; targetSessionId: string; memoPath: string }> {
    const source = botsDb.getBotById(sourceBotId);
    const cleanTargetRef = targetBotIdOrHandle.trim();
    const target =
      botsDb.getBotById(cleanTargetRef) ??
      botsDb.getBotByHandle(cleanTargetRef) ??
      botsDb.listBots().find((b) => b.name.toLowerCase() === cleanTargetRef.toLowerCase()) ??
      null;

    if (!source || !target) {
      throw new AppError('Source or target Bot not found.', { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    if (source.bot_id === target.bot_id) {
      throw new AppError('A Bot cannot hand off work to itself; use dispatch_work instead.', {
        code: 'SELF_HANDOFF_FORBIDDEN',
        statusCode: 409,
      });
    }
    if (target.paused) {
      throw new AppError(`Target Bot "${target.name}" is paused and accepts no new handoffs.`, {
        code: 'BOT_PAUSED',
        statusCode: 409,
      });
    }

    const chain = [...(options.existingChain ?? []), source.bot_id];
    if (chain.includes(target.bot_id)) {
      const chainLabel = [...chain, target.bot_id]
        .map((id) => botsDb.getBotById(id)?.name ?? id)
        .join(' → ');
      throw new AppError(`Handoff cycle detected (${chainLabel}); cannot hand work back to a Bot already on the chain.`, {
        code: 'HANDOFF_CYCLE_FORBIDDEN',
        statusCode: 409,
      });
    }

    const cleanBrief = brief.trim();
    if (!cleanBrief) {
      throw new AppError('Handoff brief is required.', { code: 'BRIEF_REQUIRED', statusCode: 400 });
    }

    const title = options.title?.trim() || `来自 @${source.handle || source.name} 的协同工单`;
    const memoPath = await botSpaceService.writeInboxMemo(
      target.bot_id,
      `handoff-from-${source.bot_id}`,
      `# ${title}\n\n${cleanBrief}\n`,
    );

    const trail: HandoffTrailRef = {
      callerBotId: source.bot_id,
      callerChatSessionId: options.callerChatSessionId ?? source.main_session_id,
      chain,
      userId: options.userId ?? null,
    };

    const ticketWork = await this.dispatchWork(target.bot_id, {
      projectPath: options.projectPath ?? null,
      title,
      prompt: `[来自数字员工「${source.name}」(@${source.handle || source.bot_id}) 的协同工单]\n\n${cleanBrief}`,
      sourceKind: 'handoff',
      sourceRef: JSON.stringify(trail),
      userId: options.userId ?? null,
      executeTurn: options.executeTurn,
    });

    return {
      workId: ticketWork.workId,
      targetBotId: target.bot_id,
      targetSessionId: ticketWork.sessionId,
      memoPath,
    };
  },

  // ---- P2: Bot-Scoped Scheduled Routines ----

  listRoutines(botId: string): BotRoutineView[] {
    if (!botsDb.getBotById(botId)) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    return botsDb.listRoutinesByBot(botId).map(toRoutineView);
  },

  createRoutine(
    botId: string,
    input: {
      name: string;
      prompt: string;
      projectPath?: string | null;
      scheduleKind?: BotRoutineScheduleKind;
      intervalMinutes?: number | null;
      dailyTime?: string | null;
      runAt?: string | null;
      reportPolicy?: BotRoutineReportPolicy;
      notifyChannel?: string | null;
      enabled?: boolean;
    },
  ): BotRoutineView {
    const bot = botsDb.getBotById(botId);
    if (!bot) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    const name = input.name?.trim();
    const prompt = input.prompt?.trim();
    if (!name || !prompt) {
      throw new AppError('Routine name and prompt are required.', {
        code: 'ROUTINE_FIELDS_REQUIRED',
        statusCode: 400,
      });
    }

    const scheduleKind: BotRoutineScheduleKind =
      input.scheduleKind === 'daily' || input.scheduleKind === 'once' ? input.scheduleKind : 'interval';
    const intervalMinutes =
      scheduleKind === 'interval' ? Math.max(1, Math.floor(Number(input.intervalMinutes) || 60)) : null;
    const dailyTime = scheduleKind === 'daily' ? (input.dailyTime?.trim() || '09:00') : null;
    const nextRunAt =
      scheduleKind === 'once' && input.runAt && !Number.isNaN(Date.parse(input.runAt))
        ? new Date(input.runAt).toISOString()
        : computeNextRoutineRunAt(scheduleKind, intervalMinutes, dailyTime);

    const projectPath =
      input.projectPath && input.projectPath.trim()
        ? path.resolve(expandGrantPath(input.projectPath.trim()))
        : null;

    if (projectPath) {
      const grants = parseJsonSafe<BotProjectGrant[]>(bot.grants_json, []);
      if (!grants.some((g) => path.resolve(g.projectPath) === projectPath)) {
        throw new AppError(`Routine target "${projectPath}" is not in Bot "${bot.name}"'s grants.`, {
          code: 'BOT_GRANT_DENIED',
          statusCode: 403,
        });
      }
    }

    const reportPolicy: BotRoutineReportPolicy =
      input.reportPolicy === 'on_error' || input.reportPolicy === 'never' ? input.reportPolicy : 'always';

    const row = botsDb.createRoutine({
      routineId: `rtn-${randomBytes(5).toString('hex')}`,
      botId,
      name,
      prompt,
      projectPath,
      scheduleKind,
      intervalMinutes,
      dailyTime,
      nextRunAt,
      reportPolicy,
      notifyChannel: input.notifyChannel?.trim() || null,
      enabled: input.enabled !== false,
    });

    broadcastBotUpdated(botId);
    return toRoutineView(row);
  },

  updateRoutine(
    botId: string,
    routineId: string,
    patch: Partial<{
      name: string;
      prompt: string;
      projectPath: string | null;
      scheduleKind: BotRoutineScheduleKind;
      intervalMinutes: number | null;
      dailyTime: string | null;
      reportPolicy: BotRoutineReportPolicy;
      notifyChannel: string | null;
      enabled: boolean;
    }>,
  ): BotRoutineView {
    const existing = botsDb.getRoutineById(routineId);
    if (!existing || existing.bot_id !== botId) {
      throw new AppError(`Routine "${routineId}" was not found.`, { code: 'ROUTINE_NOT_FOUND', statusCode: 404 });
    }
    const nextKind = patch.scheduleKind ?? existing.schedule_kind;
    const nextInterval =
      patch.intervalMinutes !== undefined ? patch.intervalMinutes : existing.interval_minutes;
    const nextDaily = patch.dailyTime !== undefined ? patch.dailyTime : existing.daily_time;
    const shouldRecomputeNext =
      patch.scheduleKind !== undefined ||
      patch.intervalMinutes !== undefined ||
      patch.dailyTime !== undefined ||
      (patch.enabled === true && !existing.enabled);

    const updated = botsDb.updateRoutine(routineId, {
      ...(patch.name?.trim() ? { name: patch.name.trim() } : {}),
      ...(patch.prompt?.trim() ? { prompt: patch.prompt.trim() } : {}),
      ...(patch.projectPath !== undefined
        ? { projectPath: patch.projectPath ? path.resolve(expandGrantPath(patch.projectPath)) : null }
        : {}),
      scheduleKind: nextKind,
      intervalMinutes: nextInterval,
      dailyTime: nextDaily,
      ...(shouldRecomputeNext
        ? { nextRunAt: computeNextRoutineRunAt(nextKind, nextInterval, nextDaily) }
        : {}),
      ...(patch.reportPolicy ? { reportPolicy: patch.reportPolicy } : {}),
      ...(patch.notifyChannel !== undefined ? { notifyChannel: patch.notifyChannel } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    })!;

    broadcastBotUpdated(botId);
    return toRoutineView(updated);
  },

  deleteRoutine(botId: string, routineId: string): boolean {
    const existing = botsDb.getRoutineById(routineId);
    if (!existing || existing.bot_id !== botId) return false;
    const deleted = botsDb.deleteRoutine(routineId);
    broadcastBotUpdated(botId);
    return deleted;
  },

  /** Triggers one Bot Routine run immediately (or when due on timer) and routes its report per `report_policy`. */
  async runRoutineNow(
    botId: string,
    routineId: string,
    executeTurn?: typeof runDetachedChatTurn,
  ): Promise<BotRoutineView> {
    const bot = botsDb.getBotById(botId);
    const routine = botsDb.getRoutineById(routineId);
    if (!bot || !routine || routine.bot_id !== botId) {
      throw new AppError(`Routine "${routineId}" was not found.`, { code: 'ROUTINE_NOT_FOUND', statusCode: 404 });
    }
    if (bot.paused) {
      throw new AppError(`Bot "${bot.name}" is paused.`, { code: 'BOT_PAUSED', statusCode: 409 });
    }

    const now = new Date();
    const nextRunAt =
      routine.schedule_kind === 'once'
        ? routine.next_run_at
        : computeNextRoutineRunAt(routine.schedule_kind, routine.interval_minutes, routine.daily_time, now);

    const work = await this.dispatchWork(botId, {
      projectPath: routine.project_path,
      title: `[定时值守] ${routine.name}`,
      prompt: routine.prompt,
      useWorktree: Boolean(routine.project_path),
      sourceKind: 'routine',
      sourceRef: routine.routine_id,
      executeTurn,
    });

    const updated = botsDb.updateRoutine(routineId, {
      lastRunAt: now.toISOString(),
      lastStatus: 'running',
      lastWorkId: work.workId,
      nextRunAt,
      ...(routine.schedule_kind === 'once' ? { enabled: false } : {}),
    })!;
    broadcastBotUpdated(botId);

    // Watch work settlement in background to update Routine summary, wake main chat per `reportPolicy`, and push to external channel!
    void (async () => {
      for (let i = 0; i < 600; i += 1) {
        await new Promise((r) => setTimeout(r, executeTurn ? 15 : 1000));
        const runRow = botsDb.getWorkRunById(work.workId);
        if (!runRow || runRow.status === 'queued' || runRow.status === 'running') continue;
        const delivery = parseJsonSafe<BotDeliveryReport | null>(runRow.delivery_json, null);
        const isErr = runRow.status === 'failed' || Boolean(delivery?.error);
        const summary = delivery?.summary || (isErr ? '执行失败' : '定时巡检已完成');
        botsDb.updateRoutine(routineId, {
          lastStatus: isErr ? 'failed' : 'completed',
          lastSummary: summary,
        });
        broadcastBotUpdated(botId);

        const shouldReport =
          routine.report_policy === 'always' || (routine.report_policy === 'on_error' && isErr);
        const freshBot = botsDb.getBotById(botId);
        if (shouldReport && freshBot) {
          if (freshBot.main_session_id) {
            enqueueBotWakeTurn({
              botId,
              sessionId: freshBot.main_session_id,
              userId: null,
              enqueuedAt: Date.now(),
              text: [
                `[定时值守报告 — ${routine.name}]`,
                `- 状态：${isErr ? '异常' : '正常完成'}`,
                `- 任务：[${work.title}](airhelm://work/${work.workId})`,
                `- 结论：${summary}`,
              ].join('\n'),
            });
          }
          if (
            routine.notify_channel === 'feishu' ||
            routine.notify_channel === 'telegram' ||
            routine.notify_channel === 'webhook'
          ) {
            await botChannelsService
              .sendChannelMessage(freshBot, {
                channelKey: routine.notify_channel,
                title: `定时值守：${routine.name}`,
                body: `状态：${isErr ? '异常' : '完成'}\n摘要：${summary}`,
              })
              .catch(() => {});
          }
        }
        break;
      }
    })();

    return toRoutineView(updated);
  },

  async pollDueRoutines(now: Date = new Date()): Promise<number> {
    const due = botsDb.listDueRoutines(now.toISOString());
    let triggered = 0;
    for (const routine of due) {
      if (routinesInFlight.has(routine.routine_id)) continue;
      const bot = botsDb.getBotById(routine.bot_id);
      if (!bot || bot.paused) continue;
      routinesInFlight.add(routine.routine_id);
      triggered += 1;
      void this.runRoutineNow(routine.bot_id, routine.routine_id)
        .catch((err) => {
          console.warn(`[Bots] Routine ${routine.routine_id} failed:`, err);
        })
        .finally(() => {
          routinesInFlight.delete(routine.routine_id);
        });
    }
    return triggered;
  },

  // ---- P2: Inbound External Channel & Webhook Routing ----

  async handleInboundChannelEvent(
    event: InboundBotChannelEvent,
  ): Promise<{ replyText: string; workId?: string | null }> {
    const bot = botsDb.getBotById(event.botId);
    if (!bot || bot.paused) {
      return { replyText: '' };
    }
    const channelChat = await this.openBotChat(bot.bot_id, {
      title: `${event.channelKey.toUpperCase()} · ${event.senderName}`,
      kind: 'channel',
      channelKey: event.channelKey,
      externalChatId: event.sessionKey || event.externalChatId,
    });
    if (!channelChat.sessionId) {
      return { replyText: '' };
    }
    const botDir = await botSpaceService.ensureSpace(bot.bot_id);
    const promptText = [
      `[外部渠道来信 — channel=${event.channelKey}, sender=${event.senderName}]`,
      ...(event.projectPath ? [`默认关联项目：${event.projectPath}`] : []),
      '',
      event.text,
    ].join('\n');

    await runDetachedChatTurn(
      {
        sessionId: channelChat.sessionId,
        userId: null,
        content: promptText,
        options: {
          cwd: botDir,
          projectPath: botDir,
          model: bot.model ?? undefined,
          effort: bot.effort ?? undefined,
          permissionMode: 'bypassPermissions',
        },
      },
      { runtime: providerRuntimeService },
    );

    const replyText = await readWorkSessionFinalReply(channelChat.sessionId);
    broadcastBotUpdated(bot.bot_id);
    return { replyText };
  },

  async sendProactiveChannelMessage(
    botId: string,
    input: {
      channelKey: 'feishu' | 'telegram' | 'webhook';
      targetId?: string | null;
      title?: string | null;
      body: string;
    },
  ): Promise<{ ok: boolean; channelKey: string; targetId: string; status: number }> {
    const bot = botsDb.getBotById(botId);
    if (!bot) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    return botChannelsService.sendChannelMessage(bot, input);
  },

  // ---- P2: Bot Package Export & Import ----

  async exportBotPackage(botId: string): Promise<BotExportPackage> {
    const row = botsDb.getBotById(botId);
    if (!row) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    const view = await buildBotView(row);
    return {
      format: 'airhelm-bot-package',
      version: 1,
      exportedAt: new Date().toISOString(),
      bot: {
        name: view.name,
        handle: view.handle,
        description: view.description,
        avatarPreset: view.avatarPreset,
        avatarPalette: view.avatarPalette,
        provider: view.provider,
        model: view.model,
        effort: view.effort,
        roleMarkdown: view.roleMarkdown,
        grants: view.grants,
        tools: view.tools,
        channels: botChannelsService.redactChannelsForExport(view.channels),
        limits: view.limits,
        notes: view.notes.map((n) => ({ name: n.name, content: n.content })),
        routines: view.routines.map((r) => ({
          name: r.name,
          prompt: r.prompt,
          projectPath: r.projectPath,
          scheduleKind: r.scheduleKind,
          intervalMinutes: r.intervalMinutes,
          dailyTime: r.dailyTime,
          reportPolicy: r.reportPolicy,
          notifyChannel: r.notifyChannel,
        })),
      },
    };
  },

  async importBotPackage(rawPkg: unknown): Promise<BotView> {
    if (!rawPkg || typeof rawPkg !== 'object' || Array.isArray(rawPkg)) {
      throw new AppError('Invalid Bot package JSON.', { code: 'INVALID_BOT_PACKAGE', statusCode: 400 });
    }
    const pkg = rawPkg as Record<string, unknown>;
    const botData =
      pkg.bot && typeof pkg.bot === 'object' ? (pkg.bot as Record<string, unknown>) : pkg;

    const name = typeof botData.name === 'string' && botData.name.trim() ? botData.name.trim() : '导入的数字员工';
    const created = await this.createBot({
      name,
      handle: typeof botData.handle === 'string' ? botData.handle : undefined,
      description: typeof botData.description === 'string' ? botData.description : '',
      avatarPreset: typeof botData.avatarPreset === 'string' ? botData.avatarPreset : 'fox',
      avatarPalette: typeof botData.avatarPalette === 'string' ? botData.avatarPalette : 'amber',
      provider: typeof botData.provider === 'string' ? botData.provider : 'antigravity',
      model: typeof botData.model === 'string' ? botData.model : null,
      effort: typeof botData.effort === 'string' ? botData.effort : null,
      grants: Array.isArray(botData.grants) ? (botData.grants as BotProjectGrant[]) : [],
      tools: botData.tools && typeof botData.tools === 'object' ? (botData.tools as BotToolsConfig) : {},
      limits: botData.limits && typeof botData.limits === 'object' ? (botData.limits as BotLimits) : {},
      roleMarkdown: typeof botData.roleMarkdown === 'string' ? botData.roleMarkdown : undefined,
    });

    if (Array.isArray(botData.notes)) {
      for (const note of botData.notes as Array<{ name?: unknown; content?: unknown }>) {
        if (typeof note?.name === 'string' && typeof note?.content === 'string') {
          await botSpaceService.writeNote(created.botId, note.name, note.content).catch(() => {});
        }
      }
    }

    if (Array.isArray(botData.routines)) {
      for (const rtn of botData.routines as Array<Record<string, unknown>>) {
        if (typeof rtn?.name === 'string' && typeof rtn?.prompt === 'string') {
          try {
            this.createRoutine(created.botId, {
              name: rtn.name,
              prompt: rtn.prompt,
              projectPath: typeof rtn.projectPath === 'string' ? rtn.projectPath : null,
              scheduleKind:
                rtn.scheduleKind === 'daily' || rtn.scheduleKind === 'once' ? rtn.scheduleKind : 'interval',
              intervalMinutes: typeof rtn.intervalMinutes === 'number' ? rtn.intervalMinutes : 60,
              dailyTime: typeof rtn.dailyTime === 'string' ? rtn.dailyTime : null,
              reportPolicy:
                rtn.reportPolicy === 'on_error' || rtn.reportPolicy === 'never' ? rtn.reportPolicy : 'always',
              notifyChannel: typeof rtn.notifyChannel === 'string' ? rtn.notifyChannel : null,
              enabled: false,
            });
          } catch {
            // Skip routines referencing paths absent on this machine.
          }
        }
      }
    }

    return this.getBot(created.botId);
  },
};
