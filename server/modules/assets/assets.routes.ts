import express from 'express';
import type { Request, Response } from 'express';
import multer from 'multer';

import { createAssetUploadMiddleware } from '@/modules/assets/upload.middleware.js';
import {
  buildStoredAttachmentRecords,
  buildStoredImageRecords,
  ensureImageAssetsDir,
  isAllowedImageMimeType,
  openReadableLocalImage,
  openReadableLocalMedia,
  openStoredAttachmentAsset,
  readReadableLocalHtml,
  statReadableLocalMedia,
} from '@/modules/assets/services/image-assets.service.js';

const router = express.Router();
// A phone-camera photo re-encoded at quality 85 routinely runs past 5MB
// (12MP HEIC -> JPEG lands around 3-8MB), and desktop screen recordings / video
// attachments can easily reach tens of megabytes.
const IMAGE_UPLOAD_LIMITS = { fileSize: 20 * 1024 * 1024, files: 10 };
const FILE_UPLOAD_LIMITS = { fileSize: 50 * 1024 * 1024, files: 20 };

// Multer writes uploads straight into the global assets folder; the service
// owns the folder location and the response record shape.
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    ensureImageAssetsDir()
      .then((assetsDir) => cb(null, assetsDir))
      .catch((error) => cb(error as Error, ''));
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const sanitizedName = file.originalname.replace(/[^a-zA-Z0-9.-]/g, '_');
    cb(null, `${uniqueSuffix}-${sanitizedName}`);
  },
});

const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    if (isAllowedImageMimeType(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only JPEG, PNG, GIF, WebP, and SVG are allowed.'));
    }
  },
  limits: IMAGE_UPLOAD_LIMITS,
});

const attachmentUpload = multer({
  storage,
  limits: FILE_UPLOAD_LIMITS,
});

function pipeRangedStream(
  req: Request,
  res: Response,
  asset: {
    contentType: string;
    size: number;
    range: { start: number; end: number; length: number } | null;
    stream: NodeJS.ReadableStream & { destroy: () => void };
  },
  options: {
    cacheControl: string;
    contentDisposition?: string;
    logLabel: string;
  },
) {
  res.setHeader('Content-Type', asset.contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', options.cacheControl);
  if (options.contentDisposition) {
    res.setHeader('Content-Disposition', options.contentDisposition);
  }

  if (asset.range) {
    res.status(206);
    res.setHeader('Content-Range', `bytes ${asset.range.start}-${asset.range.end}/${asset.size}`);
    res.setHeader('Content-Length', String(asset.range.length));
  } else {
    res.status(200);
    res.setHeader('Content-Length', String(asset.size));
  }

  if (req.method === 'HEAD') {
    asset.stream.destroy();
    res.end();
    return;
  }

  res.on('close', () => {
    asset.stream.destroy();
  });
  asset.stream.on('error', (error) => {
    console.error(`Error streaming ${options.logLabel}:`, error);
    if (!res.headersSent) {
      res.status(500).json({ error: `Error reading ${options.logLabel}` });
    } else {
      res.end();
    }
  });
  asset.stream.pipe(res);
}

/**
 * Stores chat image attachments in the global `~/.cloudcli/assets` folder and
 * returns their absolute paths for use in provider prompts and chat history.
 */
router.post('/images', createAssetUploadMiddleware(upload.array('images', IMAGE_UPLOAD_LIMITS.files), {
  kind: 'images', maxBytes: IMAGE_UPLOAD_LIMITS.fileSize, maxFiles: IMAGE_UPLOAD_LIMITS.files,
}), (req, res) => {
  const files = Array.isArray(req.files) ? req.files : [];
  if (files.length === 0) {
    return res.status(400).json({ error: 'No image files provided' });
  }

  res.json({ images: buildStoredImageRecords(files) });
});

/**
 * Stores provider-neutral chat attachments. Files of any MIME type are
 * accepted because providers inspect them as data through their file-reading
 * tools; uploads are capped at 20 files and 50MB per file.
 */
router.post('/files', createAssetUploadMiddleware(attachmentUpload.array('files', FILE_UPLOAD_LIMITS.files), {
  kind: 'files', maxBytes: FILE_UPLOAD_LIMITS.fileSize, maxFiles: FILE_UPLOAD_LIMITS.files,
}), (req, res) => {
  const files = Array.isArray(req.files) ? req.files : [];
  if (files.length === 0) {
    return res.status(400).json({ error: 'No files provided' });
  }

  res.json({ attachments: buildStoredAttachmentRecords(files) });
});

/**
 * Serves one stored image asset by filename. Only files directly inside the
 * global assets folder are reachable; traversal attempts resolve to null.
 */
router.get('/images/:filename', async (req, res) => {
  const asset = await openStoredAttachmentAsset(req.params.filename, req.headers.range);
  if (asset.status === 'invalid') {
    return res.status(400).json({ error: 'Invalid asset filename' });
  }
  if (asset.status === 'missing') {
    return res.status(404).json({ error: 'Asset not found' });
  }
  if (asset.status === 'unsatisfiable') {
    res.setHeader('Content-Range', `bytes */${asset.size}`);
    return res.status(416).end();
  }

  // Stored-XSS hardening: force SVGs to download when navigated directly.
  const contentDisposition = asset.contentType === 'image/svg+xml' ? 'attachment' : undefined;
  pipeRangedStream(req, res, asset, {
    cacheControl: 'private, max-age=300',
    contentDisposition,
    logLabel: 'image asset',
  });
});

/**
 * Downloads or inline-streams one stored attachment. Inline streaming (`?inline=1`)
 * is strictly limited to safe raster image, video, and audio MIME types so HTML
 * or SVG attachments can never execute scripts on the application origin.
 */
router.get('/files/:filename', async (req, res) => {
  const asset = await openStoredAttachmentAsset(req.params.filename, req.headers.range);
  if (asset.status === 'invalid') {
    return res.status(400).json({ error: 'Invalid asset filename' });
  }
  if (asset.status === 'missing') {
    return res.status(404).json({ error: 'Asset not found' });
  }
  if (asset.status === 'unsatisfiable') {
    res.setHeader('Content-Range', `bytes */${asset.size}`);
    return res.status(416).end();
  }

  const wantsInline = req.query.inline === '1' || req.query.inline === 'true';
  const safeFilename = req.params.filename.replace(/["\r\n]/g, '_');
  const contentDisposition = wantsInline && asset.isInlineSafeMedia
    ? undefined
    : `attachment; filename="${safeFilename}"`;

  pipeRangedStream(req, res, asset, {
    cacheControl: 'private, max-age=300',
    contentDisposition,
    logLabel: 'attachment asset',
  });
});

/**
 * Serves one read-only local image referenced in agent output (such as an
 * Antigravity `brain/` screenshot, `/tmp` preview, or workspace image) without
 * requiring an active project id.
 */
router.get('/local-image', async (req, res) => {
  const rawPath = typeof req.query.path === 'string' ? req.query.path : '';
  const projectPath = typeof req.query.projectPath === 'string' ? req.query.projectPath : undefined;
  if (!rawPath.trim()) {
    return res.status(400).json({ error: 'Image path is required' });
  }

  const asset = await openReadableLocalImage(rawPath, projectPath);
  if (asset.status === 'invalid') {
    return res.status(400).json({ error: 'Invalid image path or unsupported image type' });
  }
  if (asset.status === 'forbidden') {
    return res.status(403).json({ error: 'Access denied: image path outside allowed roots' });
  }
  if (asset.status === 'missing') {
    return res.status(404).json({ error: 'Image not found' });
  }

  res.setHeader('Content-Type', asset.contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  if (asset.contentType === 'image/svg+xml') {
    res.setHeader('Content-Disposition', 'attachment');
  }
  res.on('close', () => {
    asset.stream.destroy();
  });
  asset.stream.pipe(res);
  asset.stream.on('error', (error) => {
    console.error('Error streaming local image asset:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Error reading image' });
    }
  });
});

/**
 * Returns lightweight metadata for one local image, video, or audio file so
 * media cards can display exact size, format, and actionable missing/denied states.
 */
router.get('/local-media/meta', async (req, res) => {
  const rawPath = typeof req.query.path === 'string' ? req.query.path : '';
  const projectPath = typeof req.query.projectPath === 'string' ? req.query.projectPath : undefined;
  if (!rawPath.trim()) {
    return res.status(400).json({ error: 'Media path is required' });
  }

  const meta = await statReadableLocalMedia(rawPath, { projectPath });
  if (meta.status === 'invalid') {
    return res.status(400).json({ status: 'invalid', error: 'Invalid media path or unsupported media type' });
  }
  if (meta.status === 'forbidden') {
    return res.status(403).json({ status: 'forbidden', error: 'Access denied: media path outside allowed roots' });
  }
  if (meta.status === 'missing') {
    return res.status(404).json({ status: 'missing', error: 'Media file not found' });
  }

  res.setHeader('Cache-Control', 'no-store');
  res.json(meta);
});

/**
 * Streams one read-only local image, video, or audio file with HTTP `Range`
 * (`206 Partial Content`) support so `<video>` and `<audio>` playback and
 * scrubbing work natively inside chat transcripts and the lightbox.
 */
router.get('/local-media', async (req, res) => {
  const rawPath = typeof req.query.path === 'string' ? req.query.path : '';
  const projectPath = typeof req.query.projectPath === 'string' ? req.query.projectPath : undefined;
  const forceDownload = req.query.download === '1' || req.query.download === 'true';
  if (!rawPath.trim()) {
    return res.status(400).json({ error: 'Media path is required' });
  }

  const asset = await openReadableLocalMedia(rawPath, {
    projectPath,
    rangeHeader: req.headers.range,
  });
  if (asset.status === 'invalid') {
    return res.status(400).json({ error: 'Invalid media path or unsupported media type' });
  }
  if (asset.status === 'forbidden') {
    return res.status(403).json({ error: 'Access denied: media path outside allowed roots' });
  }
  if (asset.status === 'missing') {
    return res.status(404).json({ error: 'Media file not found' });
  }
  if (asset.status === 'unsatisfiable') {
    res.setHeader('Content-Range', `bytes */${asset.size}`);
    return res.status(416).end();
  }

  const safeName = asset.fileName.replace(/["\r\n]/g, '_');
  const contentDisposition = forceDownload
    ? `attachment; filename="${safeName}"`
    : asset.contentType === 'image/svg+xml'
      ? 'attachment'
      : undefined;

  pipeRangedStream(req, res, asset, {
    cacheControl: 'no-store',
    contentDisposition,
    logLabel: 'local media asset',
  });
});

/**
 * Reads one local `.html`/`.htm` artifact file as JSON UTF-8 text so the UI
 * can render it safely inside a sandboxed `srcDoc` iframe without serving active
 * HTML on the application origin.
 */
router.get('/local-html', async (req, res) => {
  const rawPath = typeof req.query.path === 'string' ? req.query.path : '';
  const projectPath = typeof req.query.projectPath === 'string' ? req.query.projectPath : undefined;
  if (!rawPath.trim()) {
    return res.status(400).json({ error: 'HTML file path is required' });
  }

  const html = await readReadableLocalHtml(rawPath, { projectPath });
  if (html.status === 'invalid') {
    return res.status(400).json({ error: 'Invalid HTML path or unsupported file type' });
  }
  if (html.status === 'forbidden') {
    return res.status(403).json({ error: 'Access denied: HTML path outside allowed roots' });
  }
  if (html.status === 'missing') {
    return res.status(404).json({ error: 'HTML file not found' });
  }
  if (html.status === 'too_large') {
    return res.status(413).json({ error: 'HTML file is too large for inline preview', size: html.size, maxBytes: html.maxBytes });
  }

  res.setHeader('Cache-Control', 'no-store');
  res.json(html);
});

export default router;
