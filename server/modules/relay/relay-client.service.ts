import net from 'node:net';

import WebSocket from 'ws';

const FRAME_HEADER_SIZE = 5;
const MAX_FRAME_PAYLOAD = 32 * 1024;
const FRAME_OPEN = 1;
const FRAME_DATA = 2;
const FRAME_EOF = 3;
const FRAME_RST = 4;

const INITIAL_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;

export type RelayReadyInfo = {
  tunnelId: string;
  publicUrl: string;
  expiresAt?: string;
  maxStreamBytes?: number;
};

export type RelayTunnelOptions = {
  relayUrl: string;
  localPort: number;
  localHost?: string;
  relayToken?: string;
  tunnelId?: string;
  onReady?: (info: RelayReadyInfo) => void;
  onDisconnect?: (reason: string) => void;
  onError?: (error: Error) => void;
};

export type RelayTunnelHandle = {
  stop(): Promise<void>;
};

function encodeFrame(frameType: number, streamId: number, payload?: Buffer): Buffer {
  const payloadLength = payload ? payload.length : 0;
  const buf = Buffer.allocUnsafe(FRAME_HEADER_SIZE + payloadLength);
  buf.writeUInt8(frameType, 0);
  buf.writeUInt32BE(streamId, 1);
  if (payload && payloadLength > 0) {
    payload.copy(buf, FRAME_HEADER_SIZE);
  }
  return buf;
}

function decodeFrame(raw: Buffer): { type: number; streamId: number; payload: Buffer } | null {
  if (raw.length < FRAME_HEADER_SIZE) {
    return null;
  }
  const type = raw.readUInt8(0);
  if (type < FRAME_OPEN || type > FRAME_RST) {
    return null;
  }
  return {
    type,
    streamId: raw.readUInt32BE(1),
    payload: raw.subarray(FRAME_HEADER_SIZE),
  };
}

function normalizeRelayWebSocketUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  const withScheme = trimmed.startsWith('ws://') || trimmed.startsWith('wss://')
    ? trimmed
    : trimmed.startsWith('http://')
      ? `ws://${trimmed.slice('http://'.length)}`
      : trimmed.startsWith('https://')
        ? `wss://${trimmed.slice('https://'.length)}`
        : `wss://${trimmed}`;
  return withScheme.endsWith('/_tunnel/connect')
    ? withScheme
    : `${withScheme}/_tunnel/connect`;
}

/**
 * Starts an outbound multiplexed WebSocket reverse tunnel to an Airhelm Relay server.
 * Used by the server entrypoint (`server/index.ts`) when `--relay` is enabled.
 */
export function startRelayTunnel(options: RelayTunnelOptions): RelayTunnelHandle {
  const wsUrl = normalizeRelayWebSocketUrl(options.relayUrl);
  const localHost = options.localHost || '127.0.0.1';

  let stopped = false;
  let activeSocket: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectDelayMs = INITIAL_RECONNECT_MS;
  const activeStreams = new Map<number, net.Socket>();

  function sendBinaryFrame(ws: WebSocket, frameType: number, streamId: number, payload?: Buffer): void {
    if (ws.readyState !== WebSocket.OPEN) {
      return;
    }
    ws.send(encodeFrame(frameType, streamId, payload));
  }

  function destroyAllStreams(): void {
    for (const [streamId, socket] of activeStreams.entries()) {
      socket.destroy();
      activeStreams.delete(streamId);
    }
  }

  function openLocalStream(ws: WebSocket, streamId: number): void {
    const localSocket = net.createConnection({ host: localHost, port: options.localPort });
    activeStreams.set(streamId, localSocket);

    localSocket.on('data', (chunk: Buffer) => {
      let offset = 0;
      while (offset < chunk.length) {
        const slice = chunk.subarray(offset, offset + MAX_FRAME_PAYLOAD);
        sendBinaryFrame(ws, FRAME_DATA, streamId, slice);
        offset += slice.length;
      }
    });

    localSocket.on('end', () => {
      sendBinaryFrame(ws, FRAME_EOF, streamId);
    });

    localSocket.on('error', () => {
      if (activeStreams.delete(streamId)) {
        sendBinaryFrame(ws, FRAME_RST, streamId);
      }
    });

    localSocket.on('close', () => {
      activeStreams.delete(streamId);
    });
  }

  function scheduleReconnect(): void {
    if (stopped || reconnectTimer) {
      return;
    }
    const delay = reconnectDelayMs;
    reconnectDelayMs = Math.min(reconnectDelayMs * 2, MAX_RECONNECT_MS);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  }

  function connect(): void {
    if (stopped) {
      return;
    }

    const headers: Record<string, string> = {};
    if (options.relayToken) {
      headers['X-Relay-Token'] = options.relayToken;
    }
    if (options.tunnelId) {
      headers['X-Tunnel-Id'] = options.tunnelId;
    }

    const ws = new WebSocket(wsUrl, { headers });
    activeSocket = ws;

    ws.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
      if (!isBinary) {
        try {
          const text = typeof data === 'string' ? data : Buffer.from(data as Buffer).toString('utf8');
          const message = JSON.parse(text) as {
            type?: string;
            tunnelId?: string;
            publicUrl?: string;
            expiresAt?: string;
            maxStreamBytes?: number;
          };
          if (message.type === 'ready' && message.tunnelId && message.publicUrl) {
            reconnectDelayMs = INITIAL_RECONNECT_MS;
            options.onReady?.({
              tunnelId: message.tunnelId,
              publicUrl: message.publicUrl,
              expiresAt: message.expiresAt,
              maxStreamBytes: message.maxStreamBytes,
            });
          }
        } catch (error) {
          options.onError?.(error instanceof Error ? error : new Error(String(error)));
        }
        return;
      }

      const raw = Buffer.isBuffer(data)
        ? data
        : Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.from(data);
      const frame = decodeFrame(raw);
      if (!frame) {
        return;
      }

      switch (frame.type) {
        case FRAME_OPEN:
          openLocalStream(ws, frame.streamId);
          break;
        case FRAME_DATA: {
          const localSocket = activeStreams.get(frame.streamId);
          if (localSocket && !localSocket.destroyed) {
            localSocket.write(frame.payload);
          }
          break;
        }
        case FRAME_EOF: {
          const localSocket = activeStreams.get(frame.streamId);
          if (localSocket && !localSocket.destroyed) {
            localSocket.end();
          }
          break;
        }
        case FRAME_RST: {
          const localSocket = activeStreams.get(frame.streamId);
          if (localSocket) {
            activeStreams.delete(frame.streamId);
            localSocket.destroy();
          }
          break;
        }
      }
    });

    ws.on('error', (error: Error) => {
      if (!stopped) {
        options.onError?.(error);
      }
    });

    ws.on('close', (_code: number, reasonBuf: Buffer) => {
      if (activeSocket === ws) {
        activeSocket = null;
      }
      destroyAllStreams();
      if (!stopped) {
        options.onDisconnect?.(reasonBuf.toString('utf8') || 'connection closed');
        scheduleReconnect();
      }
    });
  }

  connect();

  return {
    async stop(): Promise<void> {
      stopped = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      destroyAllStreams();
      const ws = activeSocket;
      activeSocket = null;
      if (!ws) {
        return;
      }
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        await new Promise<void>((resolve) => {
          ws.once('close', () => resolve());
          ws.close(1000, 'bridge shutdown');
          setTimeout(resolve, 1_500);
        });
      }
    },
  };
}
