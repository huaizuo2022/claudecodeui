import assert from 'node:assert/strict';
import test from 'node:test';

import type { E2eeKeyStore } from '../e2ee-key-store.service.js';
import { createRelayManagerService } from '../relay-manager.service.js';

function createFakeKeyStore(): E2eeKeyStore {
  return {
    issueKey: () => ({
      keyId: 'kid-test',
      key: Buffer.alloc(32, 7),
      keyBase64Url: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
      createdAt: '2026-01-01T00:00:00.000Z',
    }),
    getKey: () => null,
    revokeKey: () => false,
    revokeAll: () => undefined,
    size: () => 1,
  };
}

test('createPairingSession in lan mode does not start a relay tunnel', async () => {
  let tunnelStartCalls = 0;
  const manager = createRelayManagerService({
    getLocalPort: () => 3001,
    getLanUrl: () => 'http://192.168.1.50:3001',
    createPairingCode: () => ({ code: 'code-lan', expiresAt: '2026-01-01T00:05:00.000Z' }),
    keyStore: createFakeKeyStore(),
    startTunnel: () => {
      tunnelStartCalls += 1;
      return { stop: async () => undefined };
    },
  });

  const session = await manager.createPairingSession('lan');

  assert.equal(tunnelStartCalls, 0);
  assert.equal(session.mode, 'lan');
  assert.equal(session.serverUrl, 'http://192.168.1.50:3001');
  assert.equal(session.relayActive, false);
  assert.match(session.pairUri, /^airhelm:\/\/pair\?/);
  assert.match(session.qrDataUrl, /^data:image\/png;base64,/);
  assert.ok(session.pairUri.includes('u=http%3A%2F%2F192.168.1.50%3A3001'));
  assert.ok(session.pairUri.includes('c=code-lan'));
  assert.ok(session.pairUri.includes('kid=kid-test'));
  assert.equal(manager.getStatus().active, false);
  assert.equal(manager.getStatus().relayUrl, 'wss://relay.airhelm.app');
});

test('createPairingSession in relay mode starts tunnel on demand and stopRelay tears it down', async () => {
  let startCalls = 0;
  let stopCalls = 0;
  const manager = createRelayManagerService({
    getLocalPort: () => 3001,
    getLanUrl: () => 'http://192.168.1.50:3001',
    createPairingCode: () => ({ code: 'code-relay', expiresAt: '2026-01-01T00:05:00.000Z' }),
    keyStore: createFakeKeyStore(),
    startTunnel: (options) => {
      startCalls += 1;
      queueMicrotask(() => {
        options.onReady?.({
          tunnelId: 'tun-123',
          publicUrl: 'https://tun-123.relay.example.com',
        });
      });
      return {
        stop: async () => {
          stopCalls += 1;
        },
      };
    },
  });

  const first = await manager.createPairingSession('relay');
  assert.equal(startCalls, 1);
  assert.equal(first.mode, 'relay');
  assert.equal(first.serverUrl, 'https://tun-123.relay.example.com');
  assert.equal(first.relayActive, true);
  assert.match(first.qrDataUrl, /^data:image\/png;base64,/);
  assert.equal(manager.getStatus().active, true);
  assert.equal(manager.getStatus().publicUrl, 'https://tun-123.relay.example.com');

  // Reuses existing active tunnel on second pairing request.
  const second = await manager.createPairingSession('relay');
  assert.equal(startCalls, 1);
  assert.equal(second.serverUrl, 'https://tun-123.relay.example.com');

  await manager.stopRelay();
  assert.equal(stopCalls, 1);
  assert.equal(manager.getStatus().active, false);
  assert.equal(manager.getStatus().publicUrl, null);
});
