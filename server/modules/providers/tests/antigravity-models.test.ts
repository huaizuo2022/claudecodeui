import assert from 'node:assert/strict';
import test from 'node:test';

import type { AntigravityAcpClient } from '@/modules/providers/list/antigravity/antigravity-acp.client.js';
import {
  AntigravityProviderModels,
  parseAntigravityModelsOutput,
} from '@/modules/providers/list/antigravity/antigravity-models.provider.js';
import { createAntigravityRuntime } from '@/modules/providers/list/antigravity/antigravity-runtime.provider.js';

const gatewayModels = [
  'gateway/gpt-6-astra:medium\tGPT-6 Astra · gateway (Medium)',
  'gateway/gpt-6-astra:high\tGPT-6 Astra · gateway (High)',
  'gateway/gpt-6-astra:low\tGPT-6 Astra · gateway (Low)',
  'other/gpt-6-astra\tGPT-6 Astra · other',
].join('\n');

test('first Antigravity read after expiry waits for gateway models and shares discovery', async () => {
  let now = 0;
  let reads = 0;
  const adapter = new AntigravityProviderModels(async () => {
    reads += 1;
    return parseAntigravityModelsOutput(reads === 1 ? 'gemini-helium\tGemini Helium' : gatewayModels);
  }, () => now);

  assert.equal((await adapter.getSupportedModels()).DEFAULT, 'gemini-helium');
  now += 5 * 60_000;
  const results = await Promise.all([adapter.getSupportedModels(), adapter.getSupportedModels()]);
  assert.deepEqual(results.map((result) => result.DEFAULT), ['gateway/gpt-6-astra', 'gateway/gpt-6-astra']);
  assert.equal(reads, 2);
});

test('explicit Antigravity refresh bypasses a fresh cache and retains the last catalog on failure', async () => {
  const native = parseAntigravityModelsOutput('gemini-helium\tGemini Helium');
  const gateway = parseAntigravityModelsOutput(gatewayModels);
  const catalogs = [native, gateway, null];
  const adapter = new AntigravityProviderModels(async () => catalogs.shift() ?? null);

  assert.equal(await adapter.getSupportedModels(), native);
  assert.equal(await adapter.getSupportedModels(), native);
  assert.equal(await adapter.refreshSupportedModels(), gateway);
  assert.equal(await adapter.refreshSupportedModels(), gateway);
  assert.equal(await adapter.getSupportedModels(), gateway);
});

test('Antigravity lists gateway models instead of falling back and keeps routes distinct', async () => {
  const adapter = new AntigravityProviderModels(async () => parseAntigravityModelsOutput(gatewayModels));
  const { DEFAULT, OPTIONS } = await adapter.getSupportedModels();

  assert.equal(DEFAULT, 'gateway/gpt-6-astra');
  assert.deepEqual(OPTIONS.map(({ value, label }) => [value, label]), [
    ['gateway/gpt-6-astra', 'GPT-6 Astra · gateway'],
    ['other/gpt-6-astra', 'GPT-6 Astra · other'],
  ]);
  assert.equal(OPTIONS[0].effort?.default, 'medium');
  assert.deepEqual(OPTIONS[0].effort?.values.map(({ value }) => value), ['low', 'medium', 'high']);
  assert.equal(OPTIONS[1].effort, undefined);
});

test('Antigravity keeps literal tags and native models alongside gateway models', () => {
  const catalog = parseAntigravityModelsOutput([
    'Fetching available models...',
    'Warning: retrying',
    'gemini-4-neon-high    Gemini 4 Neon (High)',
    'team/route/gpt:latest\tGPT Latest',
    'team/model-high\tModel High',
  ].join('\n'));
  assert.deepEqual(catalog?.OPTIONS.map(({ value }) => value), [
    'gemini-4-neon', 'team/route/gpt:latest', 'team/model-high',
  ]);
});

test('Antigravity selects an advertised gateway variant when ACP uses a different group ID', async () => {
  const calls: string[][] = [];
  const runtime = createAntigravityRuntime({
    createClient: () => ({
      async initialize() {},
      async newSession() {
        return {
          sessionId: 'gateway-session',
          modes: { currentModeId: 'default' },
          models: {
            availableModels: gatewayModels.split('\n').map((line) => ({ modelId: line.split('\t')[0] })),
          },
          configOptions: [
            { id: 'model', currentValue: 'other/gpt-6-astra', options: [
              { value: 'other/gpt-6-astra' }, { value: 'gpt-6-astra-·-gateway' },
            ] },
            { id: 'thought_level', options: [{ value: 'low' }] },
          ],
        };
      },
      async setConfigOption(_sessionId: string, key: string, value: string) {
        calls.push([key, value]);
        return [];
      },
      async prompt() { return { stopReason: 'end_turn' }; },
      async close() {},
    }) as unknown as AntigravityAcpClient,
  });

  for (const effort of ['high', 'default']) {
    await runtime.run('test', { effort }, { send() {} }, {
      resolveProviderSessionId: () => null,
      resolveResumeModel: async () => 'gateway/gpt-6-astra',
      getProviderModels: async () => ({ DEFAULT: '', OPTIONS: [] }),
      normalizeMessage: () => [],
      isProviderInstalled: async () => true,
    });
  }
  assert.deepEqual(calls, [
    ['model', 'gateway/gpt-6-astra:high'],
    ['model', 'gateway/gpt-6-astra:medium'],
  ]);
});
