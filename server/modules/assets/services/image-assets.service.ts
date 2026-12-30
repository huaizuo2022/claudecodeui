import fsSync, { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import mime from 'mime-types';

import { getGlobalImageAssetsDir, toPosixPath } from '@/shared/image-attachments.js';
import { resolvePathUnderRoots, resolveReadOnlyRootPath, WORKSPACES_ROOT } from '@/shared/index.js';

/**
 * Image mime types accepted for chat attachment uploads. SVG is allowed for
 * storage/preview even though some providers (Claude API) skip it at send time.
 */
const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/svg+xml',
]);

/**
 * Image mime types permitted for read-only inline chat image previews served
 * via `/api/assets/local-image` and `/api/assets/local-media`.
 */
const ALLOWED_LOCAL_IMAGE_MIME_TYPES = new Set([
  ...ALLOWED_IMAGE_MIME_TYPES,
  'image/bmp',
  'image/avif',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);

/** Video mime types permitted for Range-streamed chat playback via `/api/assets/local-media`. */
const ALLOWED_LOCAL_VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/x-m4v',
  'video/quicktime',
  'video/webm',
  'video/x-matroska',
  'video/ogg',
]);

/** Audio mime types permitted for Range-streamed chat playback via `/api/assets/local-media`. */
const ALLOWED_LOCAL_AUDIO_MIME_TYPES = new Set([
  'audio/mpeg',
  'audio/wav',
  'audio/x-wav',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'audio/ogg',
  'audio/opus',
  'audio/flac',
  'audio/x-flac',
  'audio/webm',
]);

/** Explicit extension fallbacks so macOS/Linux media formats never depend solely on mime-db. */
const MEDIA_EXTENSION_MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/opus',
  '.flac': 'audio/flac',
  '.weba': 'audio/webm',
};

const ALLOWED_LOCAL_HTML_EXTENSIONS = new Set(['.html', '.htm']);
const ALLOWED_LOCAL_MARKDOWN_EXTENSIONS = new Set(['.md', '.mdx', '.markdown']);
const MAX_LOCAL_HTML_BYTES = 2 * 1024 * 1024;
const MAX_LOCAL_MARKDOWN_BYTES = 2 * 1024 * 1024;

const OPTIMIZABLE_RASTER_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/avif',
  'image/bmp',
]);
const MIN_OPTIMIZE_SOURCE_BYTES = 16 * 1024;
const MIN_IMAGE_TRANSFORM_WIDTH = 120;
const MAX_IMAGE_TRANSFORM_WIDTH = 2400;
const MIN_IMAGE_TRANSFORM_QUALITY = 40;
const MAX_IMAGE_TRANSFORM_QUALITY = 95;
const DEFAULT_IMAGE_TRANSFORM_QUALITY = 78;
const MAX_THUMBNAIL_CACHE_ENTRIES = 96;
const MAX_THUMBNAIL_CACHE_BYTES = 24 * 1024 * 1024;

type ImageTransformFormat = 'webp' | 'jpeg';

type ImageTransformRequest = {
  maxWidth?: number;
  quality?: number;
  format?: ImageTransformFormat;
};

type CachedThumbnailEntry = {
  buffer: Buffer;
  contentType: string;
  etag: string;
};

type SharpFactory = (input: string) => {
  rotate: () => ReturnType<SharpFactory>;
  resize: (options: { width: number; withoutEnlargement: boolean }) => ReturnType<SharpFactory>;
  webp: (options: { quality: number; effort: number }) => ReturnType<SharpFactory>;
  jpeg: (options: { quality: number; mozjpeg: boolean }) => ReturnType<SharpFactory>;
  toBuffer: () => Promise<Buffer>;
};

let cachedSharpLoader: Promise<SharpFactory | null> | null = null;
const thumbnailCache = new Map<string, CachedThumbnailEntry>();
let thumbnailCacheBytes = 0;

function loadSharpFactory(): Promise<SharpFactory | null> {
  if (!cachedSharpLoader) {
    cachedSharpLoader = import('sharp')
      .then((mod) => {
        const fn = (mod as unknown as { default?: unknown }).default ?? mod;
        return typeof fn === 'function' ? (fn as SharpFactory) : null;
      })
      .catch(() => null);
  }
  return cachedSharpLoader;
}

function readThumbnailCache(key: string): CachedThumbnailEntry | null {
  const existing = thumbnailCache.get(key);
  if (!existing) return null;
  // Refresh LRU order.
  thumbnailCache.delete(key);
  thumbnailCache.set(key, existing);
  return existing;
}

function writeThumbnailCache(key: string, entry: CachedThumbnailEntry): void {
  const prev = thumbnailCache.get(key);
  if (prev) {
    thumbnailCacheBytes -= prev.buffer.length;
    thumbnailCache.delete(key);
  }
  if (entry.buffer.length > MAX_THUMBNAIL_CACHE_BYTES / 2) {
    return;
  }
  thumbnailCache.set(key, entry);
  thumbnailCacheBytes += entry.buffer.length;

  while (
    thumbnailCache.size > MAX_THUMBNAIL_CACHE_ENTRIES ||
    thumbnailCacheBytes > MAX_THUMBNAIL_CACHE_BYTES
  ) {
    const oldestKey = thumbnailCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = thumbnailCache.get(oldestKey);
    thumbnailCache.delete(oldestKey);
    if (oldest) {
      thumbnailCacheBytes -= oldest.buffer.length;
    }
  }
}

function normalizeImageTransform(
  options?: ImageTransformRequest,
): { maxWidth: number; quality: number; format: ImageTransformFormat } | null {
  const rawWidth = options?.maxWidth;
  if (typeof rawWidth !== 'number' || !Number.isFinite(rawWidth) || rawWidth <= 0) {
    return null;
  }
  const maxWidth = Math.min(
    MAX_IMAGE_TRANSFORM_WIDTH,
    Math.max(MIN_IMAGE_TRANSFORM_WIDTH, Math.round(rawWidth)),
  );
  const rawQuality = options?.quality;
  const quality = typeof rawQuality === 'number' && Number.isFinite(rawQuality)
    ? Math.min(MAX_IMAGE_TRANSFORM_QUALITY, Math.max(MIN_IMAGE_TRANSFORM_QUALITY, Math.round(rawQuality)))
    : DEFAULT_IMAGE_TRANSFORM_QUALITY;
  const format: ImageTransformFormat = options?.format === 'jpeg' ? 'jpeg' : 'webp';
  return { maxWidth, quality, format };
}

function buildAssetEtag(size: number, mtimeMs: number, variant = 'orig'): string {
  return `W/"${size}-${Math.trunc(mtimeMs)}-${variant}"`;
}

async function renderOptimizedImageBuffer(
  filePath: string,
  contentType: string,
  size: number,
  mtimeMs: number,
  transform: { maxWidth: number; quality: number; format: ImageTransformFormat },
): Promise<CachedThumbnailEntry | null> {
  if (!OPTIMIZABLE_RASTER_MIME_TYPES.has(contentType) || size < MIN_OPTIMIZE_SOURCE_BYTES) {
    return null;
  }

  const variant = `w${transform.maxWidth}-q${transform.quality}-${transform.format}`;
  const cacheKey = `${filePath}|${size}|${Math.trunc(mtimeMs)}|${variant}`;
  const cached = readThumbnailCache(cacheKey);
  if (cached) {
    return cached;
  }

  const sharpFn = await loadSharpFactory();
  if (!sharpFn) {
    return null;
  }

  try {
    let pipeline = sharpFn(filePath)
      .rotate()
      .resize({ width: transform.maxWidth, withoutEnlargement: true });
    pipeline = transform.format === 'jpeg'
      ? pipeline.jpeg({ quality: transform.quality, mozjpeg: true })
      : pipeline.webp({ quality: transform.quality, effort: 3 });

    const buffer = await pipeline.toBuffer();
    // Only ship the transcoded variant when it actually saves bytes.
    if (buffer.length === 0 || buffer.length >= size) {
      return null;
    }

    const entry: CachedThumbnailEntry = {
      buffer,
      contentType: transform.format === 'jpeg' ? 'image/jpeg' : 'image/webp',
      etag: buildAssetEtag(size, mtimeMs, variant),
    };
    writeThumbnailCache(cacheKey, entry);
    return entry;
  } catch {
    return null;
  }
}

type LocalMediaKind = 'image' | 'video' | 'audio';

type ByteRangeSlice = {
  start: number;
  end: number;
  length: number;
};

type ParsedByteRange =
  | { kind: 'full' }
  | { kind: 'unsatisfiable' }
  | ({ kind: 'partial' } & ByteRangeSlice);

// Used only by this service and the assets routes via the barrel file.
type StoredImageAsset = {
  /** Original upload filename, for display. */
  name: string;
  /** Absolute posix-normalized path inside the global assets folder. */
  path: string;
  size: number;
  mimeType: string;
};

// Shape of one multer-stored file; kept local because only this module reads it.
type UploadedImageFile = {
  originalname: string;
  filename: string;
  size: number;
  mimetype: string;
};

type UploadedAttachmentFile = UploadedImageFile;

function lookupMediaMimeType(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext && MEDIA_EXTENSION_MIME_MAP[ext]) {
    return MEDIA_EXTENSION_MIME_MAP[ext];
  }
  const lookedUp = mime.lookup(filePath);
  return typeof lookedUp === 'string' ? lookedUp : null;
}

function classifyLocalMediaKind(contentType: string): LocalMediaKind | null {
  if (ALLOWED_LOCAL_IMAGE_MIME_TYPES.has(contentType)) return 'image';
  if (ALLOWED_LOCAL_VIDEO_MIME_TYPES.has(contentType)) return 'video';
  if (ALLOWED_LOCAL_AUDIO_MIME_TYPES.has(contentType)) return 'audio';
  return null;
}

function isSafeInlineStoredMedia(contentType: string): boolean {
  if (contentType === 'image/svg+xml') {
    return false;
  }
  return classifyLocalMediaKind(contentType) !== null;
}

/**
 * Parses a single HTTP `Range: bytes=...` header against a known file size.
 * Rejects malformed or multi-range headers cleanly so `<video>`/`<audio>`
 * scrub requests receive accurate `206 Partial Content` or `416` responses.
 */
function parseByteRange(rangeHeader: string | undefined, totalSize: number): ParsedByteRange {
  if (!rangeHeader || !rangeHeader.trim()) {
    return { kind: 'full' };
  }

  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) {
    return { kind: 'unsatisfiable' };
  }

  if (totalSize <= 0) {
    return { kind: 'unsatisfiable' };
  }

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) {
    return { kind: 'unsatisfiable' };
  }

  let start: number;
  let end: number;
  if (!rawStart) {
    const suffixLength = Number(rawEnd);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) {
      return { kind: 'unsatisfiable' };
    }
    start = Math.max(0, totalSize - suffixLength);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : totalSize - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= totalSize) {
      return { kind: 'unsatisfiable' };
    }
    end = Math.min(end, totalSize - 1);
    if (start > end) {
      return { kind: 'unsatisfiable' };
    }
  }

  return {
    kind: 'partial',
    start,
    end,
    length: end - start + 1,
  };
}

/**
 * Consumed by `assets.routes.ts` and `image-assets.service.test.ts` to validate
 * whether an uploaded MIME type is allowed on `/api/assets/images`.
 */
export function isAllowedImageMimeType(mimeType: string): boolean {
  return ALLOWED_IMAGE_MIME_TYPES.has(mimeType);
}

/**
 * Consumed by `assets.routes.ts` (multer disk storage) to ensure the global
 * `~/.cloudcli/assets` directory exists before writing uploads.
 */
export async function ensureImageAssetsDir(): Promise<string> {
  const assetsDir = getGlobalImageAssetsDir();
  await fs.mkdir(assetsDir, { recursive: true });
  return assetsDir;
}

/**
 * Consumed by `assets.routes.ts` and `image-assets.service.test.ts` to map
 * multer-stored upload files to attachment records returned to chat composers.
 */
export function buildStoredImageRecords(files: UploadedImageFile[]): StoredImageAsset[] {
  const assetsDir = getGlobalImageAssetsDir();
  return files.map((file) => ({
    name: file.originalname,
    path: toPosixPath(path.join(assetsDir, file.filename)),
    size: file.size,
    mimeType: file.mimetype,
  }));
}

/**
 * Consumed by `assets.routes.ts` and `image-assets.service.test.ts` to map
 * multer-stored non-image files to provider-neutral attachment records.
 */
export function buildStoredAttachmentRecords(files: UploadedAttachmentFile[]): StoredImageAsset[] {
  return buildStoredImageRecords(files);
}

/**
 * Consumed by `image-assets.service.test.ts` and internal attachment openers to
 * resolve one asset filename inside `~/.cloudcli/assets` without traversal.
 */
export function resolveImageAssetFile(filename: string): string | null {
  const trimmed = typeof filename === 'string' ? filename.trim() : '';
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    return null;
  }

  const assetsDir = path.resolve(getGlobalImageAssetsDir());
  const resolved = path.resolve(assetsDir, trimmed);
  if (!resolved.startsWith(assetsDir + path.sep)) {
    return null;
  }

  return resolved;
}

/**
 * Consumed by `image-assets.service.test.ts` and `openStoredAttachmentAsset` to
 * enforce the same direct-child containment boundary for general attachments.
 */
export function resolveAttachmentAssetFile(filename: string): string | null {
  return resolveImageAssetFile(filename);
}

/**
 * Consumed by `assets.routes.ts` to open one stored chat asset from
 * `~/.cloudcli/assets`, supporting optional HTTP `Range` slicing for uploaded
 * video and audio attachments.
 */
export async function openStoredAttachmentAsset(
  filename: string,
  rangeHeader?: string,
  imageTransform?: ImageTransformRequest,
) {
  const resolved = resolveAttachmentAssetFile(filename);
  if (!resolved) {
    return { status: 'invalid' as const };
  }

  let stat: fsSync.Stats;
  try {
    stat = await fs.stat(resolved);
    if (!stat.isFile()) {
      return { status: 'invalid' as const };
    }
  } catch {
    return { status: 'missing' as const };
  }

  const contentType = lookupMediaMimeType(resolved) || 'application/octet-stream';
  const normalizedTransform = !rangeHeader ? normalizeImageTransform(imageTransform) : null;
  if (normalizedTransform) {
    const optimized = await renderOptimizedImageBuffer(
      resolved,
      contentType,
      stat.size,
      stat.mtimeMs,
      normalizedTransform,
    );
    if (optimized) {
      return {
        status: 'found' as const,
        contentType: optimized.contentType,
        size: optimized.buffer.length,
        etag: optimized.etag,
        range: null,
        isInlineSafeMedia: true,
        buffer: optimized.buffer,
        stream: null,
      };
    }
  }

  const parsedRange = parseByteRange(rangeHeader, stat.size);
  if (parsedRange.kind === 'unsatisfiable') {
    return { status: 'unsatisfiable' as const, size: stat.size };
  }

  const range: ByteRangeSlice | null = parsedRange.kind === 'partial'
    ? { start: parsedRange.start, end: parsedRange.end, length: parsedRange.length }
    : null;

  return {
    status: 'found' as const,
    contentType,
    size: stat.size,
    etag: buildAssetEtag(stat.size, stat.mtimeMs),
    range,
    isInlineSafeMedia: isSafeInlineStoredMedia(contentType),
    buffer: null,
    stream: range
      ? fsSync.createReadStream(resolved, { start: range.start, end: range.end })
      : fsSync.createReadStream(resolved),
  };
}

function expandLeadingTilde(value: string): string {
  if (value === '~') {
    return os.homedir();
  }
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

function normalizeLocalPathCandidates(rawPath: string, projectPath?: string): string[] {
  const trimmedRaw = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (!trimmedRaw) {
    return [];
  }

  // Strip optional markdown link fragments / query suffixes (e.g. `#L10-L20`).
  const trimmed = trimmedRaw.replace(/[?#].*$/, '').trim();
  if (!trimmed) {
    return [];
  }

  const seedCandidates: string[] = [];
  if (/^file:/i.test(trimmed)) {
    try {
      seedCandidates.push(fileURLToPath(trimmed));
    } catch {
      const stripped = trimmed.replace(/^file:\/\/(?:localhost)?/i, '');
      if (stripped) {
        seedCandidates.push(stripped);
      }
    }
  } else {
    seedCandidates.push(expandLeadingTilde(trimmed));
  }

  // Also try percent-decoded form when markdown links encode spaces or CJK names.
  for (const current of [...seedCandidates]) {
    if (!current.includes('%')) {
      continue;
    }
    try {
      const decoded = decodeURIComponent(current);
      if (decoded && decoded !== current) {
        seedCandidates.push(expandLeadingTilde(decoded));
      }
    } catch {
      // Ignore malformed escape sequences.
    }
  }

  const normalizedProjectPath = typeof projectPath === 'string' && projectPath.trim()
    ? expandLeadingTilde(projectPath.trim())
    : null;

  const absoluteCandidates: string[] = [];
  for (const candidate of seedCandidates) {
    if (path.isAbsolute(candidate)) {
      absoluteCandidates.push(candidate);
    } else if (normalizedProjectPath && path.isAbsolute(normalizedProjectPath)) {
      absoluteCandidates.push(path.resolve(normalizedProjectPath, candidate));
    }
  }

  return [...new Set(absoluteCandidates)];
}

async function resolveApprovedLocalFile(rawPath: string, projectPath?: string) {
  const normalizedProjectPath = typeof projectPath === 'string' && projectPath.trim()
    ? expandLeadingTilde(projectPath.trim())
    : undefined;

  const baseRoots = [...new Set([getGlobalImageAssetsDir(), WORKSPACES_ROOT])];
  let approvedProjectPath: string | null = null;
  if (normalizedProjectPath && path.isAbsolute(normalizedProjectPath)) {
    approvedProjectPath = (await resolveReadOnlyRootPath(normalizedProjectPath))
      ?? (await resolvePathUnderRoots(normalizedProjectPath, baseRoots));
  }

  const candidates = normalizeLocalPathCandidates(rawPath, approvedProjectPath ?? undefined);
  if (candidates.length === 0) {
    return { status: 'invalid' as const, candidates: [] as string[] };
  }

  const extraRoots = approvedProjectPath
    ? [...new Set([...baseRoots, approvedProjectPath])]
    : baseRoots;

  for (const candidate of candidates) {
    const resolved = (await resolveReadOnlyRootPath(candidate))
      ?? (await resolvePathUnderRoots(candidate, extraRoots));
    if (!resolved) {
      continue;
    }

    try {
      const stat = await fs.stat(resolved);
      if (!stat.isFile()) {
        return { status: 'invalid' as const, candidates };
      }
      return { status: 'found' as const, resolved, stat, candidates };
    } catch {
      return { status: 'missing' as const, candidates };
    }
  }

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return { status: 'forbidden' as const, candidates };
    } catch {
      // Try next candidate; if none exist, report missing.
    }
  }

  return { status: 'missing' as const, candidates };
}

type LocalLookupError =
  | { status: 'invalid' }
  | { status: 'forbidden' }
  | { status: 'missing' };

type LocalMediaMetaResult =
  | LocalLookupError
  | {
    status: 'found';
    contentType: string;
    mediaKind: LocalMediaKind;
    size: number;
    mtimeMs: number;
    fileName: string;
    resolvedPath: string;
  };

type LocalMediaOpenResult =
  | LocalLookupError
  | { status: 'unsatisfiable'; size: number }
  | {
    status: 'found';
    contentType: string;
    mediaKind: LocalMediaKind;
    size: number;
    mtimeMs: number;
    fileName: string;
    resolvedPath: string;
    range: ByteRangeSlice | null;
    stream: fsSync.ReadStream;
  };

type LocalHtmlReadResult =
  | LocalLookupError
  | { status: 'too_large'; size: number; maxBytes: number }
  | {
    status: 'found';
    content: string;
    fileName: string;
    resolvedPath: string;
    size: number;
  };

type LocalMarkdownReadResult =
  | LocalLookupError
  | { status: 'too_large'; size: number; maxBytes: number }
  | {
    status: 'found';
    content: string;
    fileName: string;
    resolvedPath: string;
    size: number;
    mtimeMs: number;
  };

type LocalImageOpenResult =
  | LocalLookupError
  | {
    status: 'found';
    contentType: string;
    size: number;
    etag: string;
    buffer?: Buffer;
    stream?: fsSync.ReadStream;
  };

function toLocalLookupError(status: 'invalid' | 'forbidden' | 'missing'): LocalLookupError {
  if (status === 'invalid') return { status: 'invalid' };
  if (status === 'forbidden') return { status: 'forbidden' };
  return { status: 'missing' };
}

/**
 * Consumed by `assets.routes.ts` and `image-assets.service.test.ts` to inspect
 * metadata for a read-only local media file (image, video, or audio) referenced
 * in agent output without streaming its body.
 */
export async function statReadableLocalMedia(
  rawPath: string,
  options?: { projectPath?: string },
): Promise<LocalMediaMetaResult> {
  const candidates = normalizeLocalPathCandidates(rawPath, options?.projectPath);
  if (candidates.length === 0) {
    return { status: 'invalid' };
  }

  const hasSupportedMediaExt = candidates.some((candidate) => {
    const contentType = lookupMediaMimeType(candidate);
    return contentType !== null && classifyLocalMediaKind(contentType) !== null;
  });
  if (!hasSupportedMediaExt) {
    return { status: 'invalid' };
  }

  const lookup = await resolveApprovedLocalFile(rawPath, options?.projectPath);
  if (lookup.status !== 'found') {
    return toLocalLookupError(lookup.status);
  }

  const contentType = lookupMediaMimeType(lookup.resolved);
  const mediaKind = contentType ? classifyLocalMediaKind(contentType) : null;
  if (!contentType || !mediaKind) {
    return { status: 'invalid' };
  }

  return {
    status: 'found',
    contentType,
    mediaKind,
    size: lookup.stat.size,
    mtimeMs: lookup.stat.mtimeMs,
    fileName: path.basename(lookup.resolved),
    resolvedPath: toPosixPath(lookup.resolved),
  };
}

/**
 * Consumed by `assets.routes.ts` and `image-assets.service.test.ts` to stream
 * read-only local images, videos, and audio referenced in agent replies with
 * HTTP `Range` support (`206 Partial Content`) for smooth video/audio seeking.
 */
export async function openReadableLocalMedia(
  rawPath: string,
  options?: { projectPath?: string; rangeHeader?: string },
): Promise<LocalMediaOpenResult> {
  const meta = await statReadableLocalMedia(rawPath, { projectPath: options?.projectPath });
  if (meta.status !== 'found') {
    return meta;
  }

  const parsedRange = parseByteRange(options?.rangeHeader, meta.size);
  if (parsedRange.kind === 'unsatisfiable') {
    return { status: 'unsatisfiable', size: meta.size };
  }

  const range: ByteRangeSlice | null = parsedRange.kind === 'partial'
    ? { start: parsedRange.start, end: parsedRange.end, length: parsedRange.length }
    : null;

  return {
    ...meta,
    range,
    stream: range
      ? fsSync.createReadStream(meta.resolvedPath, { start: range.start, end: range.end })
      : fsSync.createReadStream(meta.resolvedPath),
  };
}

/**
 * Consumed by `assets.routes.ts` and `image-assets.service.test.ts` to read
 * a local `.html`/`.htm` artifact file under approved roots as UTF-8 text so
 * the client can safely preview it inside a sandboxed iframe (`srcDoc`).
 */
export async function readReadableLocalHtml(
  rawPath: string,
  options?: { projectPath?: string },
): Promise<LocalHtmlReadResult> {
  const candidates = normalizeLocalPathCandidates(rawPath, options?.projectPath);
  if (candidates.length === 0) {
    return { status: 'invalid' };
  }

  const hasHtmlExt = candidates.some((candidate) =>
    ALLOWED_LOCAL_HTML_EXTENSIONS.has(path.extname(candidate).toLowerCase()),
  );
  if (!hasHtmlExt) {
    return { status: 'invalid' };
  }

  const lookup = await resolveApprovedLocalFile(rawPath, options?.projectPath);
  if (lookup.status !== 'found') {
    return toLocalLookupError(lookup.status);
  }

  if (!ALLOWED_LOCAL_HTML_EXTENSIONS.has(path.extname(lookup.resolved).toLowerCase())) {
    return { status: 'invalid' };
  }

  if (lookup.stat.size > MAX_LOCAL_HTML_BYTES) {
    return { status: 'too_large', size: lookup.stat.size, maxBytes: MAX_LOCAL_HTML_BYTES };
  }

  try {
    const content = await fs.readFile(lookup.resolved, 'utf8');
    return {
      status: 'found',
      content,
      fileName: path.basename(lookup.resolved),
      resolvedPath: toPosixPath(lookup.resolved),
      size: lookup.stat.size,
    };
  } catch {
    return { status: 'missing' };
  }
}

/**
 * Consumed by `assets.routes.ts` and `image-assets.service.test.ts` to read
 * a local `.md`/`.mdx`/`.markdown` document under approved roots as UTF-8 text
 * so the desktop and web UIs can preview it inline without launching an external IDE.
 */
export async function readReadableLocalMarkdown(
  rawPath: string,
  options?: { projectPath?: string },
): Promise<LocalMarkdownReadResult> {
  const candidates = normalizeLocalPathCandidates(rawPath, options?.projectPath);
  if (candidates.length === 0) {
    return { status: 'invalid' };
  }

  const hasMarkdownExt = candidates.some((candidate) =>
    ALLOWED_LOCAL_MARKDOWN_EXTENSIONS.has(path.extname(candidate).toLowerCase()),
  );
  if (!hasMarkdownExt) {
    return { status: 'invalid' };
  }

  const lookup = await resolveApprovedLocalFile(rawPath, options?.projectPath);
  if (lookup.status !== 'found') {
    return toLocalLookupError(lookup.status);
  }

  if (!ALLOWED_LOCAL_MARKDOWN_EXTENSIONS.has(path.extname(lookup.resolved).toLowerCase())) {
    return { status: 'invalid' };
  }

  if (lookup.stat.size > MAX_LOCAL_MARKDOWN_BYTES) {
    return { status: 'too_large', size: lookup.stat.size, maxBytes: MAX_LOCAL_MARKDOWN_BYTES };
  }

  try {
    const content = await fs.readFile(lookup.resolved, 'utf8');
    return {
      status: 'found',
      content,
      fileName: path.basename(lookup.resolved),
      resolvedPath: toPosixPath(lookup.resolved),
      size: lookup.stat.size,
      mtimeMs: lookup.stat.mtimeMs,
    };
  } catch {
    return { status: 'missing' };
  }
}

/**
 * Consumed by `assets.routes.ts` and `image-assets.service.test.ts` to serve
 * one read-only local image referenced in an agent reply on `/api/assets/local-image`.
 * Strictly restricted to image MIME types under approved roots; supports optional
 * resized WebP/JPEG thumbnail generation when `maxWidth` is provided.
 */
export async function openReadableLocalImage(
  rawPath: string,
  options?: string | ({ projectPath?: string } & ImageTransformRequest),
): Promise<LocalImageOpenResult> {
  const projectPath = typeof options === 'string' ? options : options?.projectPath;
  const transform = typeof options === 'string' ? null : normalizeImageTransform(options);

  const meta = await statReadableLocalMedia(rawPath, { projectPath });
  if (meta.status !== 'found') {
    return meta;
  }
  if (meta.mediaKind !== 'image') {
    return { status: 'invalid' };
  }

  if (transform) {
    const optimized = await renderOptimizedImageBuffer(
      meta.resolvedPath,
      meta.contentType,
      meta.size,
      meta.mtimeMs,
      transform,
    );
    if (optimized) {
      return {
        status: 'found',
        contentType: optimized.contentType,
        size: optimized.buffer.length,
        etag: optimized.etag,
        buffer: optimized.buffer,
      };
    }
  }

  return {
    status: 'found',
    contentType: meta.contentType,
    size: meta.size,
    etag: buildAssetEtag(meta.size, meta.mtimeMs),
    stream: fsSync.createReadStream(meta.resolvedPath),
  };
}
