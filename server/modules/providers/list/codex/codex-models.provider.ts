import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import TOML from '@iarna/toml';

import { CodexProviderAuth } from '@/modules/providers/list/codex/codex-auth.provider.js';
import { createCodexProcessEnv, resolveCodexCli } from '@/modules/providers/list/codex/codex-cli.js';
import { bedrockModelsService } from '@/modules/providers/services/bedrock-models.service.js';
import type { IProviderModels } from '@/shared/interfaces.js';
import type {
  BedrockTarget,
  ProviderCurrentActiveModel,
  ProviderModelOption,
  ProviderModelsDefinition,
} from '@/shared/types.js';
import {
  buildDefaultProviderCurrentActiveModel,
  formatBedrockGeography,
  readObjectRecord,
  readOptionalString,
} from '@/shared/utils.js';

/** Curated Codex catalog shipped as immutable CloudCLI defaults. */
export const CODEX_PREDEFINED_MODELS: ProviderModelsDefinition = {
  // Chats run the bundled `@openai/codex` CLI (or the user's own Codex when it
  // is newer), which takes model metadata from its own bundled catalog
  // (`codex debug models --bundled`), from a slug-prefix match against that
  // catalog, or (signed in to ChatGPT) from OpenAI's remote catalog; anything
  // else runs on fallback metadata. So every entry must be one of the bundled
  // catalog's exact slugs, which codex-models.test.ts checks.
  OPTIONS: [
    {
      value: 'gpt-6-astra',
      label: 'GPT-6 Astra',
      description: 'Our most capable model for complex, demanding work.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6.1-sol',
      label: 'GPT-6.1 Sol',
      description: 'Latest workhorse model for coding and everyday work.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6.1-terra',
      label: 'GPT-6.1 Terra',
      description: 'Balanced agentic coding model for everyday work.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6-sol',
      label: 'GPT-6 Sol',
      description: 'Workhorse model for coding and everyday work.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6-luna',
      label: 'GPT-6 Luna',
      description: 'Fast and affordable model for easier tasks.',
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
      value: 'gpt-5.6-sol',
      label: 'GPT-5.6 Sol',
      description: 'Latest frontier agentic coding model.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-5.6-terra',
      label: 'GPT-5.6 Terra',
      description: 'Balanced agentic coding model for everyday work.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-5.6-luna',
      label: 'GPT-5.6 Luna',
      description: 'Fast and affordable agentic coding model.',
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
      value: 'gpt-5.5',
      label: 'GPT-5.5',
      description: 'Frontier model for complex coding, research, and real-world work.',
      effort: {
        default: 'medium',
        values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }],
      },
    },
  ],
  DEFAULT: 'gpt-5.6-sol',
};

const CODEX_MODELS_TIMEOUT_MS = 5_000;
const CODEX_PROXY_MODELS_CACHE_TTL_MS = 30_000;

const readCodexConfig = async (codexHome: string): Promise<Record<string, unknown>> => {
  try {
    return readObjectRecord(TOML.parse(await readFile(path.join(codexHome, 'config.toml'), 'utf8'))) ?? {};
  } catch {
    return {};
  }
};

/** Keeps gateway routing prefixes and uses only effort metadata the source declares. */
const parseCodexModelOptions = (payload: unknown, source: 'catalog' | 'proxy'): ProviderModelOption[] => {
  const data = readObjectRecord(payload);
  const rows: unknown = source === 'catalog' ? data?.models : data?.data;
  if (!Array.isArray(rows)) {
    return [];
  }

  const options = new Map<string, ProviderModelOption>();
  for (const row of rows) {
    const model = readObjectRecord(row);
    const value = readOptionalString(source === 'catalog' ? model?.slug : model?.id);
    if (!model || !value || options.has(value)
      || model.supported_in_api === false || model.visibility === 'hide') {
      continue;
    }

    const levels: unknown[] = Array.isArray(model.supported_reasoning_levels)
      ? model.supported_reasoning_levels : [];
    const effortValues = [...new Set(levels.map((level) => (
      readOptionalString(readObjectRecord(level)?.effort)
    )).filter((level): level is string => Boolean(level)))];
    const defaultEffort = readOptionalString(model.default_reasoning_level);
    const description = readOptionalString(model.description);
    options.set(value, {
      value,
      label: readOptionalString(model.display_name) ?? readOptionalString(model.name) ?? value,
      ...(description ? { description } : {}),
      ...(effortValues.length > 0 ? {
        effort: {
          ...(defaultEffort && effortValues.includes(defaultEffort) ? { default: defaultEffort } : {}),
          values: effortValues.map((effort) => ({ value: effort })),
        },
      } : {}),
    });
  }
  return [...options.values()];
};

const CODEX_CLI_CATALOG_TIMEOUT_MS = 30_000;
// The catalog holds each model's base instructions and runs to several hundred kilobytes.
const CODEX_CLI_CATALOG_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Asks the Codex CLI for its model catalog, as parsed JSON. Under a Bedrock
 * model provider the CLI answers with the ids that provider takes. It reads
 * them from a table it ships: the answer is the same in every Region and for
 * every account, and says nothing about what Bedrock has.
 */
const readCodexCliCatalog = (): Promise<unknown> => new Promise((resolve, reject) => {
  const cli = resolveCodexCli();
  if (!cli) {
    reject(new Error('The Codex CLI is not installed.'));
    return;
  }

  const child = execFile(
    cli.executablePath,
    ['debug', 'models'],
    {
      cwd: os.homedir(),
      env: createCodexProcessEnv(cli),
      timeout: CODEX_CLI_CATALOG_TIMEOUT_MS,
      maxBuffer: CODEX_CLI_CATALOG_MAX_BYTES,
    },
    (error, stdout) => {
      if (error) {
        reject(new Error(`The Codex CLI could not list its models: ${error.message.split('\n')[0]}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error('The Codex CLI printed a model list that is not JSON.'));
      }
    },
  );
  child.stdin?.end();
});

/**
 * Maps the Codex CLI's catalog to model options, keeping the models Bedrock
 * reports as available. `availableIds` is null when Bedrock could not be
 * asked, and every model the CLI lists is then kept.
 *
 * Label and description come from the built-in catalog's row of the same
 * model, where it has one. The label of an inference profile names its
 * geography. The effort levels are the CLI's own.
 */
const buildCodexBedrockModelOptions = (
  cliCatalog: unknown,
  availableIds: Set<string> | null,
): ProviderModelOption[] => {
  const models: unknown = readObjectRecord(cliCatalog)?.models;
  const options: ProviderModelOption[] = [];
  for (const entry of Array.isArray(models) ? models : []) {
    const model = readObjectRecord(entry);
    const id = readOptionalString(model?.slug);
    if (!id || model?.visibility !== 'list' || (availableIds && !availableIds.has(id))) {
      continue;
    }

    // `openai.gpt-6-sol` and `us.openai.gpt-6-sol` are both the built-in `gpt-6-sol`.
    const vendorIndex = id.indexOf('openai.');
    const builtInId = vendorIndex === -1 ? id : id.slice(vendorIndex + 'openai.'.length);
    const builtIn = CODEX_PREDEFINED_MODELS.OPTIONS.find((option) => option.value === builtInId);
    const label = builtIn?.label ?? readOptionalString(model?.display_name) ?? id;
    const geography = formatBedrockGeography(id, 'openai');
    const description = builtIn?.description ?? readOptionalString(model?.description);
    const effortLevels: unknown = model?.supported_reasoning_levels;
    const effortValues = (Array.isArray(effortLevels) ? effortLevels : [])
      .map((level) => readOptionalString(readObjectRecord(level)?.effort))
      .filter((value): value is string => Boolean(value));
    const defaultEffort = readOptionalString(model?.default_reasoning_level);
    options.push({
      value: id,
      label: geography ? `${label} (${geography})` : label,
      ...(description ? { description } : {}),
      ...(effortValues.length > 0
        ? {
          effort: {
            ...(defaultEffort ? { default: defaultEffort } : {}),
            values: effortValues.map((value) => ({ value })),
          },
        }
        : {}),
    });
  }
  return options;
};

/** The neighbours this adapter reads Amazon Bedrock and gateway catalogs through, replaceable in tests. */
type CodexProviderModelsDependencies = {
  readBedrockTarget?: () => Promise<BedrockTarget | null>;
  loadBedrockCatalog?: typeof bedrockModelsService.loadCatalog;
  readCliCatalog?: () => Promise<unknown>;
  readConfiguredModel?: () => Promise<string | undefined>;
  codexHome?: string;
  fetch?: typeof fetch;
  now?: () => number;
};

/** Provider registry adapter for configured Codex catalogs, gateways, Bedrock, and active config. */
export class CodexProviderModels implements IProviderModels {
  private readonly readBedrockTarget: () => Promise<BedrockTarget | null>;
  private readonly loadBedrockCatalog: typeof bedrockModelsService.loadCatalog;
  private readonly readCliCatalog: () => Promise<unknown>;
  private readonly readConfiguredModel: () => Promise<string | undefined>;
  /** Coalesces gateway reads; config and local catalog files are always read fresh. */
  private proxyModelsCache: {
    key: string;
    expiresAt: number;
    options: Promise<ProviderModelOption[]>;
  } | null = null;

  constructor(private readonly dependencies: CodexProviderModelsDependencies = {}) {
    this.readBedrockTarget = dependencies.readBedrockTarget
      ?? (() => new CodexProviderAuth().readBedrockTarget());
    this.loadBedrockCatalog = dependencies.loadBedrockCatalog ?? bedrockModelsService.loadCatalog;
    this.readCliCatalog = dependencies.readCliCatalog ?? readCodexCliCatalog;
    this.readConfiguredModel = dependencies.readConfiguredModel
      ?? (async () => readOptionalString((await readCodexConfig(this.getCodexHome())).model));
  }

  private getCodexHome(): string {
    return this.dependencies.codexHome
      ?? readOptionalString(process.env.CODEX_HOME)
      ?? path.join(os.homedir(), '.codex');
  }

  private async readCatalogFile(catalogPath: string, codexHome: string): Promise<ProviderModelOption[]> {
    try {
      // Codex resolves relative config paths against the directory containing config.toml.
      const content = await readFile(path.resolve(codexHome, catalogPath), 'utf8');
      return parseCodexModelOptions(JSON.parse(content), 'catalog');
    } catch {
      return [];
    }
  }

  private async readProxyModels(
    config: Record<string, unknown>,
    refresh = false,
  ): Promise<ProviderModelOption[]> {
    const providerName = readOptionalString(config.model_provider) ?? 'openai';
    const provider = readObjectRecord(readObjectRecord(config.model_providers)?.[providerName]);
    const baseUrl = readOptionalString(provider?.base_url)
      ?? (providerName === 'openai' ? readOptionalString(config.openai_base_url) : undefined);
    if (!baseUrl) {
      return [];
    }

    try {
      const url = new URL(baseUrl);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return [];
      }
      url.pathname = `${url.pathname.replace(/\/+$/, '')}/models`;
      url.hash = '';

      const headers = new Headers();
      for (const [name, value] of Object.entries(readObjectRecord(provider?.http_headers) ?? {})) {
        if (typeof value === 'string') {
          headers.set(name, value);
        }
      }
      for (const [name, envName] of Object.entries(readObjectRecord(provider?.env_http_headers) ?? {})) {
        const value = typeof envName === 'string' ? readOptionalString(process.env[envName]) : undefined;
        if (value) {
          headers.set(name, value);
        }
      }
      const envKey = readOptionalString(provider?.env_key);
      const token = (envKey ? readOptionalString(process.env[envKey]) : undefined)
        ?? readOptionalString(provider?.experimental_bearer_token);
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }

      const key = JSON.stringify([url.href, [...headers.entries()]]);
      const now = this.dependencies.now ?? Date.now;
      if (!refresh && this.proxyModelsCache?.key === key && now() < this.proxyModelsCache.expiresAt) {
        return this.proxyModelsCache.options;
      }
      const options = (this.dependencies.fetch ?? fetch)(url, {
        headers,
        // Do not forward configured gateway headers to a redirect target.
        redirect: 'error',
        signal: AbortSignal.timeout(CODEX_MODELS_TIMEOUT_MS),
      }).then(async (response) => (
        response.ok ? parseCodexModelOptions(await response.json(), 'proxy') : []
      )).catch(() => [] as ProviderModelOption[]);
      this.proxyModelsCache = { key, expiresAt: now() + CODEX_PROXY_MODELS_CACHE_TTL_MS, options };
      return options;
    } catch {
      // A missing or incompatible models endpoint must not block the picker.
      return [];
    }
  }

  async getSupportedModels(): Promise<ProviderModelsDefinition> {
    return this.readCatalog(false);
  }

  /** Lists Amazon Bedrock's models again and returns the catalog built from them. */
  async refreshSupportedModels(): Promise<ProviderModelsDefinition> {
    return this.readCatalog(true);
  }

  /**
   * The built-in catalog, or while config.toml selects a Bedrock model
   * provider the models the CLI lists for that provider and Bedrock reports
   * as available. Outside Bedrock, discovers configured catalog files or
   * gateway `/models` endpoints before falling back to the built-in list.
   */
  private async readCatalog(refresh: boolean): Promise<ProviderModelsDefinition> {
    const target = await this.readBedrockTarget();
    if (target) {
      const { options, source } = await this.loadBedrockCatalog({
        provider: 'codex',
        target,
        refresh,
        build: async (bedrock) => {
          const cliCatalog = await this.readCliCatalog();
          try {
            const availableIds = target.endpoint === 'mantle'
              ? await bedrock.listMantleModelIds()
              : (await bedrock.listInferenceProfiles()).map((profile) => profile.id);
            return { options: buildCodexBedrockModelOptions(cliCatalog, new Set(availableIds)) };
          } catch (error) {
            // The CLI's list still names ids its Bedrock provider takes.
            return {
              options: buildCodexBedrockModelOptions(cliCatalog, null),
              error: error instanceof Error ? error.message : String(error),
            };
          }
        },
      });
      if (!options) {
        return { ...CODEX_PREDEFINED_MODELS, BEDROCK: source };
      }

      const configuredModel = await this.readConfiguredModel();
      return {
        OPTIONS: options,
        DEFAULT: options.find((option) => option.value === configuredModel)?.value ?? options[0].value,
        BEDROCK: source,
      };
    }

    const codexHome = this.getCodexHome();
    const config = await readCodexConfig(codexHome);
    const catalogPath = readOptionalString(config.model_catalog_json);
    let options = catalogPath ? await this.readCatalogFile(catalogPath, codexHome) : [];
    if (options.length === 0) {
      options = await this.readProxyModels(config, refresh);
    }
    if (options.length === 0) {
      return CODEX_PREDEFINED_MODELS;
    }

    const configuredModel = readOptionalString(config.model);
    return {
      OPTIONS: options,
      DEFAULT: options.find((option) => option.value === configuredModel)?.value ?? options[0].value,
    };
  }

  async getCurrentActiveModel(): Promise<ProviderCurrentActiveModel> {
    const model = await this.readConfiguredModel();
    return model ? { model } : buildDefaultProviderCurrentActiveModel(await this.getSupportedModels());
  }
}
