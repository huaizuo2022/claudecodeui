import { randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';

import { botsDb, type BotProjectGrant } from '@/modules/database/index.js';
import { sessionsService } from '@/modules/providers/index.js';

import { botsService } from './bots.service.js';

type BotMcpRole = 'main' | 'work';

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

const MAIN_ONLY_TOOLS = new Set(['dispatch_work', 'handoff_to_bot']);

const ALL_BOT_TOOLS: McpToolDefinition[] = [
  {
    name: 'dispatch_work',
    description:
      'Dispatch a coding, investigation, or execution task to run in an isolated Git Worktree branch on one of this Bot\'s granted projects. Returns immediately with workId, branchName, and status="running"; when it finishes, Airhelm collects the Git diff and wakes this main chat with the delivery report.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: {
          type: 'string',
          description: 'Absolute path of a granted project (must match one of the Bot\'s authorized projects).',
        },
        title: {
          type: 'string',
          description: 'Short concise title for this work task (e.g. "修复登录超时重连").',
        },
        prompt: {
          type: 'string',
          description: 'Complete self-contained execution instructions, context, and verification expectations for the work session.',
        },
        useWorktree: {
          type: 'boolean',
          description: 'Run inside an isolated Git Worktree branch (default true for non-read grants; set false for read-only inspection).',
        },
      },
      required: ['projectPath', 'title', 'prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_bot_work',
    description: 'List this Bot\'s recent dispatched work runs (running, delivered, merged, discarded, failed) with branch names and delivery summaries.',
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
    description: 'Inspect one dispatched work run in detail: status, branch, changed files, git diff stat, and the latest assistant reply from the work session.',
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
    name: 'list_bot_notes',
    description: 'List all persistent Markdown memory notes stored in this Bot\'s notes/ folder.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'read_bot_note',
    description: 'Read the full content of one persistent Markdown note from this Bot\'s notes/ folder.',
    inputSchema: {
      type: 'object',
      properties: {
        fileName: {
          type: 'string',
          description: 'Markdown file name (e.g. "project-rules.md").',
        },
      },
      required: ['fileName'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_bot_note',
    description: 'Create or update a persistent Markdown memory note in this Bot\'s notes/ folder so important findings, user preferences, and architecture rules survive across conversations.',
    inputSchema: {
      type: 'object',
      properties: {
        fileName: {
          type: 'string',
          description: 'Markdown file name (e.g. "VelvetChat-notes.md"). ".md" is added automatically if omitted.',
        },
        content: {
          type: 'string',
          description: 'Full Markdown content to save.',
        },
      },
      required: ['fileName', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_bots',
    description: 'List all Airhelm Bots (id, name, description, provider, authorized projects) so you can coordinate or hand off specialized work.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'handoff_to_bot',
    description: 'Hand off a task brief to another Airhelm Bot so it handles work belonging to its specialty and space.',
    inputSchema: {
      type: 'object',
      properties: {
        targetBotId: {
          type: 'string',
          description: 'Target Bot id (from list_bots) or exact Bot name.',
        },
        brief: {
          type: 'string',
          description: 'Clear task brief and context for the receiving Bot.',
        },
      },
      required: ['targetBotId', 'brief'],
      additionalProperties: false,
    },
  },
];

function parseGrants(raw: string | null | undefined): BotProjectGrant[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BotProjectGrant[]) : [];
  } catch {
    return [];
  }
}

function getToolsForRole(role: BotMcpRole): McpToolDefinition[] {
  if (role === 'main') return ALL_BOT_TOOLS;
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

async function executeBotToolCall(
  botId: string,
  role: BotMcpRole,
  name: string,
  args: Record<string, unknown>,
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
      case 'dispatch_work': {
        const rawProject = typeof args.projectPath === 'string' ? args.projectPath.trim() : '';
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
        const useWorktree = typeof args.useWorktree === 'boolean' ? args.useWorktree : true;

        // Allow passing either full path or project basename if uniquely matched in grants.
        const grants = parseGrants(botRow.grants_json);
        let resolvedProjectPath = rawProject;
        if (rawProject && !path.isAbsolute(rawProject)) {
          const matchedByName = grants.find(
            (g) => path.basename(g.projectPath).toLowerCase() === rawProject.toLowerCase(),
          );
          if (matchedByName) {
            resolvedProjectPath = matchedByName.projectPath;
          }
        }

        if (!resolvedProjectPath) {
          return toolResultText({
            error: 'projectPath is required.',
            grantedProjects: grants,
          }, true);
        }

        const matched = grants.find((g) => path.resolve(g.projectPath) === path.resolve(resolvedProjectPath));
        if (!matched) {
          return toolResultText({
            error: `Project "${resolvedProjectPath}" is NOT in "${botRow.name}"'s granted projects. Ask the user to authorize it in the Bot's "大脑与授权" panel first.`,
            grantedProjects: grants,
          }, true);
        }

        const work = await botsService.dispatchWork(botId, {
          projectPath: matched.projectPath,
          title: title || prompt.slice(0, 48),
          prompt,
          useWorktree,
        });

        return toolResultText({
          ok: true,
          workId: work.workId,
          sessionId: work.sessionId,
          projectPath: work.projectPath,
          branchName: work.branchName,
          worktreePath: work.worktreePath,
          grantLevel: work.grantLevel,
          status: work.status,
          message:
            'Work dispatched in background. Airhelm will automatically collect its Git diff and report back to this main chat once finished.',
        });
      }

      case 'list_bot_work': {
        const limit = typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.min(Math.max(1, Math.floor(args.limit)), 50)
          : 15;
        const bot = await botsService.getBot(botId);
        return toolResultText({
          botId,
          workRuns: bot.workRuns.slice(0, limit).map((w) => ({
            workId: w.workId,
            title: w.title,
            projectPath: w.projectPath,
            branchName: w.branchName,
            grantLevel: w.grantLevel,
            status: w.status,
            summary: w.delivery?.summary ?? null,
            filesChanged: w.delivery?.filesChanged ?? [],
            updatedAt: w.updatedAt,
          })),
        });
      }

      case 'get_bot_work': {
        const workId = typeof args.workId === 'string' ? args.workId.trim() : '';
        if (!workId) {
          return toolResultText('workId is required.', true);
        }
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
          projectPath: run.project_path,
          branchName: run.branch_name,
          grantLevel: run.grant_level,
          status: run.status,
          delivery,
          gitStatus: diffInfo.status,
          diffPreview: diffInfo.diff.slice(0, 6000),
          lastReply,
        });
      }

      case 'list_bot_notes': {
        const notes = await botsService.listNotes(botId);
        return toolResultText({
          notes: notes.map((n) => ({
            fileName: n.name,
            updatedAt: n.updatedAt,
            preview: n.content.slice(0, 200),
          })),
        });
      }

      case 'read_bot_note': {
        const fileName = typeof args.fileName === 'string' ? args.fileName.trim() : '';
        if (!fileName) return toolResultText('fileName is required.', true);
        const notes = await botsService.listNotes(botId);
        const normalized = fileName.endsWith('.md') ? fileName : `${fileName}.md`;
        const found = notes.find((n) => n.name === fileName || n.name === normalized);
        if (!found) {
          return toolResultText(`Note "${fileName}" not found.`, true);
        }
        return toolResultText({ fileName: found.name, updatedAt: found.updatedAt, content: found.content });
      }

      case 'write_bot_note': {
        const fileName = typeof args.fileName === 'string' ? args.fileName.trim() : '';
        const content = typeof args.content === 'string' ? args.content : '';
        if (!fileName) return toolResultText('fileName is required.', true);
        const saved = await botsService.saveNote(botId, fileName, content);
        return toolResultText({ ok: true, fileName: saved.name, updatedAt: saved.updatedAt });
      }

      case 'list_bots': {
        const allBots = await botsService.listBots();
        return toolResultText({
          bots: allBots.map((b) => ({
            botId: b.botId,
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
        let targetId = rawTarget;
        if (!botsDb.getBotById(targetId)) {
          const matchedByName = botsDb.listBots().find(
            (b) => b.name.toLowerCase() === rawTarget.toLowerCase(),
          );
          if (matchedByName) targetId = matchedByName.bot_id;
        }
        if (targetId === botId) {
          return toolResultText('Cannot hand off work to yourself; use dispatch_work instead.', true);
        }
        const res = await botsService.handoffToBot(botId, targetId, brief);
        return toolResultText({ ok: true, ...res });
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
 * authenticated `mcpServers` entries passed into `agy` ACP / Claude SDK runs).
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

    // Notifications (no id) get 202 Accepted with empty body per Streamable HTTP MCP spec.
    if (req.id === undefined && method.startsWith('notifications/')) {
      return { status: 202, body: null };
    }

    switch (method) {
      case 'initialize': {
        const clientVersion = typeof req.params?.protocolVersion === 'string'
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
              serverInfo: { name: 'airhelm-bot', version: '1.0.0' },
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
        const toolArgs = req.params?.arguments && typeof req.params.arguments === 'object'
          ? (req.params.arguments as Record<string, unknown>)
          : {};
        if (!toolName) {
          return {
            status: 200,
            body: {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'tools/call requires params.name' },
            },
          };
        }
        const result = await executeBotToolCall(botId, role, toolName, toolArgs);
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
