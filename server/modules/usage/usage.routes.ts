import express from 'express';

import { asyncHandler, createApiSuccessResponse } from '@/shared/index.js';

import type { createUsageService } from './usage.service.js';

/**
 * Creates the Express router for `/api/usage`.
 * Used by `server/modules/usage/index.ts`.
 */
export function createUsageRouter(
  usageService: ReturnType<typeof createUsageService>,
): express.Router {
  const router = express.Router();

  router.get(
    '/summary',
    asyncHandler(async (_req, res) => {
      const summary = await usageService.getUsageSummary();
      res.json(createApiSuccessResponse(summary));
    }),
  );

  return router;
}
