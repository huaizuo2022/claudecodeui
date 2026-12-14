import crypto from 'node:crypto';

const PROTOCOL_VERSION = 1;
const KEY_BYTES = 32;
const KEY_ID_BYTES = 8;
const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const SEQ_BYTES = 8;

const RPC_MIN_FRAME_BYTES = 1 + NONCE_BYTES + AUTH_TAG_BYTES;
const WS_MIN_FRAME_BYTES = 1 + SEQ_BYTES + NONCE_BYTES + AUTH_TAG_BYTES;

export type E2eeRpcDirection = 'req' | 'res';
export type E2eeWsDirection = 'c2s' | 's2c';

export type E2eeKeyMaterial = {
  keyId: string;
  key: Buffer;
  keyBase64Url: string;
};

/**
 * Generates a fresh 256-bit AES-GCM key and 64-bit key identifier.
 * Used by e2ee-key-store.service.ts when issuing a new device pairing QR code.
 */
export function generateE2eeKeyMaterial(): E2eeKeyMaterial {
  const key = crypto.randomBytes(KEY_BYTES);
  const keyId = crypto.randomBytes(KEY_ID_BYTES).toString('hex');
  return {
    keyId,
    key,
    keyBase64Url: encodeBase64Url(key),
  };
}

/**
 * Encodes raw bytes as unpadded base64url for QR URIs and key persistence.
 * Used by e2ee-crypto.service.ts and e2ee-key-store.service.ts.
 */
export function encodeBase64Url(bytes: Buffer): string {
  return bytes.toString('base64url');
}

/**
 * Decodes a base64url-encoded 32-byte AES-256 key, throwing on invalid length.
 * Used by e2ee-key-store.service.ts and relay unit tests.
 */
export function decodeE2eeKeyBase64Url(encoded: string): Buffer {
  const trimmed = encoded.trim();
  if (!/^[A-Za-z0-9_-]+=*$/.test(trimmed)) {
    throw new Error('Invalid base64url E2EE key format');
  }
  const buf = Buffer.from(trimmed, 'base64url');
  if (buf.length !== KEY_BYTES) {
    throw new Error(`Invalid E2EE key length: expected ${KEY_BYTES} bytes, got ${buf.length}`);
  }
  return buf;
}

/**
 * Encrypts an RPC payload (request or response) using AES-256-GCM.
 * Wire layout: version(1B=0x01) || nonce(12B) || ciphertext || gcmTag(16B).
 * Used by e2ee-rpc.service.ts and relay unit tests.
 */
export function encryptRpcFrame(
  key: Buffer,
  keyId: string,
  direction: E2eeRpcDirection,
  plaintext: Buffer,
): Buffer {
  assertValidKey(key);
  const nonce = crypto.randomBytes(NONCE_BYTES);
  const aad = Buffer.from(`airhelm-rpc-${direction}:${keyId}`, 'utf8');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  const header = Buffer.allocUnsafe(1 + NONCE_BYTES);
  header.writeUInt8(PROTOCOL_VERSION, 0);
  nonce.copy(header, 1);
  return Buffer.concat([header, ciphertext, tag]);
}

/**
 * Decrypts and authenticates an RPC AES-256-GCM frame.
 * Used by e2ee-rpc.service.ts and relay unit tests.
 */
export function decryptRpcFrame(
  key: Buffer,
  keyId: string,
  direction: E2eeRpcDirection,
  frame: Buffer,
): Buffer {
  assertValidKey(key);
  if (frame.length < RPC_MIN_FRAME_BYTES) {
    throw new Error('E2EE RPC frame too short');
  }
  const version = frame.readUInt8(0);
  if (version !== PROTOCOL_VERSION) {
    throw new Error(`Unsupported E2EE RPC protocol version: ${version}`);
  }

  const nonce = frame.subarray(1, 1 + NONCE_BYTES);
  const tag = frame.subarray(frame.length - AUTH_TAG_BYTES);
  const ciphertext = frame.subarray(1 + NONCE_BYTES, frame.length - AUTH_TAG_BYTES);
  const aad = Buffer.from(`airhelm-rpc-${direction}:${keyId}`, 'utf8');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * Encrypts a single WebSocket message frame with sequence-bound AAD to prevent replay.
 * Wire layout: version(1B=0x01) || seq(8B uint64 BE) || nonce(12B) || ciphertext || gcmTag(16B).
 * Used by e2ee-ws.service.ts and relay unit tests.
 */
export function encryptWsFrame(
  key: Buffer,
  keyId: string,
  direction: E2eeWsDirection,
  seq: bigint,
  plaintext: Buffer,
): Buffer {
  assertValidKey(key);
  if (seq <= 0n) {
    throw new Error('E2EE WebSocket sequence number must be positive');
  }

  const nonce = crypto.randomBytes(NONCE_BYTES);
  const aad = Buffer.from(`airhelm-ws-${direction}:${keyId}:${seq.toString()}`, 'utf8');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  const header = Buffer.allocUnsafe(1 + SEQ_BYTES + NONCE_BYTES);
  header.writeUInt8(PROTOCOL_VERSION, 0);
  header.writeBigUInt64BE(seq, 1);
  nonce.copy(header, 1 + SEQ_BYTES);
  return Buffer.concat([header, ciphertext, tag]);
}

/**
 * Decrypts and authenticates a WebSocket AES-256-GCM frame, returning its sequence number and payload.
 * Callers must enforce monotonic `seq > lastSeq` to defeat replay attacks.
 * Used by e2ee-ws.service.ts and relay unit tests.
 */
export function decryptWsFrame(
  key: Buffer,
  keyId: string,
  direction: E2eeWsDirection,
  frame: Buffer,
): { seq: bigint; plaintext: Buffer } {
  assertValidKey(key);
  if (frame.length < WS_MIN_FRAME_BYTES) {
    throw new Error('E2EE WebSocket frame too short');
  }
  const version = frame.readUInt8(0);
  if (version !== PROTOCOL_VERSION) {
    throw new Error(`Unsupported E2EE WebSocket protocol version: ${version}`);
  }

  const seq = frame.readBigUInt64BE(1);
  if (seq <= 0n) {
    throw new Error('Invalid E2EE WebSocket sequence number');
  }
  const nonce = frame.subarray(1 + SEQ_BYTES, 1 + SEQ_BYTES + NONCE_BYTES);
  const tag = frame.subarray(frame.length - AUTH_TAG_BYTES);
  const ciphertext = frame.subarray(1 + SEQ_BYTES + NONCE_BYTES, frame.length - AUTH_TAG_BYTES);
  const aad = Buffer.from(`airhelm-ws-${direction}:${keyId}:${seq.toString()}`, 'utf8');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return { seq, plaintext };
}

function assertValidKey(key: Buffer): void {
  if (key.length !== KEY_BYTES) {
    throw new Error(`Invalid AES-256-GCM key length: ${key.length}`);
  }
}
