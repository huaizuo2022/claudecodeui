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
  openReadableLocalMedia,
  readReadableLocalHtml,
  resolveAttachmentAssetFile,
  resolveImageAssetFile,
  statReadableLocalMedia,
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

test('openReadableLocalMedia supports video/audio Range streaming and project-relative paths', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'airhelm-local-media-'));
  const subDir = path.join(dir, 'media');
  await fs.mkdir(subDir, { recursive: true });
  const videoPath = path.join(subDir, 'demo clip.mp4');
  const audioPath = path.join(subDir, 'voice.mp3');
  const htmlPath = path.join(subDir, 'report.html');
  const videoPayload = Buffer.from('0123456789abcdef', 'utf8');
  await fs.writeFile(videoPath, videoPayload);
  await fs.writeFile(audioPath, Buffer.from('ID3audio'));
  await fs.writeFile(htmlPath, '<!doctype html><h1>Preview</h1>');

  try {
    const meta = await statReadableLocalMedia('./media/demo clip.mp4', { projectPath: dir });
    assert.equal(meta.status, 'found');
    assert.equal(meta.mediaKind, 'video');
    assert.equal(meta.contentType, 'video/mp4');
    assert.equal(meta.size, videoPayload.length);

    const ranged = await openReadableLocalMedia('./media/demo clip.mp4', {
      projectPath: dir,
      rangeHeader: 'bytes=4-9',
    });
    assert.equal(ranged.status, 'found');
    assert.deepEqual(ranged.range, { start: 4, end: 9, length: 6 });
    const chunks: Buffer[] = [];
    for await (const chunk of ranged.stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    assert.equal(Buffer.concat(chunks).toString('utf8'), '456789');

    const badRange = await openReadableLocalMedia(videoPath, {
      rangeHeader: 'bytes=999-1000',
    });
    assert.equal(badRange.status, 'unsatisfiable');

    const audio = await openReadableLocalMedia(audioPath);
    assert.equal(audio.status, 'found');
    assert.equal(audio.mediaKind, 'audio');
    audio.stream.destroy();

    // HTML files must never stream as local media — they go through readReadableLocalHtml.
    const rejectedHtml = await openReadableLocalMedia(htmlPath);
    assert.equal(rejectedHtml.status, 'invalid');

    const htmlDoc = await readReadableLocalHtml('./media/report.html', { projectPath: dir });
    assert.equal(htmlDoc.status, 'found');
    assert.equal(htmlDoc.fileName, 'report.html');
    assert.match(htmlDoc.content, /<h1>Preview<\/h1>/);

    const rejectedNonHtml = await readReadableLocalHtml(videoPath);
    assert.equal(rejectedNonHtml.status, 'invalid');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
