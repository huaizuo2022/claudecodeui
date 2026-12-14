import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { WebSocketServer } from 'ws';

import { buildPairingUri, formatPairingTerminalBlock } from '../pairing-qr.service.js';
import { startRelayTunnel, type RelayReadyInfo } from '../relay-client.service.js';

function encodeFrame(type: number, streamId: number, payload?: Buffer): Buffer {
  const buf = Buffer.allocUnsafe(5 + (payload?.length ?? 0));
  buf.writeUInt8(type, 0);
  buf.writeUInt32BE(streamId, 1);
  if (payload && payload.length > 0) {
    payload.copy(buf, 5);
  }
  return buf;
}

test('buildPairingUri and formatPairingTerminalBlock produce valid airhelm://pair payloads', async () => {
  const uri = buildPairingUri({
    serverUrl: 'https://relay.huaizuo2029.cn/t/abc12345/',
    code: 'deadbeef',
    hostName: 'MacBook-Pro',
  });
  const parsed = new URL(uri);
  assert.equal(parsed.protocol, 'airhelm:');
  assert.equal(parsed.hostname, 'pair');
  assert.equal(parsed.searchParams.get('u'), 'https://relay.huaizuo2029.cn/t/abc12345');
  assert.equal(parsed.searchParams.get('c'), 'deadbeef');
  assert.equal(parsed.searchParams.get('n'), 'MacBook-Pro');

  const block = await formatPairingTerminalBlock({
    serverUrl: 'https://relay.huaizuo2029.cn/t/abc12345',
    code: 'deadbeef',
    expiresAt: '2026-12-14T18:00:00.000Z',
    hostName: 'MacBook-Pro',
    mode: 'relay',
  });
  assert.match(block, /Airhelm Mobile Pairing/);
  assert.match(block, /airhelm:\/\/pair\?/);
});

test('startRelayTunnel multiplexes raw HTTP bytes to the local bridge port', async () => {
  // 1. Start a local mock HTTP server representing @airhelm/bridge.
  const localServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  await new Promise<void>((resolve) => localServer.listen(0, '127.0.0.1', () => resolve()));
  const localAddress = localServer.address();
  assert(localAddress && typeof localAddress === 'object');

  // 2. Start a minimal mock relay WebSocket server.
  const relayHttp = http.createServer();
  const wss = new WebSocketServer({ server: relayHttp, path: '/_tunnel/connect' });
  const receivedChunks: Buffer[] = [];
  let eofReceived = false;

  const streamDone = new Promise<void>((resolve) => {
    wss.on('connection', (ws) => {
      ws.send(JSON.stringify({
        type: 'ready',
        tunnelId: 'testtunnel12',
        publicUrl: 'https://relay.example.com/t/testtunnel12',
      }));

      ws.on('message', (data, isBinary) => {
        if (!isBinary) return;
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        const frameType = buf.readUInt8(0);
        const payload = buf.subarray(5);
        if (frameType === 2) {
          receivedChunks.push(Buffer.from(payload));
        } else if (frameType === 3) {
          eofReceived = true;
          resolve();
        }
      });

      // Open stream #1 and send a raw HTTP/1.1 GET request over it.
      ws.send(encodeFrame(1, 1));
      ws.send(encodeFrame(
        2,
        1,
        Buffer.from('GET /api/auth/status HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n'),
      ));
    });
  });

  await new Promise<void>((resolve) => relayHttp.listen(0, '127.0.0.1', () => resolve()));
  const relayAddress = relayHttp.address();
  assert(relayAddress && typeof relayAddress === 'object');

  let resolveReady!: (info: RelayReadyInfo) => void;
  const readyPromise = new Promise<RelayReadyInfo>((resolve) => {
    resolveReady = resolve;
  });
  const handle = startRelayTunnel({
    relayUrl: `ws://127.0.0.1:${relayAddress.port}`,
    localPort: localAddress.port,
    onReady: (info) => {
      resolveReady(info);
    },
  });

  try {
    const [readyInfo] = await Promise.all([readyPromise, streamDone]);
    assert.equal(eofReceived, true);
    assert.equal(readyInfo.tunnelId, 'testtunnel12');
    const rawResponse = Buffer.concat(receivedChunks).toString('utf8');
    assert.match(rawResponse, /HTTP\/1\.1 200 OK/);
    assert.match(rawResponse, /"path":"\/api\/auth\/status"/);
  } finally {
    await handle.stop();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => relayHttp.close(() => resolve()));
    await new Promise<void>((resolve) => localServer.close(() => resolve()));
  }
});
