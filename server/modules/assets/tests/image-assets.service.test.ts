import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import {
  buildStoredAttachmentRecords,
  buildStoredImageRecords,
  isAllowedImageMimeType,
  openReadableLocalImage,
  resolveAttachmentAssetFile,
  resolveImageAssetFile,
} from '@/modules/assets/services/image-assets.service.js';

const ASSETS_DIR = path.join(os.homedir(), '.cloudcli', 'assets');

test('isAllowedImageMimeType accepts image formats and rejects the rest', () => {
  assert.equal(isAllowedImageMimeType('image/png'), true);
  assert.equal(isAllowedImageMimeType('image/svg+xml'), true);
  assert.equal(isAllowedImageMimeType('application/pdf'), false);
  assert.equal(isAllowedImageMimeType('text/html'), false);
});

test('buildStoredImageRecords returns absolute posix paths in the assets dir', () => {
  const records = buildStoredImageRecords([
    { originalname: 'shot.png', filename: '123-456-shot.png', size: 42, mimetype: 'image/png' },
  ]);

  assert.equal(records.length, 1);
  assert.equal(records[0].name, 'shot.png');
  assert.equal(records[0].size, 42);
  assert.equal(records[0].mimeType, 'image/png');
  assert.equal(records[0].path, `${ASSETS_DIR.replace(/\\/g, '/')}/123-456-shot.png`);
});

test('buildStoredAttachmentRecords preserves metadata for non-image files', () => {
  const records = buildStoredAttachmentRecords([
    {
      originalname: 'requirements.pdf',
      filename: '123-456-requirements.pdf',
      size: 2048,
      mimetype: 'application/pdf',
    },
  ]);

  assert.deepEqual(records[0], {
    name: 'requirements.pdf',
    path: `${ASSETS_DIR.replace(/\\/g, '/')}/123-456-requirements.pdf`,
    size: 2048,
    mimeType: 'application/pdf',
  });
});

test('resolveImageAssetFile resolves plain filenames inside the assets dir', () => {
  const resolved = resolveImageAssetFile('123-shot.png');
  assert.equal(resolved, path.join(path.resolve(ASSETS_DIR), '123-shot.png'));
});

test('resolveImageAssetFile rejects traversal and separator attempts', () => {
  assert.equal(resolveImageAssetFile(''), null);
  assert.equal(resolveImageAssetFile('   '), null);
  assert.equal(resolveImageAssetFile('../auth.db'), null);
  assert.equal(resolveImageAssetFile('..'), null);
  assert.equal(resolveImageAssetFile('sub/dir.png'), null);
  assert.equal(resolveImageAssetFile('sub\\dir.png'), null);
  assert.equal(resolveImageAssetFile('a..b/../c.png'), null);
});

test('resolveAttachmentAssetFile uses the same direct-child boundary', () => {
  assert.equal(
    resolveAttachmentAssetFile('123-notes.txt'),
    path.join(path.resolve(ASSETS_DIR), '123-notes.txt'),
  );
  assert.equal(resolveAttachmentAssetFile('../notes.txt'), null);
});

test('openReadableLocalImage serves images under read-only roots and supports file:// URIs', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'airhelm-local-img-'));
  const imgPath = path.join(dir, 'shot 01.png');
  const txtPath = path.join(dir, 'secret.txt');
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  await fs.writeFile(imgPath, pngBytes);
  await fs.writeFile(txtPath, 'not an image');

  try {
    const direct = await openReadableLocalImage(imgPath);
    assert.equal(direct.status, 'found');
    assert.equal(direct.contentType, 'image/png');
    direct.stream.destroy();

    const fileUri = await openReadableLocalImage(pathToFileURL(imgPath).href);
    assert.equal(fileUri.status, 'found');
    assert.equal(fileUri.contentType, 'image/png');
    fileUri.stream.destroy();

    const encoded = await openReadableLocalImage(imgPath.replace('shot 01.png', 'shot%2001.png'));
    assert.equal(encoded.status, 'found');
    encoded.stream.destroy();

    const rejectedType = await openReadableLocalImage(txtPath);
    assert.equal(rejectedType.status, 'invalid');

    const rejectedRelative = await openReadableLocalImage('relative/shot.png');
    assert.equal(rejectedRelative.status, 'invalid');

    const missing = await openReadableLocalImage(path.join(dir, 'does-not-exist.png'));
    assert.equal(missing.status, 'missing');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
