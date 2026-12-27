import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { AntigravitySessionsProvider } from '../list/antigravity/antigravity-sessions.provider.js';

test('resumed Antigravity transcripts retain both turns when step numbers repeat', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'antigravity-resume-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const transcriptPath = path.join(directory, 'transcript_full.jsonl');
  const provider = new AntigravitySessionsProvider();
  const turn = [
    { step_index: 5961, type: 'USER_INPUT', content: 'continue' },
    { step_index: 5962, type: 'PLANNER_RESPONSE', content: 'ok', tool_calls: [{ name: 'read_file' }, { name: 'read_file', id: 'call_1' }] },
    { step_index: 5963, type: 'GENERIC', source: 'MODEL', content: 'first' },
    { step_index: 5964, type: 'GENERIC', source: 'MODEL', content: 'second' },
  ];
  const lines = turn.map((entry) => JSON.stringify(entry)).join(String.fromCharCode(10));
  await writeFile(transcriptPath, lines);
  const read = (limit?: number, offset = 0) => provider.fetchHistory('s1', { transcriptPath, limit, offset });
  const before = (await read()).messages.map(m => m.id);
  await writeFile(transcriptPath, [lines, lines].join(String.fromCharCode(10)));
  const { messages, total } = await read();
  const ids = messages.map(m => m.id);
  assert.equal(total, 12);
  assert.equal(new Set(ids).size, total);
  assert.deepEqual(ids.slice(0, before.length), before);
  assert.equal(ids[0], 's1:step-5961:user');
  assert.deepEqual((await read(6)).messages.map(m => m.id), ids.slice(6));
  assert.deepEqual((await read(6, 6)).messages.map(m => m.id), before);
  const uses = messages.filter(m => m.kind === 'tool_use').map(m => m.toolId);
  assert.equal(new Set(uses).size, 4);
  assert.deepEqual(messages.filter(m => m.kind === 'tool_result').map(m => m.toolId), uses);
});
