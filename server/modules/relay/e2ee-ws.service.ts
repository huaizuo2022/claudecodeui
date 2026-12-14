import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

import { WebSocket, WebSocketServer, type RawData } from 'ws';

import { decryptWsFrame, encryptWsFrame } from './e2ee-crypto.service.js';
import type { E2eeKeyStore } from './e2ee-key-store.service.js';

const AUTH_TIMEOUT_MS = 10_000;
const HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_PENDING_MESSAGES = 32;
const MAX_WS_PAYLOAD_BYTES = 16 * 1024 * 1024;

export type E2eeUpgradeHandler = (
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
) => void;

type AuthFramePayload = {
  type?: unknown;
  token?: unknown;
};

/**
 * Creates a WebSocket upgrade handler for `/ws-e2ee?kid=<keyId>`.
 * Decrypts incoming AES-256-GCM frames with strict monotonic anti-replay sequence
 * numbers and bridges authenticated traffic to the local loopback `/ws` server.
 * Used by server/index.ts and relay unit tests.
 */
export function createE2eeWebSocketHandler(options: {
  keyStore: E2eeKeyStore;
  getLocalPort: () => number;
}): { handleUpgrade: E2eeUpgradeHandler; close: () => void } {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  function rawDataToBuffer(data: RawData): Buffer {
    if (Buffer.isBuffer(data)) {
      return data;
    }
    if (Array.isArray(data)) {
      return Buffer.concat(data);
    }
    return Buffer.from(data);
  }

  function rejectUpgrade(socket: Duplex, statusLine: string): void {
    socket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  }

  function handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const parsedUrl = new URL(request.url ?? '/', 'http://localhost');
    const keyId = (parsedUrl.searchParams.get('kid') ?? '').trim();
    const key = keyId ? options.keyStore.getKey(keyId) : null;
    if (!key) {
      rejectUpgrade(socket, '401 Unauthorized');
      return;
    }

    wss.handleUpgrade(request, socket, head, (clientWs) => {
      bindEncryptedClient(clientWs, keyId, key);
    });
  }

  function bindEncryptedClient(clientWs: WebSocket, keyId: string, key: Buffer): void {
    let lastC2sSeq = 0n;
    let nextS2cSeq = 0n;
    let authStarted = false;
    let upstreamOpen = false;
    let upstreamWs: WebSocket | null = null;
    const pendingToUpstream: string[] = [];

    let isAlive = true;
    const heartbeat = setInterval(() => {
      if (clientWs.readyState !== WebSocket.OPEN) {
        return;
      }
      if (!isAlive) {
        clientWs.terminate();
        return;
      }
      isAlive = false;
      try {
        clientWs.ping();
      } catch {
        clientWs.terminate();
      }
    }, HEARTBEAT_INTERVAL_MS);

    const authTimer = setTimeout(() => {
      if (!upstreamOpen && clientWs.readyState === WebSocket.OPEN) {
        clientWs.close(4001, 'E2EE auth timeout');
      }
    }, AUTH_TIMEOUT_MS);

    function cleanup(): void {
      clearInterval(heartbeat);
      clearTimeout(authTimer);
      pendingToUpstream.length = 0;
      if (upstreamWs && upstreamWs.readyState !== WebSocket.CLOSED) {
        try {
          upstreamWs.close();
        } catch {
          upstreamWs.terminate();
        }
      }
      upstreamWs = null;
    }

    function sendEncryptedToClient(plaintextUtf8: string): void {
      if (clientWs.readyState !== WebSocket.OPEN) {
        return;
      }
      nextS2cSeq += 1n;
      const encrypted = encryptWsFrame(
        key,
        keyId,
        's2c',
        nextS2cSeq,
        Buffer.from(plaintextUtf8, 'utf8'),
      );
      clientWs.send(encrypted, { binary: true });
    }

    function openLoopbackUpstream(token: string): void {
      const localUrl = `ws://127.0.0.1:${options.getLocalPort()}/ws`;
      const headers: Record<string, string> = {};
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      const upstream = new WebSocket(localUrl, { headers });
      upstreamWs = upstream;

      upstream.on('open', () => {
        if (clientWs.readyState !== WebSocket.OPEN) {
          upstream.close();
          return;
        }
        clearTimeout(authTimer);
        upstreamOpen = true;
        sendEncryptedToClient(JSON.stringify({ type: 'e2ee.ready' }));
        while (pendingToUpstream.length > 0 && upstream.readyState === WebSocket.OPEN) {
          const queued = pendingToUpstream.shift();
          if (queued !== undefined) {
            upstream.send(queued);
          }
        }
      });

      upstream.on('message', (data: RawData) => {
        const text = typeof data === 'string' ? data : rawDataToBuffer(data).toString('utf8');
        sendEncryptedToClient(text);
      });

      upstream.on('unexpected-response', (_req, res) => {
        const code = res.statusCode === 401 || res.statusCode === 403 ? 4001 : 1011;
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.close(code, code === 4001 ? 'Unauthorized' : 'Upstream rejected');
        }
        cleanup();
      });

      upstream.on('close', (code, reasonBuf) => {
        if (clientWs.readyState === WebSocket.OPEN) {
          const safeCode = code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 ? code : 1000;
          clientWs.close(safeCode, reasonBuf.toString('utf8'));
        }
        cleanup();
      });

      upstream.on('error', () => {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.close(1011, 'Upstream error');
        }
        cleanup();
      });
    }

    clientWs.on('pong', () => {
      isAlive = true;
    });

    clientWs.on('message', (data: RawData, isBinary: boolean) => {
      isAlive = true;
      if (!isBinary) {
        clientWs.close(4002, 'E2EE requires binary frames');
        cleanup();
        return;
      }

      let decrypted: { seq: bigint; plaintext: Buffer };
      try {
        decrypted = decryptWsFrame(key, keyId, 'c2s', rawDataToBuffer(data));
      } catch {
        clientWs.close(4002, 'E2EE decryption failed');
        cleanup();
        return;
      }

      // Strictly increasing sequence numbers defeat frame replay and reordering.
      if (decrypted.seq <= lastC2sSeq) {
        clientWs.close(4002, 'E2EE replay detected');
        cleanup();
        return;
      }
      lastC2sSeq = decrypted.seq;

      const text = decrypted.plaintext.toString('utf8');

      if (!authStarted) {
        authStarted = true;
        let parsed: AuthFramePayload;
        try {
          parsed = JSON.parse(text) as AuthFramePayload;
        } catch {
          clientWs.close(4001, 'Invalid E2EE auth payload');
          cleanup();
          return;
        }
        if (parsed.type !== 'e2ee.auth' || typeof parsed.token !== 'string' || !parsed.token.trim()) {
          clientWs.close(4001, 'Expected e2ee.auth frame');
          cleanup();
          return;
        }
        openLoopbackUpstream(parsed.token.trim());
        return;
      }

      if (upstreamOpen && upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
        upstreamWs.send(text);
      } else if (pendingToUpstream.length < MAX_PENDING_MESSAGES) {
        pendingToUpstream.push(text);
      }
    });

    clientWs.on('close', cleanup);
    clientWs.on('error', cleanup);
  }

  return {
    handleUpgrade,
    close: () => {
      for (const client of wss.clients) {
        client.close(1001, 'Server shutting down');
      }
      wss.close();
    },
  };
}
