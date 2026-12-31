import { randomBytes, timingSafeEqual } from 'node:crypto';

import {
  botsDb,
  type BotDeliveryCheck,
  type BotDeliveryStep,
  type BotGrantLevel,
  type BotRoutineReportPolicy,
  type BotRoutineScheduleKind,
  type BotWorkVisibility,
} from '@/modules/database/index.js';
import { sessionsService } from '@/modules/providers/index.js';
import { AppError } from '@/shared/utils.js';

import { botChannelsService } from './bot-channels.service.js';
import { botsService } from './bots.service.js';

type BotMcpRole = 'main' | 'work';

type BotMcpCallContext = {
  sessionId?: string | null;
  workId?: string | null;
};

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

type McpToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

const MCP_PROTOCOL_VERSION = '2025-03-26';
const mcpBearerToken = randomBytes(32).toString('hex');

const MAIN_ONLY_TOOLS = new Set([
  'list_targets',
  'request_bot_target_access',
  'dispatch_work',
  'list_bot_work',
  'get_bot_work',
  'send_work_message',
  'stop_work',
  'set_work_visibility',
  'answer_work_request',
  'undo_bot_note',
  'open_bot_chat',
  'list_bot_routines',
  'create_bot_routine',
  'update_bot_routine',
  'delete_bot_routine',
  'run_bot_routine',
  'list_bot_channel_targets',
  'send_bot_channel_message',
]);

const WORK_ONLY_TOOLS = new Set(['report_delivery', 'escalate_work_request']);

const ALL_BOT_TOOLS: McpToolDefinition[] = [
  {
    name: 'list_targets',
    description:
      'List all registered projects on this computer, whether each project is granted to this Bot (and at what level), available AI agent providers, and this Bot\'s workspace path.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'request_bot_target_access',
    description:
      'Pop an interactive one-click Authorization Card directly inside the user\'s chat for an ungranted project or local directory (options: Deny, Just Once, Add to Grants, or Register as Project & Allow).',
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: {
          type: 'string',
          description: 'Absolute path (or ~/ path) of the project or folder requiring access.',
        },
        requestedLevel: {
          type: 'string',
          enum: ['read', 'write', 'commands', 'full'],
          description: 'Requested permission tier (default "commands").',
        },
        reason: {
          type: 'string',
          description: 'Clear 1-sentence reason shown on the user\'s authorization card.',
        },
      },
      required: ['targetPath', 'reason'],
      additionalProperties: false,
    },
  },
  {
    name: 'dispatch_work',
    description:
      'Start an isolated work sub-session. For repo tasks, pass `projectPath` (runs in an isolated Git Worktree; if not yet granted, automatically pops an inline authorization card in chat and starts as soon as the user clicks Allow!). For non-project tasks (research, scripts, ops), omit `projectPath` to run in this Bot\'s workspace. Supports cross-provider dispatch (`provider`/`model`), sequential chaining (`afterWorkId`), and visibility control.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: {
          type: ['string', 'null'],
          description:
            'Absolute path or project display name. Omit or pass null for general research/ops work inside this Bot\'s own workspace.',
        },
        title: {
          type: 'string',
          description: 'Short concise title for this work ticket (e.g. "修复登录超时并补单测").',
        },
        prompt: {
          type: 'string',
          description:
            'Complete self-contained execution instructions, context, and verification checks expected before report_delivery.',
        },
        provider: {
          type: 'string',
          enum: ['antigravity', 'claude', 'codex', 'opencode', 'cursor'],
          description: 'Optional agent engine override for this sub-session (defaults to Bot\'s provider).',
        },
        model: {
          type: 'string',
          description: 'Optional model ID override for this sub-session.',
        },
        effort: {
          type: 'string',
          description: 'Optional reasoning effort override.',
        },
        mode: {
          type: 'string',
          enum: ['read', 'write', 'commands', 'full'],
          description: 'Optional narrower permission ceiling (e.g. "read" for read-only inspection).',
        },
        useWorktree: {
          type: 'boolean',
          description: 'Isolate inside a Git Worktree branch (default true for non-read repo tasks).',
        },
        afterWorkId: {
          type: 'string',
          description: 'Optional workId that must complete before this task automatically starts (e.g. review after build).',
        },
        visibility: {
          type: 'string',
          enum: ['bot_private', 'project'],
          description: 'Default "bot_private" hides from outer project list; "project" exposes for direct user collaboration.',
        },
      },
      required: ['title', 'prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_bot_work',
    description:
      'List this Bot\'s active, queued, awaiting_approval, and recent work runs with status, branch, quality checks, and delivery summaries.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Maximum number of work runs to return (default 15).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_bot_work',
    description:
      'Inspect one dispatched work run in detail: status, branch, quality checks, changed files, git diff preview, and the latest assistant reply.',
    inputSchema: {
      type: 'object',
      properties: {
        workId: {
          type: 'string',
          description: 'The workId (e.g. work-xxxxxxxxxx) returned by dispatch_work or list_bot_work.',
        },
      },
      required: ['workId'],
      additionalProperties: false,
    },
  },
  {
    name: 'send_work_message',
    description:
      'Send follow-up instructions, course-correction, or additional context into a work sub-session (set interrupt=true to immediately steer/interrupt an in-flight turn).',
    inputSchema: {
      type: 'object',
      properties: {
        workId: { type: 'string', description: 'Target workId.' },
        text: { type: 'string', description: 'Instruction or answer to send to the work sub-session.' },
        interrupt: {
          type: 'boolean',
          description: 'Abort current turn and steer immediately (default false).',
        },
      },
      required: ['workId', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'stop_work',
    description: 'Immediately halt a running or queued work sub-session.',
    inputSchema: {
      type: 'object',
      properties: {
        workId: { type: 'string', description: 'Target workId to stop.' },
        reason: { type: 'string', description: 'Optional reason for stopping.' },
      },
      required: ['workId'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_work_visibility',
    description:
      'Switch a work sub-session between "bot_private" (hidden background work) and "project" (visible in the outer project list for direct user co-editing).',
    inputSchema: {
      type: 'object',
      properties: {
        workId: { type: 'string', description: 'Target workId.' },
        visibility: { type: 'string', enum: ['bot_private', 'project'] },
      },
      required: ['workId', 'visibility'],
      additionalProperties: false,
    },
  },
  {
    name: 'answer_work_request',
    description:
      'Answer an escalated question (`work_escalation`) from one of your work sub-sessions when you already know the answer from ROLE.md, memory, or conversation context.',
    inputSchema: {
      type: 'object',
      properties: {
        requestId: { type: 'string', description: 'The req-xxxxxxxxxx ID of the pending escalation request.' },
        answer: { type: 'string', description: 'Clear decision or answer sent back to resume the sub-session.' },
      },
      required: ['requestId', 'answer'],
      additionalProperties: false,
    },
  },
  {
    name: 'report_delivery',
    description:
      'Submit your completed work summary and verification checks (`checks: [{ name, ok, detail }]`). If any check has `ok: false`, delivery is rejected so you can fix the failure before delivering to the user.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: {
          type: 'string',
          description: 'Concise 1-2 line summary of what changed and how it was verified.',
        },
        checks: {
          type: 'array',
          description: 'Verification checks executed (e.g. typecheck, unit tests, lint, build).',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              ok: { type: 'boolean' },
              detail: { type: 'string' },
            },
            required: ['name', 'ok'],
            additionalProperties: false,
          },
        },
        checksDurationSec: {
          type: 'number',
          description: 'Optional total seconds spent running verification checks.',
        },
        steps: {
          type: 'array',
          description: 'Optional git delivery pipeline steps (push, pr, ci, merge).',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['push', 'pr', 'ci', 'merge'] },
              state: { type: 'string', enum: ['todo', 'running', 'done', 'failed'] },
              url: { type: 'string' },
            },
            required: ['kind', 'state'],
            additionalProperties: false,
          },
        },
        prUrl: {
          type: 'string',
          description: 'Optional Pull Request URL if opened.',
        },
      },
      required: ['summary'],
      additionalProperties: false,
    },
  },
  {
    name: 'escalate_work_request',
    description:
      'Pause and ask the coordinator Bot (or human user) when blocked on an ambiguous requirement or an action above your grant ceiling.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Concise question or permission escalation request.' },
        needsUser: {
          type: 'boolean',
          description: 'Set true if only the human user (not the coordinator Bot) may approve this.',
        },
      },
      required: ['question'],
      additionalProperties: false,
    },
  },
  {
    name: 'remember',
    description:
      'Save one durable fact, architecture rule, or user preference into Bot memory with a 1-line index description and automatic Undo snapshot. Never store secrets or transient logs.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short topic title (used to derive note filename).' },
        description: {
          type: 'string',
          description: 'One-line index summary so future sessions immediately know when to read this note.',
        },
        body: { type: 'string', description: 'Markdown body explaining the rule/fact and how to apply it.' },
        fileName: { type: 'string', description: 'Optional explicit Markdown filename.' },
      },
      required: ['title', 'description', 'body'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_bot_notes',
    description: 'List all persistent Markdown memory notes in this Bot\'s notes/ folder with 1-line summaries.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'read_bot_note',
    description: 'Read the full Markdown content of one persistent memory note from notes/.',
    inputSchema: {
      type: 'object',
      properties: {
        fileName: { type: 'string', description: 'Markdown file name (e.g. "project-rules.md").' },
      },
      required: ['fileName'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_bot_note',
    description: 'Create or update a persistent Markdown memory note in notes/ (automatically creates an Undo snapshot).',
    inputSchema: {
      type: 'object',
      properties: {
        fileName: { type: 'string', description: 'Markdown file name.' },
        content: { type: 'string', description: 'Full Markdown content to save.' },
      },
      required: ['fileName', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'undo_bot_note',
    description: 'Undo the most recent write to a persistent memory note.',
    inputSchema: {
      type: 'object',
      properties: {
        fileName: { type: 'string', description: 'Markdown file name to revert.' },
      },
      required: ['fileName'],
      additionalProperties: false,
    },
  },
  {
    name: 'open_bot_chat',
    description:
      'Open an independent parallel sibling topic conversation under this same Bot (sharing ROLE.md, memory, and grants, while keeping its own clean conversation context).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short topic title for the new chat thread.' },
        brief: { type: 'string', description: 'Context brief pre-seeded into the sibling chat.' },
        startTurn: {
          type: 'boolean',
          description: 'Immediately start an opening turn on the sibling chat (default false).',
        },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_bots',
    description:
      'List all peer Airhelm Bots (id, @handle, name, description, provider, granted projects) for ticket-style collaboration.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'handoff_to_bot',
    description:
      'Pass a specialized job ticket to another Airhelm Bot (by id, @handle, or name). Runs in an isolated ticket session under that Bot without polluting its main chat, and automatically returns the ticket result back here when done.',
    inputSchema: {
      type: 'object',
      properties: {
        targetBotId: {
          type: 'string',
          description: 'Target Bot id, @handle, or exact name from list_bots.',
        },
        title: {
          type: 'string',
          description: 'Short ticket title.',
        },
        brief: {
          type: 'string',
          description: 'Self-contained ticket brief and expected deliverable.',
        },
        projectPath: {
          type: ['string', 'null'],
          description: 'Optional project path (must be granted to the target Bot) or null for workspace execution.',
        },
      },
      required: ['targetBotId', 'brief'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_bot_routines',
    description: 'List all scheduled Routines bound to this Bot.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'create_bot_routine',
    description:
      'Create a recurring scheduled Routine bound to this Bot (interval in minutes, daily HH:MM, or one-shot ISO timestamp).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Short Routine name (e.g. "每日早上 PR 与测试巡检").' },
        prompt: { type: 'string', description: 'Autonomous prompt executed on each trigger.' },
        projectPath: {
          type: ['string', 'null'],
          description: 'Optional granted project path, or null to run in Bot workspace.',
        },
        scheduleKind: { type: 'string', enum: ['interval', 'daily', 'once'] },
        intervalMinutes: { type: 'integer', minimum: 1, description: 'Minutes between runs for interval routines.' },
        dailyTime: { type: 'string', description: 'Local HH:MM time (e.g. "09:30") for daily routines.' },
        runAt: { type: 'string', description: 'ISO timestamp for one-shot routines.' },
        reportPolicy: {
          type: 'string',
          enum: ['always', 'on_error', 'never'],
          description: 'When completed runs wake the main Bot chat (default "always").',
        },
        notifyChannel: {
          type: ['string', 'null'],
          enum: ['feishu', 'telegram', 'webhook', null],
          description: 'Optional paired external channel to push routine results to.',
        },
      },
      required: ['name', 'prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_bot_routine',
    description: 'Enable, pause, or modify an existing scheduled Routine on this Bot.',
    inputSchema: {
      type: 'object',
      properties: {
        routineId: { type: 'string' },
        name: { type: 'string' },
        prompt: { type: 'string' },
        enabled: { type: 'boolean' },
        intervalMinutes: { type: 'integer', minimum: 1 },
        dailyTime: { type: 'string' },
        reportPolicy: { type: 'string', enum: ['always', 'on_error', 'never'] },
      },
      required: ['routineId'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_bot_routine',
    description: 'Delete a scheduled Routine from this Bot.',
    inputSchema: {
      type: 'object',
      properties: {
        routineId: { type: 'string' },
      },
      required: ['routineId'],
      additionalProperties: false,
    },
  },
  {
    name: 'run_bot_routine',
    description: 'Trigger an immediate run of one of this Bot\'s Routines.',
    inputSchema: {
      type: 'object',
      properties: {
        routineId: { type: 'string' },
      },
      required: ['routineId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_bot_channel_targets',
    description: 'List verified external IM / Webhook targets (Feishu, Telegram, Webhook) configured on this Bot.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'send_bot_channel_message',
    description:
      'Push a proactive report or notification to a verified external channel (Feishu, Telegram, or Webhook). Call ONLY when explicitly asked by the owner.',
    inputSchema: {
      type: 'object',
      properties: {
        channelKey: { type: 'string', enum: ['feishu', 'telegram', 'webhook'] },
        targetId: { type: 'string', description: 'Optional target chatId from list_bot_channel_targets.' },
        title: { type: 'string', description: 'Optional card/header title.' },
        body: { type: 'string', description: 'Markdown/text message body.' },
      },
      required: ['channelKey', 'body'],
      additionalProperties: false,
    },
  },
];

function getToolsForRole(role: BotMcpRole): McpToolDefinition[] {
  if (role === 'main') {
    return ALL_BOT_TOOLS.filter((tool) => !WORK_ONLY_TOOLS.has(tool.name));
  }
  return ALL_BOT_TOOLS.filter((tool) => !MAIN_ONLY_TOOLS.has(tool.name));
}

function toolResultText(payload: unknown, isError = false): Record<string, unknown> {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

async function readWorkSessionLastReply(sessionId: string): Promise<string> {
  try {
    const history = await sessionsService.fetchHistory(sessionId, { limit: 20, offset: 0 });
    for (let i = history.messages.length - 1; i >= 0; i -= 1) {
      const msg = history.messages[i];
      if (msg.role === 'assistant' && msg.kind === 'text' && typeof msg.content === 'string' && msg.content.trim()) {
        return msg.content.trim().slice(0, 4000);
      }
    }
  } catch {
    // Work session transcript may not exist yet while starting.
  }
  return '';
}

function resolveWorkIdFromContext(botId: string, ctx: BotMcpCallContext): string | null {
  if (ctx.workId) return ctx.workId;
  if (ctx.sessionId) {
    const run = botsDb.getWorkRunBySessionId(ctx.sessionId);
    if (run && run.bot_id === botId) return run.work_id;
  }
  const latestRunning = botsDb
    .listWorkRunsByBot(botId, 10)
    .find((r) => r.status === 'running' || r.status === 'awaiting_approval');
  return latestRunning?.work_id ?? null;
}

async function executeBotToolCall(
  botId: string,
  role: BotMcpRole,
  name: string,
  args: Record<string, unknown>,
  ctx: BotMcpCallContext = {},
): Promise<Record<string, unknown>> {
  const allowed = getToolsForRole(role).some((tool) => tool.name === name);
  if (!allowed) {
    return toolResultText(`Tool "${name}" is not available for role "${role}".`, true);
  }

  const botRow = botsDb.getBotById(botId);
  if (!botRow) {
    return toolResultText(`Bot "${botId}" was not found.`, true);
  }

  try {
    switch (name) {
      case 'list_targets': {
        return toolResultText(botsService.listTargets(botId));
      }

      case 'request_bot_target_access': {
        const targetPath = typeof args.targetPath === 'string' ? args.targetPath.trim() : '';
        const reason = typeof args.reason === 'string' ? args.reason.trim() : '';
        if (!targetPath || !reason) {
          return toolResultText('targetPath and reason are required.', true);
        }
        const card = botsService.requestTargetAccess(botId, {
          targetPath,
          requestedLevel: typeof args.requestedLevel === 'string' ? (args.requestedLevel as BotGrantLevel) : 'commands',
          reason,
          chatSessionId: ctx.sessionId ?? botRow.main_session_id,
        });
        return toolResultText({
          ok: true,
          pendingApproval: true,
          requestId: card.requestId,
          targetPath: card.targetPath,
          requestedLevel: card.requestedLevel,
          message:
            '已在聊天流向用户展示一键授权卡片（仅允许本次 / 加入长期授权 / 注册为项目并允许）。等待用户点击确认后即可执行，请简短告知用户点一下卡片。',
        });
      }

      case 'dispatch_work': {
        const rawProject =
          args.projectPath === null || args.projectPath === undefined
            ? null
            : typeof args.projectPath === 'string'
              ? args.projectPath.trim() || null
              : null;
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
        const useWorktree = typeof args.useWorktree === 'boolean' ? args.useWorktree : true;

        try {
          const work = await botsService.dispatchWork(botId, {
            projectPath: rawProject,
            title: title || prompt.slice(0, 48),
            prompt,
            provider: typeof args.provider === 'string' ? args.provider : undefined,
            model: typeof args.model === 'string' ? args.model : undefined,
            effort: typeof args.effort === 'string' ? args.effort : undefined,
            mode: typeof args.mode === 'string' ? (args.mode as BotGrantLevel) : undefined,
            useWorktree,
            afterWorkId: typeof args.afterWorkId === 'string' ? args.afterWorkId : undefined,
            visibility: args.visibility === 'project' ? 'project' : 'bot_private',
            chatSessionId: ctx.sessionId ?? botRow.main_session_id,
            askIfUngranted: true,
          });

          return toolResultText({
            ok: true,
            workId: work.workId,
            link: `[${work.title}](airhelm://work/${work.workId})`,
            sessionId: work.sessionId,
            provider: work.provider,
            projectPath: work.projectPath || null,
            branchName: work.branchName,
            worktreePath: work.worktreePath,
            grantLevel: work.grantLevel,
            visibility: work.visibility,
            waitsForWorkId: work.waitsForWorkId,
            status: work.status,
            message:
              work.status === 'queued'
                ? 'Task queued (waiting for dependency or concurrency slot); Airhelm will start it automatically and report back when finished.'
                : 'Work dispatched in background. Airhelm will automatically collect its quality checks & Git diff and wake this chat once finished — do NOT poll.',
          });
        } catch (err) {
          if (err instanceof AppError && err.code === 'BOT_GRANT_REQUESTED') {
            return toolResultText({
              ok: true,
              pendingApproval: true,
              ...(err.details && typeof err.details === 'object' ? err.details : {}),
              message:
                '目标目录尚未授权：Airhelm 已自动在当前聊天窗口向用户弹出一键授权卡片，并暂存了本次任务参数。只要用户点击「仅允许本次」或「长期授权」，系统将立即自动在后台启动该任务并回报结果！请简短提示用户点击上方的授权卡片。',
            });
          }
          throw err;
        }
      }

      case 'list_bot_work': {
        const limit =
          typeof args.limit === 'number' && Number.isFinite(args.limit)
            ? Math.min(Math.max(1, Math.floor(args.limit)), 50)
            : 15;
        const bot = await botsService.getBot(botId);
        return toolResultText({
          botId,
          workRuns: bot.workRuns.slice(0, limit).map((w) => ({
            workId: w.workId,
            link: `[${w.title}](airhelm://work/${w.workId})`,
            title: w.title,
            provider: w.provider,
            projectPath: w.projectPath || null,
            branchName: w.branchName,
            grantLevel: w.grantLevel,
            visibility: w.visibility,
            waitsForWorkId: w.waitsForWorkId,
            status: w.status,
            summary: w.delivery?.summary ?? null,
            checks: w.delivery?.checks ?? [],
            filesChanged: w.delivery?.filesChanged ?? [],
            updatedAt: w.updatedAt,
          })),
        });
      }

      case 'get_bot_work': {
        const workId = typeof args.workId === 'string' ? args.workId.trim() : '';
        if (!workId) return toolResultText('workId is required.', true);
        const run = botsDb.getWorkRunById(workId);
        if (!run || run.bot_id !== botId) {
          return toolResultText(`Work run "${workId}" not found for this Bot.`, true);
        }
        const diffInfo = await botsService.getWorkDiff(botId, workId).catch(() => ({
          status: '',
          diff: '',
          branchName: run.branch_name,
        }));
        const lastReply = await readWorkSessionLastReply(run.session_id);
        let delivery: unknown = null;
        try {
          delivery = run.delivery_json ? JSON.parse(run.delivery_json) : null;
        } catch {
          delivery = null;
        }
        return toolResultText({
          workId: run.work_id,
          title: run.title,
          provider: run.provider ?? botRow.provider,
          projectPath: run.project_path || null,
          branchName: run.branch_name,
          grantLevel: run.grant_level,
          visibility: run.visibility,
          waitsForWorkId: run.waits_for_work_id,
          status: run.status,
          delivery,
          gitStatus: diffInfo.status,
          diffPreview: diffInfo.diff.slice(0, 6000),
          lastReply,
        });
      }

      case 'send_work_message': {
        const workId = typeof args.workId === 'string' ? args.workId.trim() : '';
        const text = typeof args.text === 'string' ? args.text.trim() : '';
        if (!workId || !text) return toolResultText('workId and text are required.', true);
        const res = await botsService.sendWorkMessage(botId, workId, {
          text,
          interrupt: Boolean(args.interrupt),
        });
        return toolResultText({ ok: res.started, ...res });
      }

      case 'stop_work': {
        const workId = typeof args.workId === 'string' ? args.workId.trim() : '';
        if (!workId) return toolResultText('workId is required.', true);
        const stopped = await botsService.stopWork(
          botId,
          workId,
          typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : '主控协调员停止',
        );
        return toolResultText({ ok: true, workId: stopped.workId, status: stopped.status });
      }

      case 'set_work_visibility': {
        const workId = typeof args.workId === 'string' ? args.workId.trim() : '';
        const visibility: BotWorkVisibility = args.visibility === 'project' ? 'project' : 'bot_private';
        if (!workId) return toolResultText('workId is required.', true);
        const updated = await botsService.setWorkVisibility(botId, workId, visibility);
        return toolResultText({ ok: true, workId: updated.workId, visibility: updated.visibility });
      }

      case 'answer_work_request': {
        const requestId = typeof args.requestId === 'string' ? args.requestId.trim() : '';
        const answer = typeof args.answer === 'string' ? args.answer.trim() : '';
        if (!requestId || !answer) return toolResultText('requestId and answer are required.', true);
        const resolved = await botsService.resolveAccessRequest(botId, requestId, {
          action: 'answer',
          answerText: answer,
        });
        return toolResultText({ ok: true, request: resolved.request });
      }

      case 'report_delivery': {
        const workId = resolveWorkIdFromContext(botId, ctx);
        if (!workId) {
          return toolResultText('Unable to resolve current workId for report_delivery.', true);
        }
        const summary = typeof args.summary === 'string' ? args.summary.trim() : '';
        const checks = Array.isArray(args.checks) ? (args.checks as BotDeliveryCheck[]) : [];
        const steps = Array.isArray(args.steps) ? (args.steps as BotDeliveryStep[]) : [];
        const result = await botsService.reportWorkDelivery(botId, workId, {
          summary,
          checks,
          checksDurationSec: typeof args.checksDurationSec === 'number' ? args.checksDurationSec : null,
          steps,
          prUrl: typeof args.prUrl === 'string' ? args.prUrl : null,
        });
        return toolResultText(result, !result.accepted);
      }

      case 'escalate_work_request': {
        const workId = resolveWorkIdFromContext(botId, ctx);
        if (!workId) {
          return toolResultText('Unable to resolve current workId for escalate_work_request.', true);
        }
        const question = typeof args.question === 'string' ? args.question.trim() : '';
        if (!question) return toolResultText('question is required.', true);
        const card = botsService.escalateWorkRequest(botId, workId, {
          question,
          needsUser: Boolean(args.needsUser),
        });
        return toolResultText({
          ok: true,
          requestId: card.requestId,
          status: 'awaiting_approval',
          message: '已向主控协调员与用户发送协助请求卡片，当前回合可暂停等待批复消息到达后继续。',
        });
      }

      case 'remember': {
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        const description = typeof args.description === 'string' ? args.description.trim() : '';
        const body = typeof args.body === 'string' ? args.body.trim() : '';
        if (!title || !description || !body) {
          return toolResultText('title, description, and body are required.', true);
        }
        const saved = await botsService.rememberFact(botId, {
          title,
          description,
          body,
          fileName: typeof args.fileName === 'string' ? args.fileName : undefined,
        });
        return toolResultText({
          ok: true,
          fileName: saved.name,
          description: saved.description,
          canUndo: saved.canUndo,
          updatedAt: saved.updatedAt,
        });
      }

      case 'list_bot_notes': {
        const notes = await botsService.listNotes(botId);
        return toolResultText({
          notes: notes.map((n) => ({
            fileName: n.name,
            description: n.description,
            canUndo: n.canUndo,
            updatedAt: n.updatedAt,
          })),
        });
      }

      case 'read_bot_note': {
        const fileName = typeof args.fileName === 'string' ? args.fileName.trim() : '';
        if (!fileName) return toolResultText('fileName is required.', true);
        const notes = await botsService.listNotes(botId);
        const normalized = fileName.endsWith('.md') ? fileName : `${fileName}.md`;
        const found = notes.find((n) => n.name === fileName || n.name === normalized);
        if (!found) return toolResultText(`Note "${fileName}" not found.`, true);
        return toolResultText({
          fileName: found.name,
          description: found.description,
          canUndo: found.canUndo,
          updatedAt: found.updatedAt,
          content: found.content,
        });
      }

      case 'write_bot_note': {
        const fileName = typeof args.fileName === 'string' ? args.fileName.trim() : '';
        const content = typeof args.content === 'string' ? args.content : '';
        if (!fileName) return toolResultText('fileName is required.', true);
        const saved = await botsService.saveNote(botId, fileName, content);
        return toolResultText({
          ok: true,
          fileName: saved.name,
          description: saved.description,
          canUndo: saved.canUndo,
          updatedAt: saved.updatedAt,
        });
      }

      case 'undo_bot_note': {
        const fileName = typeof args.fileName === 'string' ? args.fileName.trim() : '';
        if (!fileName) return toolResultText('fileName is required.', true);
        const res = await botsService.undoNote(botId, fileName);
        return toolResultText({ ok: true, ...res });
      }

      case 'open_bot_chat': {
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        if (!title) return toolResultText('title is required.', true);
        const thread = await botsService.openBotChat(botId, {
          title,
          brief: typeof args.brief === 'string' ? args.brief : null,
          startTurn: Boolean(args.startTurn),
        });
        return toolResultText({ ok: true, chat: thread });
      }

      case 'list_bots': {
        const allBots = await botsService.listBots();
        return toolResultText({
          bots: allBots.map((b) => ({
            botId: b.botId,
            handle: `@${b.handle}`,
            name: b.name,
            description: b.description,
            provider: b.provider,
            paused: b.paused,
            grants: b.grants,
            isSelf: b.botId === botId,
          })),
        });
      }

      case 'handoff_to_bot': {
        const rawTarget = typeof args.targetBotId === 'string' ? args.targetBotId.trim() : '';
        const brief = typeof args.brief === 'string' ? args.brief.trim() : '';
        if (!rawTarget || !brief) {
          return toolResultText('targetBotId and brief are required.', true);
        }

        // Preserve existing chain when called from a ticket work session so A -> B -> A cycles are blocked!
        let existingChain: string[] = [];
        const callerWorkId = resolveWorkIdFromContext(botId, ctx);
        if (role === 'work' && callerWorkId) {
          const run = botsDb.getWorkRunById(callerWorkId);
          if (run?.source_kind === 'handoff' && run.source_ref) {
            try {
              const parsed = JSON.parse(run.source_ref) as { chain?: string[] };
              if (Array.isArray(parsed.chain)) existingChain = parsed.chain;
            } catch {
              existingChain = [];
            }
          }
        }

        const res = await botsService.handoffToBot(botId, rawTarget, brief, {
          title: typeof args.title === 'string' ? args.title : undefined,
          projectPath: typeof args.projectPath === 'string' ? args.projectPath : null,
          callerChatSessionId: role === 'main' ? (ctx.sessionId ?? botRow.main_session_id) : botRow.main_session_id,
          existingChain,
        });
        return toolResultText({
          ok: true,
          ...res,
          message:
            '协同工单已派发至目标 Bot 的独立工单会话（不污染其主聊天），完成后工单结论将自动回传到当前对话。',
        });
      }

      case 'list_bot_routines': {
        return toolResultText({ routines: botsService.listRoutines(botId) });
      }

      case 'create_bot_routine': {
        const routine = botsService.createRoutine(botId, {
          name: typeof args.name === 'string' ? args.name : '',
          prompt: typeof args.prompt === 'string' ? args.prompt : '',
          projectPath: typeof args.projectPath === 'string' ? args.projectPath : null,
          scheduleKind:
            args.scheduleKind === 'daily' || args.scheduleKind === 'once'
              ? (args.scheduleKind as BotRoutineScheduleKind)
              : 'interval',
          intervalMinutes: typeof args.intervalMinutes === 'number' ? args.intervalMinutes : 60,
          dailyTime: typeof args.dailyTime === 'string' ? args.dailyTime : null,
          runAt: typeof args.runAt === 'string' ? args.runAt : null,
          reportPolicy:
            args.reportPolicy === 'on_error' || args.reportPolicy === 'never'
              ? (args.reportPolicy as BotRoutineReportPolicy)
              : 'always',
          notifyChannel: typeof args.notifyChannel === 'string' ? args.notifyChannel : null,
        });
        return toolResultText({ ok: true, routine });
      }

      case 'update_bot_routine': {
        const routineId = typeof args.routineId === 'string' ? args.routineId.trim() : '';
        if (!routineId) return toolResultText('routineId is required.', true);
        const routine = botsService.updateRoutine(botId, routineId, {
          ...(typeof args.name === 'string' ? { name: args.name } : {}),
          ...(typeof args.prompt === 'string' ? { prompt: args.prompt } : {}),
          ...(typeof args.enabled === 'boolean' ? { enabled: args.enabled } : {}),
          ...(typeof args.intervalMinutes === 'number' ? { intervalMinutes: args.intervalMinutes } : {}),
          ...(typeof args.dailyTime === 'string' ? { dailyTime: args.dailyTime } : {}),
          ...(args.reportPolicy === 'always' || args.reportPolicy === 'on_error' || args.reportPolicy === 'never'
            ? { reportPolicy: args.reportPolicy }
            : {}),
        });
        return toolResultText({ ok: true, routine });
      }

      case 'delete_bot_routine': {
        const routineId = typeof args.routineId === 'string' ? args.routineId.trim() : '';
        if (!routineId) return toolResultText('routineId is required.', true);
        const deleted = botsService.deleteRoutine(botId, routineId);
        return toolResultText({ ok: deleted, deleted });
      }

      case 'run_bot_routine': {
        const routineId = typeof args.routineId === 'string' ? args.routineId.trim() : '';
        if (!routineId) return toolResultText('routineId is required.', true);
        const routine = await botsService.runRoutineNow(botId, routineId);
        return toolResultText({ ok: true, routine });
      }

      case 'list_bot_channel_targets': {
        return toolResultText({
          targets: botChannelsService.listVerifiedTargets(botRow),
        });
      }

      case 'send_bot_channel_message': {
        const channelKey = args.channelKey;
        const body = typeof args.body === 'string' ? args.body : '';
        if (channelKey !== 'feishu' && channelKey !== 'telegram' && channelKey !== 'webhook') {
          return toolResultText('channelKey must be feishu, telegram, or webhook.', true);
        }
        const sent = await botsService.sendProactiveChannelMessage(botId, {
          channelKey,
          targetId: typeof args.targetId === 'string' ? args.targetId : null,
          title: typeof args.title === 'string' ? args.title : null,
          body,
        });
        return toolResultText(sent);
      }

      default:
        return toolResultText(`Unknown tool "${name}".`, true);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return toolResultText({ error: message }, true);
  }
}

/**
 * Built-in local Streamable HTTP MCP JSON-RPC 2.0 service for Airhelm Bots.
 *
 * Used by `bot-mcp.routes.ts` (HTTP transport) and `bots.service.ts` (to build
 * authenticated `mcpServers` entries passed into all 5 AI provider runtimes).
 */
export const botMcpService = {
  getBearerToken(): string {
    return mcpBearerToken;
  },

  verifyBearerHeader(headerValue: string | undefined): boolean {
    if (!headerValue || !headerValue.startsWith('Bearer ')) {
      return false;
    }
    const provided = headerValue.slice('Bearer '.length).trim();
    if (provided.length !== mcpBearerToken.length) {
      return false;
    }
    try {
      return timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(mcpBearerToken, 'utf8'));
    } catch {
      return false;
    }
  },

  async handleJsonRpc(
    botId: string,
    role: BotMcpRole,
    payload: unknown,
    ctx: BotMcpCallContext = {},
  ): Promise<{ status: number; body: unknown }> {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return {
        status: 400,
        body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC request' } },
      };
    }

    const req = payload as JsonRpcRequest;
    const id = req.id ?? null;
    const method = typeof req.method === 'string' ? req.method : '';

    if (req.id === undefined && method.startsWith('notifications/')) {
      return { status: 202, body: null };
    }

    switch (method) {
      case 'initialize': {
        const clientVersion =
          typeof req.params?.protocolVersion === 'string'
            ? req.params.protocolVersion
            : MCP_PROTOCOL_VERSION;
        return {
          status: 200,
          body: {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: clientVersion,
              capabilities: { tools: { listChanged: false } },
              serverInfo: { name: 'airhelm-bot', version: '2.0.0' },
            },
          },
        };
      }

      case 'ping':
        return { status: 200, body: { jsonrpc: '2.0', id, result: {} } };

      case 'tools/list':
        return {
          status: 200,
          body: {
            jsonrpc: '2.0',
            id,
            result: {
              tools: getToolsForRole(role),
            },
          },
        };

      case 'tools/call': {
        const toolName = typeof req.params?.name === 'string' ? req.params.name : '';
        const toolArgs =
          req.params?.arguments && typeof req.params.arguments === 'object'
            ? (req.params.arguments as Record<string, unknown>)
            : {};
        if (!toolName) {
          return {
            status: 200,
            body: {
              jsonrpc: '2.0',
              id:
              id,
              error: { code: -32602, message: 'tools/call requires params.name' },
            },
          };
        }
        const result = await executeBotToolCall(botId, role, toolName, toolArgs, ctx);
        return { status: 200, body: { jsonrpc: '2.0', id, result } };
      }

      default:
        return {
          status: 200,
          body: {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          },
        };
    }
  },
};
