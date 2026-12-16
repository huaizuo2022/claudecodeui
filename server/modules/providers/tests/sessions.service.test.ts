import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import { chatRunRegistry } from '@/modules/websocket/index.js';
import type { IProvider } from '@/shared/interfaces.js';
import type { BackgroundTaskSummary } from '@/shared/types.js';

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'sessions-service-db-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

test('provider session id returns the mapped native id', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-session-id', 'codex', '/tmp/session-id-copy-project');
    sessionsDb.assignProviderSessionId('app-session-id', 'codex-native-session-id');

    assert.equal(sessionsService.getProviderSessionId('app-session-id'), 'codex-native-session-id');
  });
});

test('app session names use at most four whole words from the initial message', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    const result = sessionsService.createAppSession(
      'codex',
      '/tmp/session-name-project',
      '  supercalifragilisticexpialidocious\nsecond   third fourth fifth  ',
    );

    assert.equal(result.sessionName, 'supercalifragilisticexpialidocious second third fourth');
    assert.equal(
      sessionsDb.getSessionById(result.sessionId)?.custom_name,
      'supercalifragilisticexpialidocious second third fourth',
    );
  });
});

test('app sessions without message text receive a stable fallback name', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    const result = sessionsService.createAppSession('claude', '/tmp/attachment-only-project', '  \n ');

    assert.equal(result.sessionName, 'Untitled Session');
    assert.equal(sessionsDb.getSessionById(result.sessionId)?.custom_name, 'Untitled Session');
  });
});

test('provider session id is unavailable until the provider assigns one', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('pending-app-session', 'claude', '/tmp/session-id-copy-project');

    assert.throws(
      () => sessionsService.getProviderSessionId('pending-app-session'),
      (error: unknown) => {
        const typedError = error as { code?: string; statusCode?: number };
        return typedError.code === 'PROVIDER_SESSION_ID_NOT_AVAILABLE' && typedError.statusCode === 409;
      },
    );
  });
});

test('provider session id reports a missing app session', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    assert.throws(
      () => sessionsService.getProviderSessionId('missing-session'),
      (error: unknown) => {
        const typedError = error as { code?: string; statusCode?: number };
        return typedError.code === 'SESSION_NOT_FOUND' && typedError.statusCode === 404;
      },
    );
  });
});

test('recent sessions map project metadata and preserve database pagination', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createSession(
      'older-session',
      'claude',
      '/tmp/recent-project',
      'Older conversation',
      '2026-08-01T08:00:00.000Z',
      '2026-08-01T09:00:00.000Z',
    );
    sessionsDb.createSession(
      'newer-session',
      'codex',
      '/tmp/recent-project',
      'Newer conversation',
      '2026-08-01T10:00:00.000Z',
      '2026-08-01T11:00:00.000Z',
    );
    projectsDb.updateCustomProjectName('/tmp/recent-project', 'Recent Project');

    const project = projectsDb.getProjectPath('/tmp/recent-project');
    const page = await sessionsService.listRecentSessions(1, 0);

    assert.deepEqual(page, {
      conversations: [{
        sessionId: 'newer-session',
        provider: 'codex',
        projectId: project?.project_id ?? null,
        projectDisplayName: 'Recent Project',
        sessionTitle: 'Newer conversation',
        lastActivity: '2026-08-01T11:00:00.000Z',
        isProjectStarred: false,
        isStarred: false,
      }],
      total: 2,
      hasMore: true,
    });
  });
});

test('session stars are per conversation, not per project', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    // Two conversations of one project: starring either one must leave the
    // other alone. The project star is a separate flag and stays false here.
    sessionsDb.createSession(
      'sibling-one',
      'claude',
      '/tmp/star-scope-project',
      'First conversation',
      '2026-08-01T08:00:00.000Z',
      '2026-08-01T09:00:00.000Z',
    );
    sessionsDb.createSession(
      'sibling-two',
      'claude',
      '/tmp/star-scope-project',
      'Second conversation',
      '2026-08-01T10:00:00.000Z',
      '2026-08-01T11:00:00.000Z',
    );

    assert.deepEqual(sessionsService.toggleSessionStar('sibling-one'), { isStarred: true });

    const page = await sessionsService.listRecentSessions(40, 0);
    const starred = page.conversations
      .filter((conversation) => conversation.isStarred)
      .map((conversation) => conversation.sessionId);
    assert.deepEqual(starred, ['sibling-one']);
    assert.equal(page.conversations.every((c) => c.isProjectStarred === false), true);
  });
});

test('toggling a session star twice returns to unstarred', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createSession(
      'toggle-twice',
      'claude',
      '/tmp/star-toggle-project',
      'Toggle me',
      '2026-08-01T08:00:00.000Z',
      '2026-08-01T09:00:00.000Z',
    );

    assert.deepEqual(sessionsService.toggleSessionStar('toggle-twice'), { isStarred: true });
    assert.deepEqual(sessionsService.toggleSessionStar('toggle-twice'), { isStarred: false });
    assert.equal(sessionsDb.getSessionById('toggle-twice')?.isStarred, 0);
  });
});

test('toggling a star on an unknown session reports SESSION_NOT_FOUND', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    assert.throws(
      () => sessionsService.toggleSessionStar('missing-session'),
      (error: unknown) => {
        const typedError = error as { code?: string; statusCode?: number };
        return typedError.code === 'SESSION_NOT_FOUND' && typedError.statusCode === 404;
      },
    );
  });
});

test('listStarredSessions returns all active starred sessions across providers and hides archived items', {
  concurrency: false,
}, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createSession(
      'old-starred',
      'claude',
      '/tmp/starred-list-a',
      'Old Starred',
      '2026-08-01T08:00:00.000Z',
      '2026-08-01T08:00:00.000Z',
    );
    sessionsDb.createSession(
      'newer-unstarred',
      'codex',
      '/tmp/starred-list-a',
      'Newer Unstarred',
      '2026-08-01T09:00:00.000Z',
      '2026-08-01T09:00:00.000Z',
    );
    sessionsDb.createSession(
      'archived-starred',
      'codex',
      '/tmp/starred-list-a',
      'Archived Starred',
      '2026-08-01T10:00:00.000Z',
      '2026-08-01T10:00:00.000Z',
    );
    sessionsDb.createSession(
      'archived-project-starred',
      'antigravity',
      '/tmp/starred-list-archived',
      'Archived Project Starred',
      '2026-08-01T11:00:00.000Z',
      '2026-08-01T11:00:00.000Z',
    );
    sessionsDb.createSession(
      'newest-starred',
      'antigravity',
      '/tmp/starred-list-b',
      'Newest Starred',
      '2026-08-01T12:00:00.000Z',
      '2026-08-01T12:00:00.000Z',
    );

    sessionsService.toggleSessionStar('old-starred');
    sessionsService.toggleSessionStar('archived-starred');
    sessionsService.toggleSessionStar('archived-project-starred');
    sessionsService.toggleSessionStar('newest-starred');
    sessionsDb.updateSessionIsArchived('archived-starred', true);
    projectsDb.updateProjectIsArchived('/tmp/starred-list-archived', true);

    // Recent page of 1 excludes old-starred, yet listStarredSessions returns every active starred session.
    assert.deepEqual(
      (await sessionsService.listRecentSessions(1, 0)).conversations.map((s) => s.sessionId),
      ['newest-starred'],
    );
    const starred = sessionsService.listStarredSessions();
    assert.deepEqual(
      starred.map((s) => s.sessionId),
      ['newest-starred', 'old-starred'],
    );
    assert.equal(starred.every((s) => s.isStarred), true);
  });
});

test('assignProviderSessionId preserves session star when merging a duplicate row', {
  concurrency: false,
}, async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-session-1', 'codex', '/tmp/star-merge-project', 'App chat');
    sessionsDb.createSession(
      'provider-native-1',
      'codex',
      '/tmp/star-merge-project',
      'Watcher chat',
      '2026-08-01T08:00:00.000Z',
      '2026-08-01T08:00:00.000Z',
      '/tmp/provider-native-1.jsonl',
    );
    sessionsService.toggleSessionStar('provider-native-1');

    sessionsDb.assignProviderSessionId('app-session-1', 'provider-native-1');

    assert.equal(sessionsDb.getSessionById('app-session-1')?.isStarred, 1);
  });
});

test('recent sessions can be narrowed to one provider client', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createSession(
      'claude-session',
      'claude',
      '/tmp/provider-filter-project',
      'Claude conversation',
      '2026-08-01T08:00:00.000Z',
      '2026-08-01T09:00:00.000Z',
    );
    sessionsDb.createSession(
      'codex-session',
      'codex',
      '/tmp/provider-filter-project',
      'Codex conversation',
      '2026-08-01T10:00:00.000Z',
      '2026-08-01T11:00:00.000Z',
    );
    sessionsDb.createSession(
      'cursor-session',
      'cursor',
      '/tmp/provider-filter-project',
      'Cursor conversation',
      '2026-08-01T12:00:00.000Z',
      '2026-08-01T13:00:00.000Z',
    );

    const claudePage = await sessionsService.listRecentSessions(40, 0, 'claude');
    assert.deepEqual(
      claudePage.conversations.map((conversation) => conversation.sessionId),
      ['claude-session'],
    );
    assert.equal(claudePage.total, 1);
    assert.equal(claudePage.hasMore, false);

    // Absent filter keeps every client in the feed.
    const allPage = await sessionsService.listRecentSessions(40, 0);
    assert.equal(allPage.total, 3);
    assert.deepEqual(
      allPage.conversations.map((conversation) => conversation.sessionId),
      ['cursor-session', 'codex-session', 'claude-session'],
    );
  });
});

test('recent sessions can exclude noisy titles by case-insensitive substring', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createSession(
      'cron-session',
      'claude',
      '/tmp/title-filter-project',
      '【每4小时】用户反馈巡检',
      '2026-08-01T10:00:00.000Z',
      '2026-08-01T11:00:00.000Z',
    );
    sessionsDb.createSession(
      'normal-session',
      'claude',
      '/tmp/title-filter-project',
      'Fix checkout flow',
      '2026-08-01T08:00:00.000Z',
      '2026-08-01T09:00:00.000Z',
    );

    const filtered = await sessionsService.listRecentSessions(40, 0, 'claude', ['每4小时']);
    assert.equal(filtered.total, 1);
    assert.equal(filtered.hasMore, false);
    assert.deepEqual(
      filtered.conversations.map((conversation) => conversation.sessionId),
      ['normal-session'],
    );
  });
});

/** One Claude transcript row of user or assistant text, linked by uuid chain. */
function claudeTextRow(
  sessionId: string,
  role: 'user' | 'assistant',
  text: string,
  ordinal: number,
): Record<string, unknown> {
  return {
    type: role,
    uuid: `row-${ordinal}`,
    parentUuid: ordinal === 0 ? null : `row-${ordinal - 1}`,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, ordinal)).toISOString(),
    sessionId,
    message: { role, content: [{ type: 'text', text }] },
  };
}

test('history pages are sliced from the cached full transcript and see appended rows', { concurrency: false }, async () => {
  const transcriptDirectory = await mkdtemp(path.join(os.tmpdir(), 'sessions-service-history-'));
  const sessionId = 'claude-history-cache-session';
  const transcriptPath = path.join(transcriptDirectory, `${sessionId}.jsonl`);

  try {
    await withIsolatedDatabase(async () => {
      const rows = [
        claudeTextRow(sessionId, 'user', 'one', 0),
        claudeTextRow(sessionId, 'assistant', 'reply one', 1),
        claudeTextRow(sessionId, 'user', 'two', 2),
        claudeTextRow(sessionId, 'assistant', 'reply two', 3),
      ];
      await writeFile(transcriptPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
      sessionsDb.createSession(
        sessionId,
        'claude',
        '/tmp/history-cache-project',
        'History cache conversation',
        '2026-01-01T00:00:00.000Z',
        '2026-01-01T00:00:10.000Z',
        transcriptPath,
      );

      const page = await sessionsService.fetchHistory(sessionId, { limit: 2, offset: 0 });
      assert.equal(page.total, 4);
      assert.equal(page.hasMore, true);
      assert.deepEqual(page.messages.map((message) => message.content), ['two', 'reply two']);

      // A row appended after the page was cached must appear on the next read.
      await appendFile(
        transcriptPath,
        `${JSON.stringify(claudeTextRow(sessionId, 'user', 'three', 4))}\n`,
        'utf8',
      );
      const refreshed = await sessionsService.fetchHistory(sessionId, { limit: 2, offset: 0 });
      assert.equal(refreshed.total, 5);
      assert.deepEqual(refreshed.messages.map((message) => message.content), ['reply two', 'three']);

      // An older page keeps the tail-offset contract while served from cache.
      const older = await sessionsService.fetchHistory(sessionId, { limit: 2, offset: 2 });
      assert.deepEqual(older.messages.map((message) => message.content), ['reply one', 'two']);
      assert.equal(older.hasMore, true);
    });
  } finally {
    await rm(transcriptDirectory, { recursive: true, force: true });
  }
});

/**
 * Stands in for the provider registry with one provider per id, each with the
 * runtime given — the seam through which a runtime's background work reaches
 * the running-sessions list without an SDK run behind it.
 */
async function withProviders(
  runtimes: Partial<Record<'claude' | 'codex', IProvider['runtime']>>,
  runTest: () => void | Promise<void>,
): Promise<void> {
  const realListProviders = providerRegistry.listProviders;
  providerRegistry.listProviders = () =>
    Object.entries(runtimes).map(([id, runtime]) => ({ id, runtime }) as IProvider);
  try {
    await runTest();
  } finally {
    providerRegistry.listProviders = realListProviders;
    chatRunRegistry.clearAll();
  }
}

/**
 * Runs `runTest` against a Claude CLI process registry containing exactly
 * `records`, so the running-sessions tests never read the developer's real
 * `~/.claude/sessions`.
 */
async function withClaudeCliRegistry(
  records: Array<Record<string, unknown>>,
  runTest: () => void | Promise<void>,
): Promise<void> {
  const homeDirectory = await mkdtemp(path.join(os.tmpdir(), 'claude-cli-registry-'));
  await mkdir(path.join(homeDirectory, '.claude', 'sessions'), { recursive: true });
  for (const record of records) {
    await writeFile(
      path.join(homeDirectory, '.claude', 'sessions', `${record.pid}.json`),
      JSON.stringify(record),
      'utf8',
    );
  }

  const realHomedir = os.homedir;
  (os as unknown as { homedir: () => string }).homedir = () => homeDirectory;
  try {
    await runTest();
  } finally {
    (os as unknown as { homedir: () => string }).homedir = realHomedir;
    await rm(homeDirectory, { recursive: true, force: true });
  }
}

const task = (taskId: string, startedAt: number): BackgroundTaskSummary => ({
  taskId,
  toolUseId: `toolu_${taskId}`,
  taskType: 'local_agent',
  description: `Task ${taskId}`,
  startedAt,
});

test('running sessions list a session whose background work outlived its turn', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('held-session', 'claude', '/tmp/running-project', 'Held Background Run');
    const project = projectsDb.getProjectPath('/tmp/running-project');
    // The turn ran and completed: the registry still holds the finished run.
    const run = chatRunRegistry.startRun({
      appSessionId: 'held-session', provider: 'claude', providerSessionId: null, connection: null, userId: null,
    });
    assert.ok(run);
    run.writer.send({ kind: 'text', content: 'launched', sessionId: 'held-session', provider: 'claude' });
    run.writer.sendComplete({ exitCode: 0 });
    assert.equal(run.status, 'completed');

    const tasks = [task('late', 2_000), task('early', 1_000)];
    await withClaudeCliRegistry([], async () => await withProviders(
      { claude: { run: async () => undefined, abort: () => false, listBackgroundWork: () => [{ sessionId: 'held-session', tasks }] } },
      async () => {
        assert.deepEqual(await sessionsService.listRunningSessions(), [{
          sessionId: 'held-session',
          provider: 'claude',
          startedAt: 1_000,
          lastSeq: run.lastSeq,
          sessionTitle: 'Held Background Run',
          projectId: project?.project_id,
          projectDisplayName: 'running-project',
          background: true,
          canInterrupt: false,
          tasks,
        }]);
        assert.ok(run.lastSeq > 0, 'the finished run still reports its sequence for replay');
      },
    ));
  });
});

test('running sessions carry their tasks on a chat run that is still going', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('busy-session', 'claude', '/tmp/running-project', 'Busy Task Chat');
    sessionsDb.createAppSession('idle-session', 'codex', '/tmp/running-project');
    const project = projectsDb.getProjectPath('/tmp/running-project');
    const run = chatRunRegistry.startRun({
      appSessionId: 'busy-session', provider: 'claude', providerSessionId: null, connection: null, userId: null,
    });
    assert.ok(run);

    const tasks = [task('agent', 5_000)];
    await withClaudeCliRegistry([], async () => await withProviders(
      {
        claude: { run: async () => undefined, abort: () => false, listBackgroundWork: () => [{ sessionId: 'busy-session', tasks }] },
        // A runtime without background work contributes chat runs alone.
        codex: { run: async () => undefined, abort: () => false },
      },
      async () => {
        const sessions = await sessionsService.listRunningSessions();
        assert.equal(sessions.length, 1, 'a session with a running chat run is listed once');
        assert.deepEqual(sessions[0], {
          sessionId: 'busy-session',
          provider: 'claude',
          startedAt: run.startedAt,
          lastSeq: 0,
          sessionTitle: 'Busy Task Chat',
          projectId: project?.project_id,
          projectDisplayName: 'running-project',
          tasks,
        });
      },
    ));
  });
});

test('running sessions with no background work are the chat runs alone', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('plain-session', 'codex', '/tmp/running-project');
    const project = projectsDb.getProjectPath('/tmp/running-project');
    const run = chatRunRegistry.startRun({
      appSessionId: 'plain-session', provider: 'codex', providerSessionId: null, connection: null, userId: null,
    });
    assert.ok(run);

    await withClaudeCliRegistry([], async () => await withProviders(
      { codex: { run: async () => undefined, abort: () => false } },
      async () => {
        assert.deepEqual(await sessionsService.listRunningSessions(), [{
          sessionId: 'plain-session',
          provider: 'codex',
          startedAt: run.startedAt,
          lastSeq: 0,
          projectId: project?.project_id,
          projectDisplayName: 'running-project',
        }]);
      },
    ));
  });
});

test('running sessions report a turn driven by the Claude CLI', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('cli-session', 'claude', '/tmp/running-project', 'CLI Turn');
    sessionsDb.assignProviderSessionId('cli-session', 'claude-native-1');
    const project = projectsDb.getProjectPath('/tmp/running-project');

    // `process.pid` is the one pid guaranteed to be alive; omitting procStart
    // keeps the fixture portable, since the start-time cross-check is Linux-only.
    await withClaudeCliRegistry(
      [{ pid: process.pid, sessionId: 'claude-native-1', status: 'busy', entrypoint: 'cli', startedAt: 4_000 }],
      async () => await withProviders(
        { claude: { run: async () => undefined, abort: () => false } },
        async () => {
          assert.deepEqual(await sessionsService.listRunningSessions(), [{
            sessionId: 'cli-session',
            provider: 'claude',
            startedAt: 4_000,
            lastSeq: 0,
            sessionTitle: 'CLI Turn',
            projectId: project?.project_id,
            projectDisplayName: 'running-project',
            canInterrupt: false,
            statusText: 'Running in the Claude CLI',
          }]);
        },
      ),
    );
  });
});

test('running sessions ignore registry files a crash left behind', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('stale-session', 'claude', '/tmp/running-project');
    sessionsDb.assignProviderSessionId('stale-session', 'claude-native-stale');

    await withClaudeCliRegistry(
      [
        // The process is gone: signal 0 cannot find this pid.
        { pid: 4_194_302, sessionId: 'claude-native-stale', status: 'busy', startedAt: 1_000 },
        // Alive, but waiting for input rather than producing a response.
        { pid: process.pid, sessionId: 'claude-native-idle', status: 'idle', startedAt: 2_000 },
      ],
      async () => await withProviders(
        { claude: { run: async () => undefined, abort: () => false } },
        async () => {
          assert.deepEqual(await sessionsService.listRunningSessions(), []);
        },
      ),
    );
  });
});

test('a CLI turn does not duplicate a session already running a chat run', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('both-session', 'claude', '/tmp/running-project');
    sessionsDb.assignProviderSessionId('both-session', 'claude-native-both');
    const run = chatRunRegistry.startRun({
      appSessionId: 'both-session', provider: 'claude', providerSessionId: 'claude-native-both', connection: null, userId: null,
    });
    assert.ok(run);

    await withClaudeCliRegistry(
      [{ pid: process.pid, sessionId: 'claude-native-both', status: 'busy', startedAt: 3_000 }],
      async () => await withProviders(
        { claude: { run: async () => undefined, abort: () => false } },
        async () => {
          const sessions = await sessionsService.listRunningSessions();
          assert.equal(sessions.length, 1, 'the chat run already covers this session');
          assert.equal(sessions[0].canInterrupt, undefined, 'the interruptible chat run entry wins');
        },
      ),
    );
  });
});

test('an unreadable registry never fails the running-sessions poll', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('safe-session', 'claude', '/tmp/running-project');
    sessionsDb.assignProviderSessionId('safe-session', 'claude-native-safe');

    await withClaudeCliRegistry(
      [{ pid: process.pid, sessionId: 'claude-native-safe', status: 'busy', startedAt: 5_000 }],
      async () => {
        // A half-written file sits alongside the good one; it must be skipped
        // rather than abort the whole poll.
        await writeFile(path.join(os.homedir(), '.claude', 'sessions', 'broken.json'), '{"pid":', 'utf8');
        await withProviders(
          { claude: { run: async () => undefined, abort: () => false } },
          async () => {
            const sessions = await sessionsService.listRunningSessions();
            assert.deepEqual(sessions.map((session) => session.sessionId), ['safe-session']);
          },
        );
      },
    );
  });
});

test('recent sessions promote active and background runs ahead of idle history ordered by latest running time', {
  concurrency: false,
}, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createSession(
      'idle-newest',
      'claude',
      '/tmp/recent-order-project',
      'Idle newest',
      '2026-08-01T08:00:00.000Z',
      '2026-08-01T12:00:00.000Z',
    );
    sessionsDb.createSession(
      'running-older-cli',
      'claude',
      '/tmp/recent-order-project',
      'CLI older run',
      '2026-08-01T08:00:00.000Z',
      '2026-08-01T10:00:00.000Z',
    );
    sessionsDb.createSession(
      'running-newer-bridge',
      'claude',
      '/tmp/recent-order-project',
      'Bridge resumed run',
      '2026-08-01T08:00:00.000Z',
      '2026-08-01T09:00:00.000Z',
    );
    sessionsDb.createSession(
      'background-session',
      'claude',
      '/tmp/recent-order-project',
      'Background task run',
      '2026-08-01T08:00:00.000Z',
      '2026-08-01T08:30:00.000Z',
    );

    const run = chatRunRegistry.startRun({
      appSessionId: 'running-newer-bridge',
      provider: 'claude',
      providerSessionId: 'running-newer-bridge',
      connection: null,
      userId: null,
    });
    assert.ok(run);

    const cliStartedAt = Date.parse('2026-08-01T10:30:00.000Z');
    const bgTaskStart = Date.parse('2026-08-01T11:00:00.000Z');

    await withClaudeCliRegistry(
      [{ pid: process.pid, sessionId: 'running-older-cli', status: 'busy', startedAt: cliStartedAt }],
      async () => await withProviders(
        {
          claude: {
            run: async () => undefined,
            abort: () => false,
            listBackgroundWork: () => [{ sessionId: 'background-session', tasks: [task('bg-1', bgTaskStart)] }],
          },
        },
        async () => {
          const running = await sessionsService.listRunningSessions();
          assert.deepEqual(
            running.map((entry) => entry.sessionId),
            ['running-newer-bridge', 'running-older-cli', 'background-session'],
          );

          const recent = await sessionsService.listRecentSessions(40, 0, 'claude');
          assert.deepEqual(
            recent.conversations.map((conversation) => conversation.sessionId),
            ['running-newer-bridge', 'running-older-cli', 'background-session', 'idle-newest'],
          );
          assert.equal(recent.conversations[0]?.lastActivity, new Date(run.startedAt).toISOString());
          assert.equal(recent.conversations[1]?.lastActivity, '2026-08-01T10:30:00.000Z');
          assert.equal(recent.conversations[2]?.lastActivity, '2026-08-01T11:00:00.000Z');
        },
      ),
    );
  });
});
