import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { botMcpService, botsService } from '@/modules/bots/index.js';
import { closeConnection, initializeDatabase } from '@/modules/database/index.js';

const execFileAsync = promisify(execFile);

async function withIsolatedBotsEnv(runTest: (tempRoot: string) => Promise<void>): Promise<void> {
  const prevDbPath = process.env.DATABASE_PATH;
  const prevBotsDir = process.env.AIRHELM_BOTS_DIR;
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'airhelm-bots-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempRoot, 'auth.db');
  process.env.AIRHELM_BOTS_DIR = path.join(tempRoot, 'bots-home');
  await initializeDatabase();

  try {
    await runTest(tempRoot);
  } finally {
    closeConnection();
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    if (prevBotsDir === undefined) delete process.env.AIRHELM_BOTS_DIR;
    else process.env.AIRHELM_BOTS_DIR = prevBotsDir;
    await rm(tempRoot, { recursive: true, force: true });
  }
}

test('botsService manages Bot CRUD, ROLE.md, persistent notes, grants, and Git Worktree delivery lifecycle', async () => {
  await withIsolatedBotsEnv(async (tempRoot) => {
    const repoDir = path.join(tempRoot, 'demo-repo');
    await execFileAsync('git', ['init', '-b', 'main', repoDir]);
    await execFileAsync('git', ['config', 'user.email', 'bot@example.com'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.name', 'Airhelm Bot'], { cwd: repoDir });
    await writeFile(path.join(repoDir, 'README.md'), '# Demo\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: repoDir });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const bot = await botsService.createBot({
      name: '巡检官',
      description: '负责巡检并修复仓库问题',
      avatarPreset: 'owl',
      avatarPalette: 'indigo',
      provider: 'antigravity',
      grants: [{ projectPath: repoDir, level: 'commands' }],
    });

    assert.match(bot.botId, /^bot-/);
    // Lazy main session (Kettu-style): null until first message / ensureMainSession.
    assert.equal(bot.mainSessionId, null);
    assert.match(bot.roleMarkdown, /巡检官/);

    const main = await botsService.ensureMainSession(bot.botId);
    assert.ok(main.sessionId);

    // Update ROLE.md & save a persistent note.
    const updated = await botsService.updateBot(bot.botId, {
      roleMarkdown: '# 巡检官\n\n保持高质量交付。\n',
    });
    assert.match(updated.roleMarkdown, /保持高质量交付/);

    const note = await botsService.saveNote(bot.botId, 'playbook', '先跑测试再提交');
    assert.equal(note.name, 'playbook.md');
    const notes = await botsService.listNotes(bot.botId);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].content, '先跑测试再提交');

    // Verify turn-level Bot brain injection & HTTP MCP wiring.
    botsService.configureRuntime({
      getServerBaseUrl: () => 'http://127.0.0.1:3001',
      getMcpToken: () => botMcpService.getBearerToken(),
    });
    const enriched = await botsService.enrichRuntimeOptions({
      sessionId: main.sessionId,
      provider: 'antigravity',
      providerSessionId: null,
      command: '你好',
      runtimeOptions: {},
    });
    assert.ok(enriched?.runtimeOptions);
    const preamble = String(enriched.runtimeOptions.systemPromptAppend ?? '');
    assert.match(preamble, /巡检官/);
    assert.match(preamble, /保持高质量交付/);
    assert.match(preamble, /先跑测试再提交/);
    assert.match(preamble, /demo-repo/);
    const mcpServers = enriched.runtimeOptions.mcpServers as Array<{ name: string; url: string }>;
    assert.equal(mcpServers.length, 1);
    assert.equal(mcpServers[0].name, 'airhelm-bot');
    assert.match(mcpServers[0].url, /role=main/);

    // Verify built-in Bot MCP JSON-RPC protocol (`initialize`, `tools/list`, `write_bot_note`, `read_bot_note`).
    const initResp = await botMcpService.handleJsonRpc(bot.botId, 'main', {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' },
    });
    assert.equal(initResp.status, 200);
    const listResp = await botMcpService.handleJsonRpc(bot.botId, 'main', {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const listedTools = ((listResp.body as { result: { tools: Array<{ name: string }> } }).result.tools).map((t) => t.name);
    assert.ok(listedTools.includes('dispatch_work'));
    assert.ok(listedTools.includes('write_bot_note'));
    assert.ok(listedTools.includes('list_bot_work'));

    await botMcpService.handleJsonRpc(bot.botId, 'main', {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'write_bot_note', arguments: { fileName: 'mcp-note', content: '由 MCP 工具写入' } },
    });
    const readResp = await botMcpService.handleJsonRpc(bot.botId, 'main', {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'read_bot_note', arguments: { fileName: 'mcp-note.md' } },
    });
    assert.match(JSON.stringify(readResp.body), /由 MCP 工具写入/);

    // Reset main session creates a brand-new session id while preserving ROLE & notes.
    const reset = await botsService.resetMainSession(bot.botId);
    assert.notEqual(reset.sessionId, main.sessionId);

    // Ungranted project is rejected with 403.
    await assert.rejects(
      () => botsService.dispatchWork(bot.botId, {
        projectPath: path.join(tempRoot, 'other-repo'),
        title: 'Unauthorized',
        prompt: 'Do work',
      }),
      /does not have permission grant/,
    );

    // Granted project dispatches into an isolated Git Worktree and produces a delivery snapshot.
    let capturedWorktreePath = '';
    const work = await botsService.dispatchWork(bot.botId, {
      projectPath: repoDir,
      title: 'Add notes file',
      prompt: 'Create hello.txt',
      executeTurn: async (input) => {
        capturedWorktreePath = String(input.options?.cwd ?? '');
        await writeFile(path.join(capturedWorktreePath, 'hello.txt'), 'from bot worktree\n', 'utf8');
        return { started: true, error: null };
      },
    });

    assert.ok(work.worktreePath);
    assert.ok(work.branchName?.startsWith('bot/'));

    // Wait briefly for the detached async completion hook to record the delivery card.
    for (let i = 0; i < 40; i++) {
      const current = await botsService.getBot(bot.botId);
      const found = current.workRuns.find((r) => r.workId === work.workId);
      if (found?.status === 'delivered') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const afterWork = await botsService.getBot(bot.botId);
    const delivered = afterWork.workRuns.find((r) => r.workId === work.workId);
    assert.equal(delivered?.status, 'delivered');
    assert.ok(delivered?.delivery?.filesChanged.some((f) => f.includes('hello.txt')));

    // Merge delivery back into main branch cleanly.
    const merged = await botsService.resolveWorkDelivery(bot.botId, work.workId, 'merge');
    assert.equal(merged.status, 'merged');
    const mergedFile = await readFile(path.join(repoDir, 'hello.txt'), 'utf8');
    assert.equal(mergedFile, 'from bot worktree\n');

    assert.equal(await botsService.deleteBot(bot.botId), true);
  });
});

test('botsService normalizes quoted and home-relative grant paths and rejects relative paths', async () => {
  await withIsolatedBotsEnv(async (tempRoot) => {
    const repoDir = path.join(tempRoot, 'demo-repo');
    const bot = await botsService.createBot({
      name: '授权校验测试',
      provider: 'antigravity',
    });

    // Supports ~/ expansion, outer quotes, trailing slashes, and deduplication.
    const updated = await botsService.updateBot(bot.botId, {
      grants: [
        { projectPath: ` "${repoDir}/" `, level: 'write' },
        { projectPath: repoDir, level: 'full' },
        { projectPath: '~/demo-home-project', level: 'commands' },
      ],
    });
    assert.deepEqual(updated.grants, [
      { projectPath: path.resolve(repoDir), level: 'write' },
      { projectPath: path.resolve(path.join(os.homedir(), 'demo-home-project')), level: 'commands' },
    ]);

    // Rejects invalid relative paths instead of silently persisting an empty list.
    await assert.rejects(
      () =>
        botsService.updateBot(bot.botId, {
          grants: [{ projectPath: 'relative/project', level: 'commands' }],
        }),
      /must be an absolute path/,
    );
  });
});
