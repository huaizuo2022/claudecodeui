import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import Anthropic from '@anthropic-ai/sdk';

import { sessionsDb } from '@/modules/database/index.js';
import { ClaudeProviderAuth } from '@/modules/providers/list/claude/claude-auth.provider.js';
import { bedrockModelsService } from '@/modules/providers/services/bedrock-models.service.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';
import type {
  BedrockFoundationModel,
  BedrockInferenceProfile,
  BedrockTarget,
  IProviderModels,
  ProviderCurrentActiveModel,
  ProviderModelOption,
  ProviderModelsDefinition,
} from '@/shared/index.js';
import {
  buildDefaultProviderCurrentActiveModel,
  formatBedrockGeography,
  isPlaceholderProviderModel,
  readObjectRecord,
  readOptionalString,
  stripAnsiSequences,
} from '@/shared/index.js';

/**
 * Ultracode is not one of the SDK's reasoning-effort levels. Selecting it runs the turn at
 * `xhigh` effort with standing dynamic-workflow orchestration, which the Claude runtime
 * translates into the session-scoped `ultracode` setting. It is therefore only offered on
 * models this catalog already marks as xhigh-capable.
 */
export const CLAUDE_ULTRACODE_EFFORT = 'ultracode';

const ULTRACODE_EFFORT_OPTION = {
  value: CLAUDE_ULTRACODE_EFFORT,
  description: 'Highest effort plus standing workflow orchestration.',
};

const CLAUDE_MODEL_LIST_TIMEOUT_MS = 5_000;
const CLAUDE_MODEL_LIST_CACHE_TTL_MS = 30_000;

type ClaudeModelCatalogConfig = {
  baseURL: string;
  apiKey?: string;
  authToken?: string;
  customHeaders?: string;
};

const readClaudeModelCatalogConfig = async (
  env: NodeJS.ProcessEnv,
  configDirectory?: string,
): Promise<ClaudeModelCatalogConfig | null> => {
  const configuredDirectory = configDirectory ?? readOptionalString(env.CLAUDE_CONFIG_DIR);
  const directory = configuredDirectory && path.isAbsolute(configuredDirectory)
    ? configuredDirectory : path.join(os.homedir(), '.claude');
  let settingsEnv: Record<string, unknown> = {};
  try {
    const settings = readObjectRecord(JSON.parse(await readFile(path.join(directory, 'settings.json'), 'utf8')));
    settingsEnv = readObjectRecord(settings?.env) ?? {};
  } catch {
    // A missing settings file still allows an environment-configured gateway.
  }
  const readEnv = (key: string) => readOptionalString(env[key]) ?? readOptionalString(settingsEnv[key]);
  const baseURL = readEnv('ANTHROPIC_BASE_URL');
  if (!baseURL) {
    return null;
  }
  return {
    baseURL,
    authToken: readEnv('ANTHROPIC_AUTH_TOKEN'),
    apiKey: readEnv('ANTHROPIC_API_KEY'),
    customHeaders: readEnv('ANTHROPIC_CUSTOM_HEADERS'),
  };
};

const parseClaudeGatewayModel = (value: unknown): ProviderModelOption | null => {
  const model = readObjectRecord(value);
  const id = readOptionalString(model?.id);
  if (!model || !id || model.supported_in_api === false || model.visibility === 'hide') {
    return null;
  }
  const supportedEfforts = providerCapabilitiesService.getProviderCapabilities('claude').effortLevels
    .filter((effort) => effort !== CLAUDE_ULTRACODE_EFFORT);
  const capability = readObjectRecord(readObjectRecord(model.capabilities)?.effort);
  const declared: unknown[] = Array.isArray(model.supported_reasoning_levels)
    ? model.supported_reasoning_levels.map((level: unknown) => readObjectRecord(level)?.effort)
    : Array.isArray(model.reasoning_levels) ? model.reasoning_levels
      : supportedEfforts.filter((level) => readObjectRecord(capability?.[level])?.supported === true);
  const levels = [...new Set(declared.map(readOptionalString)
    .filter((level): level is string => Boolean(level && supportedEfforts.includes(level))))];
  const defaultEffort = readOptionalString(model.default_reasoning_level);
  const effortValues: { value: string; description?: string }[] = levels.map((level) => ({ value: level }));
  if (levels.includes('xhigh')) {
    effortValues.push(ULTRACODE_EFFORT_OPTION);
  }
  const description = readOptionalString(model.description);
  return {
    value: id,
    label: readOptionalString(model.magpie_label) ?? readOptionalString(model.display_name) ?? id,
    ...(description ? { description } : {}),
    ...(effortValues.length > 0 ? {
      effort: {
        ...(defaultEffort && levels.includes(defaultEffort) ? { default: defaultEffort } : {}),
        values: effortValues,
      },
    } : {}),
  };
};

const readDiscoveredClaudeModels = async (
  config: ClaudeModelCatalogConfig,
  fetchModels: typeof fetch,
): Promise<ProviderModelOption[]> => {
  try {
    const url = new URL(config.baseURL);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return [];
    }
    // The SDK appends /v1/models; accept gateways configured with or without /v1.
    url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
    const defaultHeaders: Record<string, string | null> = {};
    for (const line of (config.customHeaders ?? '').split('\n')) {
      const colon = line.indexOf(':');
      if (colon > 0) {
        defaultHeaders[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
      }
    }
    // Explicit empty auth prevents SDK profile lookup for an unauthenticated
    // local gateway; null headers omit credentials instead of fabricating a key.
    if (!config.authToken && !config.apiKey) {
      defaultHeaders['x-api-key'] = null;
      defaultHeaders.Authorization ??= null;
    }
    const client = new Anthropic({
      baseURL: url.href.replace(/\/$/, ''),
      apiKey: config.authToken ? null : config.apiKey ?? '',
      authToken: config.authToken ?? null,
      defaultHeaders,
      fetch: fetchModels,
      fetchOptions: { redirect: 'error' },
      timeout: CLAUDE_MODEL_LIST_TIMEOUT_MS,
      maxRetries: 0,
      logLevel: 'off',
    });
    const signal = AbortSignal.timeout(CLAUDE_MODEL_LIST_TIMEOUT_MS);
    let page = await client.models.list({ limit: 1000 }, { signal });
    const options = new Map<string, ProviderModelOption>();
    const cursors = new Set<string>();
    for (;;) {
      if (!Array.isArray(page.data)) {
        return [];
      }
      for (const value of page.data) {
        const option = parseClaudeGatewayModel(value);
        if (option && !options.has(option.value)) {
          options.set(option.value, option);
        }
      }
      if (!page.hasNextPage()) {
        if (page.has_more === true) return [];
        return [...options.values()];
      }
      const cursor = readOptionalString(page.last_id);
      if (!cursor || cursors.has(cursor)) {
        return [];
      }
      cursors.add(cursor);
      page = await page.getNextPage();
    }
  } catch {
    // Failed or incomplete listings must not replace the working aliases.
    return [];
  }
};

const EFFORT_LEVELS_WITH_XHIGH = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
// Opus 4.6 and Sonnet 4.6 predate the xhigh level; Claude Code rejects it for them.
const EFFORT_LEVELS_WITHOUT_XHIGH = ['low', 'medium', 'high', 'max'] as const;

/**
 * Builds the effort control for one pinned model version. The levels and default mirror the
 * ones Claude Code's own model picker declares for that version, so an unchanged control sends
 * the effort Claude Code would have used anyway. Ultracode is appended when asked for: Claude
 * Code honours it only on xhigh-capable models. Arrays are built per call so options never
 * share them.
 */
const buildPinnedModelEffort = (
  defaultEffort: string,
  levels: readonly string[],
  { ultracode }: { ultracode: boolean },
): NonNullable<ProviderModelOption['effort']> => ({
  default: defaultEffort,
  values: [
    ...levels.map((value) => ({ value })),
    ...(ultracode ? [ULTRACODE_EFFORT_OPTION] : []),
  ],
});

/**
 * Exact model versions, listed after the aliases above. An alias such as `opus` follows
 * whichever release is newest; these stay on one release, which is what a user picks them for.
 * The set matches the versions Claude Code's own model picker offers.
 */
const CLAUDE_PINNED_MODEL_OPTIONS: ProviderModelOption[] = [
  {
    value: 'claude-fable-5-2',
    label: 'Fable 5.2',
    description: 'Pinned to Fable 5.2, the current Fable release.',
    effort: buildPinnedModelEffort('medium', EFFORT_LEVELS_WITH_XHIGH, { ultracode: true }),
  },
  {
    value: 'claude-fable-5-1',
    label: 'Fable 5.1',
    description: 'Pinned to Fable 5.1.',
    effort: buildPinnedModelEffort('high', EFFORT_LEVELS_WITH_XHIGH, { ultracode: true }),
  },
  {
    value: 'claude-fable-5',
    label: 'Fable 5',
    description: 'Pinned to Fable 5.',
    effort: buildPinnedModelEffort('high', EFFORT_LEVELS_WITH_XHIGH, { ultracode: true }),
  },
  {
    value: 'claude-opus-5-5',
    label: 'Opus 5.5',
    description: 'Pinned to Opus 5.5, the current Opus release.',
    effort: buildPinnedModelEffort('medium', EFFORT_LEVELS_WITH_XHIGH, { ultracode: true }),
  },
  {
    value: 'claude-opus-5',
    label: 'Opus 5',
    description: 'Pinned to Opus 5.',
    effort: buildPinnedModelEffort('high', EFFORT_LEVELS_WITH_XHIGH, { ultracode: true }),
  },
  {
    value: 'claude-opus-4-8',
    label: 'Opus 4.8',
    description: 'Pinned to Opus 4.8.',
    effort: buildPinnedModelEffort('high', EFFORT_LEVELS_WITH_XHIGH, { ultracode: true }),
  },
  {
    value: 'claude-opus-4-7',
    label: 'Opus 4.7',
    description: 'Pinned to Opus 4.7.',
    effort: buildPinnedModelEffort('xhigh', EFFORT_LEVELS_WITH_XHIGH, { ultracode: true }),
  },
  {
    value: 'claude-opus-4-6',
    label: 'Opus 4.6',
    description: 'Pinned to Opus 4.6.',
    effort: buildPinnedModelEffort('high', EFFORT_LEVELS_WITHOUT_XHIGH, { ultracode: false }),
  },
  {
    value: 'claude-sonnet-5-5',
    label: 'Sonnet 5.5',
    description: 'Pinned to Sonnet 5.5, the current Sonnet release.',
    effort: buildPinnedModelEffort('medium', EFFORT_LEVELS_WITH_XHIGH, { ultracode: true }),
  },
  {
    value: 'claude-sonnet-5',
    label: 'Sonnet 5',
    description: 'Pinned to Sonnet 5.',
    effort: buildPinnedModelEffort('high', EFFORT_LEVELS_WITH_XHIGH, { ultracode: true }),
  },
  {
    value: 'claude-sonnet-4-6',
    label: 'Sonnet 4.6',
    description: 'Pinned to Sonnet 4.6.',
    effort: buildPinnedModelEffort('high', EFFORT_LEVELS_WITHOUT_XHIGH, { ultracode: false }),
  },
  {
    value: 'claude-haiku-5-5',
    label: 'Haiku 5.5',
    description: 'Pinned to Haiku 5.5, the current Haiku release.',
    // Ultracode is left out for the same reason as on the `haiku` alias.
    effort: buildPinnedModelEffort('medium', EFFORT_LEVELS_WITH_XHIGH, { ultracode: false }),
  },
  {
    // Claude Code's picker sends the dated id for this release, so the catalog does too.
    value: 'claude-haiku-4-5-20251001',
    label: 'Haiku 4.5',
    description: 'Pinned to Haiku 4.5. Has no effort control.',
  },
];

export const CLAUDE_PREDEFINED_MODELS: ProviderModelsDefinition = {
  OPTIONS: [
    {
      value: 'default',
      label: 'Default (recommended)',
      description: 'Use the recommended model for your Claude account and deployment.',
      effort: {
        default: 'high',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'max' },
        ],
      },
    },
    {
      value: 'best',
      label: 'Best available',
      description: 'Use Fable when available, otherwise the latest Opus model.',
      effort: {
        default: 'high',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          ULTRACODE_EFFORT_OPTION,
        ],
      },
    },
    {
      value: 'fable',
      label: 'Fable',
      description: 'Most capable Claude model for the hardest, longest-running tasks.',
      effort: {
        default: 'high',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          ULTRACODE_EFFORT_OPTION,
        ],
      },
    },
    {
      value: 'sonnet',
      label: 'Sonnet',
      description: 'Latest Sonnet model for everyday coding tasks.',
      effort: {
        default: 'high',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          ULTRACODE_EFFORT_OPTION,
        ],
      },
    },
    {
      value: 'sonnet[1m]',
      label: 'Sonnet (1M context)',
      description: 'Latest Sonnet model with a 1M context window.',
      effort: {
        default: 'high',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          ULTRACODE_EFFORT_OPTION,
        ],
      },
    },
    {
      value: 'opus',
      label: 'Opus',
      description: 'Latest Opus model for complex reasoning and coding tasks.',
      effort: {
        default: 'high',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          ULTRACODE_EFFORT_OPTION,
        ],
      },
    },
    {
      value: 'opus[1m]',
      label: 'Opus (1M context)',
      description: 'Latest Opus model with a 1M context window.',
      effort: {
        default: 'high',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          ULTRACODE_EFFORT_OPTION,
        ],
      },
    },
    {
      value: 'haiku',
      label: 'Haiku',
      description: 'Fast and efficient Claude model for simple tasks.',
      // `medium` is the level Claude Code already runs Haiku at when none is sent, so
      // sessions that predate this control keep the effort they have been running with.
      // Ultracode is left out: standing workflow orchestration is not what Haiku is for.
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
        ],
      },
    },
    {
      value: 'opusplan',
      label: 'Opus Plan',
      description: 'Use Opus while planning, then switch to Sonnet for execution.',
      effort: {
        default: 'high',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          ULTRACODE_EFFORT_OPTION,
        ],
      },
    },
    ...CLAUDE_PINNED_MODEL_OPTIONS,
  ],
  DEFAULT: 'default',
};

export const findClaudeModelOption = (model: string | undefined | null): ProviderModelOption | null => {
  const normalizedModel = typeof model === 'string' ? model.trim() : '';
  if (!normalizedModel) {
    return null;
  }

  return CLAUDE_PREDEFINED_MODELS.OPTIONS.find((option) => option.value === normalizedModel) ?? null;
};
type ClaudeInitEvent = {
  sessionId?: string;
  session_id?: string;
  type?: string;
  subtype?: string;
  model?: string;
  message?: {
    content?: unknown;
    model?: string;
  };
};

/** Exported for tests. */
export const extractClaudeEventModel = (event: ClaudeInitEvent, sessionId: string): string | null => {
  const eventSessionId = event.sessionId ?? event.session_id;
  if (eventSessionId && eventSessionId !== sessionId) {
    return null;
  }

  const contentModel = extractClaudeModelFromMessageContent(event.message?.content);
  if (contentModel) {
    return contentModel;
  }

  const directModel = event.model?.trim();
  if (directModel && !isPlaceholderProviderModel(directModel)) {
    return directModel;
  }

  const messageModel = event.message?.model?.trim();
  return messageModel && !isPlaceholderProviderModel(messageModel) ? messageModel : null;
};

const extractTaggedContent = (content: string, tagName: string): string | null => {
  const escapedTagName = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`<${escapedTagName}>([\\s\\S]*?)<\\/${escapedTagName}>`).exec(content);
  return match ? match[1] : null;
};

const extractClaudeModelFromTextContent = (content: string): string | null => {
  const localCommandStdout = extractTaggedContent(content, 'local-command-stdout');
  if (localCommandStdout !== null) {
    const cleanedStdout = stripAnsiSequences(localCommandStdout).replace(/\s+/g, ' ').trim();
    const changedModel = /(?:set|changed|switched)\s+model\s+to\s+(.+?)\.?$/i.exec(cleanedStdout);
    const stdoutModel = changedModel?.[1]?.trim();
    // A placeholder stdout hit must not shadow a real <model> tag further down.
    if (stdoutModel && !isPlaceholderProviderModel(stdoutModel)) {
      return stdoutModel;
    }
  }

  const modelTag = extractTaggedContent(content, 'model')?.trim();
  return modelTag && !isPlaceholderProviderModel(modelTag) ? modelTag : null;
};

const extractClaudeModelFromMessageContent = (content: unknown): string | null => {
  if (typeof content === 'string') {
    return extractClaudeModelFromTextContent(content);
  }

  if (!Array.isArray(content)) {
    return null;
  }

  for (const part of content) {
    if (!part || typeof part !== 'object' || !('text' in part) || typeof part.text !== 'string') {
      continue;
    }

    // extractClaudeModelFromTextContent rejects placeholders, so a placeholder
    // part yields null here and a later part can still supply the real model.
    const model = extractClaudeModelFromTextContent(part.text);
    if (model) {
      return model;
    }
  }

  return null;
};

const readClaudeSessionModelFromJsonl = async (
  sessionId: string,
  jsonlPath: string,
): Promise<ProviderCurrentActiveModel | null> => {
  const content = await readFile(jsonlPath, 'utf8');
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const event = JSON.parse(lines[index]) as ClaudeInitEvent;
      const model = extractClaudeEventModel(event, sessionId);
      if (model) {
        return { model };
      }
    } catch {
      // Skip malformed JSONL lines that can happen during concurrent writes.
    }
  }

  return null;
};

/**
 * Alias rows of the built-in catalog. Claude Code resolves each of them itself,
 * on Amazon Bedrock through the ids pinned in its settings
 * (`ANTHROPIC_DEFAULT_OPUS_MODEL` and its siblings). They stay listed there.
 */
const CLAUDE_ALIAS_MODEL_OPTIONS = CLAUDE_PREDEFINED_MODELS.OPTIONS.filter(
  (option) => !CLAUDE_PINNED_MODEL_OPTIONS.includes(option),
);

/**
 * The id the built-in catalog pins a release under, from Bedrock's foundation
 * model id: `anthropic.claude-opus-4-6-v1` gives `claude-opus-4-6`.
 */
const toClaudePinnedModelId = (foundationModelId: string): string => (
  foundationModelId.replace(/^anthropic\./, '').replace(/-v\d+(:\d+)?$/, '')
);

/**
 * Builds the exact-version rows of a Bedrock catalog: one per inference
 * profile whose foundation model Bedrock lists for Anthropic. That join drops
 * the other vendors' profiles and the profiles of retired models, which
 * Bedrock keeps listing. A row takes the effort control of the same release in
 * the built-in catalog, and has none when the built-in catalog lacks the release.
 *
 * Releases follow the built-in catalog's order. The rest come after, newest first.
 */
const buildClaudeBedrockModelOptions = (
  profiles: BedrockInferenceProfile[],
  models: BedrockFoundationModel[],
): ProviderModelOption[] => {
  const modelsById = new Map(models.map((model) => [model.id, model]));
  const newestProfileByModel = new Map<string, string>();
  const rows = profiles.flatMap((profile) => {
    const model = modelsById.get(profile.modelId);
    if (!model) {
      return [];
    }

    if (profile.createdAt > (newestProfileByModel.get(model.id) ?? '')) {
      newestProfileByModel.set(model.id, profile.createdAt);
    }
    const pinnedIndex = CLAUDE_PINNED_MODEL_OPTIONS.findIndex(
      (option) => option.value === toClaudePinnedModelId(model.id),
    );
    return [{ profile, model, pinnedIndex: pinnedIndex === -1 ? Number.MAX_SAFE_INTEGER : pinnedIndex }];
  });
  rows.sort((left, right) => (
    left.pinnedIndex - right.pinnedIndex
    || (newestProfileByModel.get(right.model.id) ?? '').localeCompare(newestProfileByModel.get(left.model.id) ?? '')
    || left.model.id.localeCompare(right.model.id)
    || left.profile.id.localeCompare(right.profile.id)
  ));

  return rows.map(({ profile, model, pinnedIndex }) => {
    const name = model.name.replace(/^Claude /, '');
    const geography = formatBedrockGeography(profile.id, 'anthropic');
    const description = [profile.description, model.legacy ? 'Legacy on Amazon Bedrock.' : '']
      .filter(Boolean)
      .join(' ');
    const effort = CLAUDE_PINNED_MODEL_OPTIONS[pinnedIndex]?.effort;
    return {
      value: profile.id,
      label: geography ? `${name} (${geography})` : name,
      ...(description ? { description } : {}),
      // Copied: the two profiles of one release must not share the arrays.
      ...(effort ? { effort: structuredClone(effort) } : {}),
    };
  });
};

/** The neighbours this adapter reads Amazon Bedrock through, replaceable in tests. */
type ClaudeProviderModelsDependencies = {
  readBedrockTarget?: () => Promise<BedrockTarget | null>;
  loadBedrockCatalog?: typeof bedrockModelsService.loadCatalog;
  env?: NodeJS.ProcessEnv;
  configDir?: string;
  fetch?: typeof fetch;
  now?: () => number;
};

export class ClaudeProviderModels implements IProviderModels {
  private readonly readBedrockTarget: () => Promise<BedrockTarget | null>;
  private readonly loadBedrockCatalog: typeof bedrockModelsService.loadCatalog;
  /** Recent gateway catalog; settings are read on every call so config changes apply immediately. */
  private cachedGatewayCatalog: {
    key: string;
    expiresAt: number;
    options: Promise<ProviderModelOption[]>;
  } | null = null;

  constructor(private readonly dependencies: ClaudeProviderModelsDependencies = {}) {
    this.readBedrockTarget = dependencies.readBedrockTarget
      ?? (() => new ClaudeProviderAuth().readBedrockTarget());
    this.loadBedrockCatalog = dependencies.loadBedrockCatalog ?? bedrockModelsService.loadCatalog;
  }

  private getModelCatalogConfig(): Promise<ClaudeModelCatalogConfig | null> {
    return readClaudeModelCatalogConfig(this.dependencies.env ?? process.env, this.dependencies.configDir);
  }

  private async readGatewayCatalog(
    config: ClaudeModelCatalogConfig | null,
    refresh = false,
  ): Promise<ProviderModelOption[]> {
    if (!config) {
      return [];
    }

    const key = JSON.stringify(config);
    const now = this.dependencies.now ?? Date.now;
    if (!refresh && this.cachedGatewayCatalog?.key === key && now() < this.cachedGatewayCatalog.expiresAt) {
      return this.cachedGatewayCatalog.options;
    }

    const options = readDiscoveredClaudeModels(config, this.dependencies.fetch ?? fetch)
      .catch(() => [] as ProviderModelOption[]);
    this.cachedGatewayCatalog = {
      key,
      expiresAt: now() + CLAUDE_MODEL_LIST_CACHE_TTL_MS,
      options,
    };
    return options;
  }

  async getSupportedModels(): Promise<ProviderModelsDefinition> {
    return this.readCatalog(false);
  }

  /** Lists Amazon Bedrock's Claude models again and returns the catalog built from them. */
  async refreshSupportedModels(): Promise<ProviderModelsDefinition> {
    return this.readCatalog(true);
  }

  /**
   * The built-in catalog, or while the CLI runs on Amazon Bedrock the alias
   * rows followed by the models Bedrock lists. When Bedrock is not configured,
   * any configured gateway models are prepended ahead of the built-in aliases.
   */
  private async readCatalog(refresh: boolean): Promise<ProviderModelsDefinition> {
    const target = await this.readBedrockTarget();
    if (target) {
      const { options, source } = await this.loadBedrockCatalog({
        provider: 'claude',
        target,
        refresh,
        build: async (bedrock) => ({
          options: buildClaudeBedrockModelOptions(
            await bedrock.listInferenceProfiles(),
            await bedrock.listFoundationModels('Anthropic'),
          ),
        }),
      });
      return {
        OPTIONS: options ? [...CLAUDE_ALIAS_MODEL_OPTIONS, ...options] : CLAUDE_PREDEFINED_MODELS.OPTIONS,
        DEFAULT: CLAUDE_PREDEFINED_MODELS.DEFAULT,
        BEDROCK: source,
      };
    }

    const config = await this.getModelCatalogConfig();
    const discovered = await this.readGatewayCatalog(config, refresh);
    if (discovered.length === 0) {
      return CLAUDE_PREDEFINED_MODELS;
    }
    const aliases = new Set(CLAUDE_PREDEFINED_MODELS.OPTIONS.map(({ value }) => value));
    return {
      OPTIONS: [
        ...discovered.filter(({ value }) => !aliases.has(value)),
        ...CLAUDE_PREDEFINED_MODELS.OPTIONS,
      ],
      DEFAULT: CLAUDE_PREDEFINED_MODELS.DEFAULT,
    };
  }

  async getCurrentActiveModel(sessionId?: string): Promise<ProviderCurrentActiveModel> {
    if (!sessionId?.trim()) {
      return buildDefaultProviderCurrentActiveModel(await this.getSupportedModels());
    }

    try {
      const jsonlPath = sessionsDb.getSessionById(sessionId)?.jsonl_path;
      const activeModel = jsonlPath
        ? await readClaudeSessionModelFromJsonl(sessionId, jsonlPath)
        : null;
      if (activeModel?.model) {
        return activeModel;
      }
    } catch {
      // Fall through to the provider default when the session-backed lookup fails.
    }

    return buildDefaultProviderCurrentActiveModel(await this.getSupportedModels());
  }
}
