import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import { claudeRuntime, mapCliOptionsToSDK, queryClaudeSDK } from '@/modules/providers/list/claude/claude-runtime.provider.js';
import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import type { AnyRecord, ProviderRuntimeContext } from '@/shared/types.js';

// A chat turn's 'default' defers to the user's settings (permissions.defaultMode), so the SDK gets no mode.
test('a chat default leaves the mode to the user settings and allows mid-turn bypass escalation', () => {
  const fromDefault = mapCliOptionsToSDK({ permissionMode: 'default' });
  assert.equal(fromDefault.permissionMode, undefined);
  assert.equal(fromDefault.allowDangerouslySkipPermissions, true);

  const fromEmpty = mapCliOptionsToSDK({});
  assert.equal(fromEmpty.permissionMode, undefined);
  assert.equal(fromEmpty.allowDangerouslySkipPermissions, true);
});

// An Agent API caller that explicitly asked for manual approval must get it, even if the user's settings
// default to bypassPermissions.
test('an explicitly requested default reaches the SDK as manual approval without bypass capability', () => {
  const enforced = mapCliOptionsToSDK({ permissionMode: 'default', enforcePermissionMode: true });
  assert.equal(enforced.permissionMode, 'default');
  assert.equal(enforced.allowDangerouslySkipPermissions, undefined);
});

test('non-default modes pass through either way', () => {
  for (const mode of ['acceptEdits', 'plan', 'bypassPermissions']) {
    assert.equal(mapCliOptionsToSDK({ permissionMode: mode }).permissionMode, mode);
    assert.equal(mapCliOptionsToSDK({ permissionMode: mode, enforcePermissionMode: true }).permissionMode, mode);
  }
  assert.equal(
    mapCliOptionsToSDK({ permissionMode: 'bypassPermissions', enforcePermissionMode: true }).allowDangerouslySkipPermissions,
    true,
  );
  assert.equal(
    mapCliOptionsToSDK({ permissionMode: 'plan', enforcePermissionMode: true }).allowDangerouslySkipPermissions,
    undefined,
  );
});

test('switching to bypassPermissions mid-turn updates the live SDK query and auto-approves pending non-interactive tools', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-live-permission-mode-'));
  const sessionId = `claude-live-mode-${Date.now()}`;
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  const sentEvents: AnyRecord[] = [];
  const appliedModes: string[] = [];

  let releaseTurn!: () => void;
  const turnHold = new Promise<void>((resolve) => {
    releaseTurn = resolve;
  });
  let sdkOptions!: AnyRecord;

  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sid) => sessions.normalizeMessage(raw, sid),
    isProviderInstalled: async () => true,
    createQuery: ({ options }) => {
      sdkOptions = options as AnyRecord;
      return Object.assign(
        (async function* () {
          yield { type: 'system', subtype: 'init', session_id: 'claude-native-live-mode' } as AnyRecord;
          await turnHold;
          yield { type: 'result', subtype: 'success', session_id: 'claude-native-live-mode' } as AnyRecord;
        })(),
        {
          interrupt: async () => {},
          stopTask: async () => {},
          setPermissionMode: async (mode: string) => {
            appliedModes.push(mode);
          },
        },
      );
    },
  };

  try {
    const writer = {
      send: (event: AnyRecord) => {
        sentEvents.push(event);
      },
      userId: null,
    };

    const runPromise = queryClaudeSDK(
      'run a command',
      { sessionId, cwd, permissionMode: 'default' },
      writer as never,
      context,
    );

    // Wait until the live query has been registered and yielded init.
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(sdkOptions.allowDangerouslySkipPermissions, true);

    const canUseTool = sdkOptions.canUseTool as (
      toolName: string,
      input: unknown,
    ) => Promise<{ behavior: string; updatedInput?: unknown }>;

    // Pending Bash prompt + pending AskUserQuestion prompt while in default mode.
    const bashApprovalPromise = canUseTool('Bash', { command: 'ls -la' });
    const questionApprovalPromise = canUseTool('AskUserQuestion', { questions: [] });
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(claudeRuntime.permissions.listPending(sessionId).length, 2);

    // Switch to bypassPermissions mid-turn.
    const updated = await claudeRuntime.setPermissionMode(sessionId, 'bypassPermissions');
    assert.equal(updated, true);
    assert.deepEqual(appliedModes, ['bypassPermissions']);

    // Pending Bash prompt resolves immediately; AskUserQuestion remains pending.
    const bashDecision = await bashApprovalPromise;
    assert.equal(bashDecision.behavior, 'allow');
    assert.equal(claudeRuntime.permissions.listPending(sessionId).length, 1);
    assert.equal(claudeRuntime.permissions.listPending(sessionId)[0]?.toolName, 'AskUserQuestion');
    assert.ok(sentEvents.some((e) => e.kind === 'permission_resolved'));

    // Subsequent Bash tool calls auto-approve immediately without emitting another prompt.
    const promptCountBefore = sentEvents.filter((e) => e.kind === 'permission_request').length;
    const nextBashDecision = await canUseTool('Bash', { command: 'pwd' });
    assert.equal(nextBashDecision.behavior, 'allow');
    assert.equal(sentEvents.filter((e) => e.kind === 'permission_request').length, promptCountBefore);

    // Resolve the interactive question so the run can finish cleanly.
    const remaining = claudeRuntime.permissions.listPending(sessionId)[0];
    assert.ok(remaining);
    claudeRuntime.permissions.resolve(remaining.requestId as string, { allow: true });
    await questionApprovalPromise;

    releaseTurn();
    await runPromise;

    // Once the run completes, setPermissionMode reports no active session.
    assert.equal(await claudeRuntime.setPermissionMode(sessionId, 'default'), false);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
