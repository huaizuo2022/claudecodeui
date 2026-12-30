import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';

import {
  buildPairingUri,
  createE2eeKeyStore,
  createE2eeRoutes,
  createE2eeWebSocketHandler,
  decryptRpcFrame,
  decryptWsFrame,
  encryptRpcFrame,
  encryptWsFrame,
  generateE2eeKeyMaterial,
} from '../index.js';

function createTempKeyFile(): { dir: string; filePath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'airhelm-e2ee-test-'));
  return { dir, filePath: path.join(dir, 'e2ee-keys.json') };
}

test('e2ee crypto roundtrips RPC and WS frames and rejects tampered/wrong-direction frames', () => {
  const material = generateE2eeKeyMaterial();
  const payload = Buffer.from(JSON.stringify({ secret: 'top-secret-code-diff' }), 'utf8');

  const encReq = encryptRpcFrame(material.key, material.keyId, 'req', payload);
  assert.equal(encReq.includes(Buffer.from('top-secret-code-diff')), false);
  const decReq = decryptRpcFrame(material.key, material.keyId, 'req', encReq);
  assert.deepEqual(decReq, payload);

  // Wrong AAD direction must fail authentication
  assert.throws(() => decryptRpcFrame(material.key, material.keyId, 'res', encReq));

  // Flipped ciphertext byte must fail GCM tag verification
  const tampered = Buffer.from(encReq);
  tampered[tampered.length - 20] ^= 0xff;
  assert.throws(() => decryptRpcFrame(material.key, material.keyId, 'req', tampered));

  // WebSocket frame with sequence number
  const encWs = encryptWsFrame(material.key, material.keyId, 'c2s', 7n, payload);
  const decWs = decryptWsFrame(material.key, material.keyId, 'c2s', encWs);
  assert.equal(decWs.seq, 7n);
  assert.deepEqual(decWs.plaintext, payload);
  assert.throws(() => decryptWsFrame(material.key, material.keyId, 's2c', encWs));
});

test('e2ee key store persists keys with 0600 permissions and supports revocation', () => {
  const { dir, filePath } = createTempKeyFile();
  try {
    const store1 = createE2eeKeyStore({ filePath, maxKeys: 2 });
    const k1 = store1.issueKey();
    const k2 = store1.issueKey();
    assert.equal(store1.size(), 2);

    const stat = fs.statSync(filePath);
    assert.equal(stat.mode & 0o777, 0o600);

    // Reload from disk
    const store2 = createE2eeKeyStore({ filePath, maxKeys: 2 });
    assert.deepEqual(store2.getKey(k1.keyId), k1.key);
    assert.deepEqual(store2.getKey(k2.keyId), k2.key);

    // Revocation removes key from memory and disk
    assert.equal(store2.revokeKey(k1.keyId), true);
    assert.equal(store2.getKey(k1.keyId), null);
    const store3 = createE2eeKeyStore({ filePath, maxKeys: 2 });
    assert.equal(store3.getKey(k1.keyId), null);
    assert.deepEqual(store3.getKey(k2.keyId), k2.key);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildPairingUri includes kid and k when E2EE key material is provided', () => {
  const k = generateE2eeKeyMaterial();
  const uri = buildPairingUri({
    serverUrl: 'https://relay.airhelm.app/t/abc12345/',
    code: 'deadbeef',
    hostName: 'MacBook-Pro',
    e2eeKeyId: k.keyId,
    e2eeKey: k.keyBase64Url,
  });
  const parsed = new URL(uri);
  assert.equal(parsed.searchParams.get('u'), 'https://relay.airhelm.app/t/abc12345');
  assert.equal(parsed.searchParams.get('c'), 'deadbeef');
  assert.equal(parsed.searchParams.get('kid'), k.keyId);
  assert.equal(parsed.searchParams.get('k'), k.keyBase64Url);
});

test('POST /api/e2ee/rpc encrypts request/response end-to-end and blocks disallowed inner paths', async () => {
  const { dir, filePath } = createTempKeyFile();
  const keyStore = createE2eeKeyStore({ filePath });
  const keyMat = keyStore.issueKey();

  const app = express();
  let boundPort = 0;

  app.use('/api/e2ee', createE2eeRoutes({ keyStore, getLocalPort: () => boundPort }));
  app.use('/api', express.json());
  app.post('/api/echo', (req, res) => {
    res.setHeader('X-Refreshed-Token', 'fresh-jwt-999');
    res.status(201).json({
      auth: req.header('authorization'),
      body: req.body,
      query: req.query,
    });
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  boundPort = addr.port;

  try {
    // 1. Valid encrypted RPC call
    const innerBody = Buffer.from(JSON.stringify({ prompt: 'refactor auth.ts' }), 'utf8');
    const envelope = {
      m: 'POST',
      p: '/api/echo?mode=fast',
      h: {
        Authorization: 'Bearer super-secret-jwt',
        'Content-Type': 'application/json',
      },
      b: innerBody.toString('base64'),
    };
    const encryptedReq = encryptRpcFrame(
      keyMat.key,
      keyMat.keyId,
      'req',
      Buffer.from(JSON.stringify(envelope), 'utf8'),
    );
    // Wire blob must NOT leak JWT, path, or prompt in plaintext
    assert.equal(encryptedReq.includes(Buffer.from('super-secret-jwt')), false);
    assert.equal(encryptedReq.includes(Buffer.from('refactor auth.ts')), false);
    assert.equal(encryptedReq.includes(Buffer.from('/api/echo')), false);

    const res = await fetch(`http://127.0.0.1:${boundPort}/api/e2ee/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Airhelm-Key-Id': keyMat.keyId,
      },
      body: new Uint8Array(encryptedReq),
    });
    assert.equal(res.status, 200);
    const rawResBuf = Buffer.from(await res.arrayBuffer());
    assert.equal(rawResBuf.includes(Buffer.from('fresh-jwt-999')), false);

    const decRes = JSON.parse(
      decryptRpcFrame(keyMat.key, keyMat.keyId, 'res', rawResBuf).toString('utf8'),
    ) as { s: number; h: Record<string, string>; b?: string };
    assert.equal(decRes.s, 201);
    assert.equal(decRes.h['x-refreshed-token'], 'fresh-jwt-999');
    const innerJson = JSON.parse(Buffer.from(decRes.b ?? '', 'base64').toString('utf8')) as {
      auth: string;
      body: { prompt: string };
      query: { mode: string };
    };
    assert.equal(innerJson.auth, 'Bearer super-secret-jwt');
    assert.equal(innerJson.body.prompt, 'refactor auth.ts');
    assert.equal(innerJson.query.mode, 'fast');

    // 2. Binary response mode (`bin: true`) + HTTP Range 206 forwarding without Base64 inflation
    app.get('/api/video-chunk', (req, res) => {
      const range = req.header('range') ?? '';
      const full = Buffer.from('0123456789abcdef', 'utf8');
      if (range === 'bytes=4-9') {
        const slice = full.subarray(4, 10);
        res.status(206);
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Range', `bytes 4-9/${full.length}`);
        res.setHeader('Content-Length', String(slice.length));
        res.send(slice);
        return;
      }
      res.status(200).send(full);
    });

    const binEnvelope = {
      m: 'GET',
      p: '/api/video-chunk',
      h: { Range: 'bytes=4-9' },
      bin: true,
    };
    const binReq = encryptRpcFrame(
      keyMat.key,
      keyMat.keyId,
      'req',
      Buffer.from(JSON.stringify(binEnvelope), 'utf8'),
    );
    const binRes = await fetch(`http://127.0.0.1:${boundPort}/api/e2ee/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Airhelm-Key-Id': keyMat.keyId,
      },
      body: new Uint8Array(binReq),
    });
    assert.equal(binRes.status, 200);
    const decBin = decryptRpcFrame(keyMat.key, keyMat.keyId, 'res', Buffer.from(await binRes.arrayBuffer()));
    assert.equal(decBin.readUInt8(0), 0x00);
    const metaLen = decBin.readUInt32BE(1);
    const meta = JSON.parse(decBin.subarray(5, 5 + metaLen).toString('utf8')) as {
      s: number;
      h: Record<string, string>;
    };
    const rawBody = decBin.subarray(5 + metaLen);
    assert.equal(meta.s, 206);
    assert.equal(meta.h['content-type'], 'video/mp4');
    assert.equal(meta.h['content-range'], 'bytes 4-9/16');
    assert.equal(meta.h['accept-ranges'], 'bytes');
    assert.equal(rawBody.toString('utf8'), '456789');

    // 3. Disallowed path (recursive /api/e2ee/rpc or traversal) must return 400
    const badEnvelope = { m: 'POST', p: '/api/e2ee/rpc' };
    const badReq = encryptRpcFrame(
      keyMat.key,
      keyMat.keyId,
      'req',
      Buffer.from(JSON.stringify(badEnvelope), 'utf8'),
    );
    const badRes = await fetch(`http://127.0.0.1:${boundPort}/api/e2ee/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Airhelm-Key-Id': keyMat.keyId,
      },
      body: new Uint8Array(badReq),
    });
    assert.equal(badRes.status, 400);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('/ws-e2ee authenticates via encrypted first frame, bridges chat frames, and blocks replay attacks', async () => {
  const { dir, filePath } = createTempKeyFile();
  const keyStore = createE2eeKeyStore({ filePath });
  const keyMat = keyStore.issueKey();

  const server = http.createServer();
  let boundPort = 0;

  const plainWss = new WebSocketServer({ noServer: true });
  plainWss.on('connection', (ws, req) => {
    const authHeader = req.headers.authorization;
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString('utf8')) as { type: string; text?: string };
      ws.send(JSON.stringify({ type: 'echo', auth: authHeader, text: msg.text }));
    });
  });

  const e2eeWs = createE2eeWebSocketHandler({
    keyStore,
    getLocalPort: () => boundPort,
  });

  server.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (pathname === '/ws-e2ee') {
      e2eeWs.handleUpgrade(req, socket, head);
      return;
    }
    if (pathname === '/ws' && req.headers.authorization === 'Bearer valid-jwt-token') {
      plainWss.handleUpgrade(req, socket, head, (ws) => plainWss.emit('connection', ws, req));
      return;
    }
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  boundPort = addr.port;

  try {
    const client = new WebSocket(`ws://127.0.0.1:${boundPort}/ws-e2ee?kid=${keyMat.keyId}`);
    const received: Array<{ seq: bigint; json: Record<string, unknown> }> = [];
    const wireChunks: Buffer[] = [];

    const closePromise = new Promise<{ code: number; reason: string }>((resolve) => {
      client.once('close', (code, reason) => resolve({ code, reason: reason.toString('utf8') }));
    });

    await new Promise<void>((resolve, reject) => {
      client.once('open', resolve);
      client.once('error', reject);
    });

    client.on('message', (data) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      wireChunks.push(buf);
      const dec = decryptWsFrame(keyMat.key, keyMat.keyId, 's2c', buf);
      received.push({
        seq: dec.seq,
        json: JSON.parse(dec.plaintext.toString('utf8')) as Record<string, unknown>,
      });
    });

    // Frame 1: encrypted auth
    const authFrame = encryptWsFrame(
      keyMat.key,
      keyMat.keyId,
      'c2s',
      1n,
      Buffer.from(JSON.stringify({ type: 'e2ee.auth', token: 'valid-jwt-token' }), 'utf8'),
    );
    client.send(authFrame, { binary: true });

    // Frame 2: encrypted chat message
    const chatFrame = encryptWsFrame(
      keyMat.key,
      keyMat.keyId,
      'c2s',
      2n,
      Buffer.from(JSON.stringify({ type: 'chat.send', text: 'approve rm -rf dist' }), 'utf8'),
    );
    client.send(chatFrame, { binary: true });

    // Wait for e2ee.ready (seq=1) and echo (seq=2)
    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('Timed out waiting for E2EE WS echo')), 5000);
      const check = setInterval(() => {
        if (received.length >= 2) {
          clearInterval(check);
          clearTimeout(deadline);
          resolve();
        }
      }, 20);
    });

    assert.equal(received[0].seq, 1n);
    assert.equal(received[0].json.type, 'e2ee.ready');
    assert.equal(received[1].seq, 2n);
    assert.equal(received[1].json.type, 'echo');
    assert.equal(received[1].json.auth, 'Bearer valid-jwt-token');
    assert.equal(received[1].json.text, 'approve rm -rf dist');

    // Verify wire ciphertext never leaked plaintext
    for (const chunk of wireChunks) {
      assert.equal(chunk.includes(Buffer.from('valid-jwt-token')), false);
      assert.equal(chunk.includes(Buffer.from('approve rm -rf dist')), false);
    }

    // Frame 3: REPLAY frame 2 (same seq=2n) — server MUST terminate connection with 4002!
    client.send(chatFrame, { binary: true });
    const closed = await closePromise;
    assert.equal(closed.code, 4002);
  } finally {
    e2eeWs.close();
    plainWss.close();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
