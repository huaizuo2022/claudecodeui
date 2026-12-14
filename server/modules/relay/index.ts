// startRelayTunnel: used by server/index.ts when --relay is active to connect to Airhelm Relay.
export { startRelayTunnel } from './relay-client.service.js';
export type { RelayReadyInfo, RelayTunnelHandle, RelayTunnelOptions } from './relay-client.service.js';

// formatPairingTerminalBlock / buildPairingUri: used by server/index.ts to render terminal QR pairing codes.
export { buildPairingUri, formatPairingTerminalBlock } from './pairing-qr.service.js';
