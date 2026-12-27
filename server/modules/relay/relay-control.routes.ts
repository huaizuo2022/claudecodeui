import express, { type Router } from 'express';

import { AppError } from '@/shared/utils.js';

import type { RelayManagerService } from './relay-manager.service.js';

/**
 * Creates the thin Express router for on-demand mobile pairing and relay tunnel control (`/api/relay`).
 * Used by `server/index.ts` and relay unit tests.
 */
export function createRelayControlRoutes(relayManager: RelayManagerService): Router {
  const router = express.Router();

  router.get('/status', (_req, res) => {
    res.json(relayManager.getStatus());
  });

  router.post('/pairing', async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as { mode?: unknown };
      const rawMode = body.mode ?? 'lan';
      if (rawMode !== 'lan' && rawMode !== 'relay') {
        throw new AppError('Pairing mode must be "lan" or "relay"', {
          code: 'RELAY_INVALID_MODE',
          statusCode: 400,
        });
      }
      const session = await relayManager.createPairingSession(rawMode);
      res.json(session);
    } catch (error) {
      next(error);
    }
  });

  router.post('/stop', async (_req, res, next) => {
    try {
      await relayManager.stopRelay();
      res.json({
        success: true,
        status: relayManager.getStatus(),
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
