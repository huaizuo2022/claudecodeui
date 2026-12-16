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
