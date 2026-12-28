import { bridgeApi } from '@desktop/lib/bridgeApi';
import { PROVIDER_META } from '@desktop/lib/prefs';
import type { NormalizedMessage, ProviderId } from '@desktop/lib/types';

const providerSessionIdCache = new Map<string, string>();
const providerSessionIdInFlight = new Map<string, Promise<string | null>>();

export function getCachedProviderSessionId(sessionId: string): string | null {
  return providerSessionIdCache.get(sessionId) ?? null;
}

/**
 * Resolves and caches the provider-native CLI session ID (e.g. Claude/Codex
 * transcript ID) for an Airhelm session. Missing IDs (brand-new sessions that
 * haven't completed a turn yet) are never negatively cached so a later retry
 * picks them up immediately.
 */
export function resolveProviderSessionId(sessionId: string): Promise<string | null> {
  const cached = providerSessionIdCache.get(sessionId);
  if (cached) return Promise.resolve(cached);

  const pending = providerSessionIdInFlight.get(sessionId);
  if (pending) return pending;

  const promise = bridgeApi
    .getProviderSessionId(sessionId)
    .then((id) => {
      if (id) providerSessionIdCache.set(sessionId, id);
      return id;
    })
    .catch(() => null)
    .finally(() => {
      providerSessionIdInFlight.delete(sessionId);
    });

  providerSessionIdInFlight.set(sessionId, promise);
  return promise;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below when clipboard focus permissions fail.
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function shellQuotePosix(value: string): string {
  if (/^[a-zA-Z0-9_./:@%+=,-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Returns whether the provider exposes a terminal CLI command that can resume
 * a session by its provider-native session ID.
 */
export function supportsCliResumeCommand(provider: ProviderId): boolean {
  return provider === 'claude' || provider === 'codex' || provider === 'cursor' || provider === 'opencode';
}

/**
 * Builds a copy-ready shell command to resume a provider session in a terminal.
 */
export function buildCliResumeCommand(
  provider: ProviderId,
  providerSessionId: string,
  projectPath?: string | null,
): string | null {
  const id = providerSessionId.trim();
  if (!id) return null;

  let cmd: string | null = null;
  if (provider === 'claude') {
    cmd = `claude --resume ${shellQuotePosix(id)}`;
  } else if (provider === 'codex') {
    cmd = `codex resume ${shellQuotePosix(id)}`;
  } else if (provider === 'cursor') {
    cmd = `cursor-agent --resume=${shellQuotePosix(id)}`;
  } else if (provider === 'opencode') {
    cmd = `opencode -s ${shellQuotePosix(id)}`;
  }
  if (!cmd) return null;

  const trimmedPath = projectPath?.trim();
  if (trimmedPath) {
    return `cd ${shellQuotePosix(trimmedPath)} && ${cmd}`;
  }
  return cmd;
}

export function formatShortSessionId(id: string, maxLen = 22): string {
  const trimmed = id.trim();
  if (trimmed.length <= maxLen) return trimmed;
  const head = Math.max(8, Math.floor((maxLen - 1) * 0.6));
  const tail = Math.max(4, maxLen - head - 1);
  return `${trimmed.slice(0, head)}…${trimmed.slice(-tail)}`;
}

export function formatTranscriptAsMarkdown(params: {
  title: string;
  provider: ProviderId;
  sessionId: string;
  providerSessionId?: string | null;
  projectPath?: string | null;
  messages: NormalizedMessage[];
}): string {
  const providerName = PROVIDER_META[params.provider]?.name ?? params.provider;
  const lines: string[] = [
    `# ${params.title || '未命名对话'}`,
    '',
    `- Provider: ${providerName}`,
    `- Session ID: \`${params.providerSessionId || params.sessionId}\``,
  ];
  if (params.projectPath) {
    lines.push(`- Project: \`${params.projectPath}\``);
  }
  lines.push('', '---', '');

  for (const msg of params.messages) {
    if (msg.kind === 'text') {
      const body = (msg.content ?? msg.text ?? '').trim();
      if (!body) continue;
      const roleLabel = msg.role === 'user' ? 'User' : providerName;
      lines.push(`## ${roleLabel}`, '', body, '');
    } else if (msg.kind === 'error') {
      const body = (msg.content ?? msg.text ?? '').trim();
      if (!body) continue;
      lines.push(`> **Error:** ${body}`, '');
    }
  }

  return `${lines.join('\n').trim()}\n`;
}
