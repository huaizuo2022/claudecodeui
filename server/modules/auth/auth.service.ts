import crypto from 'node:crypto';

import { AppError } from '@/shared/utils.js';

const DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000;
const MAX_ACTIVE_PAIRING_CODES = 5;
const PAIR_RATE_WINDOW_MS = 60 * 1000;
const PAIR_MAX_FAILURES_PER_WINDOW = 10;

type AuthUser = {
  id: number | bigint;
  username: string;
};

type AuthLoginUser = AuthUser & { password_hash: string };

type AuthDependencies = {
  users: {
    hasUsers(): boolean;
    createUser(username: string, passwordHash: string): AuthUser;
    getUserByUsername(username: string): AuthLoginUser | undefined;
    getFirstUser?(): AuthUser | undefined;
    updateLastLogin(userId: number): void;
  };
  transaction: {
    begin(): void;
    commit(): void;
    rollback(): void;
  };
  hashPassword(password: string): Promise<string>;
  comparePassword(password: string, passwordHash: string): Promise<boolean>;
  generateToken(user: AuthUser): string;
};

function numericUserId(userId: number | bigint): number {
  return Number(userId);
}

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && error.code === 'SQLITE_CONSTRAINT_UNIQUE';
}

/**
 * Creates the Auth application service around explicit persistence, crypto,
 * transaction, and token dependencies.
 */
export function createAuthService(dependencies: AuthDependencies) {
  const pairingCodes = new Map<string, number>();
  const pairFailureTimestamps: number[] = [];
  const localBootstrapToken = crypto.randomBytes(32).toString('hex');

  function timingSafeEqualString(expected: string, candidate: string): boolean {
    const expectedBuf = Buffer.from(expected, 'utf8');
    const candidateBuf = Buffer.from(candidate, 'utf8');
    return expectedBuf.length === candidateBuf.length
      && crypto.timingSafeEqual(expectedBuf, candidateBuf);
  }

  async function issueOwnerSession() {
    if (dependencies.users.hasUsers()) {
      const existingUser = dependencies.users.getFirstUser?.();
      if (!existingUser) {
        throw new AppError('Unable to locate local owner account', {
          code: 'AUTH_OWNER_NOT_FOUND',
          statusCode: 500,
        });
      }
      dependencies.users.updateLastLogin(numericUserId(existingUser.id));
      return {
        success: true,
        user: { id: existingUser.id, username: existingUser.username },
        token: dependencies.generateToken(existingUser),
      };
    }

    const generatedPassword = crypto.randomBytes(24).toString('hex');
    const passwordHash = await dependencies.hashPassword(generatedPassword);

    dependencies.transaction.begin();
    try {
      if (dependencies.users.hasUsers()) {
        dependencies.transaction.rollback();
        const existingUser = dependencies.users.getFirstUser?.();
        if (!existingUser) {
          throw new AppError('Unable to locate local owner account', {
            code: 'AUTH_OWNER_NOT_FOUND',
            statusCode: 500,
          });
        }
        dependencies.users.updateLastLogin(numericUserId(existingUser.id));
        return {
          success: true,
          user: { id: existingUser.id, username: existingUser.username },
          token: dependencies.generateToken(existingUser),
        };
      }

      const user = dependencies.users.createUser('owner', passwordHash);
      const token = dependencies.generateToken(user);
      dependencies.transaction.commit();
      dependencies.users.updateLastLogin(numericUserId(user.id));

      return {
        success: true,
        user: { id: user.id, username: user.username },
        token,
      };
    } catch (error) {
      try {
        dependencies.transaction.rollback();
      } catch {
        // Transaction may already be rolled back above.
      }
      throw error;
    }
  }

  function prunePairingCodes(now: number): void {
    for (const [code, expiresAt] of pairingCodes.entries()) {
      if (expiresAt <= now) {
        pairingCodes.delete(code);
      }
    }
  }

  function matchAndConsumePairingCode(candidate: string, now: number): boolean {
    prunePairingCodes(now);
    const candidateBuf = Buffer.from(candidate, 'utf8');
    let matchedKey: string | null = null;
    for (const code of pairingCodes.keys()) {
      const codeBuf = Buffer.from(code, 'utf8');
      if (codeBuf.length === candidateBuf.length && crypto.timingSafeEqual(codeBuf, candidateBuf)) {
        matchedKey = code;
      }
    }
    if (!matchedKey) {
      return false;
    }
    pairingCodes.delete(matchedKey);
    return true;
  }

  function recordPairFailure(now: number): void {
    pairFailureTimestamps.push(now);
    const cutoff = now - PAIR_RATE_WINDOW_MS;
    while (pairFailureTimestamps.length > 0 && pairFailureTimestamps[0] < cutoff) {
      pairFailureTimestamps.shift();
    }
  }

  function assertPairRateLimit(now: number): void {
    const cutoff = now - PAIR_RATE_WINDOW_MS;
    while (pairFailureTimestamps.length > 0 && pairFailureTimestamps[0] < cutoff) {
      pairFailureTimestamps.shift();
    }
    if (pairFailureTimestamps.length >= PAIR_MAX_FAILURES_PER_WINDOW) {
      throw new AppError('Too many pairing attempts. Wait a minute and try again.', {
        code: 'AUTH_PAIR_RATE_LIMITED',
        statusCode: 429,
      });
    }
  }

  return {
    getStatus() {
      return {
        needsSetup: !dependencies.users.hasUsers(),
        isAuthenticated: false,
      };
    },

    async register(usernameInput: unknown, passwordInput: unknown) {
      const username = typeof usernameInput === 'string' ? usernameInput : '';
      const password = typeof passwordInput === 'string' ? passwordInput : '';

      if (!username || !password) {
        throw new AppError('Username and password are required', {
          code: 'AUTH_CREDENTIALS_REQUIRED',
          statusCode: 400,
        });
      }
      if (username.length < 3 || password.length < 6) {
        throw new AppError(
          'Username must be at least 3 characters, password at least 6 characters',
          { code: 'AUTH_CREDENTIALS_TOO_SHORT', statusCode: 400 },
        );
      }

      dependencies.transaction.begin();
      try {
        if (dependencies.users.hasUsers()) {
          throw new AppError('User already exists. This is a single-user system.', {
            code: 'AUTH_USER_ALREADY_CONFIGURED',
            statusCode: 403,
          });
        }

        const passwordHash = await dependencies.hashPassword(password);
        const user = dependencies.users.createUser(username, passwordHash);
        const token = dependencies.generateToken(user);
        dependencies.transaction.commit();
        dependencies.users.updateLastLogin(numericUserId(user.id));

        return {
          success: true,
          user: { id: user.id, username: user.username },
          token,
        };
      } catch (error) {
        dependencies.transaction.rollback();
        if (isUniqueConstraintError(error)) {
          throw new AppError('Username already exists', {
            code: 'AUTH_USERNAME_CONFLICT',
            statusCode: 409,
          });
        }
        throw error;
      }
    },

    async login(usernameInput: unknown, passwordInput: unknown) {
      const username = typeof usernameInput === 'string' ? usernameInput : '';
      const password = typeof passwordInput === 'string' ? passwordInput : '';
      if (!username || !password) {
        throw new AppError('Username and password are required', {
          code: 'AUTH_CREDENTIALS_REQUIRED',
          statusCode: 400,
        });
      }

      const user = dependencies.users.getUserByUsername(username);
      const validPassword = user
        ? await dependencies.comparePassword(password, user.password_hash)
        : false;
      if (!user || !validPassword) {
        throw new AppError('Invalid username or password', {
          code: 'AUTH_INVALID_CREDENTIALS',
          statusCode: 401,
        });
      }

      dependencies.users.updateLastLogin(numericUserId(user.id));
      return {
        success: true,
        user: { id: user.id, username: user.username },
        token: dependencies.generateToken(user),
      };
    },

    getCurrentUser(user: unknown) {
      return { user };
    },

    refreshSession(user: unknown) {
      if (
        typeof user !== 'object'
        || user === null
        || !('id' in user)
        || !('username' in user)
        || (typeof user.id !== 'number' && typeof user.id !== 'bigint')
        || typeof user.username !== 'string'
      ) {
        throw new AppError('Authenticated user is required', {
          code: 'AUTH_USER_REQUIRED',
          statusCode: 401,
        });
      }

      return { token: dependencies.generateToken(user as AuthUser) };
    },

    logout() {
      return { success: true, message: 'Logged out successfully' };
    },

    createPairingCode(ttlMs = DEFAULT_PAIRING_TTL_MS) {
      const now = Date.now();
      prunePairingCodes(now);
      while (pairingCodes.size >= MAX_ACTIVE_PAIRING_CODES) {
        const oldestKey = pairingCodes.keys().next().value;
        if (!oldestKey) break;
        pairingCodes.delete(oldestKey);
      }
      const code = crypto.randomBytes(24).toString('hex');
      const expiresAtMs = now + Math.max(10_000, ttlMs);
      pairingCodes.set(code, expiresAtMs);
      return {
        code,
        expiresAt: new Date(expiresAtMs).toISOString(),
      };
    },

    async pairWithCode(codeInput: unknown) {
      const now = Date.now();
      assertPairRateLimit(now);

      const code = typeof codeInput === 'string' ? codeInput.trim() : '';
      if (!code || !matchAndConsumePairingCode(code, now)) {
        recordPairFailure(now);
        throw new AppError('Invalid or expired pairing code', {
          code: 'AUTH_PAIR_CODE_INVALID',
          statusCode: 401,
        });
      }

      return issueOwnerSession();
    },

    getLocalBootstrapToken(): string {
      return localBootstrapToken;
    },

    async exchangeLocalToken(tokenInput: unknown) {
      const now = Date.now();
      assertPairRateLimit(now);

      const token = typeof tokenInput === 'string' ? tokenInput.trim() : '';
      if (!token || !timingSafeEqualString(localBootstrapToken, token)) {
        recordPairFailure(now);
        throw new AppError('Invalid local bootstrap token', {
          code: 'AUTH_LOCAL_TOKEN_INVALID',
          statusCode: 401,
        });
      }

      return issueOwnerSession();
    },
  };
}
