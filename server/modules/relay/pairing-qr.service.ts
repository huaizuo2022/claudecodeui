import os from 'node:os';

import QRCode from 'qrcode';

type PairingUriInput = {
  serverUrl: string;
  code: string;
  hostName?: string;
  e2eeKeyId?: string;
  e2eeKey?: string;
};

type PairingBlockInput = PairingUriInput & {
  expiresAt: string;
  mode: 'relay' | 'lan';
};

/**
 * Encodes an Airhelm mobile QR pairing deep link (`airhelm://pair?...`).
 * When E2EE key material is provided, `kid` and `k` stay strictly inside the
 * offline terminal QR code and are never transmitted to any relay server.
 * Used by the relay module and its unit tests.
 */
export function buildPairingUri(input: PairingUriInput): string {
  const params = new URLSearchParams({
    u: input.serverUrl.replace(/\/+$/, ''),
    c: input.code,
    n: (input.hostName || os.hostname()).trim() || 'My Computer',
  });
  if (input.e2eeKeyId && input.e2eeKey) {
    params.set('kid', input.e2eeKeyId);
    params.set('k', input.e2eeKey);
  }
  return `airhelm://pair?${params.toString()}`;
}

/**
 * Renders a scannable PNG data URL for an Airhelm pairing deep link (`airhelm://pair?...`).
 * Used by `relay-manager.service.ts` when serving `/api/relay/pairing` sessions.
 */
export async function generatePairingQrDataUrl(pairUri: string): Promise<string> {
  return QRCode.toDataURL(pairUri, {
    width: 320,
    margin: 1,
    color: {
      dark: '#111827',
      light: '#ffffff',
    },
  });
}

/**
 * Formats a scannable terminal QR code block for one-step mobile onboarding.
 * Used by the server entrypoint (`server/index.ts`) when `--pair` or `--relay` is active.
 */
export async function formatPairingTerminalBlock(input: PairingBlockInput): Promise<string> {
  const uri = buildPairingUri(input);
  const qr = await QRCode.toString(uri, { type: 'terminal', small: true });
  const modeLabel = input.mode === 'relay' ? 'Airhelm Relay (Public HTTPS)' : 'Local Network (LAN)';
  const encryptionLabel = input.e2eeKeyId && input.e2eeKey
    ? 'End-to-End Encrypted (AES-256-GCM · zero-knowledge relay)'
    : 'Transport TLS / LAN Direct';
  const lines = [
    '',
    '═══════════════════════════════════════════════════════════════',
    `  Airhelm Mobile Pairing — ${modeLabel}`,
    '═══════════════════════════════════════════════════════════════',
    qr.trimEnd(),
    `  Server URL: ${input.serverUrl}`,
    `  Security:   ${encryptionLabel}`,
    `  Pair URI:   ${uri}`,
    `  Expires:    ${input.expiresAt} (single-use)`,
    '  Open Airhelm on iPhone → Scan QR to connect automatically.',
    '═══════════════════════════════════════════════════════════════',
    '',
  ];
  return lines.join('\n');
}
