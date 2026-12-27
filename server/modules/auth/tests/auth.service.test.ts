import assert from 'node:assert/strict';
import test from 'node:test';

import { AppError } from '@/shared/utils.js';

import { createAuthService } from '../auth.service.js';

type AuthDependencies = Parameters<typeof createAuthService>[0];

function createDependencies(overrides: Partial<AuthDependencies> = {}): AuthDependencies {
  return {
    users: {
      hasUsers: () => false,
      createUser: (username, passwordHash) => ({ id: 1, username, password_hash: passwordHash }),
      getUserByUsername: () => undefined,
      updateLastLogin: () => undefined,
    },
    transaction: {
      begin: () => undefined,
      commit: () => undefined,
      rollback: () => undefined,
    },
    hashPassword: async () => 'hashed-password',
    comparePassword: async () => false,
    generateToken: () => 'signed-token',
    ...overrides,
  };
}

test('register hashes credentials and commits through injected dependencies', async () => {
  const operations: string[] = [];
  const service = createAuthService(createDependencies({
    transaction: {
      begin: () => operations.push('begin'),
      commit: () => operations.push('commit'),
      rollback: () => operations.push('rollback'),
    },
    hashPassword: async (password) => {
      operations.push(`hash:${password}`);
      return 'hash';
    },
    users: {
      hasUsers: () => false,
      createUser: (username, passwordHash) => {
        operations.push(`create:${username}:${passwordHash}`);
        return { id: 1, username, password_hash: passwordHash };
      },
      getUserByUsername: () => undefined,
      updateLastLogin: (userId) => operations.push(`login:${userId}`),
    },
  }));

  const result = await service.register('alice', 'secret12');

  assert.equal(result.token, 'signed-token');
  assert.deepEqual(operations, ['begin', 'hash:secret12', 'create:alice:hash', 'commit', 'login:1']);
});

test('login rejects an invalid password without issuing a token', async () => {
  let tokenIssued = false;
  const service = createAuthService(createDependencies({
    users: {
      hasUsers: () => true,
      createUser: () => { throw new Error('unused'); },
      getUserByUsername: () => ({ id: 1, username: 'alice', password_hash: 'hash' }),
      updateLastLogin: () => undefined,
    },
    comparePassword: async () => false,
    generateToken: () => {
      tokenIssued = true;
      return 'token';
    },
  }));

  await assert.rejects(
    service.login('alice', 'wrong-password'),
    (error: unknown) => error instanceof AppError && error.code === 'AUTH_INVALID_CREDENTIALS',
  );
  assert.equal(tokenIssued, false);
});

test('refreshSession issues a replacement token for the authenticated user', () => {
  let tokenUser: { id: number | bigint; username: string } | undefined;
  const service = createAuthService(createDependencies({
    generateToken: (user) => {
      tokenUser = user;
      return 'replacement-token';
    },
  }));

  const result = service.refreshSession({ id: 7, username: 'alice' });

  assert.deepEqual(result, { token: 'replacement-token' });
  assert.deepEqual(tokenUser, { id: 7, username: 'alice' });
});

test('pairWithCode auto-creates local owner on first run and burns the one-time code', async () => {
  let hasUser = false;
  let createdUsername = '';
  const service = createAuthService(createDependencies({
    users: {
      hasUsers: () => hasUser,
      createUser: (username, passwordHash) => {
        hasUser = true;
        createdUsername = username;
        return { id: 1, username, password_hash: passwordHash };
      },
      getUserByUsername: () => undefined,
      getFirstUser: () => (hasUser ? { id: 1, username: createdUsername } : undefined),
      updateLastLogin: () => undefined,
    },
  }));

  const { code } = service.createPairingCode();
  const result = await service.pairWithCode(code);

  assert.equal(result.success, true);
  assert.equal(result.user.username, 'owner');
  assert.equal(result.token, 'signed-token');

  // Replaying the same code must be rejected.
  await assert.rejects(
    service.pairWithCode(code),
    (error: unknown) => error instanceof AppError && error.code === 'AUTH_PAIR_CODE_INVALID',
  );
});

test('pairWithCode logs into the existing owner account when already set up', async () => {
  let createCalls = 0;
  const service = createAuthService(createDependencies({
    users: {
      hasUsers: () => true,
      createUser: () => {
        createCalls += 1;
        throw new Error('should not create another user');
      },
      getUserByUsername: () => undefined,
      getFirstUser: () => ({ id: 42, username: 'shang' }),
      updateLastLogin: () => undefined,
    },
  }));

  const { code } = service.createPairingCode();
  const result = await service.pairWithCode(code);

  assert.equal(createCalls, 0);
  assert.deepEqual(result.user, { id: 42, username: 'shang' });
  assert.equal(result.token, 'signed-token');
});

test('pairWithCode enforces brute-force rate limiting after repeated invalid attempts', async () => {
  const service = createAuthService(createDependencies());
  for (let i = 0; i < 10; i += 1) {
    await assert.rejects(
      service.pairWithCode('bad-code'),
      (error: unknown) => error instanceof AppError && error.code === 'AUTH_PAIR_CODE_INVALID',
    );
  }
  await assert.rejects(
    service.pairWithCode('bad-code'),
    (error: unknown) => error instanceof AppError && error.code === 'AUTH_PAIR_RATE_LIMITED',
  );
});

test('exchangeLocalToken signs in the local owner and rejects invalid tokens', async () => {
  let hasUser = false;
  let createdUsername = '';
  const service = createAuthService(createDependencies({
    users: {
      hasUsers: () => hasUser,
      createUser: (username, passwordHash) => {
        hasUser = true;
        createdUsername = username;
        return { id: 1, username, password_hash: passwordHash };
      },
      getUserByUsername: () => undefined,
      getFirstUser: () => (hasUser ? { id: 1, username: createdUsername } : undefined),
      updateLastLogin: () => undefined,
    },
  }));

  await assert.rejects(
    service.exchangeLocalToken('wrong-token'),
    (error: unknown) => error instanceof AppError && error.code === 'AUTH_LOCAL_TOKEN_INVALID',
  );

  const localToken = service.getLocalBootstrapToken();
  assert.equal(localToken.length, 64);

  const first = await service.exchangeLocalToken(localToken);
  assert.equal(first.success, true);
  assert.equal(first.user.username, 'owner');
  assert.equal(first.token, 'signed-token');

  // Local bootstrap token stays valid for the lifetime of the Bridge process
  // so the desktop client can reconnect seamlessly.
  const second = await service.exchangeLocalToken(localToken);
  assert.equal(second.success, true);
  assert.equal(second.user.username, 'owner');
});
