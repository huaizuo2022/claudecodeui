import path from 'node:path';

import Database from 'better-sqlite3';

import { getAntigravityHomeDirs, parseTimestampMillis } from '@/shared/index.js';

type RunningSummary = {
  conversation_id: string;
  title?: string;
  last_user_input_time?: string;
  last_modified_time?: string;
  parent_conversation_id?: string;
  nesting_depth?: number;
  agent_name?: string;
  killed?: number;
};

/** Used by the providers module's sessions service so the running-sessions poll includes turns started in Antigravity's desktop app and CLI. */
export function listBusyAntigravitySessions() {
  const sessions: Array<{ providerSessionId: string; startedAt: number; lastModifiedAt?: number; title?: string }> = [];
  for (const home of getAntigravityHomeDirs()) {
    let db: Database.Database | undefined;
    try {
      // Never block the bridge waiting for an external writer. The next poll retries.
      db = new Database(path.join(home, 'conversation_summaries.db'), {
        readonly: true, fileMustExist: true, timeout: 0,
      });
      // Older releases omit some metadata. Select only known fields, excluding the raw summary blob.
      const columns = db.pragma('table_info(conversation_summaries)') as Array<{ name: string }>;
      const available = new Set(columns.map(({ name }) => name));
      if (!available.has('status') || !available.has('conversation_id')) continue;
      const fields = [
        'conversation_id', 'title', 'last_user_input_time', 'last_modified_time',
        'parent_conversation_id', 'nesting_depth', 'agent_name', 'killed',
      ].filter((name) => available.has(name));
      const rows = db.prepare(`
        SELECT ${fields.join(', ')} FROM conversation_summaries WHERE status = 'CASCADE_RUN_STATUS_RUNNING'
      `).all() as RunningSummary[];
      for (const row of rows) {
        if (!row.conversation_id || row.killed || row.parent_conversation_id?.trim()
          || row.agent_name?.trim() || (row.nesting_depth ?? 0) > 0) continue;

        // ISO parsing keeps Antigravity's year-1 sentinel from being read as 2001.
        const input = parseTimestampMillis(row.last_user_input_time?.replace(' ', 'T'));
        const modified = parseTimestampMillis(row.last_modified_time?.replace(' ', 'T'));
        const title = typeof row.title === 'string' ? row.title.trim() : '';
        sessions.push({
          providerSessionId: row.conversation_id,
          startedAt: input > 0 ? input : modified > 0 ? modified : Date.now(),
          ...(modified > 0 ? { lastModifiedAt: modified } : {}),
          ...(title ? { title } : {}),
        });
      }
    } catch {
      // Either installation may be absent, upgrading, or temporarily locked.
    } finally {
      db?.close();
    }
  }
  return sessions;
}
