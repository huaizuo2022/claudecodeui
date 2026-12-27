// createRelayManagerService / createRelayControlRoutes: used by server/index.ts for on-demand mobile QR pairing & relay tunnel control.
export { createRelayManagerService } from './relay-manager.service.js';
export type { RelayManagerService, RelayManagerStatus, RelayPairingSession } from './relay-manager.service.js';
export { createRelayControlRoutes } from './relay-control.routes.js';

// startRelayTunnel: used by server/index.ts when --relay is active to connect to Airhelm Relay.
export { startRelayTunnel } from './relay-client.service.js';
export type { RelayReadyInfo, RelayTunnelHandle, RelayTunnelOptions } from './relay-client.service.js';

// formatPairingTerminalBlock / buildPairingUri: used by server/index.ts to render terminal QR pairing codes.
export { buildPairingUri, formatPairingTerminalBlock } from './pairing-qr.service.js';

// E2EE key management, HTTP RPC route, and WebSocket upgrade bridge: used by server/index.ts.
export { createE2eeKeyStore } from './e2ee-key-store.service.js';
export type { E2eeKeyStore } from './e2ee-key-store.service.js';
export { createE2eeRoutes } from './e2ee.routes.js';
export { createE2eeWebSocketHandler } from './e2ee-ws.service.js';
export type { E2eeUpgradeHandler } from './e2ee-ws.service.js';
export {
  decodeE2eeKeyBase64Url,
  decryptRpcFrame,
  decryptWsFrame,
  encodeBase64Url,
  encryptRpcFrame,
  encryptWsFrame,
  generateE2eeKeyMaterial,
} from './e2ee-crypto.service.js';
export type { E2eeKeyMaterial, E2eeRpcDirection, E2eeWsDirection } from './e2ee-crypto.service.js';
