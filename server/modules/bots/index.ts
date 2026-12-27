// botsRoutes: used by `server/index.ts` to mount the `/api/bots` HTTP API.
export { botsRoutes } from './bots.routes.js';
// botMcpRoutes: used by `server/index.ts` to mount loopback `/mcp/bot/:botId`.
export { botMcpRoutes } from './bot-mcp.routes.js';
// botMcpService: used by `server/index.ts` and tests for Bot MCP token & JSON-RPC handling.
export { botMcpService } from './services/bot-mcp.service.js';
// botsService: used by Bots routes, `server/index.ts`, and tests to manage Bot lifecycle and worktree runs.
export { botsService } from './services/bots.service.js';
export type { BotView, BotWorkRunView } from './services/bots.service.js';
