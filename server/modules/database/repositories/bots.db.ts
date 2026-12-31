import { getConnection } from '@/modules/database/connection.js';

/** Used by the Bots module to classify 4-tier resource access levels. */
export type BotGrantLevel = 'read' | 'write' | 'commands' | 'full';

/** Used by the Bots module to persist per-project or per-folder access grants. */
export type BotProjectGrant = {
  projectPath: string;
  level: BotGrantLevel;
  kind?: 'project' | 'folder';
};

/** Used by the Bots module to enforce concurrency, daily volume, runtime, and unattended turn caps. */
export type BotLimits = {
  maxConcurrent?: number | null;
  maxDaily?: number | null;
  timeLimitMinutes?: number | null;
  maxUnattendedRounds?: number | null;
};

/** Used by the Bots module to track multiple sibling or external-channel chat threads owned by one Bot. */
export type BotChatThread = {
  chatId: string;
  kind: 'main' | 'topic' | 'channel';
  sessionId: string | null;
  title: string;
  brief?: string | null;
  archived: boolean;
  channelKey?: 'feishu' | 'telegram' | 'webhook' | null;
  externalChatId?: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Used by the Bots module to configure Bot-dedicated HTTP or stdio MCP servers. */
export type BotCustomMcpServer = {
  name: string;
  transport: 'http' | 'stdio';
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  enabled?: boolean;
};

/** Used by the Bots module to store Bot-scoped Skills and custom MCP server attachments. */
export type BotToolsConfig = {
  ownSkills?: string[];
  ownMcpServers?: BotCustomMcpServer[];
  useInstalledTools?: boolean;
};

/** Used by the Bots module to configure external IM switchboard and inbound/outbound webhook triggers. */
export type BotChannelsConfig = {
  feishu?: {
    enabled: boolean;
    webhookUrl?: string;
    signSecret?: string;
    verificationToken?: string;
    defaultProjectPath?: string | null;
  };
  telegram?: {
    enabled: boolean;
    botToken?: string;
    defaultChatId?: string;
    allowedChatIds?: string[];
    pollInbound?: boolean;
    lastUpdateId?: number;
    defaultProjectPath?: string | null;
  };
  webhook?: {
    enabled: boolean;
    secretToken?: string;
    outboundUrl?: string;
    defaultProjectPath?: string | null;
    grantCeiling?: BotGrantLevel;
  };
};

/** Raw SQLite row for the `bots` table, consumed by `server/modules/bots`. */
export type BotRow = {
  bot_id: string;
  handle: string | null;
  name: string;
  description: string;
  avatar_preset: string;
  avatar_palette: string;
  provider: string;
  model: string | null;
  effort: string | null;
  main_session_id: string | null;
  chats_json: string;
  grants_json: string;
  tools_json: string;
  channels_json: string;
  limits_json: string;
  paused: number;
  created_at: string;
  updated_at: string;
};

/** Lifecycle state of a Bot work session, consumed by `server/modules/bots`. */
export type BotWorkStatus =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'delivered'
  | 'merged'
  | 'discarded'
  | 'failed'
  | 'cancelled';

/** Visibility scope of a Bot work session (`bot_private` hides from project sidebar; `project` enables user co-editing). */
export type BotWorkVisibility = 'bot_private' | 'project';

/** Origin of a Bot work run, consumed by `server/modules/bots` for routing completion reports and handoff tickets. */
export type BotWorkSourceKind = 'main' | 'handoff' | 'routine' | 'webhook' | 'channel';

/** Individual verification check reported via `report_delivery`, consumed by `server/modules/bots`. */
export type BotDeliveryCheck = {
  name: string;
  ok: boolean;
  detail?: string | null;
};

/** Delivery pipeline step state (`push -> pr -> ci -> merge -> cleanup`), consumed by `server/modules/bots`. */
export type BotDeliveryStep = {
  kind: 'push' | 'pr' | 'ci' | 'merge' | 'cleanup';
  state: 'todo' | 'running' | 'done' | 'failed';
  url?: string | null;
  detail?: string | null;
};

/** Structured delivery payload persisted on `bot_work_runs`, consumed by `server/modules/bots`. */
export type BotDeliveryReport = {
  summary: string;
  filesChanged: string[];
  diffStat: string;
  commitCount: number;
  checks?: BotDeliveryCheck[];
  checksDurationSec?: number | null;
  steps?: BotDeliveryStep[];
  rule?: string | null;
  prUrl?: string | null;
  verifiedByTool?: boolean;
  error?: string | null;
  reportedAt: string;
};

/** Raw SQLite row for `bot_work_runs`, consumed by `server/modules/bots`. */
export type BotWorkRunRow = {
  work_id: string;
  bot_id: string;
  chat_session_id: string | null;
  session_id: string;
  provider: string | null;
  model: string | null;
  effort: string | null;
  project_path: string;
  worktree_path: string | null;
  branch_name: string | null;
  grant_level: string;
  visibility: string;
  waits_for_work_id: string | null;
  source_kind: string;
  source_ref: string | null;
  title: string;
  prompt: string;
  status: BotWorkStatus;
  delivery_json: string | null;
  started_at: string | null;
  created_at: string;
  updated_at: string;
};

/** Status of an inline Bot target-access card or work escalation card, consumed by `server/modules/bots`. */
export type BotAccessRequestStatus =
  | 'pending'
  | 'approved_once'
  | 'approved_grant'
  | 'approved_register'
  | 'answered'
  | 'denied';

/** Raw SQLite row for `bot_access_requests`, consumed by `server/modules/bots`. */
export type BotAccessRequestRow = {
  request_id: string;
  bot_id: string;
  chat_session_id: string | null;
  work_id: string | null;
  kind: 'target_access' | 'work_escalation';
  target_path: string | null;
  requested_level: string;
  title: string;
  reason: string;
  pending_payload_json: string | null;
  status: BotAccessRequestStatus;
  resolution_note: string | null;
  created_at: string;
  resolved_at: string | null;
};

/** Schedule cadence kind for Bot-bound Routines, consumed by `server/modules/bots`. */
export type BotRoutineScheduleKind = 'interval' | 'daily' | 'once';

/** Wake/report policy for completed Bot Routine runs, consumed by `server/modules/bots`. */
export type BotRoutineReportPolicy = 'always' | 'on_error' | 'never';

/** Raw SQLite row for `bot_routines`, consumed by `server/modules/bots`. */
export type BotRoutineRow = {
  routine_id: string;
  bot_id: string;
  name: string;
  prompt: string;
  project_path: string | null;
  schedule_kind: BotRoutineScheduleKind;
  interval_minutes: number | null;
  daily_time: string | null;
  next_run_at: string;
  report_policy: BotRoutineReportPolicy;
  notify_channel: string | null;
  enabled: number;
  last_run_at: string | null;
  last_status: string | null;
  last_summary: string | null;
  last_work_id: string | null;
  created_at: string;
  updated_at: string;
};

function parseChatsSafe(raw: string | null | undefined): BotChatThread[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BotChatThread[]) : [];
  } catch {
    return [];
  }
}

/**
 * Persistence layer for Bots, multi-chats, dispatched work runs, inline access/escalation
 * cards, and scheduled Bot Routines.
 *
 * Used by `server/modules/bots` via the database module barrel (`@/modules/database/index.js`).
 */
export const botsDb = {
  listBots(): BotRow[] {
    const db = getConnection();
    return db
      .prepare('SELECT * FROM bots ORDER BY updated_at DESC, created_at DESC')
      .all() as BotRow[];
  },

  getBotById(botId: string): BotRow | null {
    const db = getConnection();
    const row = db
      .prepare('SELECT * FROM bots WHERE bot_id = ? LIMIT 1')
      .get(botId) as BotRow | undefined;
    return row ?? null;
  },

  getBotByHandle(handle: string): BotRow | null {
    const clean = handle.trim().replace(/^@+/, '').toLowerCase();
    if (!clean) return null;
    const db = getConnection();
    const row = db
      .prepare('SELECT * FROM bots WHERE lower(handle) = ? LIMIT 1')
      .get(clean) as BotRow | undefined;
    return row ?? null;
  },

  getBotByMainSessionId(sessionId: string): BotRow | null {
    const db = getConnection();
    const row = db
      .prepare('SELECT * FROM bots WHERE main_session_id = ? LIMIT 1')
      .get(sessionId) as BotRow | undefined;
    return row ?? null;
  },

  /** Finds a Bot whose `main_session_id` or any `chats_json` thread owns `sessionId`. */
  getBotByChatSessionId(sessionId: string): { bot: BotRow; chat: BotChatThread | null } | null {
    if (!sessionId) return null;
    const direct = this.getBotByMainSessionId(sessionId);
    if (direct) {
      const chats = parseChatsSafe(direct.chats_json);
      const matched = chats.find((c) => c.sessionId === sessionId) ?? null;
      return { bot: direct, chat: matched };
    }
    for (const bot of this.listBots()) {
      const chats = parseChatsSafe(bot.chats_json);
      const matched = chats.find((c) => c.sessionId === sessionId);
      if (matched) {
        return { bot, chat: matched };
      }
    }
    return null;
  },

  createBot(input: {
    botId: string;
    handle?: string | null;
    name: string;
    description: string;
    avatarPreset: string;
    avatarPalette: string;
    provider: string;
    model?: string | null;
    effort?: string | null;
    mainSessionId?: string | null;
    chats?: BotChatThread[];
    grants: BotProjectGrant[];
    tools?: BotToolsConfig;
    channels?: BotChannelsConfig;
    limits?: BotLimits;
  }): BotRow {
    const db = getConnection();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO bots (
         bot_id, handle, name, description, avatar_preset, avatar_palette,
         provider, model, effort, main_session_id, chats_json,
         grants_json, tools_json, channels_json, limits_json, paused, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(
      input.botId,
      input.handle ?? null,
      input.name,
      input.description,
      input.avatarPreset,
      input.avatarPalette,
      input.provider,
      input.model ?? null,
      input.effort ?? null,
      input.mainSessionId ?? null,
      JSON.stringify(input.chats ?? []),
      JSON.stringify(input.grants),
      JSON.stringify(input.tools ?? {}),
      JSON.stringify(input.channels ?? {}),
      JSON.stringify(input.limits ?? {}),
      now,
      now,
    );
    return this.getBotById(input.botId)!;
  },

  updateBot(
    botId: string,
    patch: Partial<{
      handle: string | null;
      name: string;
      description: string;
      avatarPreset: string;
      avatarPalette: string;
      provider: string;
      model: string | null;
      effort: string | null;
      mainSessionId: string | null;
      chats: BotChatThread[];
      grants: BotProjectGrant[];
      tools: BotToolsConfig;
      channels: BotChannelsConfig;
      limits: BotLimits;
      paused: boolean;
    }>,
  ): BotRow | null {
    const existing = this.getBotById(botId);
    if (!existing) {
      return null;
    }

    const db = getConnection();
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE bots SET
         handle = ?,
         name = ?,
         description = ?,
         avatar_preset = ?,
         avatar_palette = ?,
         provider = ?,
         model = ?,
         effort = ?,
         main_session_id = ?,
         chats_json = ?,
         grants_json = ?,
         tools_json = ?,
         channels_json = ?,
         limits_json = ?,
         paused = ?,
         updated_at = ?
       WHERE bot_id = ?`,
    ).run(
      patch.handle !== undefined ? patch.handle : existing.handle,
      patch.name ?? existing.name,
      patch.description ?? existing.description,
      patch.avatarPreset ?? existing.avatar_preset,
      patch.avatarPalette ?? existing.avatar_palette,
      patch.provider ?? existing.provider,
      patch.model !== undefined ? patch.model : existing.model,
      patch.effort !== undefined ? patch.effort : existing.effort,
      patch.mainSessionId !== undefined ? patch.mainSessionId : existing.main_session_id,
      patch.chats !== undefined ? JSON.stringify(patch.chats) : existing.chats_json,
      patch.grants !== undefined ? JSON.stringify(patch.grants) : existing.grants_json,
      patch.tools !== undefined ? JSON.stringify(patch.tools) : existing.tools_json,
      patch.channels !== undefined ? JSON.stringify(patch.channels) : existing.channels_json,
      patch.limits !== undefined ? JSON.stringify(patch.limits) : existing.limits_json,
      patch.paused !== undefined ? (patch.paused ? 1 : 0) : existing.paused,
      now,
      botId,
    );
    return this.getBotById(botId);
  },

  deleteBot(botId: string): boolean {
    const db = getConnection();
    const info = db.prepare('DELETE FROM bots WHERE bot_id = ?').run(botId);
    return info.changes > 0;
  },

  createWorkRun(input: {
    workId: string;
    botId: string;
    chatSessionId?: string | null;
    sessionId: string;
    provider?: string | null;
    model?: string | null;
    effort?: string | null;
    projectPath: string;
    worktreePath?: string | null;
    branchName?: string | null;
    grantLevel: BotGrantLevel;
    visibility?: BotWorkVisibility;
    waitsForWorkId?: string | null;
    sourceKind?: BotWorkSourceKind;
    sourceRef?: string | null;
    title: string;
    prompt: string;
    status?: BotWorkStatus;
    startedAt?: string | null;
  }): BotWorkRunRow {
    const db = getConnection();
    const now = new Date().toISOString();
    const status = input.status ?? 'running';
    db.prepare(
      `INSERT INTO bot_work_runs (
         work_id, bot_id, chat_session_id, session_id, provider, model, effort,
         project_path, worktree_path, branch_name, grant_level, visibility,
         waits_for_work_id, source_kind, source_ref,
         title, prompt, status, delivery_json, started_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    ).run(
      input.workId,
      input.botId,
      input.chatSessionId ?? null,
      input.sessionId,
      input.provider ?? null,
      input.model ?? null,
      input.effort ?? null,
      input.projectPath,
      input.worktreePath ?? null,
      input.branchName ?? null,
      input.grantLevel,
      input.visibility ?? 'bot_private',
      input.waitsForWorkId ?? null,
      input.sourceKind ?? 'main',
      input.sourceRef ?? null,
      input.title,
      input.prompt,
      status,
      input.startedAt !== undefined ? input.startedAt : status === 'running' ? now : null,
      now,
      now,
    );
    return this.getWorkRunById(input.workId)!;
  },

  getWorkRunById(workId: string): BotWorkRunRow | null {
    const db = getConnection();
    const row = db
      .prepare('SELECT * FROM bot_work_runs WHERE work_id = ? LIMIT 1')
      .get(workId) as BotWorkRunRow | undefined;
    return row ?? null;
  },

  getWorkRunBySessionId(sessionId: string): BotWorkRunRow | null {
    const db = getConnection();
    const row = db
      .prepare('SELECT * FROM bot_work_runs WHERE session_id = ? LIMIT 1')
      .get(sessionId) as BotWorkRunRow | undefined;
    return row ?? null;
  },

  listWorkRunsByBot(botId: string, limit = 40): BotWorkRunRow[] {
    const db = getConnection();
    return db
      .prepare('SELECT * FROM bot_work_runs WHERE bot_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(botId, limit) as BotWorkRunRow[];
  },

  listQueuedWorkRuns(botId?: string): BotWorkRunRow[] {
    const db = getConnection();
    if (botId) {
      return db
        .prepare("SELECT * FROM bot_work_runs WHERE bot_id = ? AND status = 'queued' ORDER BY created_at ASC")
        .all(botId) as BotWorkRunRow[];
    }
    return db
      .prepare("SELECT * FROM bot_work_runs WHERE status = 'queued' ORDER BY created_at ASC")
      .all() as BotWorkRunRow[];
  },

  countActiveWorkRuns(botId: string): number {
    const db = getConnection();
    const row = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM bot_work_runs WHERE bot_id = ? AND status IN ('running', 'awaiting_approval')",
      )
      .get(botId) as { cnt: number } | undefined;
    return row?.cnt ?? 0;
  },

  countWorkRunsSince(botId: string, isoSince: string): number {
    const db = getConnection();
    const row = db
      .prepare('SELECT COUNT(*) AS cnt FROM bot_work_runs WHERE bot_id = ? AND created_at >= ?')
      .get(botId, isoSince) as { cnt: number } | undefined;
    return row?.cnt ?? 0;
  },

  updateWorkRun(
    workId: string,
    patch: Partial<{
      status: BotWorkStatus;
      delivery: BotDeliveryReport | null;
      visibility: BotWorkVisibility;
      worktreePath: string | null;
      branchName: string | null;
      startedAt: string | null;
    }>,
  ): BotWorkRunRow | null {
    const existing = this.getWorkRunById(workId);
    if (!existing) {
      return null;
    }
    const db = getConnection();
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE bot_work_runs SET
         status = ?,
         delivery_json = ?,
         visibility = ?,
         worktree_path = ?,
         branch_name = ?,
         started_at = ?,
         updated_at = ?
       WHERE work_id = ?`,
    ).run(
      patch.status ?? existing.status,
      patch.delivery !== undefined
        ? patch.delivery
          ? JSON.stringify(patch.delivery)
          : null
        : existing.delivery_json,
      patch.visibility ?? existing.visibility,
      patch.worktreePath !== undefined ? patch.worktreePath : existing.worktree_path,
      patch.branchName !== undefined ? patch.branchName : existing.branch_name,
      patch.startedAt !== undefined ? patch.startedAt : existing.started_at,
      now,
      workId,
    );
    return this.getWorkRunById(workId);
  },

  // ---- Access & Escalation Requests ----

  createAccessRequest(input: {
    requestId: string;
    botId: string;
    chatSessionId?: string | null;
    workId?: string | null;
    kind: 'target_access' | 'work_escalation';
    targetPath?: string | null;
    requestedLevel?: BotGrantLevel;
    title: string;
    reason: string;
    pendingPayloadJson?: string | null;
  }): BotAccessRequestRow {
    const db = getConnection();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO bot_access_requests (
         request_id, bot_id, chat_session_id, work_id, kind, target_path,
         requested_level, title, reason, pending_payload_json, status, resolution_note, created_at, resolved_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`,
    ).run(
      input.requestId,
      input.botId,
      input.chatSessionId ?? null,
      input.workId ?? null,
      input.kind,
      input.targetPath ?? null,
      input.requestedLevel ?? 'commands',
      input.title,
      input.reason,
      input.pendingPayloadJson ?? null,
      now,
    );
    return this.getAccessRequestById(input.requestId)!;
  },

  getAccessRequestById(requestId: string): BotAccessRequestRow | null {
    const db = getConnection();
    const row = db
      .prepare('SELECT * FROM bot_access_requests WHERE request_id = ? LIMIT 1')
      .get(requestId) as BotAccessRequestRow | undefined;
    return row ?? null;
  },

  listAccessRequestsByBot(botId: string, limit = 30): BotAccessRequestRow[] {
    const db = getConnection();
    return db
      .prepare('SELECT * FROM bot_access_requests WHERE bot_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(botId, limit) as BotAccessRequestRow[];
  },

  resolveAccessRequest(
    requestId: string,
    status: BotAccessRequestStatus,
    resolutionNote?: string | null,
  ): BotAccessRequestRow | null {
    const existing = this.getAccessRequestById(requestId);
    if (!existing) return null;
    const db = getConnection();
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE bot_access_requests
         SET status = ?, resolution_note = ?, resolved_at = ?
       WHERE request_id = ?`,
    ).run(status, resolutionNote ?? null, now, requestId);
    return this.getAccessRequestById(requestId);
  },

  // ---- Bot Routines ----

  createRoutine(input: {
    routineId: string;
    botId: string;
    name: string;
    prompt: string;
    projectPath?: string | null;
    scheduleKind: BotRoutineScheduleKind;
    intervalMinutes?: number | null;
    dailyTime?: string | null;
    nextRunAt: string;
    reportPolicy?: BotRoutineReportPolicy;
    notifyChannel?: string | null;
    enabled?: boolean;
  }): BotRoutineRow {
    const db = getConnection();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO bot_routines (
         routine_id, bot_id, name, prompt, project_path, schedule_kind,
         interval_minutes, daily_time, next_run_at, report_policy, notify_channel,
         enabled, last_run_at, last_status, last_summary, last_work_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?)`,
    ).run(
      input.routineId,
      input.botId,
      input.name,
      input.prompt,
      input.projectPath ?? null,
      input.scheduleKind,
      input.intervalMinutes ?? null,
      input.dailyTime ?? null,
      input.nextRunAt,
      input.reportPolicy ?? 'always',
      input.notifyChannel ?? null,
      input.enabled === false ? 0 : 1,
      now,
      now,
    );
    return this.getRoutineById(input.routineId)!;
  },

  getRoutineById(routineId: string): BotRoutineRow | null {
    const db = getConnection();
    const row = db
      .prepare('SELECT * FROM bot_routines WHERE routine_id = ? LIMIT 1')
      .get(routineId) as BotRoutineRow | undefined;
    return row ?? null;
  },

  listRoutinesByBot(botId: string): BotRoutineRow[] {
    const db = getConnection();
    return db
      .prepare('SELECT * FROM bot_routines WHERE bot_id = ? ORDER BY created_at DESC')
      .all(botId) as BotRoutineRow[];
  },

  listDueRoutines(isoNow: string): BotRoutineRow[] {
    const db = getConnection();
    return db
      .prepare('SELECT * FROM bot_routines WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at ASC')
      .all(isoNow) as BotRoutineRow[];
  },

  updateRoutine(
    routineId: string,
    patch: Partial<{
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
    }>,
  ): BotRoutineRow | null {
    const existing = this.getRoutineById(routineId);
    if (!existing) return null;
    const db = getConnection();
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE bot_routines SET
         name = ?,
         prompt = ?,
         project_path = ?,
         schedule_kind = ?,
         interval_minutes = ?,
         daily_time = ?,
         next_run_at = ?,
         report_policy = ?,
         notify_channel = ?,
         enabled = ?,
         last_run_at = ?,
         last_status = ?,
         last_summary = ?,
         last_work_id = ?,
         updated_at = ?
       WHERE routine_id = ?`,
    ).run(
      patch.name ?? existing.name,
      patch.prompt ?? existing.prompt,
      patch.projectPath !== undefined ? patch.projectPath : existing.project_path,
      patch.scheduleKind ?? existing.schedule_kind,
      patch.intervalMinutes !== undefined ? patch.intervalMinutes : existing.interval_minutes,
      patch.dailyTime !== undefined ? patch.dailyTime : existing.daily_time,
      patch.nextRunAt ?? existing.next_run_at,
      patch.reportPolicy ?? existing.report_policy,
      patch.notifyChannel !== undefined ? patch.notifyChannel : existing.notify_channel,
      patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled,
      patch.lastRunAt !== undefined ? patch.lastRunAt : existing.last_run_at,
      patch.lastStatus !== undefined ? patch.lastStatus : existing.last_status,
      patch.lastSummary !== undefined ? patch.lastSummary : existing.last_summary,
      patch.lastWorkId !== undefined ? patch.lastWorkId : existing.last_work_id,
      now,
      routineId,
    );
    return this.getRoutineById(routineId);
  },

  deleteRoutine(routineId: string): boolean {
    const db = getConnection();
    const info = db.prepare('DELETE FROM bot_routines WHERE routine_id = ?').run(routineId);
    return info.changes > 0;
  },
};
