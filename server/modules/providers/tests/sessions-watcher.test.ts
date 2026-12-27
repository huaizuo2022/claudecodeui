import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import chokidar from 'chokidar';

import {
  createCoalescedFileSyncQueue,
  createWatcherIgnoredMatcher,
} from '@/modules/providers/services/sessions-watcher.service.js';

test('the ignored matcher skips build output, VCS data, subagents and tool results', () => {
  const root = path.join(os.tmpdir(), 'watch-root');
  const isIgnored = createWatcherIgnoredMatcher(root);

  assert.equal(isIgnored(path.join(root, '-home-me-app', 'abc.jsonl')), false);
  assert.equal(isIgnored(path.join(root, '-home-me-app', 'abc', 'subagents', 'agent-1.jsonl')), true);
  assert.equal(isIgnored(path.join(root, '-home-me-app', 'abc', 'tool-results', 'out.txt')), true);
  assert.equal(isIgnored(path.join(root, 'pkg', 'node_modules', 'dep', 'index.js')), true);
  assert.equal(isIgnored(path.join(root, 'repo', '.git', 'HEAD')), true);
  assert.equal(isIgnored(path.join(root, '-home-me-app', 'abc.jsonl.tmp')), true);
  assert.equal(isIgnored(path.join(root, '-home-me-app', '.DS_Store')), true);
});

test('the ignored matcher never looks above its own root', () => {
  // A home directory under /build or /dist must not hide a whole provider.
  const root = path.join(os.tmpdir(), 'build', 'home', '.claude', 'projects');
  const isIgnored = createWatcherIgnoredMatcher(root);

  assert.equal(isIgnored(root), false);
  assert.equal(isIgnored(path.join(root, '-home-me-app', 'abc.jsonl')), false);
  // Paths outside the root are never judged, whatever their names.
  assert.equal(isIgnored(path.join(root, '..', 'node_modules', 'x.js')), false);
});

test('a child whose name starts with two dots is still inside the root', () => {
  const root = path.join(os.tmpdir(), 'watch-root');
  const isIgnored = createWatcherIgnoredMatcher(root);

  assert.equal(isIgnored(path.join(root, '..archive', 'node_modules', 'x.js')), true);
  assert.equal(isIgnored(path.join(root, '..archive', 'abc.jsonl')), false);
});

test('chokidar reports only session files through the matcher (#1156)', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sessions-watcher-'));
  const files = [
    path.join('-home-me-app', 'abc.jsonl'),
    path.join('-home-me-app', 'abc', 'subagents', 'agent-1.jsonl'),
    path.join('-home-me-app', 'abc', 'tool-results', 'out.txt'),
    path.join('pkg', 'node_modules', 'dep', 'index.js'),
  ];
  for (const file of files) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), '{}\n');
  }

  const watcher = chokidar.watch(root, {
    ignored: createWatcherIgnoredMatcher(root),
    ignoreInitial: false,
    persistent: true,
  });
  const added: string[] = [];
  watcher.on('add', (filePath: string) => {
    added.push(path.relative(root, filePath));
  });

  try {
    await new Promise<void>((resolve, reject) => {
      watcher.once('ready', () => resolve());
      watcher.once('error', reject);
    });
    assert.deepEqual(added, [path.join('-home-me-app', 'abc.jsonl')]);
  } finally {
    await watcher.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('the antigravity ignored matcher watches only transcript files under brain/', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'antigravity-watcher-'));
  const sessionId = '77a97517-b84f-4819-9f09-8eaa77e17204';
  const files = [
    path.join(sessionId, '.system_generated', 'logs', 'transcript_full.jsonl'),
    path.join(sessionId, '.system_generated', 'logs', 'transcript.jsonl'),
    path.join(sessionId, '.system_generated', 'logs', 'chunks', 'transcript_full', '00000000.jsonl'),
    path.join(sessionId, '.system_generated', 'logs', 'media', 'step_1_media_0.jpg'),
    path.join(sessionId, '.system_generated', 'steps', '2', 'output.txt'),
    path.join(sessionId, 'scratch', 'notes.md'),
    path.join(sessionId, '.user_uploaded', 'image.png'),
    path.join('tempmediaStorage', 'preview.png'),
  ];
  for (const file of files) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), '{}\n');
  }

  const watcher = chokidar.watch(root, {
    ignored: createWatcherIgnoredMatcher(root, 'antigravity'),
    ignoreInitial: false,
    persistent: true,
  });
  const added: string[] = [];
  watcher.on('add', (filePath: string) => {
    added.push(path.relative(root, filePath));
  });

  try {
    await new Promise<void>((resolve, reject) => {
      watcher.once('ready', () => resolve());
      watcher.once('error', reject);
    });
    assert.deepEqual(added.sort(), [
      path.join(sessionId, '.system_generated', 'logs', 'transcript.jsonl'),
      path.join(sessionId, '.system_generated', 'logs', 'transcript_full.jsonl'),
    ]);
  } finally {
    await watcher.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('coalesced file sync queue debounces bursts and serializes trailing reruns per file', async () => {
  const scheduled: Array<{ id: number; fn: () => void; delay: number; cleared: boolean }> = [];
  let nextId = 1;
  const scheduler = {
    setTimeout(fn: () => void, delay?: number) {
      const entry = { id: nextId++, fn, delay: delay ?? 0, cleared: false };
      scheduled.push(entry);
      return entry.id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout(handle: ReturnType<typeof setTimeout>) {
      const target = scheduled.find((entry) => entry.id === (handle as unknown as number));
      if (target) target.cleared = true;
    },
  };

  let releaseFirstRun: () => void = () => {};
  const calls: string[] = [];
  const queue = createCoalescedFileSyncQueue(
    async (item) => {
      calls.push(`${item.eventType}:${item.filePath}`);
      if (calls.length === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstRun = resolve;
        });
      }
    },
    () => 1_500,
    scheduler as unknown as { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout },
  );

  // Rapid burst for the same WAL file coalesces into a single scheduled run.
  queue.schedule({ eventType: 'change', provider: 'antigravity', filePath: '/tmp/conversation_summaries.db-wal' });
  queue.schedule({ eventType: 'change', provider: 'antigravity', filePath: '/tmp/conversation_summaries.db-wal' });
  queue.schedule({ eventType: 'change', provider: 'antigravity', filePath: '/tmp/conversation_summaries.db-wal' });

  const activeTimers = scheduled.filter((entry) => !entry.cleared);
  assert.equal(activeTimers.length, 1);
  assert.equal(activeTimers[0]?.delay, 1_500);

  // Fire the first run and trigger more changes while it is still in flight.
  activeTimers[0]?.fn();
  assert.equal(calls.length, 1);
  queue.schedule({ eventType: 'change', provider: 'antigravity', filePath: '/tmp/conversation_summaries.db-wal' });
  queue.schedule({ eventType: 'change', provider: 'antigravity', filePath: '/tmp/conversation_summaries.db-wal' });
  assert.equal(calls.length, 1);

  // Completing the first run schedules one trailing pass.
  releaseFirstRun();
  await new Promise((resolve) => setImmediate(resolve));
  const trailingTimer = scheduled[scheduled.length - 1];
  assert.equal(trailingTimer?.cleared, false);
  trailingTimer?.fn();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 2);

  queue.clear();
});
