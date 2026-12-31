import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { botMcpService, botsService } from '@/modules/bots/index.js';
import { botChannelsService } from '@/modules/bots/services/bot-channels.service.js';
import { closeConnection, initializeDatabase, projectsDb } from '@/modules/database/index.js';
import type { LLMProvider } from '@/shared/types.js';

const execFileAsync = promisify(execFile);

async function initGitRepo(repoDir: string): Promise<void> {
  await execFileAsync('git', ['init', '-b', 'main', repoDir]);
  await execFileAsync('git', ['config', 'user.email', 'bot@example.com'], { cwd: repoDir });
  await execFileAsync('git', ['config', 'user.name', 'Airhelm Bot'], { cwd: repoDir });
  await writeFile(path.join(repoDir, 'README.md'), '# Demo\n', 'utf8');
  await execFileAsync('git', ['add', '.'], { cwd: repoDir });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });
}

async function waitForWorkStatus(
  botId: string,
  workId: string,
  targetStatus: string,
  maxPolls = 60,
): Promise<void> {
  for (let i = 0; i < maxPolls; i += 1) {
    const current = await botsService.getBot(botId);
    const found = current.workRuns.find((r) => r.workId === workId);
    if (found?.status === targetStatus) return;
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function withIsolatedBotsEnv(runTest: (tempRoot: string) => Promise<void>): Promise<void> {
  const prevDbPath = process.env.DATABASE_PATH;
  const prevBotsDir = process.env.AIRHELM_BOTS_DIR;
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'airhelm-bots-'));
  const dbPath = path.join(tempRoot, 'auth.db');

  closeConnection();
  // Pre-create an empty file so legacy database/auth.db migration does not copy real workspace projects into unit tests.
  await writeFile(dbPath, '');
  process.env.DATABASE_PATH = dbPath;
  process.env.AIRHELM_BOTS_DIR = path.join(tempRoot, 'bots-home');
  await initializeDatabase();
  botsService.setWakeTurnExecutor(async () => ({ started: true, error: null }));

  try {
    await runTest(tempRoot);
  } finally {
    botsService.setWakeTurnExecutor(null);
    botsService.stopBackgroundSchedulers();
    closeConnection();
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    if (prevBotsDir === undefined) delete process.env.AIRHELM_BOTS_DIR;
    else process.env.AIRHELM_BOTS_DIR = prevBotsDir;
    await rm(tempRoot, { recursive: true, force: true });
  }
}

test('botsService manages Bot CRUD, ROLE.md, indexed notes with Undo, grants, and Git Worktree delivery lifecycle', async () => {
  await withIsolatedBotsEnv(async (tempRoot) => {
    const repoDir = path.join(tempRoot, 'demo-repo');
    await initGitRepo(repoDir);

    const bot = await botsService.createBot({
      name: '巡检官',
      handle: 'inspector',
      description: '负责巡检并修复仓库问题',
      avatarPreset: 'owl',
      avatarPalette: 'indigo',
      provider: 'antigravity',
      grants: [{ projectPath: repoDir, level: 'commands' }],
    });

    assert.match(bot.botId, /^bot-/);
    assert.equal(bot.handle, 'inspector');
    // Lazy main session (Kettu-style): null until first message / ensureMainSession.
    assert.equal(bot.mainSessionId, null);
    assert.match(bot.roleMarkdown, /巡检官/);

    const main = await botsService.ensureMainSession(bot.botId);
    assert.ok(main.sessionId);

    // Update ROLE.md & save a persistent note with automatic 1-line summary + .undo/ snapshot.
    const updated = await botsService.updateBot(bot.botId, {
      roleMarkdown: '# 巡检官\n\n保持高质量交付。\n',
    });
    assert.match(updated.roleMarkdown, /保持高质量交付/);

    const noteV1 = await botsService.saveNote(bot.botId, 'playbook', '# 发布规范\n先跑测试再提交');
    assert.equal(noteV1.name, 'playbook.md');
    assert.equal(noteV1.description, '发布规范');

    const noteV2 = await botsService.saveNote(bot.botId, 'playbook', '# 发布规范 v2\n误改了内容');
    assert.equal(noteV2.canUndo, true);

    const undone = await botsService.undoNote(bot.botId, 'playbook.md');
    assert.equal(undone.restored, true);
    assert.match(undone.note?.content ?? '', /先跑测试再提交/);

    // Verify built-in Bot MCP JSON-RPC protocol (`initialize`, `tools/list`, `remember`, `read_bot_note`).
    botsService.configureRuntime({
      getServerBaseUrl: () => 'http://127.0.0.1:3001',
      getMcpToken: () => botMcpService.getBearerToken(),
    });

    const initResp = await botMcpService.handleJsonRpc(bot.botId, 'main', {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' },
    });
    assert.equal(initResp.status, 200);

    const mainListResp = await botMcpService.handleJsonRpc(bot.botId, 'main', {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const mainTools = (
      (mainListResp.body as { result: { tools: Array<{ name: string }> } }).result.tools
    ).map((t) => t.name);
    assert.ok(mainTools.includes('list_targets'));
    assert.ok(mainTools.includes('request_bot_target_access'));
    assert.ok(mainTools.includes('dispatch_work'));
    assert.ok(mainTools.includes('remember'));
    assert.ok(mainTools.includes('handoff_to_bot'));
    assert.ok(mainTools.includes('create_bot_routine'));

    const workListResp = await botMcpService.handleJsonRpc(bot.botId, 'work', {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/list',
    });
    const workTools = (
      (workListResp.body as { result: { tools: Array<{ name: string }> } }).result.tools
    ).map((t) => t.name);
    assert.ok(workTools.includes('report_delivery'));
    assert.ok(workTools.includes('escalate_work_request'));
    assert.ok(!workTools.includes('dispatch_work'));

    await botMcpService.handleJsonRpc(bot.botId, 'main', {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'remember',
        arguments: {
          title: 'MCP 记忆测试',
          description: '验证 Kettu 风格索引记忆写入',
          body: '由 remember 工具写入',
          fileName: 'mcp-note',
        },
      },
    });
    const readResp = await botMcpService.handleJsonRpc(bot.botId, 'main', {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'read_bot_note', arguments: { fileName: 'mcp-note.md' } },
    });
    assert.match(JSON.stringify(readResp.body), /由 remember 工具写入/);

    // Reset main session creates a brand-new session id while preserving ROLE & notes.
    const reset = await botsService.resetMainSession(bot.botId);
    assert.notEqual(reset.sessionId, main.sessionId);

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

    await waitForWorkStatus(bot.botId, work.workId, 'delivered');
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

    const updated = await botsService.updateBot(bot.botId, {
      grants: [
        { projectPath: ` "${repoDir}/" `, level: 'write' },
        { projectPath: repoDir, level: 'full' },
        { projectPath: '~/demo-home-project', level: 'commands' },
      ],
    });
    assert.deepEqual(updated.grants, [
      { projectPath: path.resolve(repoDir), level: 'write', kind: 'project' },
      {
        projectPath: path.resolve(path.join(os.homedir(), 'demo-home-project')),
        level: 'commands',
        kind: 'project',
      },
    ]);

    await assert.rejects(
      () =>
        botsService.updateBot(bot.botId, {
          grants: [{ projectPath: 'relative/project', level: 'commands' }],
        }),
      /must be an absolute path/,
    );
  });
});

test('P0: listTargets discovery, inline Target Authorization Cards (OnceGrant & Register), and zero-repo workspace tasks', async () => {
  await withIsolatedBotsEnv(async (tempRoot) => {
    const grantedRepo = path.join(tempRoot, 'granted-app');
    const ungrantedRepo = path.join(tempRoot, 'secret-app');
    const unregisteredFolder = path.join(tempRoot, 'fresh-folder');
    await initGitRepo(grantedRepo);
    await initGitRepo(ungrantedRepo);
    await mkdir(unregisteredFolder, { recursive: true });

    projectsDb.createProjectPath(grantedRepo);
    projectsDb.createProjectPath(ungrantedRepo);

    const bot = await botsService.createBot({
      name: '协调总管',
      provider: 'claude',
      grants: [{ projectPath: grantedRepo, level: 'read' }],
    });
    // Ensure creating main session (which registers ~/.cloudcli/bots/<botId>) never leaks into listTargets!
    await botsService.ensureMainSession(bot.botId);

    const discovered = botsService.listTargets(bot.botId);
    const paths = discovered.projects.map((p) => p.projectPath);
    assert.ok(paths.includes(path.resolve(grantedRepo)));
    assert.ok(paths.includes(path.resolve(ungrantedRepo)));
    assert.ok(!paths.some((p) => p.includes('bots-home')));

    const ungrantedEntry = discovered.projects.find(
      (p) => p.projectPath === path.resolve(ungrantedRepo),
    );
    assert.equal(ungrantedEntry?.granted, false);

    // 1. Dispatching via MCP to ungrantedRepo auto-creates a pending Target Authorization Card instead of dead-ending!
    const mcpDispatchResp = await botMcpService.handleJsonRpc(bot.botId, 'main', {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'dispatch_work',
        arguments: {
          projectPath: ungrantedRepo,
          title: '修复鉴权漏洞',
          prompt: '新增 auth-fix.txt',
        },
      },
    });
    assert.match(JSON.stringify(mcpDispatchResp.body), /pendingApproval/);

    const botWithCard = await botsService.getBot(bot.botId);
    assert.equal(botWithCard.accessRequests.length, 1);
    const card = botWithCard.accessRequests[0];
    assert.equal(card.kind, 'target_access');
    assert.equal(card.status, 'pending');
    assert.equal(card.hasPendingWork, true);
    assert.equal(card.isRegisteredProject, true);

    // 2. Approving with `once` automatically launches the suspended work AND consumes the one-time grant!
    const onceResolved = await botsService.resolveAccessRequest(bot.botId, card.requestId, {
      action: 'once',
      level: 'commands',
      executeTurn: async (input) => {
        const wt = String(input.options?.cwd ?? '');
        await writeFile(path.join(wt, 'auth-fix.txt'), 'patched once\n', 'utf8');
        return { started: true, error: null };
      },
    });
    assert.equal(onceResolved.request.status, 'approved_once');
    assert.ok(onceResolved.launchedWork);
    await waitForWorkStatus(bot.botId, onceResolved.launchedWork.workId, 'delivered');

    // Permanent grants remain unchanged after OnceGrant is consumed, so a second ungranted dispatch is still blocked!
    const botAfterOnce = await botsService.getBot(bot.botId);
    assert.equal(botAfterOnce.grants.length, 1);
    await assert.rejects(
      () =>
        botsService.dispatchWork(bot.botId, {
          projectPath: ungrantedRepo,
          title: 'Second attempt without grant',
          prompt: 'Should fail',
        }),
      /does not have permission grant/,
    );

    // 3. `register` on an unregistered local folder registers it as a project AND adds permanent grant.
    const folderCard = botsService.requestTargetAccess(bot.botId, {
      targetPath: unregisteredFolder,
      requestedLevel: 'write',
      reason: '需要写入调研产物',
    });
    assert.equal(folderCard.isRegisteredProject, false);
    const regResolved = await botsService.resolveAccessRequest(bot.botId, folderCard.requestId, {
      action: 'register',
      level: 'write',
    });
    assert.equal(regResolved.request.status, 'approved_register');
    assert.ok(projectsDb.getProjectPath(path.resolve(unregisteredFolder)));

    // 4. Zero-repo workspace-native task (`projectPath: null`) runs directly inside Bot's workspaceDir!
    let workspaceCwd = '';
    const wsWork = await botsService.dispatchWork(bot.botId, {
      projectPath: null,
      title: '撰写竞品调研报告',
      prompt: '生成 report.md',
      executeTurn: async (input) => {
        workspaceCwd = String(input.options?.cwd ?? '');
        await writeFile(path.join(workspaceCwd, 'report.md'), '# Research\n', 'utf8');
        return { started: true, error: null };
      },
    });
    assert.ok(wsWork.worktreePath?.startsWith(path.join(bot.workspaceDir, 'tmp')));
    assert.equal(wsWork.branchName, null);
    await waitForWorkStatus(bot.botId, wsWork.workId, 'delivered');
    assert.equal(workspaceCwd, wsWork.worktreePath);
  });
});

test('P0: enrichRuntimeOptions injects Bot brain, custom skills, and dynamic MCP servers across all 5 providers', async () => {
  await withIsolatedBotsEnv(async () => {
    botsService.configureRuntime({
      getServerBaseUrl: () => 'http://127.0.0.1:3001',
      getMcpToken: () => botMcpService.getBearerToken(),
    });

    const providers: LLMProvider[] = ['antigravity', 'claude', 'codex', 'opencode', 'cursor'];
    for (const provider of providers) {
      const bot = await botsService.createBot({
        name: `引擎测试-${provider}`,
        provider,
        tools: {
          ownSkills: ['diagnosing-bugs'],
          ownMcpServers: [
            { name: 'custom-http', transport: 'http', url: 'https://mcp.example.com/sse' },
            { name: 'custom-stdio', transport: 'stdio', command: 'node', args: ['mcp.js'] },
          ],
        },
      });
      const main = await botsService.ensureMainSession(bot.botId);

      const enriched = await botsService.enrichRuntimeOptions({
        sessionId: main.sessionId,
        provider,
        providerSessionId: null,
        command: 'ping',
        runtimeOptions: {},
      });
      assert.ok(enriched?.runtimeOptions, `Expected enriched options for ${provider}`);
      const sysPrompt = String(
        provider === 'cursor'
          ? (enriched.command ?? '')
          : (enriched.runtimeOptions.systemPromptAppend ?? ''),
      );
      assert.match(sysPrompt, new RegExp(`引擎测试-${provider}`));
      assert.match(sysPrompt, /diagnosing-bugs/);

      if (provider === 'cursor') {
        // Cursor reads `.cursor/mcp.json` bridged to `.airhelm-mcp-bridge.mjs`!
        const cursorMcpRaw = await readFile(
          path.join(bot.workspaceDir, '.cursor', 'mcp.json'),
          'utf8',
        );
        const cursorMcp = JSON.parse(cursorMcpRaw) as {
          mcpServers: Record<string, { command?: string; url?: string }>;
        };
        assert.ok(cursorMcp.mcpServers['airhelm-bot']);
        assert.equal(cursorMcp.mcpServers['custom-http']?.url, 'https://mcp.example.com/sse');
        assert.equal(cursorMcp.mcpServers['custom-stdio']?.command, 'node');
      } else {
        const mcpList = enriched.runtimeOptions.mcpServers as Array<{ name: string }>;
        const names = mcpList.map((m) => m.name);
        assert.ok(names.includes('airhelm-bot'), `${provider} missing airhelm-bot`);
        assert.ok(names.includes('custom-http'), `${provider} missing custom-http`);
        assert.ok(names.includes('custom-stdio'), `${provider} missing custom-stdio`);
      }
    }
  });
});

test('P1: report_delivery quality gate, dirty-checkout autostash merge, DAG dependency queue, escalation, and sibling chats', async () => {
  await withIsolatedBotsEnv(async (tempRoot) => {
    const repoDir = path.join(tempRoot, 'gate-repo');
    await initGitRepo(repoDir);

    const bot = await botsService.createBot({
      name: '质量守门员',
      provider: 'codex',
      grants: [{ projectPath: repoDir, level: 'commands' }],
      limits: { maxConcurrent: 1 },
    });

    // Multi-chat topic threads share brain/grants without colliding with mainSessionId!
    const main = await botsService.ensureMainSession(bot.botId);
    const topicChat = await botsService.openBotChat(bot.botId, { title: '重构专项讨论' });
    assert.ok(topicChat.sessionId);
    assert.notEqual(topicChat.sessionId, main.sessionId);

    // Dispatch Work A (holds execution until gate is tested) and Work B (`afterWorkId: workA.workId` -> queued!)
    let releaseWorkA!: () => void;
    const workAGate = new Promise<void>((resolve) => {
      releaseWorkA = resolve;
    });

    const workA = await botsService.dispatchWork(bot.botId, {
      projectPath: repoDir,
      title: 'Feature A with quality gate',
      prompt: 'Implement feature A',
      executeTurn: async (input) => {
        const wt = String(input.options?.cwd ?? '');
        await writeFile(path.join(wt, 'feature-a.ts'), 'export const a = 1;\n', 'utf8');
        await workAGate;
        return { started: true, error: null };
      },
    });

    let workBRan = false;
    const workB = await botsService.dispatchWork(bot.botId, {
      projectPath: repoDir,
      title: 'Feature B waiting on A',
      prompt: 'Implement feature B',
      afterWorkId: workA.workId,
      executeTurn: async (input) => {
        workBRan = true;
        const wt = String(input.options?.cwd ?? '');
        await writeFile(path.join(wt, 'feature-b.ts'), 'export const b = 2;\n', 'utf8');
        return { started: true, error: null };
      },
    });
    assert.equal(workB.status, 'queued');
    assert.equal(workB.waitsForWorkId, workA.workId);
    assert.equal(workBRan, false);

    // `WORK_STILL_RUNNING` guard prevents discarding an active worktree!
    await assert.rejects(
      () => botsService.resolveWorkDelivery(bot.botId, workA.workId, 'discard'),
      /仍在运行/,
    );

    // `reportWorkDelivery` REJECTS failing checks (`ok: false`)!
    const failedGate = await botsService.reportWorkDelivery(bot.botId, workA.workId, {
      summary: '尝试带病交付',
      checks: [{ name: 'unit-test', ok: false, detail: 'Assertion failed' }],
    });
    assert.equal(failedGate.accepted, false);

    // Work escalation pauses work on `awaiting_approval` until answered!
    const escCard = botsService.escalateWorkRequest(bot.botId, workA.workId, {
      question: '是否保留旧版兼容字段？',
    });
    assert.equal(escCard.kind, 'work_escalation');
    const answered = await botsService.resolveAccessRequest(bot.botId, escCard.requestId, {
      action: 'answer',
      answerText: '保留兼容字段一个版本',
      executeTurn: async () => ({ started: true, error: null }),
    });
    assert.equal(answered.request.status, 'answered');

    // `reportWorkDelivery` ACCEPTS passing checks (`ok: true`)!
    const passedGate = await botsService.reportWorkDelivery(bot.botId, workA.workId, {
      summary: '功能 A 开发与单测全部通过',
      checks: [
        { name: 'unit-test', ok: true, detail: '12 passed' },
        { name: 'typecheck', ok: true },
      ],
    });
    assert.equal(passedGate.accepted, true);

    // Toggle visibility between `bot_private` and `project`
    const visUpdated = await botsService.setWorkVisibility(bot.botId, workA.workId, 'project');
    assert.equal(visUpdated.visibility, 'project');

    // Release Work A -> Work A settles as `delivered` (preserving verified checks) AND drains queued Work B!
    releaseWorkA();
    await waitForWorkStatus(bot.botId, workA.workId, 'delivered');
    await waitForWorkStatus(bot.botId, workB.workId, 'delivered');
    assert.equal(workBRan, true);

    // Make the user's main checkout DIRTY with an uncommitted tracked edit + untracked file, then merge Work A safely!
    await writeFile(path.join(repoDir, 'README.md'), '# Demo (dirty local edit)\n', 'utf8');
    await writeFile(path.join(repoDir, 'UNTRACKED.txt'), 'keep me\n', 'utf8');

    const mergedA = await botsService.resolveWorkDelivery(bot.botId, workA.workId, 'merge');
    assert.equal(mergedA.status, 'merged');
    assert.equal(await readFile(path.join(repoDir, 'feature-a.ts'), 'utf8'), 'export const a = 1;\n');
    // Verify user's dirty local files in main checkout survived autostash unscathed!
    assert.equal(
      await readFile(path.join(repoDir, 'README.md'), 'utf8'),
      '# Demo (dirty local edit)\n',
    );
    assert.equal(await readFile(path.join(repoDir, 'UNTRACKED.txt'), 'utf8'), 'keep me\n');

    // Test `keep_branch` on Work B: removes worktree directory while preserving the git branch!
    const keptB = await botsService.resolveWorkDelivery(bot.botId, workB.workId, 'keep_branch');
    assert.equal(keptB.status, 'merged');
    assert.equal(keptB.worktreePath, null);
    assert.ok(keptB.branchName);
    const { stdout: branchOut } = await execFileAsync(
      'git',
      ['branch', '--list', keptB.branchName],
      { cwd: repoDir },
    );
    assert.ok(branchOut.includes(keptB.branchName));
  });
});

test('P1 & P2: ticket handoff with cycle guard, scheduled Routines, inbound Webhooks with idempotency, and Package Export/Import', async () => {
  await withIsolatedBotsEnv(async () => {
    const botLead = await botsService.createBot({
      name: '架构师',
      handle: 'architect',
      provider: 'antigravity',
      channels: {
        feishu: {
          enabled: true,
          webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-hook',
          signSecret: 'top-secret-sign',
          verificationToken: 'feishu-verify-123',
        },
        webhook: {
          enabled: true,
          secretToken: 'wh-token-999',
          outboundUrl: 'https://ci.example.com/callback',
        },
      },
    });
    const botQa = await botsService.createBot({
      name: '测试专家',
      handle: 'qa-bot',
      provider: 'opencode',
    });

    // 1. Ticket-style `handoffToBot`: runs isolated ticket work on `qa-bot` without touching `qa-bot.mainSessionId`!
    const ticket = await botsService.handoffToBot(
      botLead.botId,
      'qa-bot',
      '请对新接口编写回归用例清单',
      {
        title: '接口回归测试工单',
        executeTurn: async () => ({ started: true, error: null }),
      },
    );
    assert.equal(ticket.targetBotId, botQa.botId);
    await waitForWorkStatus(botQa.botId, ticket.workId, 'delivered');
    const qaView = await botsService.getBot(botQa.botId);
    assert.equal(qaView.mainSessionId, null);
    assert.equal(qaView.workRuns[0]?.sourceKind, 'handoff');

    // Cycle detection rejects `A -> B -> A`!
    await assert.rejects(
      () =>
        botsService.handoffToBot(botQa.botId, 'architect', '反向踢皮球', {
          existingChain: [botLead.botId],
        }),
      /Handoff cycle detected/,
    );

    // 2. Scheduled Bot Routines (`createRoutine` + `runRoutineNow`)
    const routine = botsService.createRoutine(botLead.botId, {
      name: '每日安全巡检',
      prompt: '检查依赖安全公告并写入 notes/security.md',
      scheduleKind: 'daily',
      dailyTime: '08:30',
      reportPolicy: 'on_error',
    });
    assert.equal(routine.scheduleKind, 'daily');

    const triggered = await botsService.runRoutineNow(
      botLead.botId,
      routine.routineId,
      async () => ({ started: true, error: null }),
    );
    assert.ok(triggered.lastWorkId);
    await waitForWorkStatus(botLead.botId, triggered.lastWorkId, 'delivered');

    // 3. Inbound Webhook Gateway (`url_verification` challenge + `X-Delivery-Id` deduplication)
    const challengeResp = await botChannelsService.handleInboundHttpWebhook(
      botLead.botId,
      'feishu-verify-123',
      {},
      { type: 'url_verification', challenge: 'echo-challenge-xyz' },
    );
    assert.equal(challengeResp.status, 200);
    assert.equal(challengeResp.body.challenge, 'echo-challenge-xyz');

    const badTokenResp = await botChannelsService.handleInboundHttpWebhook(
      botLead.botId,
      'wrong-token',
      {},
      { text: 'hello' },
    );
    assert.equal(badTokenResp.status, 401);

    let capturedEvents = 0;
    botChannelsService.registerInboundHandler(async () => {
      capturedEvents += 1;
      return { replyText: '' };
    });

    const firstWh = await botChannelsService.handleInboundHttpWebhook(
      botLead.botId,
      'wh-token-999',
      { 'x-delivery-id': 'deliv-001', 'x-airhelm-key': 'pr-42' },
      { prompt: 'Review PR #42' },
    );
    assert.equal(firstWh.status, 202);

    const dupWh = await botChannelsService.handleInboundHttpWebhook(
      botLead.botId,
      'wh-token-999',
      { 'x-delivery-id': 'deliv-001', 'x-airhelm-key': 'pr-42' },
      { prompt: 'Review PR #42' },
    );
    assert.equal(dupWh.status, 200);
    assert.equal(dupWh.body.duplicate, true);
    assert.equal(capturedEvents, 1);

    // 4. Bot Package Export (redacts secrets!) & Import
    await botsService.saveNote(botLead.botId, 'arch-principles', '# 架构铁律\n保持模块深接口。');
    const exported = await botsService.exportBotPackage(botLead.botId);
    assert.equal(exported.format, 'airhelm-bot-package');
    // Secrets must NEVER leak into exported JSON!
    const serializedPkg = JSON.stringify(exported);
    assert.ok(!serializedPkg.includes('top-secret-sign'));
    assert.ok(!serializedPkg.includes('feishu-verify-123'));
    assert.ok(!serializedPkg.includes('wh-token-999'));
    assert.ok(!serializedPkg.includes('secret-hook'));

    const imported = await botsService.importBotPackage(exported);
    assert.notEqual(imported.botId, botLead.botId);
    // Handle deduplicates cleanly (`architect-2`) when `@architect` already exists!
    assert.equal(imported.handle, 'architect-2');
    assert.equal(imported.notes.length, 1);
    assert.equal(imported.routines.length, 1);
  });
});
