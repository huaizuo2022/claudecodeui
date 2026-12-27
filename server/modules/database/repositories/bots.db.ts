import { getConnection } from '@/modules/database/connection.js';

export type BotGrantLevel = 'read' | 'write' | 'commands' | 'full';

export type BotProjectGrant = {
  projectPath: string;
  level: BotGrantLevel;
};

export type BotLimits = {
  maxConcurrent?: number | null;
  maxDaily?: number | null;
  timeLimitMinutes?: number | null;
};

export type BotRow = {
  bot_id: string;
  name: string;
  description: string;
  avatar_preset: string;
  avatar_palette: string;
  provider: string;
  model: string | null;
  effort: string | null;
  main_session_id: string | null;
  grants_json: string;
  limits_json: string;
  paused: number;
  created_at: string;
  updated_at: string;
};

export type BotWorkStatus = 'running' | 'delivered' | 'merged' | 'discarded' | 'failed';

export type BotDeliveryReport = {
  summary: string;
  filesChanged: string[];
  diffStat: string;
  commitCount: number;
  error?: string | null;
  reportedAt: string;
};

export type BotWorkRunRow = {
  work_id: string;
  bot_id: string;
  session_id: string;
  project_path: string;
  worktree_path: string | null;
  branch_name: string | null;
  grant_level: string;
  title: string;
  prompt: string;
  status: BotWorkStatus;
  delivery_json: string | null;
  created_at: string;
  updated_at: string;
};

/**
 * Persistence layer for Bots and their dispatched work runs.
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

  getBotByMainSessionId(sessionId: string): BotRow | null {
    const db = getConnection();
    const row = db
      .prepare('SELECT * FROM bots WHERE main_session_id = ? LIMIT 1')
      .get(sessionId) as BotRow | undefined;
    return row ?? null;
  },

  createBot(input: {
    botId: string;
    name: string;
    description: string;
    avatarPreset: string;
    avatarPalette: string;
    provider: string;
    model?: string | null;
    effort?: string | null;
    mainSessionId?: string | null;
    grants: BotProjectGrant[];
    limits?: BotLimits;
  }): BotRow {
    const db = getConnection();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO bots (
         bot_id, name, description, avatar_preset, avatar_palette,
         provider, model, effort, main_session_id,
         grants_json, limits_json, paused, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(
      input.botId,
      input.name,
      input.description,
      input.avatarPreset,
      input.avatarPalette,
      input.provider,
      input.model ?? null,
      input.effort ?? null,
      input.mainSessionId ?? null,
      JSON.stringify(input.grants),
      JSON.stringify(input.limits ?? {}),
      now,
      now,
    );
    return this.getBotById(input.botId)!;
  },

  updateBot(
    botId: string,
    patch: Partial<{
      name: string;
      description: string;
      avatarPreset: string;
      avatarPalette: string;
      provider: string;
      model: string | null;
      effort: string | null;
      mainSessionId: string | null;
      grants: BotProjectGrant[];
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
         name = ?,
         description = ?,
         avatar_preset = ?,
         avatar_palette = ?,
         provider = ?,
         model = ?,
         effort = ?,
         main_session_id = ?,
         grants_json = ?,
         limits_json = ?,
         paused = ?,
         updated_at = ?
       WHERE bot_id = ?`,
    ).run(
      patch.name ?? existing.name,
      patch.description ?? existing.description,
      patch.avatarPreset ?? existing.avatar_preset,
      patch.avatarPalette ?? existing.avatar_palette,
      patch.provider ?? existing.provider,
      patch.model !== undefined ? patch.model : existing.model,
      patch.effort !== undefined ? patch.effort : existing.effort,
      patch.mainSessionId !== undefined ? patch.mainSessionId : existing.main_session_id,
      patch.grants !== undefined ? JSON.stringify(patch.grants) : existing.grants_json,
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
    sessionId: string;
    projectPath: string;
    worktreePath?: string | null;
    branchName?: string | null;
    grantLevel: BotGrantLevel;
    title: string;
    prompt: string;
  }): BotWorkRunRow {
    const db = getConnection();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO bot_work_runs (
         work_id, bot_id, session_id, project_path, worktree_path, branch_name,
         grant_level, title, prompt, status, delivery_json, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', NULL, ?, ?)`,
    ).run(
      input.workId,
      input.botId,
      input.sessionId,
      input.projectPath,
      input.worktreePath ?? null,
      input.branchName ?? null,
      input.grantLevel,
      input.title,
      input.prompt,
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

  listWorkRunsByBot(botId: string, limit = 30): BotWorkRunRow[] {
    const db = getConnection();
    return db
      .prepare('SELECT * FROM bot_work_runs WHERE bot_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(botId, limit) as BotWorkRunRow[];
  },

  updateWorkRun(
    workId: string,
    patch: { status?: BotWorkStatus; delivery?: BotDeliveryReport | null },
  ): BotWorkRunRow | null {
    const existing = this.getWorkRunById(workId);
    if (!existing) {
      return null;
    }
    const db = getConnection();
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE bot_work_runs SET status = ?, delivery_json = ?, updated_at = ? WHERE work_id = ?`,
    ).run(
      patch.status ?? existing.status,
      patch.delivery !== undefined ? (patch.delivery ? JSON.stringify(patch.delivery) : null) : existing.delivery_json,
      now,
      workId,
    );
    return this.getWorkRunById(workId);
  },
};
