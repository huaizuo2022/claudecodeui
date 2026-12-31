import express, { type Request, type Response } from 'express';

import { botMcpService } from './services/bot-mcp.service.js';

const router = express.Router();

const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function isLoopbackRequest(req: Request): boolean {
  const remote = req.socket?.remoteAddress ?? req.ip ?? '';
  return LOOPBACK_IPS.has(remote);
}

function readParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

router.use(express.json({ limit: '4mb' }));

router.post('/:botId', async (req: Request, res: Response) => {
  if (!isLoopbackRequest(req)) {
    res.status(403).json({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32001, message: 'Loopback access only' },
    });
    return;
  }

  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
  if (!botMcpService.verifyBearerHeader(authHeader)) {
    res.status(401).json({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32001, message: 'Unauthorized MCP token' },
    });
    return;
  }

  const botId = readParam(req.params.botId).trim();
  const role = req.query.role === 'work' ? 'work' : 'main';
  const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : null;
  const workId = typeof req.query.workId === 'string' ? req.query.workId : null;
  const result = await botMcpService.handleJsonRpc(botId, role, req.body, { sessionId, workId });

  if (result.body === null) {
    res.status(result.status).end();
    return;
  }

  res.status(result.status).json(result.body);
});

router.get('/:botId', (_req: Request, res: Response) => {
  // Stateless Streamable HTTP MCP server: SSE stream not required.
  res.status(405).setHeader('Allow', 'POST').end();
});

router.delete('/:botId', (_req: Request, res: Response) => {
  res.status(200).end();
});

/**
 * Loopback-only Streamable HTTP MCP Express router for `/mcp/bot/:botId`.
 *
 * Used by `server/modules/bots/index.ts` and mounted by `server/index.ts`.
 */
export const botMcpRoutes = router;
