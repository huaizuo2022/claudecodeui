import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { AntigravitySessionsProvider } from '../list/antigravity/antigravity-sessions.provider.js';

async function withFakeHome<T>(fn: (homeDir: string) => Promise<T>): Promise<T> {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-user-media-'));
  const prevHome = process.env.HOME;
  process.env.HOME = tmpHome;
  try {
    return await fn(tmpHome);
  } finally {
    if (prevHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = prevHome;
    }
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
}

test('Antigravity fetchHistory attaches USER_INPUT.media images and files while deduping metadata bullets', async () => {
  await withFakeHome(async (homeDir) => {
    const provider = new AntigravitySessionsProvider();
    const sessionId = 'ses-user-media-1';
    const brainSessionDir = path.join(homeDir, '.gemini', 'antigravity', 'brain', sessionId);
    const logsDir = path.join(brainSessionDir, '.system_generated', 'logs');
    await fs.mkdir(logsDir, { recursive: true });

    const img1 = path.join(brainSessionDir, '.user_uploaded', 'shot1.png');
    const img2 = path.join(brainSessionDir, '.user_uploaded', 'shot2.jpg');
    const pdf1 = path.join(brainSessionDir, '.user_uploaded', 'spec.pdf');

    const lines = [
      JSON.stringify({
        step_index: 1,
        type: 'USER_INPUT',
        created_at: '2026-12-16T10:00:00Z',
        content: [
          '<USER_REQUEST>',
          '帮我看这两张截图',
          '</USER_REQUEST>',
          '<ADDITIONAL_METADATA>',
          'The user has uploaded 2 image(s):',
          `- ${img1}`,
          `- ${img2}`,
          '</ADDITIONAL_METADATA>',
        ].join('\n'),
        media: [
          { mime_type: 'image/png', uri: img1 },
          { mime_type: 'image/jpeg', uri: img2 },
        ],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'USER_INPUT',
        created_at: '2026-12-16T10:01:00Z',
        content: '<USER_REQUEST>\n\n</USER_REQUEST>',
        media: [
          { mime_type: 'image/png', uri: `file://${img1}` },
        ],
      }),
      JSON.stringify({
        step_index: 3,
        type: 'USER_INPUT',
        created_at: '2026-12-16T10:02:00Z',
        content: '<USER_REQUEST>\n看下 PDF\n</USER_REQUEST>',
        media: [
          { mime_type: 'application/pdf', uri: pdf1 },
        ],
      }),
    ];

    await fs.writeFile(path.join(logsDir, 'transcript.jsonl'), `${lines.join('\n')}\n`, 'utf8');

    const result = await provider.fetchHistory(sessionId, {});
    assert.equal(result.messages.length, 3);

    const [first, imageOnly, pdfTurn] = result.messages;
    assert.equal(first.content, '帮我看这两张截图');
    assert.deepEqual(first.images, [
      { path: img1, name: 'shot1.png' },
      { path: img2, name: 'shot2.jpg' },
    ]);
    assert.equal(first.files, undefined);

    // Image-only turn must NOT be dropped even when <USER_REQUEST> is empty.
    assert.equal(imageOnly.content, '');
    assert.deepEqual(imageOnly.images, [{ path: img1, name: 'shot1.png' }]);

    // Non-image PDF media routes to `files`, not `images`.
    assert.equal(pdfTurn.content, '看下 PDF');
    assert.equal(pdfTurn.images, undefined);
    assert.deepEqual(pdfTurn.files, [{ path: pdf1, name: 'spec.pdf' }]);
  });
});
