import express, { type Request, type Response } from 'express';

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
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const bot = await botsService.createBot({
      name: typeof body.name === 'string' ? body.name : '',
      description: typeof body.description === 'string' ? body.description : undefined,
      avatarPreset: typeof body.avatarPreset === 'string' ? body.avatarPreset : undefined,
      avatarPalette: typeof body.avatarPalette === 'string' ? body.avatarPalette : undefined,
      provider: typeof body.provider === 'string' ? body.provider : undefined,
      model: typeof body.model === 'string' ? body.model : null,
      effort: typeof body.effort === 'string' ? body.effort : null,
      grants: Array.isArray(body.grants) ? body.grants : undefined,
      limits: body.limits && typeof body.limits === 'object' ? (body.limits as Record<string, number | null>) : undefined,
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

router.put(
  '/:botId',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const bot = await botsService.updateBot(readParam(req.params.botId), {
      name: typeof body.name === 'string' ? body.name : undefined,
      description: typeof body.description === 'string' ? body.description : undefined,
      avatarPreset: typeof body.avatarPreset === 'string' ? body.avatarPreset : undefined,
      avatarPalette: typeof body.avatarPalette === 'string' ? body.avatarPalette : undefined,
      provider: typeof body.provider === 'string' ? body.provider : undefined,
      model: body.model === null || typeof body.model === 'string' ? (body.model as string | null) : undefined,
      effort: body.effort === null || typeof body.effort === 'string' ? (body.effort as string | null) : undefined,
      grants: Array.isArray(body.grants) ? body.grants : undefined,
      limits: body.limits && typeof body.limits === 'object' ? (body.limits as Record<string, number | null>) : undefined,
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
    const session = await botsService.ensureMainSession(readParam(req.params.botId));
    res.json(createApiSuccessResponse(session));
  }),
);

router.post(
  '/:botId/reset-session',
  asyncHandler(async (req: Request, res: Response) => {
    const session = await botsService.resetMainSession(readParam(req.params.botId));
    res.json(createApiSuccessResponse(session));
  }),
);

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

router.delete(
  '/:botId/notes/:fileName',
  asyncHandler(async (req: Request, res: Response) => {
    const deleted = await botsService.deleteNote(readParam(req.params.botId), readParam(req.params.fileName));
    res.json(createApiSuccessResponse({ deleted }));
  }),
);

router.post(
  '/:botId/work',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const projectPath = typeof body.projectPath === 'string' ? body.projectPath : '';
    if (!projectPath) {
      throw new AppError('projectPath is required.', { code: 'PROJECT_PATH_REQUIRED', statusCode: 400 });
    }
    const work = await botsService.dispatchWork(readParam(req.params.botId), {
      projectPath,
      title: typeof body.title === 'string' ? body.title : '',
      prompt: typeof body.prompt === 'string' ? body.prompt : '',
      useWorktree: typeof body.useWorktree === 'boolean' ? body.useWorktree : true,
      userId: readUserId(req),
    });
    res.status(201).json(createApiSuccessResponse({ work }));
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
    if (action !== 'merge' && action !== 'discard') {
      throw new AppError('action must be "merge" or "discard".', { code: 'INVALID_ACTION', statusCode: 400 });
    }
    const work = await botsService.resolveWorkDelivery(readParam(req.params.botId), readParam(req.params.workId), action);
    res.json(createApiSuccessResponse({ work }));
  }),
);

router.post(
  '/:botId/handoff',
  asyncHandler(async (req: Request, res: Response) => {
    const targetBotId = typeof req.body?.targetBotId === 'string' ? req.body.targetBotId : '';
    const brief = typeof req.body?.brief === 'string' ? req.body.brief : '';
    const result = await botsService.handoffToBot(readParam(req.params.botId), targetBotId, brief, readUserId(req));
    res.json(createApiSuccessResponse(result));
  }),
);

/**
 * Express router for `/api/bots`.
 *
 * Used by `server/modules/bots/index.ts` and mounted by `server/index.ts`.
 */
export const botsRoutes = router;
