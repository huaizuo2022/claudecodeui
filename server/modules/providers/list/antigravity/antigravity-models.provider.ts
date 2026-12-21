import type { ChildProcess } from 'node:child_process';
import fsSync from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import spawn from 'cross-spawn';

import { sessionsDb } from '@/modules/database/index.js';
import type { IProviderModels } from '@/shared/interfaces.js';
import type {
  ProviderCurrentActiveModel,
  ProviderModelOption,
  ProviderModelsDefinition,
} from '@/shared/types.js';
import {
  buildDefaultProviderCurrentActiveModel,
  getAntigravityHomeDirs,
  readObjectRecord,
  readOptionalString,
  sanitizeLeafDirectoryName,
  stripAnsiSequences,
} from '@/shared/utils.js';

const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
type EffortLevel = (typeof EFFORT_ORDER)[number];

const EFFORT_SUFFIX_PATTERN = /[-:](low|medium|high|xhigh|max)$/i;
const EFFORT_LABEL_SUFFIX_PATTERN = /\s*\((Low|Medium|High|XHigh|Extra|Max)\)\s*$/i;
// Gateways such as Magpie list provider/model:effort alongside native slugs.
const MODEL_LINE_PATTERN = /^([a-z0-9][a-z0-9._-]*(?:[/:][a-z0-9][a-z0-9._-]*)*)\s+(.+)$/i;

const MODELS_TIMEOUT_MS = 20_000;
const MODELS_CACHE_TTL_MS = 5 * 60_000;
const MODELS_EMPTY_CACHE_TTL_MS = 30_000;

/**
 * Curated fallback model catalog for Antigravity, matching `agy acp`
 * `configOptions` (`model` + `thought_level`).
 *
 * Used by `AntigravityProviderModels` and `provider-capabilities.service.test.ts`.
 */
export const ANTIGRAVITY_PREDEFINED_MODELS: ProviderModelsDefinition = {
  OPTIONS: [
    {
      value: 'gemini-4-neon',
      label: 'Gemini 4 Neon',
      description: 'Google Antigravity',
      effort: {
        default: 'high',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
        ],
      },
    },
    {
      value: 'gemini-4-carbon',
      label: 'Gemini 4 Carbon',
      description: 'Google Antigravity',
      effort: {
        default: 'high',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
        ],
      },
    },
    {
      value: 'gemini-4-hydrogen',
      label: 'Gemini 4 Hydrogen',
      description: 'Google Antigravity',
      effort: {
        default: 'high',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
        ],
      },
    },
    {
      value: 'gemini-pro-orchestrator-neon',
      label: 'Orchestrator (Neon)',
      description: 'Google Antigravity',
    },
    {
      value: 'gemini-pro-orchestrator',
      label: 'Orchestrator (Carbon)',
      description: 'Google Antigravity',
    },
    {
      value: 'gemini-pro-orchestrator-argon',
      label: 'Orchestrator (Argon)',
      description: 'Google Antigravity',
    },
    {
      value: 'claude-opus-5-5',
      label: 'Claude Opus 5.5',
      description: 'Anthropic via Antigravity',
      effort: {
        default: 'high',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
        ],
      },
    },
    {
      value: 'claude-sonnet-5-5',
      label: 'Claude Sonnet 5.5',
      description: 'Anthropic via Antigravity',
      effort: {
        default: 'high',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
        ],
      },
    },
  ],
  DEFAULT: 'gemini-4-neon',
};

type RawModelRow = {
  slug: string;
  label: string;
};

/**
 * Splits native (`-high`) and gateway (`:high`) effort suffixes from model IDs.
 *
 * Used by `antigravity-models.provider.ts` and `antigravity-runtime.provider.ts`.
 */
export function splitAntigravityModelSlug(slug: string): { baseModel: string; effort: EffortLevel | null } {
  const match = slug.trim().match(EFFORT_SUFFIX_PATTERN);
  if (!match) {
    return { baseModel: slug.trim(), effort: null };
  }
  const effort = match[1].toLowerCase() as EffortLevel;
  const baseModel = slug.trim().slice(0, -match[0].length);
  return baseModel ? { baseModel, effort } : { baseModel: slug.trim(), effort: null };
}

/**
 * Groups raw `agy models` rows into CloudCLI `ProviderModelOption` entries with
 * sorted per-model `effort.values`, matching `agy acp`'s `model` + `thought_level`
 * config options. Exported for unit tests.
 */
export function parseAntigravityModelsOutput(stdout: string): ProviderModelsDefinition | null {
  const cleaned = stripAnsiSequences(stdout).replace(/\r\n/g, '\n');
  const rows: RawModelRow[] = [];

  for (const rawLine of cleaned.split('\n')) {
    // Collapse spinner redraws written with `\r` before the final text.
    const line = (rawLine.split('\r').filter((part) => part.trim()).pop() ?? '').trim();
    if (!line || /^fetching available models/i.test(line)) {
      continue;
    }

    const match = line.match(MODEL_LINE_PATTERN);
    if (!match) {
      continue;
    }

    rows.push({
      slug: match[1].trim(),
      label: match[2].trim(),
    });
  }

  if (rows.length === 0) {
    return null;
  }

  const grouped = new Map<string, { label: string; efforts: Set<EffortLevel>; defaultEffort?: EffortLevel }>();
  const order: string[] = [];

  for (const row of rows) {
    const { baseModel, effort } = splitAntigravityModelSlug(row.slug);
    const hasEffortLabel = EFFORT_LABEL_SUFFIX_PATTERN.test(row.label);
    const groupKey = effort && hasEffortLabel ? baseModel : row.slug;
    const cleanLabel = effort && hasEffortLabel
      ? row.label.replace(EFFORT_LABEL_SUFFIX_PATTERN, '').trim()
      : row.label;

    let entry = grouped.get(groupKey);
    if (!entry) {
      entry = { label: cleanLabel, efforts: new Set() };
      grouped.set(groupKey, entry);
      order.push(groupKey);
    }

    if (effort && hasEffortLabel) {
      entry.efforts.add(effort);
      // Gateways put their default variant first. Native lists prefer high.
      if (!entry.defaultEffort || (effort === 'high' && /-high$/i.test(row.slug))) {
        entry.defaultEffort = effort;
      }
    }
  }

  const options: ProviderModelOption[] = order.map((value) => {
    const entry = grouped.get(value)!;
    const sortedEfforts = EFFORT_ORDER.filter((level) => entry.efforts.has(level));
    const description = value.startsWith('claude-')
      ? 'Anthropic via Antigravity'
      : 'Google Antigravity';

    return {
      value,
      label: entry.label,
      description,
      ...(sortedEfforts.length > 0
        ? {
            effort: {
              default: entry.defaultEffort ?? sortedEfforts[0],
              values: sortedEfforts.map((level) => ({ value: level })),
            },
          }
        : {}),
    };
  });

  if (options.length === 0) {
    return null;
  }

  return {
    OPTIONS: options,
    DEFAULT: options[0].value,
  };
}

const readInstalledAntigravityModels = async (): Promise<ProviderModelsDefinition | null> => {
  return new Promise((resolve) => {
    let settled = false;
    let child: ChildProcess | undefined;

    const finish = (result: ProviderModelsDefinition | null) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve(result);
    };

    const timeout = setTimeout(() => {
      try {
        child?.kill();
      } catch {
        // Already exited.
      }
      finish(null);
    }, MODELS_TIMEOUT_MS);
    timeout.unref?.();

    try {
      child = spawn('agy', ['models'], {
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, NO_COLOR: '1' },
      });
    } catch {
      finish(null);
      return;
    }

    let stdout = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.on('error', () => finish(null));
    child.on('close', (code) => {
      if (code !== 0) {
        finish(null);
        return;
      }
      finish(parseAntigravityModelsOutput(stdout));
    });
  });
};

const readLatestTranscriptModel = async (
  providerSessionId: string,
  indexedPath?: string | null,
): Promise<string | null> => {
  const candidates: string[] = [];
  if (indexedPath && fsSync.existsSync(indexedPath)) {
    candidates.push(indexedPath);
  }

  try {
    const safeSessionId = sanitizeLeafDirectoryName(providerSessionId, 'antigravity session id');
    for (const homeDir of getAntigravityHomeDirs()) {
      const logsDir = path.join(homeDir, 'brain', safeSessionId, '.system_generated', 'logs');
      candidates.push(path.join(logsDir, 'transcript_full.jsonl'));
      candidates.push(path.join(logsDir, 'transcript.jsonl'));
    }
  } catch {
    // Ignore invalid session ids.
  }

  for (const filePath of candidates) {
    if (!fsSync.existsSync(filePath)) {
      continue;
    }

    try {
      const content = await readFile(filePath, 'utf8');
      const lines = content.trim().split('\n');
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try {
          const entry = readObjectRecord(JSON.parse(lines[i]));
          const rawModel = readOptionalString(entry?.model);
          if (rawModel) {
            return splitAntigravityModelSlug(rawModel).baseModel;
          }
        } catch {
          // Skip partial lines.
        }
      }
    } catch {
      // Try next candidate.
    }
  }

  return null;
};

/**
 * Provider registry model adapter for Antigravity CLI models and session metadata.
 *
 * Used by `AntigravityProvider` and `providerModelsService`.
 */
export class AntigravityProviderModels implements IProviderModels {
  private cachedModels: { definition: ProviderModelsDefinition | null; expiresAt: number } | null = null;
  private pendingDiscovery: Promise<ProviderModelsDefinition | null> | null = null;

  constructor(
    private readonly discoverModels = readInstalledAntigravityModels,
    private readonly now: () => number = Date.now,
  ) {}

  private refreshDiscovery(): Promise<ProviderModelsDefinition | null> {
    this.pendingDiscovery ??= this.discoverModels()
      .catch(() => null)
      .then((discovered) => {
        const definition = discovered ?? this.cachedModels?.definition ?? null;
        const ttl = discovered ? MODELS_CACHE_TTL_MS : MODELS_EMPTY_CACHE_TTL_MS;
        this.cachedModels = { definition, expiresAt: this.now() + ttl };
        return definition;
      })
      .finally(() => {
        this.pendingDiscovery = null;
      });
    return this.pendingDiscovery;
  }

  async getSupportedModels(): Promise<ProviderModelsDefinition> {
    if (this.cachedModels && this.now() < this.cachedModels.expiresAt) {
      return this.cachedModels.definition ?? ANTIGRAVITY_PREDEFINED_MODELS;
    }
    return this.refreshSupportedModels();
  }

  /** A gateway switch can change the entire catalog before the cache expires. */
  async refreshSupportedModels(): Promise<ProviderModelsDefinition> {
    return (await this.refreshDiscovery()) ?? ANTIGRAVITY_PREDEFINED_MODELS;
  }

  async getCurrentActiveModel(sessionId?: string): Promise<ProviderCurrentActiveModel> {
    if (!sessionId?.trim()) {
      return buildDefaultProviderCurrentActiveModel(await this.getSupportedModels());
    }

    const session = sessionsDb.getSessionById(sessionId);
    const providerSessionId = session?.provider_session_id ?? sessionId;
    const transcriptModel = await readLatestTranscriptModel(providerSessionId, session?.jsonl_path);
    if (transcriptModel) {
      return { model: transcriptModel };
    }

    return buildDefaultProviderCurrentActiveModel(await this.getSupportedModels());
  }
}
