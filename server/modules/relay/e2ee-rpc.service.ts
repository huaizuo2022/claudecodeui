import http from 'node:http';

import { decryptRpcFrame, encryptRpcFrame } from './e2ee-crypto.service.js';
import type { E2eeKeyStore } from './e2ee-key-store.service.js';

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);
const ALLOWED_REQUEST_HEADERS = new Set([
  'authorization',
  'content-type',
  'accept',
  'range',
  'if-none-match',
  'x-cloudcli-native-providers',
  'x-api-key',
  'user-agent',
]);
const FORWARDED_RESPONSE_HEADERS = new Set([
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'content-disposition',
  'etag',
  'x-refreshed-token',
  'x-auth-error',
  'cache-control',
]);
const MAX_RESPONSE_BYTES = 24 * 1024 * 1024;
const LOOPBACK_TIMEOUT_MS = 60_000;
const BINARY_RESPONSE_MAGIC = 0x00;

type RpcRequestEnvelope = {
  m?: unknown;
  p?: unknown;
  h?: unknown;
  b?: unknown;
  /** Opt-in zero-Base64 binary response framing (`0x00 || u32be(metaLen) || metaJson || rawBody`). */
  bin?: unknown;
};

type RpcResponseEnvelope = {
  s: number;
  h: Record<string, string>;
  b?: string;
};

export type E2eeRpcErrorCode =
  | 'E2EE_KEY_REQUIRED'
  | 'E2EE_KEY_UNKNOWN'
  | 'E2EE_DECRYPT_FAILED'
  | 'E2EE_INVALID_ENVELOPE'
  | 'E2EE_UPSTREAM_ERROR';

export type E2eeRpcResult =
  | { ok: true; encryptedResponse: Buffer }
  | { ok: false; status: number; code: E2eeRpcErrorCode; message: string };

/**
 * Decrypts a single E2EE HTTP RPC frame, executes the inner request against
 * loopback (`127.0.0.1`), and returns the AES-256-GCM encrypted response frame.
 * Used by e2ee.routes.ts and relay unit tests.
 */
export async function executeE2eeRpc(input: {
  keyStore: E2eeKeyStore;
  localPort: number;
  keyId: string;
  encryptedBody: Buffer;
}): Promise<E2eeRpcResult> {
  const keyId = input.keyId.trim();
  if (!keyId) {
    return { ok: false, status: 400, code: 'E2EE_KEY_REQUIRED', message: 'Missing X-Airhelm-Key-Id header' };
  }

  const key = input.keyStore.getKey(keyId);
  if (!key) {
    return { ok: false, status: 401, code: 'E2EE_KEY_UNKNOWN', message: 'Unknown or revoked E2EE key' };
  }

  let plaintext: Buffer;
  try {
    plaintext = decryptRpcFrame(key, keyId, 'req', input.encryptedBody);
  } catch {
    return { ok: false, status: 401, code: 'E2EE_DECRYPT_FAILED', message: 'Failed to decrypt E2EE payload' };
  }

  let parsed: RpcRequestEnvelope;
  try {
    parsed = JSON.parse(plaintext.toString('utf8')) as RpcRequestEnvelope;
  } catch {
    return { ok: false, status: 400, code: 'E2EE_INVALID_ENVELOPE', message: 'Decrypted envelope is not valid JSON' };
  }

  const method = typeof parsed.m === 'string' ? parsed.m.toUpperCase() : '';
  const targetPath = typeof parsed.p === 'string' ? parsed.p : '';
  if (!ALLOWED_METHODS.has(method) || !isAllowedInnerPath(targetPath)) {
    return { ok: false, status: 400, code: 'E2EE_INVALID_ENVELOPE', message: 'Disallowed inner HTTP method or path' };
  }

  const headers: Record<string, string> = {};
  if (parsed.h && typeof parsed.h === 'object' && !Array.isArray(parsed.h)) {
    for (const [rawName, rawValue] of Object.entries(parsed.h as Record<string, unknown>)) {
      const lower = rawName.toLowerCase();
      if (!ALLOWED_REQUEST_HEADERS.has(lower)) {
        continue;
      }
      if (typeof rawValue === 'string' && !rawValue.includes('\r') && !rawValue.includes('\n')) {
        headers[lower] = rawValue;
      }
    }
  }

  let bodyBytes: Buffer | undefined;
  if (typeof parsed.b === 'string' && parsed.b.length > 0) {
    bodyBytes = Buffer.from(parsed.b, 'base64');
    headers['content-length'] = String(bodyBytes.length);
  }

  try {
    const upstream = await forwardToLoopback({
      localPort: input.localPort,
      method,
      targetPath,
      headers,
      body: bodyBytes,
    });

    const wantsBinaryResponse = parsed.bin === true;
    let responsePlaintext: Buffer;
    if (wantsBinaryResponse) {
      const metaBytes = Buffer.from(
        JSON.stringify({ s: upstream.status, h: upstream.headers }),
        'utf8',
      );
      const header = Buffer.allocUnsafe(5);
      header.writeUInt8(BINARY_RESPONSE_MAGIC, 0);
      header.writeUInt32BE(metaBytes.length, 1);
      responsePlaintext = Buffer.concat([header, metaBytes, upstream.body]);
    } else {
      const responseEnvelope: RpcResponseEnvelope = {
        s: upstream.status,
        h: upstream.headers,
        ...(upstream.body.length > 0 ? { b: upstream.body.toString('base64') } : {}),
      };
      responsePlaintext = Buffer.from(JSON.stringify(responseEnvelope), 'utf8');
    }
    const encryptedResponse = encryptRpcFrame(key, keyId, 'res', responsePlaintext);
    return { ok: true, encryptedResponse };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Upstream loopback error';
    return { ok: false, status: 502, code: 'E2EE_UPSTREAM_ERROR', message };
  }
}

function isAllowedInnerPath(targetPath: string): boolean {
  if (!targetPath || targetPath.includes('\r') || targetPath.includes('\n') || targetPath.includes('\0')) {
    return false;
  }
  const pathOnly = targetPath.split('?')[0];
  if (pathOnly === '/api/e2ee/rpc' || pathOnly.startsWith('/api/e2ee/')) {
    return false;
  }
  if (pathOnly === '/health') {
    return true;
  }
  if (!pathOnly.startsWith('/api/')) {
    return false;
  }
  // Reject dot-segment traversal attempts before forwarding locally.
  const segments = pathOnly.split('/');
  return !segments.some((segment) => segment === '..');
}

function forwardToLoopback(options: {
  localPort: number;
  method: string;
  targetPath: string;
  headers: Record<string, string>;
  body?: Buffer;
}): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: options.localPort,
        method: options.method,
        path: options.targetPath,
        headers: options.headers,
        timeout: LOOPBACK_TIMEOUT_MS,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;

        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_RESPONSE_BYTES) {
            req.destroy(new Error('Upstream response exceeded maximum E2EE size'));
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          const responseHeaders: Record<string, string> = {};
          for (const [name, value] of Object.entries(res.headers)) {
            const lower = name.toLowerCase();
            if (!FORWARDED_RESPONSE_HEADERS.has(lower) || value === undefined) {
              continue;
            }
            responseHeaders[lower] = Array.isArray(value) ? value.join(', ') : value;
          }
          resolve({
            status: res.statusCode ?? 502,
            headers: responseHeaders,
            body: Buffer.concat(chunks),
          });
        });

        res.on('error', reject);
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('Loopback request timed out'));
    });
    req.on('error', reject);

    if (options.body && options.body.length > 0) {
      req.write(options.body);
    }
    req.end();
  });
}
