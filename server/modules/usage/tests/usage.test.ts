import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { createUsageService } from '../usage.service.js';

test('usage service aggregates Claude local transcripts and Codex rate_limits accurately', async () => {
  const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), 'airhelm-usage-test-'));
  try {
    const now = new Date('2026-12-15T12:00:00.000Z');
    const claudeDir = path.join(tmpHome, '.claude', 'projects', 'demo-proj');
    const codexDir = path.join(tmpHome, '.codex', 'sessions', '2026', '12', '15');
    await fsp.mkdir(claudeDir, { recursive: true });
    await fsp.mkdir(codexDir, { recursive: true });

    const claudeSessionFile = path.join(claudeDir, 'sess-1.jsonl');
    await fsp.writeFile(
      claudeSessionFile,
      [
        JSON.stringify({
          timestamp: '2026-12-15T10:00:00.000Z',
          message: {
            usage: {
              input_tokens: 400_000,
              output_tokens: 100_000,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
          },
        }),
        JSON.stringify({
          timestamp: '2026-12-13T10:00:00.000Z',
          message: {
            usage: {
              input_tokens: 500_000,
              output_tokens: 0,
            },
          },
        }),
      ].join('\n'),
    );

    const codexSessionFile = path.join(codexDir, 'rollout-1.jsonl');
    await fsp.writeFile(
      codexSessionFile,
      JSON.stringify({
        timestamp: '2026-12-15T11:30:00.000Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { total_tokens: 123_456 } },
          rate_limits: {
            plan_type: 'Pro',
            primary: {
              used_percent: 42.5,
              window_minutes: 300,
              resets_at: '2026-12-15T15:00:00.000Z',
            },
            secondary: {
              used_percent: 18,
              window_minutes: 10080,
              resets_at: '2026-12-20T00:00:00.000Z',
            },
          },
        },
      }),
    );

    const service = createUsageService({
      getHomeDir: () => tmpHome,
      now: () => now,
      claudeFiveHourTokenBudget: 1_000_000,
      claudeWeeklyTokenBudget: 10_000_000,
      listRecentSessions: () => [
        { provider: 'antigravity', updatedAt: '2026-12-15T11:00:00.000Z' },
        { provider: 'cursor', updatedAt: '2026-12-12T11:00:00.000Z' },
      ],
    });

    const summary = await service.getUsageSummary();
    const claude = summary.providers.find((p) => p.provider === 'claude');
    const codex = summary.providers.find((p) => p.provider === 'codex');
    const antigravity = summary.providers.find((p) => p.provider === 'antigravity');

    assert.ok(claude);
    assert.equal(claude.tokensToday, 500_000);
    assert.equal(claude.tokensWeek, 1_000_000);
    assert.equal(claude.windows[0]?.usedPercent, 50);
    assert.equal(claude.windows[0]?.remainingPercent, 50);
    assert.equal(claude.windows[0]?.resetAt, '2026-12-15T15:00:00.000Z');

    assert.ok(codex);
    assert.equal(codex.source, 'provider-rate-limits');
    assert.equal(codex.planLabel, 'Codex Pro');
    assert.equal(codex.tokensToday, 123_456);
    assert.equal(codex.windows.length, 2);
    assert.equal(codex.windows[0]?.usedPercent, 42.5);
    assert.equal(codex.windows[0]?.remainingPercent, 57.5);
    assert.equal(codex.windows[1]?.usedPercent, 18);

    assert.ok(antigravity);
    assert.equal(antigravity.sessionsToday, 1);
    assert.equal(antigravity.sessionsWeek, 1);
  } finally {
    await fsp.rm(tmpHome, { recursive: true, force: true });
  }
});
