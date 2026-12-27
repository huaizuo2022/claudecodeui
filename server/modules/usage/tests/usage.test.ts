import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { createUsageService, parseAntigravityQuotaOutput } from '../usage.service.js';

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

test('usage service deduplicates Claude message.id rows, excludes subagent session count, and scopes Codex deltas to window', async () => {
  const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), 'airhelm-usage-dedup-test-'));
  try {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const claudeMainDir = path.join(tmpHome, '.claude', 'projects', 'proj-a');
    const claudeSubDir = path.join(claudeMainDir, 'sess-main', 'subagents');
    const codexDir = path.join(tmpHome, '.codex', 'sessions', '2026', '10', '30');
    await fsp.mkdir(claudeSubDir, { recursive: true });
    await fsp.mkdir(codexDir, { recursive: true });

    // Main Claude session emits 3 streaming rows for the same message.id (must NOT be 3x counted).
    await fsp.writeFile(
      path.join(claudeMainDir, 'sess-main.jsonl'),
      [
        JSON.stringify({
          timestamp: '2026-12-27T11:00:00.000Z',
          message: {
            id: 'msg_01',
            usage: { input_tokens: 100_000, output_tokens: 1_000, cache_read_input_tokens: 0 },
          },
        }),
        JSON.stringify({
          timestamp: '2026-12-27T11:00:01.000Z',
          message: {
            id: 'msg_01',
            usage: { input_tokens: 100_000, output_tokens: 5_000, cache_read_input_tokens: 0 },
          },
        }),
        JSON.stringify({
          timestamp: '2026-12-27T11:00:02.000Z',
          message: {
            id: 'msg_01',
            usage: { input_tokens: 100_000, output_tokens: 10_000, cache_read_input_tokens: 0 },
          },
        }),
      ].join('\n'),
    );

    // Subagent file contributes tokens, but should NOT increment sessionsToday/sessionsWeek.
    await fsp.writeFile(
      path.join(claudeSubDir, 'agent-1.jsonl'),
      JSON.stringify({
        timestamp: '2026-12-27T11:10:00.000Z',
        message: {
          id: 'msg_sub_01',
          usage: { input_tokens: 20_000, output_tokens: 5_000, cache_read_input_tokens: 0 },
        },
      }),
    );

    // Long-lived Codex session started 2 months ago with 500M historical cumulative tokens,
    // plus one small turn 2 days ago (repeated twice as duplicate token_count snapshot).
    await fsp.writeFile(
      path.join(codexDir, 'rollout-old.jsonl'),
      [
        JSON.stringify({
          timestamp: '2026-10-30T10:00:00.000Z',
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: { total_tokens: 500_000_000 },
              last_token_usage: { input_tokens: 100_000, cached_input_tokens: 90_000, output_tokens: 1_000 },
            },
          },
        }),
        JSON.stringify({
          timestamp: '2026-12-25T10:00:00.000Z',
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: { total_tokens: 500_050_000 },
              last_token_usage: { input_tokens: 50_000, cached_input_tokens: 40_000, output_tokens: 2_000 },
            },
          },
        }),
        // Duplicate snapshot with identical total_tokens must be ignored.
        JSON.stringify({
          timestamp: '2026-12-25T10:00:01.000Z',
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: { total_tokens: 500_050_000 },
              last_token_usage: { input_tokens: 50_000, cached_input_tokens: 40_000, output_tokens: 2_000 },
            },
          },
        }),
      ].join('\n'),
    );

    const service = createUsageService({
      getHomeDir: () => tmpHome,
      now: () => now,
      claudeFiveHourTokenBudget: 1_000_000,
      claudeWeeklyTokenBudget: 10_000_000,
    });

    const summary = await service.getUsageSummary();
    const claude = summary.providers.find((p) => p.provider === 'claude');
    const codex = summary.providers.find((p) => p.provider === 'codex');

    assert.ok(claude);
    assert.equal(claude.sessionsToday, 1);
    assert.equal(claude.sessionsWeek, 1);
    // 110_000 (deduplicated msg_01) + 25_000 (subagent) = 135_000
    assert.equal(claude.tokensToday, 135_000);
    assert.equal(claude.tokensWeek, 135_000);

    assert.ok(codex);
    assert.equal(codex.sessionsToday, 0);
    assert.equal(codex.sessionsWeek, 1);
    assert.equal(codex.tokensToday, 0);
    // Only the Dec 25 turn counts: nonCached (10_000) + output (2_000) + cached*0.1 (4_000) = 16_000
    assert.equal(codex.tokensWeek, 16_000);
  } finally {
    await fsp.rm(tmpHome, { recursive: true, force: true });
  }
});

test('usage service reads Antigravity transcripts and live quota buckets from agy usage --json', async () => {
  const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), 'airhelm-usage-agy-test-'));
  try {
    const now = new Date('2026-12-27T13:58:00.000Z');
    const cliLogsDir = path.join(
      tmpHome,
      '.gemini',
      'antigravity-cli',
      'brain',
      'conv-cli-1',
      '.system_generated',
      'logs',
    );
    const ideLogsDir = path.join(
      tmpHome,
      '.gemini',
      'antigravity',
      'brain',
      'conv-ide-bg',
      '.system_generated',
      'logs',
    );
    await fsp.mkdir(cliLogsDir, { recursive: true });
    await fsp.mkdir(ideLogsDir, { recursive: true });

    await fsp.writeFile(
      path.join(cliLogsDir, 'transcript.jsonl'),
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          created_at: '2026-12-27T13:00:00Z',
          content: '<USER_REQUEST>hello</USER_REQUEST>',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-27T13:01:00Z',
          input_tokens: 100_000,
          cache_read_tokens: 200_000,
          output_tokens: 5_000,
        }),
      ].join('\n'),
    );

    // Background subagent transcript (no USER_INPUT): tokens count, session count does not inflate.
    await fsp.writeFile(
      path.join(ideLogsDir, 'transcript.jsonl'),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-27T13:10:00Z',
        input_tokens: 10_000,
        cache_read_tokens: 0,
        output_tokens: 2_000,
      }),
    );

    const rawAgyJson = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 0.6956,
                  reset_time: '2026-12-31T04:52:30Z',
                },
                {
                  id: 'gemini-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 0.9205,
                  reset_time: '2026-12-27T17:51:32Z',
                },
              ],
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                {
                  id: '3p-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 0.7532,
                  reset_time: '2027-01-03T13:20:10Z',
                },
                {
                  id: '3p-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 0.5064,
                  reset_time: '2026-12-27T18:20:10Z',
                },
              ],
            },
          ],
        },
      },
    });

    const parsedQuota = parseAntigravityQuotaOutput(rawAgyJson);
    assert.ok(parsedQuota);

    let quotaCalls = 0;
    const service = createUsageService({
      getHomeDir: () => tmpHome,
      now: () => now,
      fetchAntigravityQuota: async () => {
        quotaCalls += 1;
        return parsedQuota;
      },
    });

    const summary = await service.getUsageSummary();
    // Antigravity is the only active provider today so it sorts first.
    assert.equal(summary.providers[0]?.provider, 'antigravity');

    const antigravity = summary.providers[0]!;
    assert.equal(antigravity.source, 'provider-rate-limits');
    assert.equal(antigravity.planLabel, 'Antigravity 订阅额度');
    assert.equal(antigravity.sessionsToday, 1);
    assert.equal(antigravity.sessionsWeek, 1);
    // cli: 100k + 5k + 20k(cache*0.1) = 125k; ide bg: 12k => 137k
    assert.equal(antigravity.tokensToday, 137_000);
    assert.equal(antigravity.tokensWeek, 137_000);
    assert.equal(summary.totalTokensToday, 137_000);

    // 4 quota windows ordered 5h then weekly per group, with unique IDs and canonical first-group IDs.
    assert.equal(antigravity.windows.length, 4);
    assert.equal(antigravity.windows[0]?.id, 'session');
    assert.equal(antigravity.windows[0]?.label, 'Gemini · 5 小时额度');
    assert.equal(antigravity.windows[0]?.remainingPercent, 92.1);
    assert.equal(antigravity.windows[0]?.usedPercent, 7.9);
    assert.equal(antigravity.windows[1]?.id, 'weekly');
    assert.equal(antigravity.windows[1]?.label, 'Gemini · 7 天额度');
    assert.equal(antigravity.windows[1]?.remainingPercent, 69.6);
    assert.equal(antigravity.windows[2]?.id, '3p-5h');
    assert.equal(antigravity.windows[2]?.label, 'Claude/GPT · 5 小时额度');
    assert.equal(antigravity.windows[2]?.remainingPercent, 50.6);
    assert.equal(antigravity.windows[3]?.id, '3p-weekly');
    assert.equal(antigravity.windows[3]?.label, 'Claude/GPT · 7 天额度');
    assert.equal(antigravity.windows[3]?.remainingPercent, 75.3);

    // Second call within TTL hits in-memory quota cache without re-running `agy usage --json`.
    await service.getUsageSummary();
    assert.equal(quotaCalls, 1);
  } finally {
    await fsp.rm(tmpHome, { recursive: true, force: true });
  }
});
