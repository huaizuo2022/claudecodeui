import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection } from '@/modules/database/connection.js';

test('getConnection enables WAL mode, NORMAL synchronous, and 5s busy_timeout for file databases', async () => {
  const originalDbPath = process.env.DATABASE_PATH;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cloudcli-db-conn-'));
  const tempDbPath = path.join(tempDir, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = tempDbPath;

  try {
    const db = getConnection();
    const journalMode = db.pragma('journal_mode', { simple: true });
    const synchronous = db.pragma('synchronous', { simple: true });
    const busyTimeout = db.pragma('busy_timeout', { simple: true });

    assert.equal(journalMode, 'wal');
    assert.equal(synchronous, 1);
    assert.equal(busyTimeout, 5000);
  } finally {
    closeConnection();
    if (originalDbPath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = originalDbPath;
    }
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
