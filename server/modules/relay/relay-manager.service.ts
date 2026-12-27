import os from 'node:os';

import { AppError, DEFAULT_RELAY_URL } from '@/shared/index.js';

import type { E2eeKeyStore } from './e2ee-key-store.service.js';
import { buildPairingUri, generatePairingQrDataUrl } from './pairing-qr.service.js';
import {
  startRelayTunnel,
  type RelayReadyInfo,
  type RelayTunnelHandle,
  type RelayTunnelOptions,
} from './relay-client.service.js';

const RELAY_READY_TIMEOUT_MS = 15_000;

/**
 * Snapshot of the Bridge's mobile pairing / outbound relay state.
 * Used by `relay-control.routes.ts`, `server/index.ts`, and relay unit tests.
 */
export type RelayManagerStatus = {
  active: boolean;
  connecting: boolean;
  mode: 'relay' | 'idle';
  publicUrl: string | null;
  tunnelId: string | null;
  lanUrl: string;
  relayUrl: string;
  lastError: string | null;
};

/**
 * Result returned when generating a mobile pairing QR session (LAN or Relay).
 * Used by `relay-control.routes.ts` and relay unit tests.
 */
export type RelayPairingSession = {
  mode: 'lan' | 'relay';
  serverUrl: string;
  pairUri: string;
  qrDataUrl: string;
  expiresAt: string;
  hostName: string;
  e2eeEnabled: true;
  relayActive: boolean;
};

type RelayManagerDependencies = {
  getLocalPort: () => number;
  getLanUrl: () => string;
  createPairingCode: (ttlMs?: number) => { code: string; expiresAt: string };
  keyStore: E2eeKeyStore;
  defaultRelayUrl?: string;
  relayToken?: string;
  tunnelId?: string;
  startTunnel?: (options: RelayTunnelOptions) => RelayTunnelHandle;
  readyTimeoutMs?: number;
};

/**
 * Runtime controller returned by `createRelayManagerService`.
 * Used by `relay-control.routes.ts` and `server/index.ts`.
 */
export type RelayManagerService = {
  getStatus(): RelayManagerStatus;
  startRelay(overrides?: {
    relayUrl?: string;
    relayToken?: string;
    tunnelId?: string;
    onReady?: (info: RelayReadyInfo) => void;
    onDisconnect?: (reason: string) => void;
    onError?: (error: Error) => void;
  }): Promise<RelayReadyInfo>;
  stopRelay(): Promise<void>;
  createPairingSession(mode: 'lan' | 'relay'): Promise<RelayPairingSession>;
};

/**
 * Manages the Bridge's optional outbound relay tunnel and on-demand mobile QR pairing sessions.
 * Allows local desktop clients to connect directly to `127.0.0.1` with zero tunnel overhead
 * while starting or stopping remote phone pairing on demand.
 * Used by `server/index.ts`, `relay-control.routes.ts`, and relay unit tests.
 */
export function createRelayManagerService(
  dependencies: RelayManagerDependencies,
): RelayManagerService {
  const startTunnelImpl = dependencies.startTunnel ?? startRelayTunnel;
  const readyTimeoutMs = dependencies.readyTimeoutMs ?? RELAY_READY_TIMEOUT_MS;
  const configuredRelayUrl = (dependencies.defaultRelayUrl || DEFAULT_RELAY_URL).trim();

  let activeHandle: RelayTunnelHandle | null = null;
  let activeRelayUrl = configuredRelayUrl;
  let readyInfo: RelayReadyInfo | null = null;
  let connecting = false;
  let lastError: string | null = null;
  let pendingReadyPromise: Promise<RelayReadyInfo> | null = null;

  function getStatus(): RelayManagerStatus {
    return {
      active: Boolean(activeHandle && readyInfo),
      connecting,
      mode: activeHandle && readyInfo ? 'relay' : 'idle',
      publicUrl: readyInfo?.publicUrl ?? null,
      tunnelId: readyInfo?.tunnelId ?? null,
      lanUrl: dependencies.getLanUrl(),
      relayUrl: activeRelayUrl,
      lastError,
    };
  }

  async function stopRelay(): Promise<void> {
    const handle = activeHandle;
    activeHandle = null;
    readyInfo = null;
    connecting = false;
    pendingReadyPromise = null;
    if (handle) {
      await handle.stop();
    }
  }

  async function startRelay(overrides?: {
    relayUrl?: string;
    relayToken?: string;
    tunnelId?: string;
    onReady?: (info: RelayReadyInfo) => void;
    onDisconnect?: (reason: string) => void;
    onError?: (error: Error) => void;
  }): Promise<RelayReadyInfo> {
    if (activeHandle && readyInfo) {
      return readyInfo;
    }
    if (pendingReadyPromise) {
      return pendingReadyPromise;
    }

    const relayUrl = (overrides?.relayUrl || configuredRelayUrl).trim();
    activeRelayUrl = relayUrl;
    connecting = true;
    lastError = null;

    pendingReadyPromise = new Promise<RelayReadyInfo>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        connecting = false;
        lastError = 'Timed out waiting for relay server';
        pendingReadyPromise = null;
        void stopRelay();
        reject(new AppError('Timed out connecting to Airhelm Relay', {
          code: 'RELAY_CONNECT_TIMEOUT',
          statusCode: 504,
        }));
      }, readyTimeoutMs);

      const handle = startTunnelImpl({
        relayUrl,
        localPort: dependencies.getLocalPort(),
        relayToken: overrides?.relayToken ?? dependencies.relayToken,
        tunnelId: overrides?.tunnelId ?? dependencies.tunnelId,
        onReady: (info) => {
          readyInfo = info;
          connecting = false;
          lastError = null;
          overrides?.onReady?.(info);
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            pendingReadyPromise = null;
            resolve(info);
          }
        },
        onDisconnect: (reason) => {
          overrides?.onDisconnect?.(reason);
        },
        onError: (error) => {
          lastError = error.message;
          overrides?.onError?.(error);
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            connecting = false;
            pendingReadyPromise = null;
            void stopRelay();
            reject(new AppError(`Failed to connect to Airhelm Relay: ${error.message}`, {
              code: 'RELAY_CONNECT_FAILED',
              statusCode: 502,
            }));
          }
        },
      });

      activeHandle = handle;
    });

    return pendingReadyPromise;
  }

  async function createPairingSession(mode: 'lan' | 'relay'): Promise<RelayPairingSession> {
    let serverUrl: string;
    if (mode === 'relay') {
      const info = await startRelay();
      serverUrl = info.publicUrl;
    } else {
      serverUrl = dependencies.getLanUrl();
    }

    const pair = dependencies.createPairingCode();
    const e2eeKey = dependencies.keyStore.issueKey();
    const hostName = os.hostname().trim() || 'My Computer';
    const pairUri = buildPairingUri({
      serverUrl,
      code: pair.code,
      hostName,
      e2eeKeyId: e2eeKey.keyId,
      e2eeKey: e2eeKey.keyBase64Url,
    });
    const qrDataUrl = await generatePairingQrDataUrl(pairUri);

    return {
      mode,
      serverUrl,
      pairUri,
      qrDataUrl,
      expiresAt: pair.expiresAt,
      hostName,
      e2eeEnabled: true,
      relayActive: Boolean(activeHandle && readyInfo),
    };
  }

  return {
    getStatus,
    startRelay,
    stopRelay,
    createPairingSession,
  };
}
