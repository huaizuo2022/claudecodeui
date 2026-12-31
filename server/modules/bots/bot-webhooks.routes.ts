import express, { type Request, type Response } from 'express';

import { asyncHandler } from '@/shared/utils.js';

import { botChannelsService } from './services/bot-channels.service.js';

const router = express.Router();

function readParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

router.post(
  '/:botId/:token',
  asyncHandler(async (req: Request, res: Response) => {
    const botId = readParam(req.params.botId).trim();
    const token = readParam(req.params.token).trim();
    const payload =
      req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : { text: String(req.body ?? '') };

    const result = await botChannelsService.handleInboundHttpWebhook(
      botId,
      token,
      req.headers as Record<string, string | string[] | undefined>,
      payload,
      (req.query ?? {}) as Record<string, unknown>,
    );
    res.status(result.status).json(result.body);
  }),
);

/**
 * Token-authenticated public inbound webhook router (`/api/bot-webhooks/:botId/:token`)
 * supporting Feishu `url_verification` + `im.message.receive_v1` callbacks and generic
 * CI / GitHub / Sentry webhooks with `X-Airhelm-Key` session affinity and `X-Delivery-Id` idempotency.
 *
 * Used by `server/modules/bots/index.ts` and mounted by `server/index.ts`.
 */
export const botWebhooksRoutes = router;
