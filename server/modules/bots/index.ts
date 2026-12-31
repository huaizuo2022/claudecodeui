// botsRoutes: used by `server/index.ts` to mount the `/api/bots` HTTP API.
export { botsRoutes } from './bots.routes.js';
// botMcpRoutes: used by `server/index.ts` to mount loopback `/mcp/bot/:botId`.
export { botMcpRoutes } from './bot-mcp.routes.js';
// botWebhooksRoutes: used by `server/index.ts` to mount token-authenticated `/api/bot-webhooks/:botId/:token`.
export { botWebhooksRoutes } from './bot-webhooks.routes.js';
// botChannelsService: used by Bots services and tests for Feishu, Telegram, and Webhook delivery & inbound handling.
export { botChannelsService } from './services/bot-channels.service.js';
export type { BotChannelTarget, InboundBotChannelEvent } from './services/bot-channels.service.js';
// botMcpService: used by `server/index.ts` and tests for Bot MCP token & JSON-RPC handling.
export { botMcpService } from './services/bot-mcp.service.js';
// botsService: used by Bots routes, `server/index.ts`, and tests to manage Bot lifecycle, routines, and worktree runs.
export { botsService } from './services/bots.service.js';
export type {
  BotAccessRequestView,
  BotExportPackage,
  BotRoutineView,
  BotTargetProjectView,
  BotView,
  BotWorkRunView,
} from './services/bots.service.js';
