import os from 'node:os';

import QRCode from 'qrcode';

type PairingUriInput = {
  serverUrl: string;
  code: string;
  hostName?: string;
};

type PairingBlockInput = PairingUriInput & {
  expiresAt: string;
  mode: 'relay' | 'lan';
};

/**
 * Encodes an Airhelm mobile QR pairing deep link (`airhelm://pair?...`).
 * Used by the relay module and its unit tests.
 */
export function buildPairingUri(input: PairingUriInput): string {
  const params = new URLSearchParams({
    u: input.serverUrl.replace(/\/+$/, ''),
    c: input.code,
    n: (input.hostName || os.hostname()).trim() || 'My Computer',
  });
  return `airhelm://pair?${params.toString()}`;
}

/**
 * Formats a scannable terminal QR code block for one-step mobile onboarding.
 * Used by the server entrypoint (`server/index.ts`) when `--pair` or `--relay` is active.
 */
export async function formatPairingTerminalBlock(input: PairingBlockInput): Promise<string> {
  const uri = buildPairingUri(input);
  const qr = await QRCode.toString(uri, { type: 'terminal', small: true });
  const modeLabel = input.mode === 'relay' ? 'Airhelm Relay (Public HTTPS)' : 'Local Network (LAN)';
  const lines = [
    '',
    '═══════════════════════════════════════════════════════════════',
    `  Airhelm Mobile Pairing — ${modeLabel}`,
    '═══════════════════════════════════════════════════════════════',
    qr.trimEnd(),
    `  Server URL: ${input.serverUrl}`,
    `  Pair URI:   ${uri}`,
    `  Expires:    ${input.expiresAt} (single-use)`,
    '  Open Airhelm on iPhone → Scan QR to connect automatically.',
    '═══════════════════════════════════════════════════════════════',
    '',
  ];
  return lines.join('\n');
}
