import express, { type Request, type Response } from 'express';

import type {
  BotChannelsConfig,
  BotGrantLevel,
  BotLimits,
  BotRoutineReportPolicy,
  BotRoutineScheduleKind,
  BotToolsConfig,
  BotWorkVisibility,
} from '@/modules/database/index.js';
import { AppError, asyncHandler, createApiSuccessResponse } from '@/shared/utils.js';

import { botsService } from './services/bots.service.js';

type AuthenticatedRequest = Request & { user?: { id?: number | string; userId?: number | string } };

const router = express.Router();

function readParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

function readUserId(req: Request): string | number | null {
  const user = (req as AuthenticatedRequest).user;
  if (!user) return null;
  if (typeof user.id === 'string' || typeof user.id === 'number') return user.id;
  if (typeof user.userId === 'string' || typeof user.userId === 'number') return user.userId;
  return null;
}

router.get(
  '/',
  asyncHandler(async (_req: Request, res: Response) => {
    const bots = await botsService.listBots();
    res.json(createApiSuccessResponse({ bots }));
  }),
);

router.post(
  '/import',
  asyncHandler(async (req: Request, res: Response) => {
    const bot = await botsService.importBotPackage(req.body);
    res.status(201).json(createApiSuccessResponse({ bot }));
  }),
);

router.post(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const bot = await botsService.createBot({
      name: typeof body.name === 'string' ? body.name : '',
      handle: typeof body.handle === 'string' ? body.handle : undefined,
      description: typeof body.description === 'string' ? body.description : undefined,
      avatarPreset: typeof body.avatarPreset === 'string' ? body.avatarPreset : undefined,
      avatarPalette: typeof body.avatarPalette === 'string' ? body.avatarPalette : undefined,
      provider: typeof body.provider === 'string' ? body.provider : undefined,
      model: typeof body.model === 'string' ? body.model : null,
      effort: typeof body.effort === 'string' ? body.effort : null,
      grants: Array.isArray(body.grants) ? body.grants : undefined,
      tools: body.tools && typeof body.tools === 'object' ? (body.tools as BotToolsConfig) : undefined,
      channels: body.channels && typeof body.channels === 'object' ? (body.channels as BotChannelsConfig) : undefined,
      limits: body.limits && typeof body.limits === 'object' ? (body.limits as BotLimits) : undefined,
      roleMarkdown: typeof body.roleMarkdown === 'string' ? body.roleMarkdown : undefined,
    });
    res.status(201).json(createApiSuccessResponse({ bot }));
  }),
);

router.get(
  '/:botId',
  asyncHandler(async (req: Request, res: Response) => {
    const bot = await botsService.getBot(readParam(req.params.botId));
    res.json(createApiSuccessResponse({ bot }));
  }),
);

router.get(
  '/:botId/export',
  asyncHandler(async (req: Request, res: Response) => {
    const pkg = await botsService.exportBotPackage(readParam(req.params.botId));
    res.json(createApiSuccessResponse({ package: pkg }));
  }),
);

router.get(
  '/:botId/targets',
  asyncHandler(async (req: Request, res: Response) => {
    const targets = botsService.listTargets(readParam(req.params.botId));
    res.json(createApiSuccessResponse(targets));
  }),
);

router.put(
  '/:botId',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const bot = await botsService.updateBot(readParam(req.params.botId), {
      name: typeof body.name === 'string' ? body.name : undefined,
      handle: body.handle === null || typeof body.handle === 'string' ? (body.handle as string | null) : undefined,
      description: typeof body.description === 'string' ? body.description : undefined,
      avatarPreset: typeof body.avatarPreset === 'string' ? body.avatarPreset : undefined,
      avatarPalette: typeof body.avatarPalette === 'string' ? body.avatarPalette : undefined,
      provider: typeof body.provider === 'string' ? body.provider : undefined,
      model: body.model === null || typeof body.model === 'string' ? (body.model as string | null) : undefined,
      effort: body.effort === null || typeof body.effort === 'string' ? (body.effort as string | null) : undefined,
      grants: Array.isArray(body.grants) ? body.grants : undefined,
      tools: body.tools && typeof body.tools === 'object' ? (body.tools as BotToolsConfig) : undefined,
      channels: body.channels && typeof body.channels === 'object' ? (body.channels as BotChannelsConfig) : undefined,
      limits: body.limits && typeof body.limits === 'object' ? (body.limits as BotLimits) : undefined,
      paused: typeof body.paused === 'boolean' ? body.paused : undefined,
      roleMarkdown: typeof body.roleMarkdown === 'string' ? body.roleMarkdown : undefined,
    });
    res.json(createApiSuccessResponse({ bot }));
  }),
);

router.delete(
  '/:botId',
  asyncHandler(async (req: Request, res: Response) => {
    const deleted = await botsService.deleteBot(readParam(req.params.botId));
    res.json(createApiSuccessResponse({ deleted }));
  }),
);

router.post(
  '/:botId/main-session',
  asyncHandler(async (req: Request, res: Response) => {
    const chatId = typeof req.body?.chatId === 'string' ? req.body.chatId : 'main';
    const session = await botsService.ensureMainSession(readParam(req.params.botId), chatId);
    res.json(createApiSuccessResponse(session));
  }),
);

router.post(
  '/:botId/chats',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const chat = await botsService.openBotChat(readParam(req.params.botId), {
      title: typeof body.title === 'string' ? body.title : '新话题',
      brief: typeof body.brief === 'string' ? body.brief : null,
      startTurn: Boolean(body.startTurn),
      userId: readUserId(req),
    });
    res.status(201).json(createApiSuccessResponse({ chat }));
  }),
);

router.delete(
  '/:botId/chats/:chatId',
  asyncHandler(async (req: Request, res: Response) => {
    const bot = await botsService.archiveBotChat(readParam(req.params.botId), readParam(req.params.chatId));
    res.json(createApiSuccessResponse({ bot }));
  }),
);

router.post(
  '/:botId/reset-session',
  asyncHandler(async (req: Request, res: Response) => {
    const session = await botsService.resetMainSession(readParam(req.params.botId));
    res.json(createApiSuccessResponse(session));
  }),
);

// ---- Notes & Undo ----

router.get(
  '/:botId/notes',
  asyncHandler(async (req: Request, res: Response) => {
    const notes = await botsService.listNotes(readParam(req.params.botId));
    res.json(createApiSuccessResponse({ notes }));
  }),
);

router.put(
  '/:botId/notes/:fileName',
  asyncHandler(async (req: Request, res: Response) => {
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    const note = await botsService.saveNote(readParam(req.params.botId), readParam(req.params.fileName), content);
    res.json(createApiSuccessResponse({ note }));
  }),
);

router.post(
  '/:botId/notes/:fileName/undo',
  asyncHandler(async (req: Request, res: Response) => {
    const result = await botsService.undoNote(readParam(req.params.botId), readParam(req.params.fileName));
    res.json(createApiSuccessResponse(result));
  }),
);

router.delete(
  '/:botId/notes/:fileName',
  asyncHandler(async (req: Request, res: Response) => {
    const deleted = await botsService.deleteNote(readParam(req.params.botId), readParam(req.params.fileName));
    res.json(createApiSuccessResponse({ deleted }));
  }),
);

// ---- Inline Access & Escalation Card Resolution ----

router.post(
  '/:botId/access-requests',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const targetPath = typeof body.targetPath === 'string' ? body.targetPath : '';
    const request = botsService.requestTargetAccess(readParam(req.params.botId), {
      targetPath,
      requestedLevel: typeof body.requestedLevel === 'string' ? (body.requestedLevel as BotGrantLevel) : 'commands',
      reason: typeof body.reason === 'string' ? body.reason : '',
      title: typeof body.title === 'string' ? body.title : undefined,
      chatSessionId: typeof body.chatSessionId === 'string' ? body.chatSessionId : null,
    });
    res.status(201).json(createApiSuccessResponse({ request }));
  }),
);

router.post(
  '/:botId/access-requests/:requestId/resolve',
  asyncHandler(async (req: Request, res: Response) => {
    const action = req.body?.action;
    if (action !== 'once' && action !== 'grant' && action !== 'register' && action !== 'answer' && action !== 'deny') {
      throw new AppError('action must be "once", "grant", "register", "answer", or "deny".', {
        code: 'INVALID_ACTION',
        statusCode: 400,
      });
    }
    const result = await botsService.resolveAccessRequest(
      readParam(req.params.botId),
      readParam(req.params.requestId),
      {
        action,
        level: typeof req.body?.level === 'string' ? (req.body.level as BotGrantLevel) : undefined,
        answerText: typeof req.body?.answerText === 'string' ? req.body.answerText : undefined,
        userId: readUserId(req),
      },
    );
    res.json(createApiSuccessResponse(result));
  }),
);

// ---- Work Dispatch, Control & Delivery ----

router.post(
  '/:botId/work',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const projectPath =
      body.projectPath === null || body.projectPath === undefined
        ? null
        : typeof body.projectPath === 'string'
          ? body.projectPath.trim() || null
          : null;
    try {
      const work = await botsService.dispatchWork(readParam(req.params.botId), {
        projectPath,
        title: typeof body.title === 'string' ? body.title : '',
        prompt: typeof body.prompt === 'string' ? body.prompt : '',
        provider: typeof body.provider === 'string' ? body.provider : undefined,
        model: typeof body.model === 'string' ? body.model : undefined,
        effort: typeof body.effort === 'string' ? body.effort : undefined,
        mode: typeof body.mode === 'string' ? (body.mode as BotGrantLevel) : undefined,
        useWorktree: typeof body.useWorktree === 'boolean' ? body.useWorktree : true,
        afterWorkId: typeof body.afterWorkId === 'string' ? body.afterWorkId : undefined,
        visibility: body.visibility === 'project' ? 'project' : 'bot_private',
        chatSessionId: typeof body.chatSessionId === 'string' ? body.chatSessionId : null,
        askIfUngranted: Boolean(body.askIfUngranted),
        userId: readUserId(req),
      });
      res.status(201).json(createApiSuccessResponse({ work }));
    } catch (err) {
      if (err instanceof AppError && err.code === 'BOT_GRANT_REQUESTED') {
        res.status(202).json(
          createApiSuccessResponse({
            work: null,
            accessRequested: true,
            message: err.message,
          }),
        );
        return;
      }
      throw err;
    }
  }),
);

router.post(
  '/:botId/work/:workId/message',
  asyncHandler(async (req: Request, res: Response) => {
    const text = typeof req.body?.text === 'string' ? req.body.text : '';
    const result = await botsService.sendWorkMessage(
      readParam(req.params.botId),
      readParam(req.params.workId),
      {
        text,
        interrupt: Boolean(req.body?.interrupt),
        userId: readUserId(req),
      },
    );
    res.json(createApiSuccessResponse(result));
  }),
);

router.post(
  '/:botId/work/:workId/stop',
  asyncHandler(async (req: Request, res: Response) => {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : '用户手动终止';
    const work = await botsService.stopWork(readParam(req.params.botId), readParam(req.params.workId), reason);
    res.json(createApiSuccessResponse({ work }));
  }),
);

router.put(
  '/:botId/work/:workId/visibility',
  asyncHandler(async (req: Request, res: Response) => {
    const visibility: BotWorkVisibility = req.body?.visibility === 'project' ? 'project' : 'bot_private';
    const work = await botsService.setWorkVisibility(
      readParam(req.params.botId),
      readParam(req.params.workId),
      visibility,
    );
    res.json(createApiSuccessResponse({ work }));
  }),
);

router.get(
  '/:botId/work/:workId/diff',
  asyncHandler(async (req: Request, res: Response) => {
    const result = await botsService.getWorkDiff(readParam(req.params.botId), readParam(req.params.workId));
    res.json(createApiSuccessResponse(result));
  }),
);

router.post(
  '/:botId/work/:workId/delivery',
  asyncHandler(async (req: Request, res: Response) => {
    const action = req.body?.action;
    if (action !== 'merge' && action !== 'keep_branch' && action !== 'push_pr' && action !== 'discard') {
      throw new AppError('action must be "merge", "keep_branch", "push_pr", or "discard".', {
        code: 'INVALID_ACTION',
        statusCode: 400,
      });
    }
    const work = await botsService.resolveWorkDelivery(
      readParam(req.params.botId),
      readParam(req.params.workId),
      action,
    );
    res.json(createApiSuccessResponse({ work }));
  }),
);

router.post(
  '/:botId/handoff',
  asyncHandler(async (req: Request, res: Response) => {
    const targetBotId = typeof req.body?.targetBotId === 'string' ? req.body.targetBotId : '';
    const brief = typeof req.body?.brief === 'string' ? req.body.brief : '';
    const result = await botsService.handoffToBot(readParam(req.params.botId), targetBotId, brief, {
      title: typeof req.body?.title === 'string' ? req.body.title : undefined,
      projectPath: typeof req.body?.projectPath === 'string' ? req.body.projectPath : null,
      userId: readUserId(req),
    });
    res.json(createApiSuccessResponse(result));
  }),
);

// ---- Scheduled Bot Routines ----

router.get(
  '/:botId/routines',
  asyncHandler(async (req: Request, res: Response) => {
    const routines = botsService.listRoutines(readParam(req.params.botId));
    res.json(createApiSuccessResponse({ routines }));
  }),
);

router.post(
  '/:botId/routines',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const routine = botsService.createRoutine(readParam(req.params.botId), {
      name: typeof body.name === 'string' ? body.name : '',
      prompt: typeof body.prompt === 'string' ? body.prompt : '',
      projectPath: typeof body.projectPath === 'string' ? body.projectPath : null,
      scheduleKind:
        body.scheduleKind === 'daily' || body.scheduleKind === 'once'
          ? (body.scheduleKind as BotRoutineScheduleKind)
          : 'interval',
      intervalMinutes: typeof body.intervalMinutes === 'number' ? body.intervalMinutes : 60,
      dailyTime: typeof body.dailyTime === 'string' ? body.dailyTime : null,
      runAt: typeof body.runAt === 'string' ? body.runAt : null,
      reportPolicy:
        body.reportPolicy === 'on_error' || body.reportPolicy === 'never'
          ? (body.reportPolicy as BotRoutineReportPolicy)
          : 'always',
      notifyChannel: typeof body.notifyChannel === 'string' ? body.notifyChannel : null,
      enabled: body.enabled !== false,
    });
    res.status(201).json(createApiSuccessResponse({ routine }));
  }),
);

router.put(
  '/:botId/routines/:routineId',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const routine = botsService.updateRoutine(
      readParam(req.params.botId),
      readParam(req.params.routineId),
      {
        ...(typeof body.name === 'string' ? { name: body.name } : {}),
        ...(typeof body.prompt === 'string' ? { prompt: body.prompt } : {}),
        ...(body.projectPath !== undefined
          ? { projectPath: typeof body.projectPath === 'string' ? body.projectPath : null }
          : {}),
        ...(body.scheduleKind === 'interval' || body.scheduleKind === 'daily' || body.scheduleKind === 'once'
          ? { scheduleKind: body.scheduleKind }
          : {}),
        ...(typeof body.intervalMinutes === 'number' ? { intervalMinutes: body.intervalMinutes } : {}),
        ...(typeof body.dailyTime === 'string' ? { dailyTime: body.dailyTime } : {}),
        ...(body.reportPolicy === 'always' || body.reportPolicy === 'on_error' || body.reportPolicy === 'never'
          ? { reportPolicy: body.reportPolicy }
          : {}),
        ...(body.notifyChannel !== undefined
          ? { notifyChannel: typeof body.notifyChannel === 'string' ? body.notifyChannel : null }
          : {}),
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
      },
    );
    res.json(createApiSuccessResponse({ routine }));
  }),
);

router.delete(
  '/:botId/routines/:routineId',
  asyncHandler(async (req: Request, res: Response) => {
    const deleted = botsService.deleteRoutine(readParam(req.params.botId), readParam(req.params.routineId));
    res.json(createApiSuccessResponse({ deleted }));
  }),
);

router.post(
  '/:botId/routines/:routineId/run',
  asyncHandler(async (req: Request, res: Response) => {
    const routine = await botsService.runRoutineNow(
      readParam(req.params.botId),
      readParam(req.params.routineId),
    );
    res.json(createApiSuccessResponse({ routine }));
  }),
);

// ---- External Channels Outbound Test / Push ----

router.post(
  '/:botId/channels/send',
  asyncHandler(async (req: Request, res: Response) => {
    const channelKey = req.body?.channelKey;
    if (channelKey !== 'feishu' && channelKey !== 'telegram' && channelKey !== 'webhook') {
      throw new AppError('channelKey must be "feishu", "telegram", or "webhook".', {
        code: 'INVALID_CHANNEL',
        statusCode: 400,
      });
    }
    const sent = await botsService.sendProactiveChannelMessage(readParam(req.params.botId), {
      channelKey,
      targetId: typeof req.body?.targetId === 'string' ? req.body.targetId : null,
      title: typeof req.body?.title === 'string' ? req.body.title : 'Airhelm 数字员工连通性验证',
      body: typeof req.body?.body === 'string' ? req.body.body : '渠道连接测试成功！',
    });
    res.json(createApiSuccessResponse(sent));
  }),
);

/**
 * Express router for `/api/bots`.
 *
 * Used by `server/modules/bots/index.ts` and mounted by `server/index.ts`.
 */
export const botsRoutes = router;
