import express, { type Request, type Response, type Router } from 'express';

import type { E2eeKeyStore } from './e2ee-key-store.service.js';
import { executeE2eeRpc } from './e2ee-rpc.service.js';

const MAX_E2EE_RPC_BODY = '16mb';

/**
 * Creates the thin Express router for `POST /api/e2ee/rpc`.
 * Parses raw encrypted frames and delegates decryption + loopback execution to `e2ee-rpc.service.ts`.
 * Used by server/index.ts and relay unit tests.
 */
export function createE2eeRoutes(options: {
  keyStore: E2eeKeyStore;
  getLocalPort: () => number;
}): Router {
  const router = express.Router();

  router.post(
    '/rpc',
    express.raw({
      type: 'application/octet-stream',
      limit: MAX_E2EE_RPC_BODY,
    }),
    async (req: Request, res: Response) => {
      const keyIdHeader = req.header('X-Airhelm-Key-Id') ?? '';
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'E2EE_EMPTY_BODY',
            message: 'Encrypted binary payload required',
          },
        });
      }

      const result = await executeE2eeRpc({
        keyStore: options.keyStore,
        localPort: options.getLocalPort(),
        keyId: keyIdHeader,
        encryptedBody: req.body,
      });

      if (!result.ok) {
        return res.status(result.status).json({
          success: false,
          error: {
            code: result.code,
            message: result.message,
          },
        });
      }

      res.status(200);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(result.encryptedResponse);
    },
  );

  return router;
}
