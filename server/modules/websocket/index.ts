export { WS_OPEN_STATE, connectedClients, broadcastToConnectedClients } from './services/websocket-state.service.js';
export { createWebSocketServer } from './services/websocket-server.service.js';
export { chatRunRegistry, onRunSettled } from './services/chat-run-registry.service.js';
// Consumed by the providers module's sessions watcher, which announces the
// sessions it (re)indexed from disk through the same builder the chat gateway
// uses, so both paths put the identical delta on the wire.
export { broadcastSessionUpserted, broadcastSessionUpsertedBatch } from './services/session-upsert-broadcast.service.js';
// runDetachedChatTurn: used by the scheduled-messages and bots modules to run
// a turn with no socket to stream to or report errors on.
// registerRuntimeOptionsEnricher: used by `server/index.ts` to hook Bot context
// & MCP injection into every chat turn without creating circular dependencies.
export { runDetachedChatTurn, registerRuntimeOptionsEnricher } from './services/chat-websocket.service.js';
export type { ProviderRuntimeGateway, RuntimeOptionsEnricher } from './services/chat-websocket.service.js';
