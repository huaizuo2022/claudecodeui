import assert from 'node:assert/strict';

import { afterEach, beforeEach, test, vi } from 'vitest';

import {
  acquireCachedImageUrl,
  clearImageBlobCache,
  getCachedImageDimensions,
  invalidateCachedImageUrl,
  peekCachedImageUrl,
  rememberImageDimensions,
  setImageCacheGracePeriodMsForTest,
} from '@/shared/utils';

let urlSeq = 0;
const createObjectURL = vi.fn(() => `blob:test-${++urlSeq}`);
const revokeObjectURL = vi.fn();

beforeEach(() => {
  urlSeq = 0;
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
  clearImageBlobCache();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
});

afterEach(() => {
  clearImageBlobCache();
});

test('deduplicates concurrent fetches and keeps ObjectURL warm across remounts', async () => {
  vi.useFakeTimers();
  try {
    setImageCacheGracePeriodMsForTest(5_000);
    const fetcher = vi.fn(async () => new Blob(['abc'], { type: 'image/png' }));

    const handleA = acquireCachedImageUrl('p1:a.png', fetcher);
    const handleB = acquireCachedImageUrl('p1:a.png', fetcher);

    const [urlA, urlB] = await Promise.all([handleA.promise, handleB.promise]);
    assert.equal(urlA, 'blob:test-1');
    assert.equal(urlB, 'blob:test-1');
    assert.equal(fetcher.mock.calls.length, 1);

    // Releasing both enters the grace pool without immediately revoking.
    handleA.release();
    handleB.release();
    assert.equal(revokeObjectURL.mock.calls.length, 0);
    assert.equal(peekCachedImageUrl('p1:a.png'), 'blob:test-1');

    // Re-acquiring before grace expiry cancels eviction and resolves synchronously.
    vi.advanceTimersByTime(3_000);
    const handleC = acquireCachedImageUrl('p1:a.png', fetcher);
    assert.equal(handleC.url, 'blob:test-1');
    vi.advanceTimersByTime(10_000);
    assert.equal(revokeObjectURL.mock.calls.length, 0);

    // Once released again and grace elapses, the URL is revoked cleanly.
    handleC.release();
    vi.advanceTimersByTime(5_000);
    assert.equal(revokeObjectURL.mock.calls.length, 1);
    assert.equal(revokeObjectURL.mock.calls[0][0], 'blob:test-1');
    assert.equal(peekCachedImageUrl('p1:a.png'), null);
  } finally {
    vi.useRealTimers();
  }
});

test('invalidateCachedImageUrl revokes immediately and dimensions cache stores positive pairs', async () => {
  const fetcher = vi.fn(async () => new Blob(['img'], { type: 'image/png' }));
  const handle = acquireCachedImageUrl('p1:b.png', fetcher);
  const url = await handle.promise;
  assert.equal(url, 'blob:test-1');

  invalidateCachedImageUrl('p1:b.png');
  assert.equal(revokeObjectURL.mock.calls.length, 1);
  assert.equal(peekCachedImageUrl('p1:b.png'), null);
  handle.release();

  rememberImageDimensions('p1:b.png', { width: 800, height: 600 });
  assert.deepEqual(getCachedImageDimensions('p1:b.png'), { width: 800, height: 600 });
  rememberImageDimensions('p1:invalid.png', { width: 0, height: 100 });
  assert.equal(getCachedImageDimensions('p1:invalid.png'), null);
});
