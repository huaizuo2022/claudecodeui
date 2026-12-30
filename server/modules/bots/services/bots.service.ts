import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fsSync from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  botsDb,
  sessionsDb,
  type BotDeliveryReport,
  type BotGrantLevel,
  type BotLimits,
  type BotProjectGrant,
  type BotRow,
  type BotWorkRunRow,
  type BotWorkStatus,
} from '@/modules/database/index.js';
import { providerRuntimeService, sessionsService } from '@/modules/providers/index.js';
import {
  broadcastSessionUpserted,
  broadcastToConnectedClients,
  runDetachedChatTurn,
  type RuntimeOptionsEnricher,
} from '@/modules/websocket/index.js';
import type { AnyRecord, LLMProvider } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import { botSpaceService, type BotNoteEntry } from './bot-space.service.js';

const execFileAsync = promisify(execFile);

type BotRuntimeConfig = {
  getServerBaseUrl: () => string;
  getMcpToken: () => string;
};

let runtimeConfig: BotRuntimeConfig | null = null;

function broadcastBotUpdated(botId: string): void {
  try {
    broadcastToConnectedClients(
      JSON.stringify({
        kind: 'bot_updated',
        botId,
        timestamp: new Date().toISOString(),
      }),
    );
  } catch {
    // Non-fatal: websocket clients will catch up on next poll.
  }
}

function buildBotMcpServerEntry(botId: string, role: 'main' | 'work'): AnyRecord | null {
  if (!runtimeConfig) return null;
  const baseUrl = runtimeConfig.getServerBaseUrl().replace(/\/+$/, '');
  const token = runtimeConfig.getMcpToken();
  if (!baseUrl || !token) return null;
  return {
    type: 'http',
    name: 'airhelm-bot',
    url: `${baseUrl}/mcp/bot/${encodeURIComponent(botId)}?role=${role}`,
    headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
  };
}

async function buildMainContextPreamble(bot: BotRow): Promise<string> {
  const [roleMarkdown, notes] = await Promise.all([
    botSpaceService.readRole(bot.bot_id),
    botSpaceService.listNotes(bot.bot_id),
  ]);
  const botDir = botSpaceService.getBotDir(bot.bot_id);
  const grants = parseJsonSafe<BotProjectGrant[]>(bot.grants_json, []);
  const workRuns = botsDb.listWorkRunsByBot(bot.bot_id, 12);

  const grantLines = grants.length > 0
    ? grants.map((g) => `- ${path.basename(g.projectPath)} [${g.projectPath}] (permission: ${g.level})`)
    : ['- (none — ask the user to authorize a project in the "大脑与授权" panel before dispatching project work)'];

  let memoryBudget = 6000;
  const noteBlocks: string[] = [];
  for (const note of notes.slice(0, 10)) {
    if (memoryBudget <= 0) break;
    const excerpt = note.content.trim().slice(0, Math.min(1400, memoryBudget));
    memoryBudget -= excerpt.length;
    noteBlocks.push(`### ${note.name}\n${excerpt}`);
  }

  const workLines = workRuns.map((w) => {
    const delivery = parseJsonSafe<BotDeliveryReport | null>(w.delivery_json, null);
    const branchPart = w.branch_name ? `, branch=${w.branch_name}` : '';
    const summaryPart = delivery?.summary ? ` — ${delivery.summary}` : '';
    return `- [${w.work_id}] ${w.title} (${path.basename(w.project_path)}, status=${w.status}${branchPart})${summaryPart}`;
  });

  return [
    '<airhelm-bot-context>',
    `You are Airhelm Digital Employee (Bot) "${bot.name}" (id=${bot.bot_id}).`,
    bot.description ? `Summary: ${bot.description}` : '',
    `This is your persistent main conversation. Your working directory is your dedicated Bot space (${botDir}), with notes/ for durable Markdown memory, inbox/ for incoming memos, and tmp/ for scratch files.`,
    '',
    '## Operating Rules',
    '- Always respond in-character following your ROLE.md instructions and durable notes.',
    '- Do NOT directly edit code in project repositories from this main chat. Whenever the user asks to inspect, modify, debug, or build code in an authorized project, call your `dispatch_work` MCP tool with the exact granted `projectPath`, a concise `title`, and a thorough self-contained `prompt`. Airhelm will run it in an isolated Git Worktree branch and automatically report the diff & result back here when done.',
    '- For read-only inspection tasks, pass `useWorktree: false` to `dispatch_work` (or inspect with read-only tools if the project is granted).',
    '- If the user asks you to work on a project that is NOT listed under "Authorized Projects" below, do NOT fabricate edits or claim you changed files — clearly tell the user which project needs to be authorized in your right-hand "大脑与授权" panel.',
    '- Use `write_bot_note` / `read_bot_note` / `list_bot_notes` to save durable decisions, user preferences, and project findings into notes/ so you remember them across sessions.',
    '- Use `list_bot_work` / `get_bot_work` to inspect the live status, diff, or output of your dispatched background work.',
    '- Use `list_bots` / `handoff_to_bot` when a task belongs to another Bot\'s specialty.',
    roleMarkdown.trim() ? `\n## Role Instructions (ROLE.md)\n${roleMarkdown.trim()}` : '',
    noteBlocks.length > 0 ? `\n## Persistent Memory (notes/)\n${noteBlocks.join('\n\n')}` : '',
    `\n## Authorized Projects & Grants\n${grantLines.join('\n')}`,
    workLines.length > 0 ? `\n## Recent & Active Work Ledger\n${workLines.join('\n')}` : '',
    '</airhelm-bot-context>',
  ]
    .filter(Boolean)
    .join('\n');
}

async function buildWorkContextPreamble(bot: BotRow, run: BotWorkRunRow): Promise<string> {
  const roleMarkdown = await botSpaceService.readRole(bot.bot_id);
  const grantLevel = VALID_GRANT_LEVELS.has(run.grant_level as BotGrantLevel)
    ? (run.grant_level as BotGrantLevel)
    : 'commands';
  const levelHint =
    grantLevel === 'read'
      ? 'You hold READ-ONLY permission on this project. Do NOT modify files or run mutating commands; only analyze and report findings.'
      : run.branch_name
        ? `You are working inside an isolated Git Worktree branch ("${run.branch_name}") for "${path.basename(run.project_path)}". Edit files safely, run verification tests/builds, and leave clean changes ready for the user to inspect Diff and Merge.`
        : `You are executing a task on "${path.basename(run.project_path)}" (grant: ${grantLevel}). Verify your work and return a concise summary.`;

  return [
    '<airhelm-bot-work-context>',
    `You are executing background work "${run.title}" (workId=${run.work_id}) on behalf of Airhelm Bot "${bot.name}" (id=${bot.bot_id}).`,
    levelHint,
    roleMarkdown.trim() ? `\n## Bot Role Reference (ROLE.md)\n${roleMarkdown.trim()}` : '',
    '</airhelm-bot-work-context>',
  ]
    .filter(Boolean)
    .join('\n');
}

async function readWorkSessionFinalReply(sessionId: string): Promise<string> {
  try {
    const history = await sessionsService.fetchHistory(sessionId, { limit: 20, offset: 0 });
    for (let i = history.messages.length - 1; i >= 0; i -= 1) {
      const msg = history.messages[i];
      if (msg.role === 'assistant' && msg.kind === 'text' && typeof msg.content === 'string' && msg.content.trim()) {
        return msg.content.trim();
      }
    }
  } catch {
    // Transcript might not be available on immediate failure.
  }
  return '';
}

async function notifyMainSessionOfWorkCompletion(
  bot: BotRow,
  run: { workId: string; title: string; projectPath: string; branchName: string | null },
  status: 'delivered' | 'failed',
  delivery: BotDeliveryReport,
  workerReply: string,
  userId: string | number | null,
): Promise<void> {
  const freshBot = botsDb.getBotById(bot.bot_id);
  if (!freshBot || freshBot.paused || !freshBot.main_session_id) {
    return;
  }
  const mainSessionId = freshBot.main_session_id;
  if (!sessionsDb.getSessionById(mainSessionId)) {
    return;
  }

  const botDir = botSpaceService.getBotDir(bot.bot_id);
  const reportText = [
    `[Airhelm 后台任务完成回执 — 请用简洁自然的话向用户汇报结果]`,
    `- 任务：${run.title} (${run.workId})`,
    `- 项目：${path.basename(run.projectPath)} (${run.projectPath})`,
    `- 状态：${status === 'delivered' ? '已完成待验收' : '执行失败'}`,
    ...(run.branchName ? [`- 隔离分支：${run.branchName}`] : []),
    `- 改动与交付：${delivery.summary}`,
    ...(delivery.filesChanged.length > 0 ? [`- 涉及文件：${delivery.filesChanged.slice(0, 12).join(', ')}`] : []),
    ...(delivery.diffStat ? [`- Diff 统计：\n${delivery.diffStat.slice(0, 1200)}`] : []),
    ...(workerReply ? [`- 执行会话最终回复摘要：\n${workerReply.slice(0, 2000)}`] : []),
    '',
    '请直接面向用户总结执行结果；如果有代码改动，提醒用户可以在右侧「任务」抽屉查看 Diff 并一键合并或丢弃。',
  ].join('\n');

  const attemptReport = async (): Promise<boolean> => {
    const res = await runDetachedChatTurn(
      {
        sessionId: mainSessionId,
        userId,
        content: reportText,
        options: {
          cwd: botDir,
          projectPath: botDir,
          model: freshBot.model ?? undefined,
          effort: freshBot.effort ?? undefined,
          permissionMode: 'bypassPermissions',
        },
      },
      { runtime: providerRuntimeService },
    );
    return res.started;
  };

  try {
    const started = await attemptReport();
    if (!started) {
      // Main chat was busy mid-turn; retry once after a brief delay.
      const timer = setTimeout(() => {
        void attemptReport().catch(() => {});
      }, 4500);
      timer.unref?.();
    }
  } catch (err) {
    console.warn('[Bots] Failed to report work completion to main session:', err);
  }
}

const VALID_PROVIDERS = new Set<LLMProvider>(['claude', 'codex', 'cursor', 'opencode', 'antigravity']);
const VALID_AVATARS = new Set([
  'fox', 'cat', 'owl', 'bear', 'rabbit', 'wolf',
  'panda', 'deer', 'whale', 'crane', 'shiba', 'penguin',
  'elephant', 'lion', 'turtle', 'snail', 'bat', 'lamb',
]);
const VALID_PALETTES = new Set([
  'amber', 'indigo', 'emerald', 'rose', 'sky', 'violet', 'coral', 'slate',
  'fox', 'sage', 'cyan', 'plum',
]);
const VALID_GRANT_LEVELS = new Set<BotGrantLevel>(['read', 'write', 'commands', 'full']);

export type BotView = {
  botId: string;
  name: string;
  description: string;
  avatarPreset: string;
  avatarPalette: string;
  provider: LLMProvider;
  model: string | null;
  effort: string | null;
  mainSessionId: string | null;
  workspaceDir: string;
  grants: BotProjectGrant[];
  limits: BotLimits;
  paused: boolean;
  roleMarkdown: string;
  notes: BotNoteEntry[];
  workRuns: BotWorkRunView[];
  createdAt: string;
  updatedAt: string;
};

export type BotWorkRunView = {
  workId: string;
  botId: string;
  sessionId: string;
  projectPath: string;
  worktreePath: string | null;
  branchName: string | null;
  grantLevel: BotGrantLevel;
  title: string;
  prompt: string;
  status: BotWorkStatus;
  delivery: BotDeliveryReport | null;
  createdAt: string;
  updatedAt: string;
};

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeProvider(raw: unknown): LLMProvider {
  if (typeof raw === 'string' && VALID_PROVIDERS.has(raw as LLMProvider)) {
    return raw as LLMProvider;
  }
  return 'antigravity';
}

function expandGrantPath(rawPath: string): string {
  let cleaned = rawPath.trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned) return '';
  if (cleaned === '~') return os.homedir();
  if (cleaned.startsWith('~/')) return path.join(os.homedir(), cleaned.slice(2));
  return cleaned;
}

function normalizeGrants(raw: unknown): BotProjectGrant[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: BotProjectGrant[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const rawPath = typeof rec.projectPath === 'string' ? rec.projectPath.trim() : '';
    if (!rawPath) continue;
    const expanded = expandGrantPath(rawPath);
    if (!expanded) continue;
    if (!path.isAbsolute(expanded)) {
      throw new AppError(`Grant projectPath "${rawPath}" must be an absolute path.`, {
        code: 'INVALID_GRANT_PATH',
        statusCode: 400,
      });
    }
    const resolved = path.resolve(expanded);
    if (seen.has(resolved)) continue;
    const level = typeof rec.level === 'string' && VALID_GRANT_LEVELS.has(rec.level as BotGrantLevel)
      ? (rec.level as BotGrantLevel)
      : 'commands';
    seen.add(resolved);
    out.push({ projectPath: resolved, level });
  }
  return out;
}

function mapGrantLevelToPermissionMode(level: BotGrantLevel): string {
  switch (level) {
    case 'read':
      return 'plan';
    case 'write':
      return 'acceptEdits';
    case 'commands':
    case 'full':
    default:
      return 'bypassPermissions';
  }
}

function toWorkRunView(row: BotWorkRunRow): BotWorkRunView {
  return {
    workId: row.work_id,
    botId: row.bot_id,
    sessionId: row.session_id,
    projectPath: row.project_path,
    worktreePath: row.worktree_path,
    branchName: row.branch_name,
    grantLevel: VALID_GRANT_LEVELS.has(row.grant_level as BotGrantLevel)
      ? (row.grant_level as BotGrantLevel)
      : 'commands',
    title: row.title,
    prompt: row.prompt,
    status: row.status,
    delivery: parseJsonSafe<BotDeliveryReport | null>(row.delivery_json, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout.trim();
}

async function isGitRepository(dir: string): Promise<boolean> {
  try {
    const out = await runGit(dir, ['rev-parse', '--is-inside-work-tree']);
    return out === 'true';
  } catch {
    return false;
  }
}

async function createIsolatedWorktree(
  botId: string,
  workId: string,
  projectPath: string,
  title: string,
): Promise<{ worktreePath: string; branchName: string } | null> {
  if (!(await isGitRepository(projectPath))) {
    return null;
  }
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28) || 'task';
  const shortId = workId.replace(/^work-/, '').slice(0, 8);
  const branchName = `bot/${botId.replace(/^bot-/, '')}-${slug}-${shortId}`;
  const worktreePath = path.join(botSpaceService.getBotDir(botId), 'worktrees', workId);
  await mkdir(path.dirname(worktreePath), { recursive: true });
  await runGit(projectPath, ['worktree', 'add', '-b', branchName, worktreePath, 'HEAD']);
  return { worktreePath, branchName };
}

async function collectDeliverySnapshot(
  projectPath: string,
  worktreePath: string | null,
  branchName: string | null,
  error: string | null,
): Promise<BotDeliveryReport> {
  const targetDir = worktreePath && fsSync.existsSync(worktreePath) ? worktreePath : projectPath;
  let filesChanged: string[] = [];
  let diffStat = '';
  let commitCount = 0;

  try {
    if (await isGitRepository(targetDir)) {
      const statusOut = await runGit(targetDir, ['status', '--short']);
      filesChanged = statusOut
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      diffStat = await runGit(targetDir, ['diff', '--stat']).catch(() => '');
      if (worktreePath && branchName) {
        const countOut = await runGit(projectPath, ['rev-list', '--count', `HEAD..${branchName}`]).catch(() => '0');
        commitCount = Number.parseInt(countOut, 10) || 0;
        if (!diffStat && commitCount > 0) {
          diffStat = await runGit(projectPath, ['diff', '--stat', `HEAD...${branchName}`]).catch(() => '');
        }
      }
    }
  } catch {
    // Non-git workspace or git unavailable.
  }

  const summaryParts: string[] = [];
  if (error) {
    summaryParts.push(`执行异常：${error}`);
  } else if (commitCount > 0 || filesChanged.length > 0) {
    if (commitCount > 0) summaryParts.push(`新增 ${commitCount} 个提交`);
    if (filesChanged.length > 0) summaryParts.push(`${filesChanged.length} 个未提交变更`);
  } else {
    summaryParts.push('任务已完成，工作区无代码变更');
  }

  return {
    summary: summaryParts.join(' · '),
    filesChanged,
    diffStat,
    commitCount,
    error,
    reportedAt: new Date().toISOString(),
  };
}

async function buildBotView(row: BotRow): Promise<BotView> {
  const [roleMarkdown, notes] = await Promise.all([
    botSpaceService.readRole(row.bot_id),
    botSpaceService.listNotes(row.bot_id),
  ]);
  const workRuns = botsDb.listWorkRunsByBot(row.bot_id, 30).map(toWorkRunView);
  return {
    botId: row.bot_id,
    name: row.name,
    description: row.description,
    avatarPreset: row.avatar_preset,
    avatarPalette: row.avatar_palette,
    provider: normalizeProvider(row.provider),
    model: row.model,
    effort: row.effort,
    mainSessionId: row.main_session_id,
    workspaceDir: botSpaceService.getBotDir(row.bot_id),
    grants: parseJsonSafe<BotProjectGrant[]>(row.grants_json, []),
    limits: parseJsonSafe<BotLimits>(row.limits_json, {}),
    paused: Boolean(row.paused),
    roleMarkdown,
    notes,
    workRuns,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function buildStarterRoleMarkdown(name: string, description: string): string {
  return [
    `# ${name}`,
    '',
    description || '你的专属数字员工，负责在授权项目内自主调研、编码、验证并汇报交付。',
    '',
    '## 工作原则',
    '- 接到任务后先读清项目上下文再动手修改，保持改动聚焦最小化。',
    '- 修改代码后主动运行对应测试/构建验证，并在交付时附带结果摘要。',
    '- 长期经验与项目约定可记录在你的 `notes/` 目录里供后续复用。',
    '',
  ].join('\n');
}

function buildWorkPrompt(bot: BotRow, roleMarkdown: string, taskPrompt: string, grantLevel: BotGrantLevel): string {
  const levelHint =
    grantLevel === 'read'
      ? '当前仅拥有【只读】权限，严禁修改文件或执行破坏性命令，只做分析与方案汇报。'
      : '你正运行在独立隔离的 Git Worktree 分支中，可放心修改代码并运行测试验证；完成后给出简洁的改动摘要与验证结论。';

  return [
    `<BOT_ROLE name="${bot.name}">`,
    roleMarkdown.trim(),
    `</BOT_ROLE>`,
    `<BOT_WORK_CONTEXT grant="${grantLevel}">`,
    levelHint,
    `</BOT_WORK_CONTEXT>`,
    '',
    taskPrompt.trim(),
  ].join('\n');
}

/**
 * Core application service for Airhelm Bots (ROLE.md, persistent notes,
 * per-project 4-tier grants, isolated Git Worktree `bot_work` execution,
 * structured delivery cards with merge/discard, and Bot-to-Bot handoff).
 *
 * Used by `bots.routes.ts` and exported through `server/modules/bots/index.ts`.
 */
export const botsService = {
  configureRuntime(config: BotRuntimeConfig): void {
    runtimeConfig = config;
  },

  /**
   * Turn-level enricher registered with the WebSocket chat gateway so EVERY
   * message sent into a Bot's `bot_main` or `bot_work` session automatically
   * carries the Bot's live ROLE.md, notes, project grants, work ledger, and
   * scoped local HTTP MCP tools — without leaking system boilerplate into UI bubbles.
   */
  async enrichRuntimeOptions(
    ctx: Parameters<RuntimeOptionsEnricher>[0],
  ): Promise<{ command?: string; runtimeOptions?: AnyRecord } | void> {
    const mainBot = botsDb.getBotByMainSessionId(ctx.sessionId);
    if (mainBot) {
      const preamble = await buildMainContextPreamble(mainBot);
      const mcpEntry = buildBotMcpServerEntry(mainBot.bot_id, 'main');
      const existingMcp = Array.isArray(ctx.runtimeOptions.mcpServers)
        ? (ctx.runtimeOptions.mcpServers as AnyRecord[])
        : [];
      const mergedMcp = mcpEntry ? [...existingMcp, mcpEntry] : existingMcp;
      const supportsNativeSystemPrompt = ctx.provider === 'antigravity' || ctx.provider === 'claude';

      const nextOptions: AnyRecord = {
        ...ctx.runtimeOptions,
        permissionMode: ctx.runtimeOptions.permissionMode || 'bypassPermissions',
        ...(mainBot.model && !ctx.runtimeOptions.model ? { model: mainBot.model } : {}),
        ...(mainBot.effort && !ctx.runtimeOptions.effort ? { effort: mainBot.effort } : {}),
        ...(supportsNativeSystemPrompt ? { systemPromptAppend: preamble } : {}),
        ...(mergedMcp.length > 0 ? { mcpServers: mergedMcp } : {}),
      };

      // Providers without native systemPrompt.append receive the context block on first turn.
      const nextCommand =
        !supportsNativeSystemPrompt && !ctx.providerSessionId
          ? `${preamble}\n\n${ctx.command}`
          : undefined;

      return {
        ...(nextCommand !== undefined ? { command: nextCommand } : {}),
        runtimeOptions: nextOptions,
      };
    }

    const workRun = botsDb.getWorkRunBySessionId(ctx.sessionId);
    if (workRun) {
      const bot = botsDb.getBotById(workRun.bot_id);
      if (!bot) return;
      const preamble = await buildWorkContextPreamble(bot, workRun);
      const mcpEntry = buildBotMcpServerEntry(bot.bot_id, 'work');
      const existingMcp = Array.isArray(ctx.runtimeOptions.mcpServers)
        ? (ctx.runtimeOptions.mcpServers as AnyRecord[])
        : [];
      const mergedMcp = mcpEntry ? [...existingMcp, mcpEntry] : existingMcp;
      const supportsNativeSystemPrompt = ctx.provider === 'antigravity' || ctx.provider === 'claude';

      return {
        runtimeOptions: {
          ...ctx.runtimeOptions,
          ...(supportsNativeSystemPrompt ? { systemPromptAppend: preamble } : {}),
          ...(mergedMcp.length > 0 ? { mcpServers: mergedMcp } : {}),
        },
      };
    }
  },

  async listBots(): Promise<BotView[]> {
    const rows = botsDb.listBots();
    return Promise.all(rows.map(buildBotView));
  },

  async getBot(botId: string): Promise<BotView> {
    const row = botsDb.getBotById(botId);
    if (!row) {
      throw new AppError(`Bot "${botId}" was not found.`, {
        code: 'BOT_NOT_FOUND',
        statusCode: 404,
      });
    }
    return buildBotView(row);
  },

  async createBot(input: {
    name: string;
    description?: string;
    avatarPreset?: string;
    avatarPalette?: string;
    provider?: string;
    model?: string | null;
    effort?: string | null;
    grants?: BotProjectGrant[];
    limits?: BotLimits;
    roleMarkdown?: string;
  }): Promise<BotView> {
    const name = input.name?.trim();
    if (!name) {
      throw new AppError('Bot name is required.', { code: 'INVALID_BOT_NAME', statusCode: 400 });
    }

    const botId = `bot-${randomBytes(5).toString('hex')}`;
    const description = (input.description ?? '').trim();
    const avatarPreset = VALID_AVATARS.has(input.avatarPreset ?? '') ? input.avatarPreset! : 'fox';
    const avatarPalette = VALID_PALETTES.has(input.avatarPalette ?? '') ? input.avatarPalette! : 'fox';
    const provider = normalizeProvider(input.provider);
    const grants = normalizeGrants(input.grants);
    const roleMarkdown = input.roleMarkdown?.trim()
      ? input.roleMarkdown
      : buildStarterRoleMarkdown(name, description);

    await botSpaceService.ensureSpace(botId, roleMarkdown);

    // Kettu-style lazy main session: do not create an empty dangling session row
    // until the user actually sends their first message to this Bot.
    const row = botsDb.createBot({
      botId,
      name,
      description,
      avatarPreset,
      avatarPalette,
      provider,
      model: input.model ?? null,
      effort: input.effort ?? null,
      mainSessionId: null,
      grants,
      limits: input.limits ?? {},
    });

    broadcastBotUpdated(botId);
    return buildBotView(row);
  },

  async updateBot(
    botId: string,
    patch: {
      name?: string;
      description?: string;
      avatarPreset?: string;
      avatarPalette?: string;
      provider?: string;
      model?: string | null;
      effort?: string | null;
      grants?: BotProjectGrant[];
      limits?: BotLimits;
      paused?: boolean;
      roleMarkdown?: string;
    },
  ): Promise<BotView> {
    const existing = botsDb.getBotById(botId);
    if (!existing) {
      throw new AppError(`Bot "${botId}" was not found.`, {
        code: 'BOT_NOT_FOUND',
        statusCode: 404,
      });
    }

    if (typeof patch.roleMarkdown === 'string') {
      await botSpaceService.writeRole(botId, patch.roleMarkdown);
    }

    const updated = botsDb.updateBot(botId, {
      ...(patch.name?.trim() ? { name: patch.name.trim() } : {}),
      ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
      ...(patch.avatarPreset && VALID_AVATARS.has(patch.avatarPreset) ? { avatarPreset: patch.avatarPreset } : {}),
      ...(patch.avatarPalette && VALID_PALETTES.has(patch.avatarPalette) ? { avatarPalette: patch.avatarPalette } : {}),
      ...(patch.provider ? { provider: normalizeProvider(patch.provider) } : {}),
      ...(patch.model !== undefined ? { model: patch.model } : {}),
      ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
      ...(patch.grants !== undefined ? { grants: normalizeGrants(patch.grants) } : {}),
      ...(patch.limits !== undefined ? { limits: patch.limits } : {}),
      ...(patch.paused !== undefined ? { paused: Boolean(patch.paused) } : {}),
    });

    if (!updated) {
      throw new AppError(`Bot "${botId}" was not found.`, {
        code: 'BOT_NOT_FOUND',
        statusCode: 404,
      });
    }

    broadcastBotUpdated(botId);
    return buildBotView(updated);
  },

  async deleteBot(botId: string): Promise<boolean> {
    const existing = botsDb.getBotById(botId);
    if (!existing) {
      return false;
    }
    const runs = botsDb.listWorkRunsByBot(botId, 100);
    for (const run of runs) {
      if (run.worktree_path && fsSync.existsSync(run.worktree_path)) {
        await runGit(run.project_path, ['worktree', 'remove', '--force', run.worktree_path]).catch(() => {});
      }
    }
    const deleted = botsDb.deleteBot(botId);
    await botSpaceService.removeSpace(botId).catch(() => {});
    broadcastBotUpdated(botId);
    return deleted;
  },

  async ensureMainSession(botId: string): Promise<{ sessionId: string; provider: LLMProvider; projectPath: string }> {
    const bot = botsDb.getBotById(botId);
    if (!bot) {
      throw new AppError(`Bot "${botId}" was not found.`, {
        code: 'BOT_NOT_FOUND',
        statusCode: 404,
      });
    }
    const provider = normalizeProvider(bot.provider);
    const botDir = await botSpaceService.ensureSpace(botId);
    const existingSession = bot.main_session_id ? sessionsDb.getSessionById(bot.main_session_id) : null;
    if (existingSession && existingSession.provider === provider) {
      return { sessionId: existingSession.session_id, provider, projectPath: botDir };
    }
    const mainSessionId = randomUUID();
    sessionsDb.createAppSession(mainSessionId, provider, botDir, `${bot.name} · 主对话`);
    if (bot.model) sessionsDb.setSessionModel(mainSessionId, bot.model);
    if (bot.effort) sessionsDb.setSessionEffort(mainSessionId, bot.effort);
    sessionsDb.setSessionPermissionMode(mainSessionId, 'bypassPermissions');
    botsDb.updateBot(botId, { mainSessionId });
    await broadcastSessionUpserted(mainSessionId);
    broadcastBotUpdated(botId);
    return { sessionId: mainSessionId, provider, projectPath: botDir };
  },

  /** Starts a fresh main conversation for a Bot while keeping its ROLE.md, notes, and grants intact. */
  async resetMainSession(botId: string): Promise<{ sessionId: string; provider: LLMProvider; projectPath: string }> {
    const bot = botsDb.getBotById(botId);
    if (!bot) {
      throw new AppError(`Bot "${botId}" was not found.`, {
        code: 'BOT_NOT_FOUND',
        statusCode: 404,
      });
    }
    const provider = normalizeProvider(bot.provider);
    const botDir = await botSpaceService.ensureSpace(botId);
    const mainSessionId = randomUUID();
    sessionsDb.createAppSession(mainSessionId, provider, botDir, `${bot.name} · 主对话`);
    if (bot.model) sessionsDb.setSessionModel(mainSessionId, bot.model);
    if (bot.effort) sessionsDb.setSessionEffort(mainSessionId, bot.effort);
    sessionsDb.setSessionPermissionMode(mainSessionId, 'bypassPermissions');
    botsDb.updateBot(botId, { mainSessionId });
    await broadcastSessionUpserted(mainSessionId);
    broadcastBotUpdated(botId);
    return { sessionId: mainSessionId, provider, projectPath: botDir };
  },

  async listNotes(botId: string): Promise<BotNoteEntry[]> {
    if (!botsDb.getBotById(botId)) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    return botSpaceService.listNotes(botId);
  },

  async saveNote(botId: string, fileName: string, content: string): Promise<BotNoteEntry> {
    if (!botsDb.getBotById(botId)) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    const note = await botSpaceService.writeNote(botId, fileName, content);
    broadcastBotUpdated(botId);
    return note;
  },

  async deleteNote(botId: string, fileName: string): Promise<boolean> {
    if (!botsDb.getBotById(botId)) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    const deleted = await botSpaceService.deleteNote(botId, fileName);
    broadcastBotUpdated(botId);
    return deleted;
  },

  /**
   * Dispatches an isolated `bot_work` task on a granted project (creating a Git
   * Worktree when the grant permits file edits), executes it via the shared
   * detached chat turn runner, and records a structured delivery report upon
   * completion.
   */
  async dispatchWork(
    botId: string,
    input: {
      projectPath: string;
      title: string;
      prompt: string;
      useWorktree?: boolean;
      userId?: string | number | null;
      executeTurn?: typeof runDetachedChatTurn;
    },
  ): Promise<BotWorkRunView> {
    const bot = botsDb.getBotById(botId);
    if (!bot) {
      throw new AppError(`Bot "${botId}" was not found.`, { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    if (bot.paused) {
      throw new AppError(`Bot "${bot.name}" is paused.`, { code: 'BOT_PAUSED', statusCode: 409 });
    }

    const projectPath = path.resolve(input.projectPath.trim());
    const grants = parseJsonSafe<BotProjectGrant[]>(bot.grants_json, []);
    const matchedGrant = grants.find((g) => path.resolve(g.projectPath) === projectPath);
    if (!matchedGrant) {
      throw new AppError(`Bot "${bot.name}" does not have permission grant for "${projectPath}".`, {
        code: 'BOT_GRANT_DENIED',
        statusCode: 403,
      });
    }

    const title = input.title.trim() || input.prompt.trim().slice(0, 48) || 'Bot 任务';
    const prompt = input.prompt.trim();
    if (!prompt) {
      throw new AppError('Work prompt is required.', { code: 'PROMPT_REQUIRED', statusCode: 400 });
    }

    const workId = `work-${randomBytes(5).toString('hex')}`;
    const shouldUseWorktree = matchedGrant.level !== 'read' && input.useWorktree !== false;
    const worktree = shouldUseWorktree
      ? await createIsolatedWorktree(botId, workId, projectPath, title).catch(() => null)
      : null;

    const effectiveCwd = worktree?.worktreePath ?? projectPath;
    const provider = normalizeProvider(bot.provider);
    const workSessionId = randomUUID();
    const permissionMode = mapGrantLevelToPermissionMode(matchedGrant.level);

    sessionsDb.createAppSession(workSessionId, provider, effectiveCwd, `${bot.name} · ${title}`);
    if (bot.model) sessionsDb.setSessionModel(workSessionId, bot.model);
    if (bot.effort) sessionsDb.setSessionEffort(workSessionId, bot.effort);
    sessionsDb.setSessionPermissionMode(workSessionId, permissionMode);

    const workRow = botsDb.createWorkRun({
      workId,
      botId,
      sessionId: workSessionId,
      projectPath,
      worktreePath: worktree?.worktreePath ?? null,
      branchName: worktree?.branchName ?? null,
      grantLevel: matchedGrant.level,
      title,
      prompt,
    });

    await broadcastSessionUpserted(workSessionId);
    broadcastBotUpdated(botId);

    const roleMarkdown = await botSpaceService.readRole(botId);
    const fullPrompt = buildWorkPrompt(bot, roleMarkdown, prompt, matchedGrant.level);
    const runner = input.executeTurn ?? runDetachedChatTurn;
    const isCustomTestRunner = Boolean(input.executeTurn);

    // Run asynchronously so the HTTP/MCP dispatch returns immediately with the live sessionId.
    void runner(
      {
        sessionId: workSessionId,
        userId: input.userId ?? null,
        content: fullPrompt,
        options: {
          cwd: effectiveCwd,
          projectPath: effectiveCwd,
          model: bot.model ?? undefined,
          effort: bot.effort ?? undefined,
          permissionMode,
        },
      },
      { runtime: providerRuntimeService },
    )
      .then(async (outcome) => {
        const delivery = await collectDeliverySnapshot(
          projectPath,
          worktree?.worktreePath ?? null,
          worktree?.branchName ?? null,
          outcome.error,
        );
        const workerReply = isCustomTestRunner ? '' : await readWorkSessionFinalReply(workSessionId);
        if (!outcome.error && delivery.filesChanged.length === 0 && delivery.commitCount === 0 && workerReply) {
          delivery.summary = workerReply.split('\n').find((l) => l.trim())?.slice(0, 140) || delivery.summary;
        }
        const finalStatus: BotWorkStatus = outcome.error ? 'failed' : 'delivered';
        botsDb.updateWorkRun(workId, {
          status: finalStatus,
          delivery,
        });
        await botSpaceService.writeInboxMemo(
          botId,
          `delivery-${workId}`,
          [
            `# 交付汇报：${title}`,
            `- 状态：${outcome.error ? '失败' : '已交付'}`,
            `- 项目：${projectPath}`,
            ...(worktree ? [`- 分支：\`${worktree.branchName}\``] : []),
            `- 摘要：${delivery.summary}`,
            ...(delivery.diffStat ? ['', '```', delivery.diffStat, '```'] : []),
            ...(workerReply ? ['', '## 执行回复', workerReply.slice(0, 3000)] : []),
          ].join('\n'),
        );
        broadcastBotUpdated(botId);
        if (!isCustomTestRunner) {
          void notifyMainSessionOfWorkCompletion(
            bot,
            { workId, title, projectPath, branchName: worktree?.branchName ?? null },
            finalStatus,
            delivery,
            workerReply,
            input.userId ?? null,
          );
        }
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        const failedDelivery: BotDeliveryReport = {
          summary: `后台执行异常：${message}`,
          filesChanged: [],
          diffStat: '',
          commitCount: 0,
          error: message,
          reportedAt: new Date().toISOString(),
        };
        botsDb.updateWorkRun(workId, {
          status: 'failed',
          delivery: failedDelivery,
        });
        broadcastBotUpdated(botId);
      });

    return toWorkRunView(workRow);
  },

  async getWorkDiff(botId: string, workId: string): Promise<{ status: string; diff: string; branchName: string | null }> {
    const run = botsDb.getWorkRunById(workId);
    if (!run || run.bot_id !== botId) {
      throw new AppError(`Work run "${workId}" was not found.`, { code: 'WORK_NOT_FOUND', statusCode: 404 });
    }
    const targetDir = run.worktree_path && fsSync.existsSync(run.worktree_path)
      ? run.worktree_path
      : run.project_path;
    const status = await runGit(targetDir, ['status', '--short']).catch(() => '');
    const sections: string[] = [];

    const workingDiff = await runGit(targetDir, ['diff', 'HEAD']).catch(() =>
      runGit(targetDir, ['diff']).catch(() => ''),
    );
    if (workingDiff.trim()) {
      sections.push(workingDiff.trimEnd());
    } else if (run.branch_name) {
      const branchDiff = await runGit(run.project_path, ['diff', `HEAD...${run.branch_name}`]).catch(() => '');
      if (branchDiff.trim()) {
        sections.push(branchDiff.trimEnd());
      }
    }

    // Include brand-new untracked files in the worktree so the Diff modal never looks empty.
    const untrackedRaw = await runGit(targetDir, ['ls-files', '--others', '--exclude-standard']).catch(() => '');
    const untrackedFiles = untrackedRaw
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 20);
    let untrackedBytes = 0;
    for (const relPath of untrackedFiles) {
      if (untrackedBytes > 64 * 1024) break;
      const absPath = path.join(targetDir, relPath);
      try {
        const stat = fsSync.statSync(absPath);
        if (!stat.isFile() || stat.size > 32 * 1024) {
          sections.push(`diff --git a/${relPath} b/${relPath}\nnew file (${stat.size} bytes, omitted)`);
          continue;
        }
        const raw = fsSync.readFileSync(absPath);
        if (raw.includes(0)) {
          sections.push(`diff --git a/${relPath} b/${relPath}\nBinary file (${stat.size} bytes)`);
          continue;
        }
        const text = raw.toString('utf8');
        untrackedBytes += raw.length;
        const lines = text.replace(/\r\n/g, '\n').split('\n');
        if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
        const body = lines.map((l) => `+${l}`).join('\n');
        sections.push(
          [
            `diff --git a/${relPath} b/${relPath}`,
            'new file mode 100644',
            '--- /dev/null',
            `+++ b/${relPath}`,
            `@@ -0,0 +1,${lines.length} @@`,
            body,
          ].join('\n'),
        );
      } catch {
        // Ignore unreadable transient files.
      }
    }

    return { status, diff: sections.join('\n\n'), branchName: run.branch_name };
  },

  async resolveWorkDelivery(
    botId: string,
    workId: string,
    action: 'merge' | 'discard',
  ): Promise<BotWorkRunView> {
    const run = botsDb.getWorkRunById(workId);
    if (!run || run.bot_id !== botId) {
      throw new AppError(`Work run "${workId}" was not found.`, { code: 'WORK_NOT_FOUND', statusCode: 404 });
    }

    if (action === 'merge') {
      if (!run.worktree_path || !run.branch_name) {
        const updated = botsDb.updateWorkRun(workId, { status: 'merged' })!;
        return toWorkRunView(updated);
      }

      // Auto-commit any uncommitted edits inside the isolated worktree so merge carries all work cleanly.
      if (fsSync.existsSync(run.worktree_path)) {
        const dirty = await runGit(run.worktree_path, ['status', '--porcelain']).catch(() => '');
        if (dirty.trim()) {
          await runGit(run.worktree_path, ['add', '-A']);
          await runGit(run.worktree_path, ['commit', '-m', `bot(${botId}): ${run.title}`]);
        }
      }

      await runGit(run.project_path, ['merge', '--no-ff', run.branch_name, '-m', `Merge ${run.branch_name}: ${run.title}`]);
      if (fsSync.existsSync(run.worktree_path)) {
        await runGit(run.project_path, ['worktree', 'remove', '--force', run.worktree_path]).catch(() => {});
      }
      await runGit(run.project_path, ['branch', '-d', run.branch_name]).catch(() => {});

      const updated = botsDb.updateWorkRun(workId, { status: 'merged' })!;
      broadcastBotUpdated(botId);
      return toWorkRunView(updated);
    }

    // Discard worktree & branch cleanly.
    if (run.worktree_path) {
      if (fsSync.existsSync(run.worktree_path)) {
        await runGit(run.project_path, ['worktree', 'remove', '--force', run.worktree_path]).catch(async () => {
          await rm(run.worktree_path!, { recursive: true, force: true });
        });
      }
    }
    if (run.branch_name) {
      await runGit(run.project_path, ['branch', '-D', run.branch_name]).catch(() => {});
    }

    const updated = botsDb.updateWorkRun(workId, { status: 'discarded' })!;
    broadcastBotUpdated(botId);
    return toWorkRunView(updated);
  },

  async handoffToBot(
    sourceBotId: string,
    targetBotId: string,
    brief: string,
    userId?: string | number | null,
  ): Promise<{ targetSessionId: string; memoPath: string }> {
    const source = botsDb.getBotById(sourceBotId);
    const target = botsDb.getBotById(targetBotId);
    if (!source || !target) {
      throw new AppError('Source or target Bot not found.', { code: 'BOT_NOT_FOUND', statusCode: 404 });
    }
    const cleanBrief = brief.trim();
    if (!cleanBrief) {
      throw new AppError('Handoff brief is required.', { code: 'BRIEF_REQUIRED', statusCode: 400 });
    }

    const memoPath = await botSpaceService.writeInboxMemo(
      targetBotId,
      `handoff-from-${source.bot_id}`,
      `# 来自 ${source.name} 的任务交接\n\n${cleanBrief}\n`,
    );
    const main = await this.ensureMainSession(targetBotId);
    const targetRole = await botSpaceService.readRole(targetBotId);
    void runDetachedChatTurn(
      {
        sessionId: main.sessionId,
        userId: userId ?? null,
        content: [
          `<BOT_ROLE name="${target.name}">`,
          targetRole.trim(),
          `</BOT_ROLE>`,
          `[来自 ${source.name} 的交接任务]`,
          cleanBrief,
        ].join('\n'),
        options: {
          cwd: main.projectPath,
          projectPath: main.projectPath,
          model: target.model ?? undefined,
          effort: target.effort ?? undefined,
          permissionMode: 'bypassPermissions',
        },
      },
      { runtime: providerRuntimeService },
    ).catch((err) => {
      console.error('[Bots] Handoff turn failed:', err);
    });

    return { targetSessionId: main.sessionId, memoPath };
  },
};
