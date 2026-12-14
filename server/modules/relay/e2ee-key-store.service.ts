import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  decodeE2eeKeyBase64Url,
  generateE2eeKeyMaterial,
  type E2eeKeyMaterial,
} from './e2ee-crypto.service.js';

const DEFAULT_MAX_KEYS = 64;
const VALID_KEY_ID = /^[a-f0-9]{16}$/;

type StoredKeyRecord = {
  key: string;
  createdAt: string;
};

type StoredKeyFile = {
  version: 1;
  keys: Record<string, StoredKeyRecord>;
};

export type E2eeKeyStore = {
  issueKey(): E2eeKeyMaterial;
  getKey(keyId: string): Buffer | null;
  revokeKey(keyId: string): boolean;
  revokeAll(): void;
  size(): number;
};

/**
 * Creates a file-backed E2EE key store (0600 permissions) so paired mobile
 * devices keep working across server restarts while never exposing keys to any relay.
 * Used by server/index.ts and relay unit tests.
 */
export function createE2eeKeyStore(options?: {
  filePath?: string;
  maxKeys?: number;
}): E2eeKeyStore {
  const filePath = options?.filePath ?? path.join(os.homedir(), '.cloudcli', 'e2ee-keys.json');
  const maxKeys = options?.maxKeys ?? DEFAULT_MAX_KEYS;

  const entries = new Map<string, { key: Buffer; keyBase64Url: string; createdAt: string }>();

  function loadFromDisk(): void {
    try {
      if (!fs.existsSync(filePath)) {
        return;
      }
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredKeyFile>;
      if (!parsed.keys || typeof parsed.keys !== 'object') {
        return;
      }
      for (const [keyId, record] of Object.entries(parsed.keys)) {
        if (!VALID_KEY_ID.test(keyId) || !record || typeof record.key !== 'string') {
          continue;
        }
        try {
          const decoded = decodeE2eeKeyBase64Url(record.key);
          entries.set(keyId, {
            key: decoded,
            keyBase64Url: record.key,
            createdAt: typeof record.createdAt === 'string' ? record.createdAt : new Date(0).toISOString(),
          });
        } catch {
          // Ignore corrupted entries rather than failing server startup.
        }
      }
    } catch {
      // Missing or unreadable key file starts clean.
    }
  }

  function saveToDisk(): void {
    const payload: StoredKeyFile = {
      version: 1,
      keys: {},
    };
    for (const [keyId, entry] of entries.entries()) {
      payload.keys[keyId] = {
        key: entry.keyBase64Url,
        createdAt: entry.createdAt,
      };
    }

    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmpPath = `${filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // Best-effort permission hardening on platforms without POSIX chmod.
    }
  }

  function pruneOldestIfNeeded(): void {
    if (entries.size <= maxKeys) {
      return;
    }
    const sorted = Array.from(entries.entries()).sort((a, b) =>
      a[1].createdAt.localeCompare(b[1].createdAt),
    );
    const excess = entries.size - maxKeys;
    for (let i = 0; i < excess; i += 1) {
      entries.delete(sorted[i][0]);
    }
  }

  loadFromDisk();

  return {
    issueKey(): E2eeKeyMaterial {
      const material = generateE2eeKeyMaterial();
      entries.set(material.keyId, {
        key: material.key,
        keyBase64Url: material.keyBase64Url,
        createdAt: new Date().toISOString(),
      });
      pruneOldestIfNeeded();
      saveToDisk();
      return material;
    },

    getKey(keyId: string): Buffer | null {
      const clean = keyId.trim();
      if (!VALID_KEY_ID.test(clean)) {
        return null;
      }
      return entries.get(clean)?.key ?? null;
    },

    revokeKey(keyId: string): boolean {
      const removed = entries.delete(keyId.trim());
      if (removed) {
        saveToDisk();
      }
      return removed;
    },

    revokeAll(): void {
      entries.clear();
      saveToDisk();
    },

    size(): number {
      return entries.size;
    },
  };
}
