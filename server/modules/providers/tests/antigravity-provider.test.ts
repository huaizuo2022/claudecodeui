import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import Database from 'better-sqlite3';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import type {
  AcpPermissionRequestParams,
  AcpPromptContentBlock,
  AcpSessionInfo,
  AntigravityAcpClient,
  AntigravityAcpClientOptions,
} from '@/modules/providers/list/antigravity/antigravity-acp.client.js';
import { AntigravityForkProvider } from '@/modules/providers/list/antigravity/antigravity-fork.provider.js';
import { AntigravityMcpProvider } from '@/modules/providers/list/antigravity/antigravity-mcp.provider.js';
import {
  parseAntigravityModelsOutput,
  splitAntigravityModelSlug,
} from '@/modules/providers/list/antigravity/antigravity-models.provider.js';
import {
  createAntigravityRuntime,
  mapPermissionModeToAcpMode,
} from '@/modules/providers/list/antigravity/antigravity-runtime.provider.js';
import {
  AntigravitySessionSynchronizer,
  parseAntigravityWorkspaceUris,
} from '@/modules/providers/list/antigravity/antigravity-session-synchronizer.provider.js';
import {
  AntigravitySessionsProvider,
  mapAntigravityToolCall,
  unwrapAntigravityUserPrompt,
} from '@/modules/providers/list/antigravity/antigravity-sessions.provider.js';
import type { AnyRecord, NormalizedMessage, ProviderRuntimeContext, ProviderRuntimeWriter } from '@/shared/types.js';

test('parseAntigravityModelsOutput groups effort variants weakest-first and keeps standalone models', () => {
  const sample = [
    '\r⠋ Fetching available models...\rgemini-4-neon-high             Gemini 4 Neon (High)',
    'gemini-4-neon-xhigh            Gemini 4 Neon (XHigh)',
    'gemini-4-neon-low              Gemini 4 Neon (Low)',
    'gemini-4-neon-medium           Gemini 4 Neon (Medium)',
    'gemini-pro-orchestrator-neon   Orchestrator (Neon)',
    'claude-opus-5-5-high           Claude Opus 5.5 (High)',
    'claude-opus-5-5-low            Claude Opus 5.5 (Low)',
  ].join('\n');

  const catalog = parseAntigravityModelsOutput(sample);
  assert.ok(catalog);
  assert.equal(catalog.DEFAULT, 'gemini-4-neon');
  assert.equal(catalog.OPTIONS.length, 3);

  assert.deepEqual(catalog.OPTIONS[0], {
    value: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    description: 'Google Antigravity',
    effort: {
      default: 'high',
      values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }],
    },
  });

  assert.deepEqual(catalog.OPTIONS[1], {
    value: 'gemini-pro-orchestrator-neon',
    label: 'Orchestrator (Neon)',
    description: 'Google Antigravity',
  });

  assert.deepEqual(catalog.OPTIONS[2], {
    value: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    description: 'Anthropic via Antigravity',
    effort: {
      default: 'high',
      values: [{ value: 'low' }, { value: 'high' }],
    },
  });

  assert.deepEqual(splitAntigravityModelSlug('gemini-4-neon-xhigh'), {
    baseModel: 'gemini-4-neon',
    effort: 'xhigh',
  });
});

test('AntigravitySessionsProvider normalizes ACP live updates and maps built-in tools', () => {
  const sessions = new AntigravitySessionsProvider();

  const textMsgs = sessions.normalizeMessage(
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello' } },
    'sess-1',
  );
  assert.equal(textMsgs.length, 1);
  assert.equal(textMsgs[0].kind, 'stream_delta');
  assert.equal(textMsgs[0].content, 'Hello');

  const thoughtMsgs = sessions.normalizeMessage(
    { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking...' } },
    'sess-1',
  );
  assert.equal(thoughtMsgs[0].kind, 'thinking');
  assert.equal(thoughtMsgs[0].content, 'Thinking...');

  const toolUseMsgs = sessions.normalizeMessage(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_1',
      name: 'run_command',
      status: 'in_progress',
      rawInput: { CommandLine: 'echo hi', toolSummary: 'Echo hi' },
    },
    'sess-1',
  );
  assert.equal(toolUseMsgs.length, 1);
  assert.equal(toolUseMsgs[0].kind, 'tool_use');
  assert.equal(toolUseMsgs[0].toolName, 'Bash');
  assert.equal((toolUseMsgs[0].toolInput as AnyRecord).command, 'echo hi');

  const toolResultMsgs = sessions.normalizeMessage(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_1',
      name: 'run_command',
      status: 'completed',
      rawOutput: { output: 'hi\n', exit_code: 0 },
    },
    'sess-1',
  );
  assert.equal(toolResultMsgs.length, 1);
  assert.equal(toolResultMsgs[0].kind, 'tool_result');
  assert.equal(toolResultMsgs[0].toolId, 'call_1');
  assert.equal(toolResultMsgs[0].content, 'hi\n');
  assert.equal(toolResultMsgs[0].isError, false);

  const editMapped = mapAntigravityToolCall('edit_file', {
    Path: '/tmp/a.ts',
    Target: 'old',
    Replacement: 'new',
  });
  assert.equal(editMapped.toolName, 'Edit');
  assert.equal((editMapped.toolInput as AnyRecord).file_path, '/tmp/a.ts');
  assert.equal((editMapped.toolInput as AnyRecord).old_string, 'old');
  assert.equal((editMapped.toolInput as AnyRecord).new_string, 'new');
});

test('AntigravitySessionsProvider reads transcript_full.jsonl history with pagination and token usage', async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'antigravity-history-'));
  try {
    const transcriptPath = path.join(tempDir, 'transcript_full.jsonl');
    const lines = [
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-12-03T07:57:10Z',
        content: '<USER_REQUEST>\nRun echo ok\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnow\n</ADDITIONAL_METADATA>',
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-03T07:57:11Z',
        model: 'gemini-4-neon-high',
        input_tokens: 1200,
        cache_read_tokens: 400,
        output_tokens: 80,
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'echo ok' } }],
      }),
      JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        type: 'GENERIC',
        created_at: '2026-12-03T07:57:12Z',
        content: 'ok\n',
      }),
      JSON.stringify({
        step_index: 3,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-03T07:57:13Z',
        model: 'gemini-4-neon-high',
        input_tokens: 1500,
        cache_read_tokens: 600,
        output_tokens: 20,
        content: 'Done!',
      }),
    ];
    await writeFile(transcriptPath, `${lines.join('\n')}\n`, 'utf8');

    const sessions = new AntigravitySessionsProvider();
    const full = await sessions.fetchHistory('app-sess-1', { transcriptPath });

    assert.equal(full.total, 4);
    assert.equal(full.hasMore, false);
    assert.equal(full.messages[0].role, 'user');
    assert.equal(full.messages[0].content, 'Run echo ok');
    assert.equal(full.messages[1].kind, 'tool_use');
    assert.equal(full.messages[1].toolName, 'Bash');
    assert.equal(full.messages[2].kind, 'tool_result');
    assert.equal(full.messages[2].toolId, full.messages[1].toolId);
    assert.equal(full.messages[3].role, 'assistant');
    assert.equal(full.messages[3].content, 'Done!');
    assert.equal((full.tokenUsage as AnyRecord)?.used, 1520);

    const emptyPage = await sessions.fetchHistory('app-sess-1', { transcriptPath, limit: 0 });
    assert.equal(emptyPage.messages.length, 0);
    assert.equal(emptyPage.total, 4);

    const paged = await sessions.fetchHistory('app-sess-1', { transcriptPath, limit: 2, offset: 0 });
    assert.equal(paged.messages.length, 2);
    assert.equal(paged.hasMore, true);
    assert.equal(paged.messages[1].content, 'Done!');

    const unwrapped = unwrapAntigravityUserPrompt('<USER_REQUEST>\nhello\n</USER_REQUEST>');
    assert.equal(unwrapped.text, 'hello');
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test('createAntigravityRuntime runs ACP session, handles interactive permission approval, and emits lifecycle events', async () => {
  const sessions = new AntigravitySessionsProvider();
  const configCalls: Array<{ sessionId: string; configId: string; value: string }> = [];
  let permissionResponse: unknown = null;
  let capturedOptions: AntigravityAcpClientOptions | null = null;
  let closed = false;

  const fakeSessionInfo: AcpSessionInfo = {
    sessionId: 'agy-native-123',
    modes: { currentModeId: 'default' },
    configOptions: [
      {
        id: 'model',
        currentValue: 'gemini-4-neon',
        options: [{ value: 'gemini-4-neon' }, { value: 'gemini-4-carbon' }],
      },
      {
        id: 'thought_level',
        currentValue: 'high',
        options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }],
      },
      {
        id: 'mode',
        currentValue: 'default',
        options: [{ value: 'default' }, { value: 'accept-edits' }, { value: 'auto' }, { value: 'plan' }],
      },
    ],
  };

  const runtime = createAntigravityRuntime({
    createClient: (options) => {
      capturedOptions = options;
      return {
        async initialize() {
          return { protocolVersion: 1 };
        },
        async newSession() {
          return fakeSessionInfo;
        },
        async loadSession() {
          return fakeSessionInfo;
        },
        async setConfigOption(sessionId: string, configId: string, value: string) {
          configCalls.push({ sessionId, configId, value });
          return fakeSessionInfo.configOptions ?? [];
        },
        async prompt(_sessionId: string, _blocks: AcpPromptContentBlock[]) {
          options.onSessionUpdate?.('agy-native-123', {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_perm',
            name: 'run_command',
            status: 'in_progress',
            rawInput: { CommandLine: 'ls -la' },
          });

          const permParams: AcpPermissionRequestParams = {
            sessionId: 'agy-native-123',
            toolCall: {
              toolCallId: 'call_perm',
              name: 'run_command',
              rawInput: { CommandLine: 'ls -la' },
            },
            options: [
              { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
              { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
            ],
          };

          permissionResponse = await options.onPermissionRequest?.(permParams);

          options.onSessionUpdate?.('agy-native-123', {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call_perm',
            name: 'run_command',
            status: 'completed',
            rawOutput: { output: 'file.txt\n', exit_code: 0 },
          });
          options.onSessionUpdate?.('agy-native-123', {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'All set.' },
          });
          return {
            stopReason: 'end_turn',
            usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
          };
        },
        cancelSession() {},
        async close() {
          closed = true;
        },
      } as unknown as AntigravityAcpClient;
    },
  });

  const emitted: NormalizedMessage[] = [];
  let recordedSessionId: string | null = null;
  const writer: ProviderRuntimeWriter = {
    send(payload) {
      const msg = payload as NormalizedMessage;
      emitted.push(msg);
      if (msg.kind === 'permission_request' && msg.requestId) {
        runtime.permissions?.resolve(msg.requestId, { allow: true });
      }
    },
    setSessionId(id) {
      recordedSessionId = id;
    },
  };

  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => 'gemini-4-carbon',
    getProviderModels: async () => ({ OPTIONS: [], DEFAULT: 'gemini-4-neon' }),
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
  };

  await runtime.run(
    'List files',
    {
      sessionId: 'app-1',
      cwd: '/tmp',
      permissionMode: 'acceptEdits',
      effort: 'xhigh',
    },
    writer,
    context,
  );

  assert.equal(recordedSessionId, 'agy-native-123');
  assert.ok(capturedOptions);
  assert.deepEqual(configCalls, [
    { sessionId: 'agy-native-123', configId: 'mode', value: 'accept-edits' },
    { sessionId: 'agy-native-123', configId: 'model', value: 'gemini-4-carbon' },
    { sessionId: 'agy-native-123', configId: 'thought_level', value: 'xhigh' },
  ]);
  assert.deepEqual(permissionResponse, {
    outcome: { outcome: 'selected', optionId: 'allow' },
  });
  assert.equal(closed, true);

  const kinds = emitted.map((msg) => msg.kind);
  assert.ok(kinds.includes('session_created'));
  assert.ok(kinds.includes('tool_use'));
  assert.ok(kinds.includes('permission_request'));
  assert.ok(kinds.includes('permission_resolved'));
  assert.ok(kinds.includes('tool_result'));
  assert.ok(kinds.includes('stream_delta'));
  assert.ok(kinds.includes('stream_end'));
  assert.equal(kinds.filter((kind) => kind === 'complete').length, 1);
  assert.equal(mapPermissionModeToAcpMode('acceptEdits'), 'accept-edits');
  assert.equal(mapPermissionModeToAcpMode('plan'), 'plan');
});

test('AntigravityMcpProvider upserts, lists, and removes project-scoped stdio and http servers', async () => {
  const workspaceDir = await mkdtemp(path.join(os.tmpdir(), 'antigravity-mcp-'));
  try {
    const provider = new AntigravityMcpProvider();

    await provider.upsertServer({
      name: 'local-tool',
      scope: 'project',
      workspacePath: workspaceDir,
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'demo-mcp'],
      cwd: workspaceDir,
    });
    await provider.upsertServer({
      name: 'remote-api',
      scope: 'project',
      workspacePath: workspaceDir,
      transport: 'http',
      url: 'https://example.com/mcp',
      headers: { Authorization: 'Bearer tok' },
    });

    const servers = await provider.listServersForScope('project', { workspacePath: workspaceDir });
    assert.equal(servers.length, 2);

    const stdio = servers.find((s) => s.name === 'local-tool');
    assert.equal(stdio?.transport, 'stdio');
    assert.equal(stdio?.command, 'npx');
    assert.equal(stdio?.cwd, workspaceDir);

    const http = servers.find((s) => s.name === 'remote-api');
    assert.equal(http?.transport, 'http');
    assert.equal(http?.url, 'https://example.com/mcp');

    const removed = await provider.removeServer({
      name: 'local-tool',
      scope: 'project',
      workspacePath: workspaceDir,
    });
    assert.equal(removed.removed, true);
  } finally {
    await rm(workspaceDir, { recursive: true, force: true });
  }
});

async function withIsolatedAntigravityDb(runTest: (tempRoot: string) => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'antigravity-sync-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempRoot, 'auth.db');
  await initializeDatabase();

  try {
    await runTest(tempRoot);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempRoot, { recursive: true, force: true });
  }
}

function createConversationSummariesDb(
  homeDir: string,
  rows: Array<{
    conversationId: string;
    title?: string;
    workspaceUris?: string;
    parentConversationId?: string;
    nestingDepth?: number;
    agentName?: string;
  }>,
  options: { includeAgentNameColumn?: boolean } = {},
): void {
  const includeAgentNameColumn = options.includeAgentNameColumn ?? true;
  const dbPath = path.join(homeDir, 'conversation_summaries.db');
  const db = new Database(dbPath);
  try {
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        workspace_uris TEXT NOT NULL DEFAULT '',
        parent_conversation_id TEXT NOT NULL DEFAULT '',
        nesting_depth INTEGER NOT NULL DEFAULT 0${includeAgentNameColumn ? ",\n        agent_name TEXT NOT NULL DEFAULT ''" : ''}
      );
    `);
    const insert = includeAgentNameColumn
      ? db.prepare(`
        INSERT INTO conversation_summaries (
          conversation_id, title, workspace_uris, parent_conversation_id, nesting_depth, agent_name
        ) VALUES (?, ?, ?, ?, ?, ?)
      `)
      : db.prepare(`
        INSERT INTO conversation_summaries (
          conversation_id, title, workspace_uris, parent_conversation_id, nesting_depth
        ) VALUES (?, ?, ?, ?, ?)
      `);
    for (const row of rows) {
      if (includeAgentNameColumn) {
        insert.run(
          row.conversationId,
          row.title ?? '',
          row.workspaceUris ?? '',
          row.parentConversationId ?? '',
          row.nestingDepth ?? 0,
          row.agentName ?? '',
        );
      } else {
        insert.run(
          row.conversationId,
          row.title ?? '',
          row.workspaceUris ?? '',
          row.parentConversationId ?? '',
          row.nestingDepth ?? 0,
        );
      }
    }
  } finally {
    db.close();
  }
}

async function writeTranscript(homeDir: string, sessionId: string, promptText: string): Promise<string> {
  const logsDir = path.join(homeDir, 'brain', sessionId, '.system_generated', 'logs');
  await mkdir(logsDir, { recursive: true });
  const transcriptPath = path.join(logsDir, 'transcript_full.jsonl');
  const entry = JSON.stringify({
    step_index: 0,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    created_at: '2026-12-08T10:00:00Z',
    content: `<USER_REQUEST>\n${promptText}\n</USER_REQUEST>`,
  });
  await writeFile(transcriptPath, `${entry}\n`, 'utf8');
  return transcriptPath;
}

test('parseAntigravityWorkspaceUris decodes file:// URI arrays and falls back safely', () => {
  const projectDir = path.join(os.tmpdir(), 'my project 中文');
  const fileUri = pathToFileURL(projectDir).href;

  assert.equal(parseAntigravityWorkspaceUris(JSON.stringify([fileUri])), projectDir);
  assert.equal(parseAntigravityWorkspaceUris(fileUri), projectDir);
  assert.equal(parseAntigravityWorkspaceUris('/workspace/plain-path'), '/workspace/plain-path');
  assert.equal(parseAntigravityWorkspaceUris('[]'), undefined);
  assert.equal(parseAntigravityWorkspaceUris(''), undefined);
  assert.equal(parseAntigravityWorkspaceUris(null), undefined);
});

test('AntigravitySessionSynchronizer syncs CLI and desktop homes from conversation_summaries.db, skips subagents, and supports history.jsonl fallback', async () => {
  await withIsolatedAntigravityDb(async (tempRoot) => {
    const cliHome = path.join(tempRoot, 'antigravity-cli');
    const appHome = path.join(tempRoot, 'antigravity');
    const cliWorkspace = path.join(tempRoot, 'ws-cli');
    const appWorkspace = path.join(tempRoot, 'ws-app');
    const legacyWorkspace = path.join(tempRoot, 'ws-legacy');

    await mkdir(cliHome, { recursive: true });
    await mkdir(appHome, { recursive: true });

    const cliSessionId = '11111111-1111-4111-8111-111111111111';
    const legacySessionId = '22222222-2222-4222-8222-222222222222';
    const appSessionId = '33333333-3333-4333-8333-333333333333';
    const subagentSessionId = '44444444-4444-4444-8444-444444444444';

    const cliTranscript = await writeTranscript(cliHome, cliSessionId, 'CLI first prompt');
    await writeTranscript(cliHome, legacySessionId, 'Legacy CLI prompt');
    const appTranscript = await writeTranscript(appHome, appSessionId, 'Desktop first prompt');
    await writeTranscript(appHome, subagentSessionId, 'Internal subagent prompt');

    createConversationSummariesDb(cliHome, [
      {
        conversationId: cliSessionId,
        title: '',
        workspaceUris: JSON.stringify([pathToFileURL(cliWorkspace).href]),
      },
    ]);
    await writeFile(
      path.join(cliHome, 'history.jsonl'),
      `${JSON.stringify({ conversationId: legacySessionId, workspace: legacyWorkspace, display: 'Legacy Display' })}\n`,
      'utf8',
    );
    createConversationSummariesDb(appHome, [
      {
        conversationId: appSessionId,
        title: 'Desktop Summary Title',
        workspaceUris: JSON.stringify([pathToFileURL(appWorkspace).href]),
      },
      {
        conversationId: subagentSessionId,
        title: 'Subagent',
        workspaceUris: JSON.stringify([pathToFileURL(appWorkspace).href]),
        parentConversationId: appSessionId,
        nestingDepth: 1,
      },
    ]);

    const synchronizer = new AntigravitySessionSynchronizer([cliHome, appHome]);
    // Pass a future `since` to verify unindexed sessions are still backfilled on startup.
    const processed = await synchronizer.synchronize(new Date(Date.now() + 60_000));
    assert.equal(processed, 3);

    const cliRow = sessionsDb.getSessionById(cliSessionId);
    assert.equal(cliRow?.project_path, cliWorkspace);
    assert.equal(cliRow?.custom_name, 'CLI first prompt');
    assert.equal(cliRow?.jsonl_path, cliTranscript);

    const legacyRow = sessionsDb.getSessionById(legacySessionId);
    assert.equal(legacyRow?.project_path, legacyWorkspace);
    assert.equal(legacyRow?.custom_name, 'Legacy CLI prompt');

    const appRow = sessionsDb.getSessionById(appSessionId);
    assert.equal(appRow?.project_path, appWorkspace);
    assert.equal(appRow?.custom_name, 'Desktop Summary Title');
    assert.equal(appRow?.jsonl_path, appTranscript);

    assert.equal(sessionsDb.getSessionById(subagentSessionId), null);

    // Subsequent scan with future `since` skips unchanged already-indexed sessions.
    const secondPass = await synchronizer.synchronize(new Date(Date.now() + 60_000));
    assert.equal(secondPass, 0);

    // Live file-watcher sync indexes a newly created desktop session in real time.
    const liveSessionId = '55555555-5555-4555-8555-555555555555';
    const liveTranscript = await writeTranscript(appHome, liveSessionId, 'Live desktop prompt');
    const compactTranscript = path.join(path.dirname(liveTranscript), 'transcript.jsonl');
    await writeFile(compactTranscript, '{}\n', 'utf8');
    const appDb = new Database(path.join(appHome, 'conversation_summaries.db'));
    try {
      appDb.prepare(`
        INSERT INTO conversation_summaries (conversation_id, title, workspace_uris, parent_conversation_id, nesting_depth)
        VALUES (?, ?, ?, '', 0)
      `).run(liveSessionId, 'Live Desktop Session', JSON.stringify([pathToFileURL(appWorkspace).href]));
    } finally {
      appDb.close();
    }

    assert.equal(await synchronizer.synchronizeFile(compactTranscript), null);
    const liveIndexedId = await synchronizer.synchronizeFile(liveTranscript);
    assert.equal(liveIndexedId, liveSessionId);
    assert.equal(sessionsDb.getSessionById(liveSessionId)?.custom_name, 'Live Desktop Session');
  });
});

test('AntigravitySessionSynchronizer skips and prunes run_workflow subagents identified only by agent_name, and stays compatible with legacy summary schemas', async () => {
  await withIsolatedAntigravityDb(async (tempRoot) => {
    const appHome = path.join(tempRoot, 'antigravity');
    const legacyHome = path.join(tempRoot, 'antigravity-legacy');
    const workspace = path.join(tempRoot, 'ws-app');

    await mkdir(appHome, { recursive: true });
    await mkdir(legacyHome, { recursive: true });

    const mainSessionId = '66666666-6666-4666-8666-666666666666';
    const workflowWorkerId = '77777777-7777-4777-8777-777777777777';
    const liveWorkerId = '88888888-8888-4888-8888-888888888888';
    const legacyMainId = '99999999-9999-4999-8999-999999999999';

    await writeTranscript(appHome, mainSessionId, 'Main conversation');
    const workerTranscript = await writeTranscript(appHome, workflowWorkerId, 'Edit the reference image at /tmp/a.jpg');
    const liveWorkerTranscript = await writeTranscript(appHome, liveWorkerId, 'Edit the reference image at /tmp/b.jpg');
    await writeTranscript(legacyHome, legacyMainId, 'Legacy schema conversation');

    // Simulate a previously leaked workflow worker already stored in sessionsDb.
    sessionsDb.createSession(
      workflowWorkerId,
      'antigravity',
      workspace,
      'Edit the reference image at /tmp/a.jpg',
      undefined,
      undefined,
      workerTranscript,
    );
    assert.ok(sessionsDb.getSessionById(workflowWorkerId));

    createConversationSummariesDb(appHome, [
      {
        conversationId: mainSessionId,
        title: 'Main Session',
        workspaceUris: JSON.stringify([pathToFileURL(workspace).href]),
        agentName: '',
      },
      {
        conversationId: workflowWorkerId,
        title: '',
        workspaceUris: JSON.stringify([pathToFileURL(workspace).href]),
        parentConversationId: '',
        nestingDepth: 0,
        agentName: 'image-generator',
      },
      {
        conversationId: liveWorkerId,
        title: '',
        workspaceUris: JSON.stringify([pathToFileURL(workspace).href]),
        parentConversationId: '',
        nestingDepth: 0,
        agentName: 'self',
      },
    ]);

    createConversationSummariesDb(
      legacyHome,
      [
        {
          conversationId: legacyMainId,
          title: 'Legacy Schema Session',
          workspaceUris: JSON.stringify([pathToFileURL(workspace).href]),
        },
      ],
      { includeAgentNameColumn: false },
    );

    const synchronizer = new AntigravitySessionSynchronizer([appHome, legacyHome]);
    const processed = await synchronizer.synchronize();
    assert.equal(processed, 2);

    assert.equal(sessionsDb.getSessionById(mainSessionId)?.custom_name, 'Main Session');
    assert.equal(sessionsDb.getSessionById(legacyMainId)?.custom_name, 'Legacy Schema Session');
    assert.equal(sessionsDb.getSessionById(workflowWorkerId), null);
    assert.equal(sessionsDb.getSessionById(liveWorkerId), null);

    // Live file watcher also ignores and prunes agent_name-only workers.
    sessionsDb.createSession(
      liveWorkerId,
      'antigravity',
      workspace,
      'Edit the reference image at /tmp/b.jpg',
      undefined,
      undefined,
      liveWorkerTranscript,
    );
    assert.equal(await synchronizer.synchronizeFile(liveWorkerTranscript), null);
    assert.equal(sessionsDb.getSessionById(liveWorkerId), null);
  });
});

test('createAntigravityRuntime reuses pooled ACP process across turns, respawns on bypass change, and supports session-wide allow', async () => {
  const sessions = new AntigravitySessionsProvider();
  const createdExtraArgs: string[][] = [];
  let initializeCount = 0;
  let newSessionCount = 0;
  let loadSessionCount = 0;
  let promptCount = 0;
  let closeCount = 0;

  const runtime = createAntigravityRuntime({
    idleSessionTtlMs: 60_000,
    createClient: (options) => {
      createdExtraArgs.push(options.extraArgs ?? []);
      let handlers = {
        onSessionUpdate: options.onSessionUpdate,
        onPermissionRequest: options.onPermissionRequest,
        onClose: options.onClose,
      };
      let closed = false;
      return {
        isClosed: () => closed,
        setHandlers: (next: typeof handlers) => {
          handlers = { ...next };
        },
        async initialize() {
          initializeCount += 1;
          return { protocolVersion: 1 };
        },
        async newSession() {
          newSessionCount += 1;
          return { sessionId: 'agy-pool-1', configOptions: [] };
        },
        async loadSession() {
          loadSessionCount += 1;
          return { sessionId: 'agy-pool-1', configOptions: [] };
        },
        async setConfigOption() {
          return [];
        },
        async prompt() {
          promptCount += 1;
          const permRes = await handlers.onPermissionRequest?.({
            sessionId: 'agy-pool-1',
            toolCall: {
              toolCallId: `call_${promptCount}`,
              name: promptCount === 1 ? 'run_command' : 'edit_file',
              rawInput: promptCount === 1 ? { CommandLine: 'ls' } : { Path: '/tmp/a.ts' },
            },
            options: [
              { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
              { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
            ],
          });
          assert.deepEqual(permRes, { outcome: { outcome: 'selected', optionId: 'allow' } });
          handlers.onSessionUpdate?.('agy-pool-1', {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `Reply ${promptCount}` },
          });
          return { stopReason: 'end_turn' };
        },
        cancelSession() {},
        async close() {
          if (!closed) {
            closed = true;
            closeCount += 1;
          }
        },
      } as unknown as AntigravityAcpClient;
    },
  });

  const permissionRequests: string[] = [];
  const makeWriter = (): ProviderRuntimeWriter => ({
    send(payload) {
      const msg = payload as NormalizedMessage;
      if (msg.kind === 'permission_request' && msg.requestId) {
        permissionRequests.push(msg.toolName ?? '');
        runtime.permissions?.resolve(msg.requestId, { allow: true, rememberEntry: '*' });
      }
    },
  });

  let storedProviderId: string | null = null;
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => storedProviderId,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => ({ OPTIONS: [], DEFAULT: 'gemini-4-neon' }),
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
  };

  // Turn 1: spawns fresh process, prompts once for permission and remembers '*' for session.
  await runtime.run('Turn 1', { sessionId: 'app-pool-1', cwd: '/tmp', permissionMode: 'default' }, makeWriter(), context);
  storedProviderId = 'agy-pool-1';

  // Turn 2: reuses the SAME live ACP process (no re-initialize, no loadSession) and auto-approves different tool via '*'.
  await runtime.run('Turn 2', { sessionId: 'app-pool-1', cwd: '/tmp', permissionMode: 'default' }, makeWriter(), context);

  assert.equal(createdExtraArgs.length, 1);
  assert.equal(initializeCount, 1);
  assert.equal(newSessionCount, 1);
  assert.equal(loadSessionCount, 0);
  assert.equal(promptCount, 2);
  assert.equal(closeCount, 0);
  assert.deepEqual(permissionRequests, ['Bash']);

  // Turn 3: switching to bypassPermissions evicts old process and spawns a new one with --dangerously-skip-permissions.
  await runtime.run('Turn 3', { sessionId: 'app-pool-1', cwd: '/tmp', permissionMode: 'bypassPermissions' }, makeWriter(), context);
  assert.equal(createdExtraArgs.length, 2);
  assert.deepEqual(createdExtraArgs[1], ['--dangerously-skip-permissions']);
  assert.equal(closeCount, 1);
  assert.equal(loadSessionCount, 1);
});

test('createAntigravityRuntime retries transient 404 mid-turn and zero-output process crashes automatically', async () => {
  const sessions = new AntigravitySessionsProvider();
  let spawnCount = 0;
  const promptsReceived: string[] = [];

  const runtime = createAntigravityRuntime({
    idleSessionTtlMs: 0,
    notFoundRetryDelaysMs: [1, 1],
    poisonRetryBackoffMs: [1, 1],
    createClient: (options) => {
      spawnCount += 1;
      const attemptSpawn = spawnCount;
      let handlers = {
        onSessionUpdate: options.onSessionUpdate,
        onPermissionRequest: options.onPermissionRequest,
        onClose: options.onClose,
      };
      let closed = false;
      let callsOnClient = 0;
      return {
        isClosed: () => closed,
        setHandlers: (next: typeof handlers) => {
          handlers = { ...next };
        },
        async initialize() {
          return { protocolVersion: 1 };
        },
        async newSession() {
          return { sessionId: 'agy-retry-1', configOptions: [] };
        },
        async loadSession() {
          return { sessionId: 'agy-retry-1', configOptions: [] };
        },
        async setConfigOption() {
          return [];
        },
        async prompt(_sid: string, blocks: AcpPromptContentBlock[]) {
          callsOnClient += 1;
          const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
          promptsReceived.push(text);
          if (attemptSpawn === 1) {
            // Zero-output crash on first spawned process -> should evict & respawn.
            throw new Error('Antigravity ACP server exited with code 2');
          }
          if (attemptSpawn === 2 && callsOnClient === 1) {
            // Mid-turn transient 404 after emitting partial progress -> should send continuation prompt.
            handlers.onSessionUpdate?.('agy-retry-1', {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'Part 1 ' },
            });
            throw new Error('NOT_FOUND (code 404): Requested entity was not found.');
          }
          handlers.onSessionUpdate?.('agy-retry-1', {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Part 2 done.' },
          });
          return { stopReason: 'end_turn' };
        },
        cancelSession() {},
        async close() {
          closed = true;
        },
      } as unknown as AntigravityAcpClient;
    },
  });

  const emitted: NormalizedMessage[] = [];
  const writer: ProviderRuntimeWriter = {
    send(payload) {
      emitted.push(payload as NormalizedMessage);
    },
  };
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => 'agy-retry-1',
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => ({ OPTIONS: [], DEFAULT: 'gemini-4-neon' }),
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
  };

  await runtime.run('Do the task', { sessionId: 'app-retry-1', cwd: '/tmp' }, writer, context);

  assert.equal(spawnCount, 2);
  assert.equal(promptsReceived.length, 3);
  assert.equal(promptsReceived[0], 'Do the task');
  assert.equal(promptsReceived[1], 'Do the task');
  assert.match(promptsReceived[2], /transient 404 error\. Continue from where you left off/i);
  assert.equal(emitted.filter((m) => m.kind === 'error').length, 0);
  assert.equal(emitted.filter((m) => m.kind === 'complete').length, 1);
});

test('AntigravitySessionSynchronizer syncs renames from conversation_summaries.db without clobbering newer Airhelm renames', async () => {
  await withIsolatedAntigravityDb(async (tempRoot) => {
    const agyHome = path.join(tempRoot, 'antigravity');
    const workspace = path.join(tempRoot, 'proj-rename');
    const sessionId = 'aaaa1111-bbbb-2222-cccc-333344445555';
    const transcriptDir = path.join(agyHome, 'brain', sessionId, '.system_generated', 'logs');
    await mkdir(transcriptDir, { recursive: true });
    await mkdir(workspace, { recursive: true });
    await writeFile(
      path.join(transcriptDir, 'transcript_full.jsonl'),
      `${JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-12-18T01:00:00Z',
        content: '<USER_REQUEST>\nInitial question\n</USER_REQUEST>',
      })}\n`,
      'utf8',
    );

    createConversationSummariesDb(agyHome, [
      {
        conversationId: sessionId,
        title: 'Original Antigravity Title',
        workspaceUris: JSON.stringify([pathToFileURL(workspace).href]),
      },
    ]);

    const synchronizer = new AntigravitySessionSynchronizer([agyHome]);
    await synchronizer.synchronize();
    assert.equal(sessionsDb.getSessionById(sessionId)?.custom_name, 'Original Antigravity Title');
    assert.equal(sessionsDb.getSessionById(sessionId)?.provider_title, 'Original Antigravity Title');

    // User renames the session in Antigravity -> conversation_summaries.db changes without touching transcript_full.jsonl.
    const dbPath = path.join(agyHome, 'conversation_summaries.db');
    const db = new Database(dbPath);
    try {
      db.prepare('UPDATE conversation_summaries SET title = ? WHERE conversation_id = ?')
        .run('Renamed In Antigravity', sessionId);
    } finally {
      db.close();
    }

    const updatedIds = await synchronizer.synchronizeFileBatch(dbPath);
    assert.deepEqual(updatedIds, [sessionId]);
    assert.equal(sessionsDb.getSessionById(sessionId)?.custom_name, 'Renamed In Antigravity');
    assert.equal(sessionsDb.getSessionById(sessionId)?.provider_title, 'Renamed In Antigravity');

    // User manually renames the session inside Airhelm -> repeated summary DB sync with same provider title must keep Airhelm's name.
    sessionsDb.updateSessionCustomName(sessionId, 'Renamed In Airhelm');
    const noOpIds = await synchronizer.synchronizeFileBatch(dbPath);
    assert.deepEqual(noOpIds, []);
    assert.equal(sessionsDb.getSessionById(sessionId)?.custom_name, 'Renamed In Airhelm');

    // A subsequent NEW rename in Antigravity updates Airhelm again.
    const db2 = new Database(dbPath);
    try {
      db2.prepare('UPDATE conversation_summaries SET title = ? WHERE conversation_id = ?')
        .run('Renamed Again In Antigravity', sessionId);
    } finally {
      db2.close();
    }
    const updatedAgain = await synchronizer.synchronizeFileBatch(`${dbPath}-wal`);
    assert.deepEqual(updatedAgain, [sessionId]);
    assert.equal(sessionsDb.getSessionById(sessionId)?.custom_name, 'Renamed Again In Antigravity');
  });
});

test('AntigravityForkProvider invokes ACP session/fork with app-data-dir and returns forked transcript path', async () => {
  let capturedArgs: string[] | undefined;
  let capturedAnchor: string | undefined;
  let closed = false;

  const forkProvider = new AntigravityForkProvider({
    createClient: (options) => {
      capturedArgs = options.extraArgs;
      return {
        async initialize() {
          return { protocolVersion: 1 };
        },
        async forkSession(_sid: string, _cwd: string, opts?: { upToAnchorId?: string }) {
          capturedAnchor = opts?.upToAnchorId;
          return { sessionId: 'forked-agy-999' };
        },
        async close() {
          closed = true;
        },
      } as unknown as AntigravityAcpClient;
    },
  });

  const sourcePath = path.join(os.homedir(), '.gemini', 'antigravity', 'brain', 'orig-1', '.system_generated', 'logs', 'transcript_full.jsonl');
  const forked = await forkProvider.forkSession({
    providerSessionId: 'orig-1',
    jsonlPath: sourcePath,
    projectPath: '/tmp',
    upToAnchorId: 'step-42',
  });

  assert.deepEqual(capturedArgs, ['--app-data-dir', 'antigravity']);
  assert.equal(capturedAnchor, 'step-42');
  assert.equal(forked.providerSessionId, 'forked-agy-999');
  assert.match(forked.jsonlPath, /forked-agy-999\/\.system_generated\/logs\/transcript_full\.jsonl$/);
  assert.equal(closed, true);
});

test('createAntigravityRuntime multiplexes concurrent sessions on one shared ACP worker and isolates abort', async () => {
  const sessions = new AntigravitySessionsProvider();
  let spawnCount = 0;
  let initializeCount = 0;
  let newSessionCount = 0;
  let loadSessionCount = 0;
  let closeCount = 0;
  const cancelledIds: string[] = [];

  type FakeSessionHandler = {
    onSessionUpdate?: (sessionId: string | null, update: AnyRecord) => void;
    onPermissionRequest?: AntigravityAcpClientOptions['onPermissionRequest'];
  };

  const sessionResolvers = new Map<string, () => void>();
  const runtime = createAntigravityRuntime({
    idleSessionTtlMs: 60_000,
    createClient: () => {
      spawnCount += 1;
      let closed = false;
      const handlersBySession = new Map<string, FakeSessionHandler>();
      const closeListeners = new Set<(error: Error) => void>();

      return {
        isClosed: () => closed,
        setHandlers() {},
        registerSessionHandlers(sessionId: string, handlers: FakeSessionHandler) {
          handlersBySession.set(sessionId, handlers);
          return () => {
            if (handlersBySession.get(sessionId) === handlers) {
              handlersBySession.delete(sessionId);
            }
          };
        },
        addCloseListener(listener: (error: Error) => void) {
          closeListeners.add(listener);
          return () => {
            closeListeners.delete(listener);
          };
        },
        async initialize() {
          initializeCount += 1;
          // Small delay so concurrent callers test single-flight worker init.
          await new Promise((resolve) => setTimeout(resolve, 10));
          return { protocolVersion: 1 };
        },
        async newSession(cwd: string) {
          newSessionCount += 1;
          return { sessionId: `shared-sess-${newSessionCount}-${path.basename(cwd)}`, configOptions: [] };
        },
        async loadSession(sessionId: string) {
          loadSessionCount += 1;
          return { sessionId, configOptions: [] };
        },
        async setConfigOption() {
          return [];
        },
        async prompt(sessionId: string, blocks: AcpPromptContentBlock[]) {
          const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
          if (text === 'WAIT_AND_CANCEL') {
            await new Promise<void>((resolve) => {
              sessionResolvers.set(sessionId, resolve);
            });
            return { stopReason: 'cancelled' };
          }
          handlersBySession.get(sessionId)?.onSessionUpdate?.(sessionId, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `Echo:${text}` },
          });
          return { stopReason: 'end_turn' };
        },
        cancelSession(sessionId: string) {
          cancelledIds.push(sessionId);
          sessionResolvers.get(sessionId)?.();
          sessionResolvers.delete(sessionId);
        },
        async close() {
          if (!closed) {
            closed = true;
            closeCount += 1;
            for (const listener of Array.from(closeListeners)) {
              listener(new Error('closed'));
            }
            closeListeners.clear();
          }
        },
      } as unknown as AntigravityAcpClient;
    },
  });

  const makeContext = (providerIdRef: { current: string | null }): ProviderRuntimeContext => ({
    resolveProviderSessionId: () => providerIdRef.current,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => ({ OPTIONS: [], DEFAULT: 'gemini-4-neon' }),
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
  });

  const deltasA: string[] = [];
  const deltasB: string[] = [];
  const providerIdA = { current: null as string | null };
  const providerIdB = { current: null as string | null };

  // Two distinct sessions in different workspaces run concurrently on ONE shared ACP process.
  await Promise.all([
    runtime.run(
      'ALPHA',
      { sessionId: 'app-shared-a', cwd: '/tmp/ws-a', permissionMode: 'bypassPermissions' },
      {
        send(payload) {
          const msg = payload as NormalizedMessage;
          if (msg.kind === 'stream_delta' && msg.content) deltasA.push(msg.content);
        },
        setSessionId(id) {
          providerIdA.current = id;
        },
      },
      makeContext(providerIdA),
    ),
    runtime.run(
      'BETA',
      { sessionId: 'app-shared-b', cwd: '/tmp/ws-b', permissionMode: 'bypassPermissions' },
      {
        send(payload) {
          const msg = payload as NormalizedMessage;
          if (msg.kind === 'stream_delta' && msg.content) deltasB.push(msg.content);
        },
        setSessionId(id) {
          providerIdB.current = id;
        },
      },
      makeContext(providerIdB),
    ),
  ]);

  assert.equal(spawnCount, 1);
  assert.equal(initializeCount, 1);
  assert.equal(newSessionCount, 2);
  assert.equal(loadSessionCount, 0);
  assert.equal(closeCount, 0);
  assert.deepEqual(deltasA, ['Echo:ALPHA']);
  assert.deepEqual(deltasB, ['Echo:BETA']);

  // Second turn on session A reuses its cached session entry without calling loadSession/newSession.
  deltasA.length = 0;
  await runtime.run(
    'ALPHA-2',
    { sessionId: 'app-shared-a', cwd: '/tmp/ws-a', permissionMode: 'bypassPermissions' },
    {
      send(payload) {
        const msg = payload as NormalizedMessage;
        if (msg.kind === 'stream_delta' && msg.content) deltasA.push(msg.content);
      },
    },
    makeContext(providerIdA),
  );
  assert.equal(spawnCount, 1);
  assert.equal(newSessionCount, 2);
  assert.equal(loadSessionCount, 0);
  assert.deepEqual(deltasA, ['Echo:ALPHA-2']);

  // Aborting session A sends session/cancel without killing the shared process or affecting session B.
  const waitingTurnA = runtime.run(
    'WAIT_AND_CANCEL',
    { sessionId: 'app-shared-a', cwd: '/tmp/ws-a', permissionMode: 'bypassPermissions' },
    { send() {} },
    makeContext(providerIdA),
  );
  // Wait briefly until session A enters prompt().
  await new Promise((resolve) => setTimeout(resolve, 15));
  const aborted = await runtime.abort('app-shared-a');
  await waitingTurnA;
  assert.equal(aborted, true);
  assert.deepEqual(cancelledIds, [providerIdA.current]);
  assert.equal(closeCount, 0);

  // Session B still runs cleanly on the exact same shared worker.
  deltasB.length = 0;
  await runtime.run(
    'BETA-2',
    { sessionId: 'app-shared-b', cwd: '/tmp/ws-b', permissionMode: 'bypassPermissions' },
    {
      send(payload) {
        const msg = payload as NormalizedMessage;
        if (msg.kind === 'stream_delta' && msg.content) deltasB.push(msg.content);
      },
    },
    makeContext(providerIdB),
  );
  assert.equal(spawnCount, 1);
  assert.equal(closeCount, 0);
  assert.deepEqual(deltasB, ['Echo:BETA-2']);
});

test('AntigravitySessionsProvider normalizes update_steps and ACP plan updates to TodoWrite', async () => {
  const sessions = new AntigravitySessionsProvider();

  const mapped = mapAntigravityToolCall('update_steps', {
    steps: [
      { title: 'Inspect files', status: 'done' },
      { title: 'Implement fix', status: 'in_progress' },
      { title: 'Run tests', status: 'pending' },
      { title: 'Optional check', status: 'skipped' },
      { title: 'Broken step', status: 'failed' },
    ],
  });
  assert.equal(mapped.toolName, 'TodoWrite');
  assert.deepEqual(mapped.toolInput, {
    todos: [
      { content: 'Inspect files', status: 'completed' },
      { content: 'Implement fix', status: 'in_progress' },
      { content: 'Run tests', status: 'pending' },
      { content: 'Optional check', status: 'completed' },
      { content: 'Broken step', status: 'failed' },
    ],
  });

  const liveDirect = sessions.normalizeMessage(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'steps-1',
      name: 'update_steps',
      rawInput: { steps: [{ title: 'Step 1', status: 'in_progress' }] },
    },
    'sess-p',
  );
  assert.equal(liveDirect.length, 1);
  assert.equal(liveDirect[0].kind, 'tool_use');
  assert.equal(liveDirect[0].toolName, 'TodoWrite');
  assert.equal(liveDirect[0].toolResult?.content, 'Steps updated');

  // Empty start shell is suppressed until follow-up carries steps.
  const emptyStart = sessions.normalizeMessage(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'steps-2',
      name: 'update_steps',
      rawInput: {},
    },
    'sess-p',
  );
  assert.deepEqual(emptyStart, []);

  const followUpSteps = sessions.normalizeMessage(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'steps-2',
      name: 'update_steps',
      rawInput: { steps: [{ title: 'Step A', status: 'done' }, { title: 'Step B', status: 'pending' }] },
    },
    'sess-p',
  );
  assert.equal(followUpSteps.length, 1);
  assert.equal(followUpSteps[0].toolName, 'TodoWrite');
  assert.equal(followUpSteps[0].id, 'steps-2:use');

  const acpPlan = sessions.normalizeMessage(
    {
      sessionUpdate: 'plan',
      entries: [
        { content: 'Read code', status: 'completed' },
        { content: 'Patch UI', status: 'in_progress' },
      ],
    },
    'sess-p',
  );
  assert.equal(acpPlan.length, 1);
  assert.equal(acpPlan[0].toolName, 'TodoWrite');
  assert.deepEqual((acpPlan[0].toolInput as AnyRecord).todos, [
    { content: 'Read code', status: 'completed' },
    { content: 'Patch UI', status: 'in_progress' },
  ]);

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'antigravity-steps-history-'));
  try {
    const transcriptPath = path.join(tempDir, 'transcript_full.jsonl');
    const rows = [
      {
        type: 'USER_INPUT',
        step_index: 1,
        created_at: '2026-12-31T08:00:00Z',
        content: '<USER_REQUEST>Build feature</USER_REQUEST>',
      },
      {
        type: 'PLANNER_RESPONSE',
        step_index: 2,
        created_at: '2026-12-31T08:00:01Z',
        tool_calls: [
          {
            id: 'call-steps',
            name: 'update_steps',
            args: { steps: [{ title: 'Plan work', status: 'done' }, { title: 'Code it', status: 'in_progress' }] },
          },
          {
            id: 'call-cmd',
            name: 'run_command',
            args: { CommandLine: 'ls' },
          },
        ],
      },
      {
        type: 'GENERIC',
        step_index: 3,
        source: 'MODEL',
        created_at: '2026-12-31T08:00:02Z',
        content: 'OK',
      },
      {
        type: 'GENERIC',
        step_index: 4,
        source: 'MODEL',
        created_at: '2026-12-31T08:00:03Z',
        content: 'file.ts\n',
      },
    ];
    await writeFile(transcriptPath, rows.map((row) => JSON.stringify(row)).join('\n'), 'utf8');

    const history = await sessions.fetchHistory('sess-p', { transcriptPath });
    const todoRows = history.messages.filter((m) => m.toolName === 'TodoWrite');
    assert.equal(todoRows.length, 1);
    assert.equal(todoRows[0].kind, 'tool_use');
    assert.equal(todoRows[0].toolResult?.content, 'Steps updated');

    // Ensure the suppressed update_steps GENERIC ack did not consume run_command's result.
    const bashResult = history.messages.find((m) => m.kind === 'tool_result' && m.toolId === 'call-cmd');
    assert.ok(bashResult);
    assert.equal(bashResult.content, 'file.ts\n');
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test('createAntigravityRuntime forwards follow-up update_steps tool_call_update omitting name', async () => {
  const sessions = new AntigravitySessionsProvider();
  const runtime = createAntigravityRuntime({
    idleSessionTtlMs: 0,
    createClient(options) {
      return {
        isClosed: () => false,
        async initialize() {
          return { protocolVersion: 1 };
        },
        async newSession() {
          return { sessionId: 'steps-acp-1', configOptions: [] };
        },
        async setConfigOption() {
          return [];
        },
        async prompt(sessionId: string) {
          options.onSessionUpdate?.(sessionId, {
            sessionUpdate: 'tool_call',
            toolCallId: 'tc-steps-1',
            name: 'update_steps',
            rawInput: {},
          });
          options.onSessionUpdate?.(sessionId, {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tc-steps-1',
            rawInput: {
              steps: [
                { title: 'Check logs', status: 'in_progress' },
                { title: 'Ship fix', status: 'pending' },
              ],
            },
          });
          options.onSessionUpdate?.(sessionId, {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tc-steps-1',
            status: 'completed',
          });
          return { stopReason: 'end_turn' };
        },
        async close() {},
      } as unknown as AntigravityAcpClient;
    },
  });

  const sent: NormalizedMessage[] = [];
  await runtime.run(
    'Do it',
    { sessionId: 'app-steps-1', cwd: '/tmp', permissionMode: 'bypassPermissions' },
    {
      send(payload) {
        sent.push(payload as NormalizedMessage);
      },
    },
    {
      resolveProviderSessionId: () => null,
      resolveResumeModel: async () => undefined,
      getProviderModels: async () => ({ OPTIONS: [], DEFAULT: 'gemini-4-neon' }),
      normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
      isProviderInstalled: async () => true,
    },
  );

  const todoMessages = sent.filter((m) => m.kind === 'tool_use' && m.toolName === 'TodoWrite');
  assert.equal(todoMessages.length, 1);
  assert.deepEqual((todoMessages[0].toolInput as AnyRecord).todos, [
    { content: 'Check logs', status: 'in_progress' },
    { content: 'Ship fix', status: 'pending' },
  ]);
  const toolResults = sent.filter((m) => m.kind === 'tool_result' && m.toolId === 'tc-steps-1');
  assert.equal(toolResults.length, 0);
});
