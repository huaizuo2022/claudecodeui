/**
 * Shared media classification, markdown media preprocessing, SVG luminance
 * detection, and single-playback coordination — adapted from Kettu's
 * local-images, local-media, grants, and markdown-impl renderer modules.
 */

export type MediaKind = 'image' | 'video' | 'audio';

export type ViewerMediaItem = {
  id: string;
  kind: 'image' | 'video';
  src: string;
  rawPath?: string;
  alt?: string;
  name?: string;
  mimeType?: string;
  size?: number;
  width?: number;
  height?: number;
  /** Live inline video element for seamless currentTime handoff on open/close. */
  sourceVideoEl?: HTMLVideoElement | null;
  /** Optional inline SVG markup so Copy can rasterize to PNG cleanly. */
  svgSource?: string;
};

export const LOCAL_MEDIA_URL_PREFIX = '/#local-media:';
export const LOCAL_FILE_URL_PREFIX = '/#local-file:';

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif)(?:[?#].*)?$/i;
const VIDEO_EXT_RE = /\.(?:mp4|m4v|webm|mov|mkv|ogv)(?:[?#].*)?$/i;
const AUDIO_EXT_RE = /\.(?:mp3|wav|m4a|aac|ogg|oga|opus|flac|weba)(?:[?#].*)?$/i;
const HTML_EXT_RE = /\.(?:html|htm)(?:[?#].*)?$/i;
const TRANSPARENT_IMAGE_EXT_RE = /\.(?:png|svg|webp|gif|avif|ico)(?:[?#].*)?$/i;

const SCHEME_RE = /^[a-z][a-z\d+.-]*:/i;
const WINDOWS_DRIVE_RE = /^[a-z]:[\\/]/i;
const FILE_URI_RE = /^file:/i;
const EXPLICIT_LOCAL_PREFIX_RE = /^(?:\/(?!\/)|~[\\/]|\.{1,2}[\\/]|[a-z]:[\\/]|file:)/i;

export function getMediaKindFromPath(rawPath: string | undefined, mimeType?: string): MediaKind | null {
  const mime = (mimeType || '').toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (!rawPath) return null;
  const trimmed = rawPath.trim();
  if (IMAGE_EXT_RE.test(trimmed)) return 'image';
  if (VIDEO_EXT_RE.test(trimmed)) return 'video';
  if (AUDIO_EXT_RE.test(trimmed)) return 'audio';
  return null;
}

export function isHtmlFilePath(rawPath: string | undefined): boolean {
  if (!rawPath) return false;
  return HTML_EXT_RE.test(rawPath.trim());
}

export function isTransparentImageCandidate(rawPath: string | undefined, mimeType?: string): boolean {
  const mime = (mimeType || '').toLowerCase();
  if (mime === 'image/png' || mime === 'image/svg+xml' || mime === 'image/webp' || mime === 'image/gif') {
    return true;
  }
  return Boolean(rawPath && TRANSPARENT_IMAGE_EXT_RE.test(rawPath));
}

export function isLocalPath(raw: string | undefined): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return false;
  if (/^(?:https?|data|blob|mailto|tel):/i.test(trimmed)) return false;
  if (FILE_URI_RE.test(trimmed) || WINDOWS_DRIVE_RE.test(trimmed)) return true;
  if (SCHEME_RE.test(trimmed)) return false;
  return true;
}

export function isExplicitLocalFileRef(raw: string | undefined): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\n')) return false;
  if (trimmed.startsWith('#') || trimmed.startsWith('//')) return false;
  if (/^(?:https?|data|blob|mailto|tel):/i.test(trimmed)) return false;
  if (SCHEME_RE.test(trimmed) && !WINDOWS_DRIVE_RE.test(trimmed) && !FILE_URI_RE.test(trimmed)) {
    return false;
  }
  return !/\s/.test(trimmed) || EXPLICIT_LOCAL_PREFIX_RE.test(trimmed);
}

export function encodeLocalMediaUrl(rawPath: string): string {
  return `${LOCAL_MEDIA_URL_PREFIX}${encodeURIComponent(rawPath)}`;
}

export function decodeLocalMediaUrl(href: string | undefined): string | null {
  if (!href || !href.startsWith(LOCAL_MEDIA_URL_PREFIX)) return null;
  try {
    return decodeURIComponent(href.slice(LOCAL_MEDIA_URL_PREFIX.length));
  } catch {
    return null;
  }
}

export function encodeLocalFileUrl(rawPath: string): string {
  return `${LOCAL_FILE_URL_PREFIX}${encodeURIComponent(rawPath)}`;
}

export function decodeLocalFileUrl(href: string | undefined): string | null {
  if (!href || !href.startsWith(LOCAL_FILE_URL_PREFIX)) return null;
  try {
    return decodeURIComponent(href.slice(LOCAL_FILE_URL_PREFIX.length));
  } catch {
    return null;
  }
}

export function normalizeDedupeKey(rawPath: string, projectPath?: string | null): string {
  let clean = rawPath.trim();
  if (FILE_URI_RE.test(clean)) {
    clean = clean.replace(/^file:\/\/(?:localhost)?/i, '');
  }
  try {
    if (clean.includes('%')) clean = decodeURIComponent(clean);
  } catch {
    // Keep original string if malformed percent encoding.
  }
  clean = clean.replace(/\\/g, '/').replace(/[?#].*$/, '');
  if (!clean.startsWith('/') && !clean.startsWith('~') && !WINDOWS_DRIVE_RE.test(clean) && projectPath) {
    const root = projectPath.replace(/\\/g, '/').replace(/\/+$/, '');
    clean = `${root}/${clean.replace(/^\.\//, '')}`;
  }
  const parts: string[] = [];
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..' && parts.length > 0 && parts[parts.length - 1] !== '..') {
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return (clean.startsWith('/') ? '/' : '') + parts.join('/');
}

export function fileNameFromPath(rawPath: string | undefined): string {
  if (!rawPath) return 'file';
  const cleaned = rawPath
    .replace(/^file:\/\/(?:localhost)?/i, '')
    .replace(/[?#].*$/, '')
    .replace(/\\/g, '/');
  try {
    const decoded = cleaned.includes('%') ? decodeURIComponent(cleaned) : cleaned;
    const base = decoded.split('/').filter(Boolean).pop();
    return base || decoded;
  } catch {
    const base = cleaned.split('/').filter(Boolean).pop();
    return base || cleaned;
  }
}

export function formatFileSize(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatMediaTime(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Splits markdown into prose vs fenced/inline code spans so preprocessing
 * (wrapping spaced local image/video paths, converting standalone HTML media
 * tags, and auto-fencing raw `<svg>`) never mutates code examples.
 */
function transformMarkdownOutsideCode(source: string, transformProse: (chunk: string) => string): string {
  if (!source) return source;
  const lines = source.split('\n');
  const out: string[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let proseBuf: string[] = [];

  const flushProse = () => {
    if (proseBuf.length === 0) return;
    const block = proseBuf.join('\n');
    proseBuf = [];
    // Also skip inline backtick code spans inside prose
    let result = '';
    let i = 0;
    let plainStart = 0;
    while (i < block.length) {
      if (block[i] === '`') {
        let ticks = 0;
        while (i + ticks < block.length && block[i + ticks] === '`') ticks += 1;
        const closeIdx = block.indexOf('`'.repeat(ticks), i + ticks);
        if (closeIdx !== -1) {
          result += transformProse(block.slice(plainStart, i));
          result += block.slice(i, closeIdx + ticks);
          i = closeIdx + ticks;
          plainStart = i;
          continue;
        }
        i += ticks;
        continue;
      }
      i += 1;
    }
    result += transformProse(block.slice(plainStart));
    out.push(result);
  };

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!inFence) {
      const m = /^(`{3,}|~{3,})/.exec(trimmed);
      if (m) {
        flushProse();
        inFence = true;
        fenceChar = m[1][0];
        fenceLen = m[1].length;
        out.push(line);
        continue;
      }
      proseBuf.push(line);
    } else {
      out.push(line);
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(trimmed)) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
    }
  }
  flushProse();
  return out.join('\n');
}

/**
 * Rewrites:
 * 1. `![alt](/path with spaces/foo.png)` -> `![alt](</path with spaces/foo.png>)`
 * 2. Standalone HTML `<img src="...">`, `<video src="...">`, `<audio src="...">`
 *    into markdown image syntax so our safe React renderer displays them cleanly.
 * 3. Raw inline `<svg ...>...</svg>` blocks outside code fences into ` ```svg `
 *    fences so they render through HtmlPreviewCard (with streaming protection).
 */
export function preprocessMarkdownContent(markdown: string): string {
  if (!markdown) return markdown;

  return transformMarkdownOutsideCode(markdown, (prose) => {
    let next = prose;

    // 1. Auto-fence raw standalone <svg ...>...</svg>
    if (next.includes('<svg')) {
      next = next.replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, (match) => {
        return `\n\`\`\`svg\n${match.trim()}\n\`\`\`\n`;
      });
    }

    // 2. Convert standalone <img ...>, <video ...>, <audio ...> tags to safe markdown media
    if (/<(?:img|video|audio)\b/i.test(next)) {
      next = next.replace(
        /<img\b([^>]*?)\/?>(?:<\/img>)?/gi,
        (full, attrs: string) => {
          const srcMatch = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs);
          const src = srcMatch ? (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '').trim() : '';
          if (!src) return full;
          const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
          const alt = (altMatch ? (altMatch[1] ?? altMatch[2] ?? '') : '').replace(/[\[\]]/g, '');
          const wrappedSrc = /\s/.test(src) ? `<${src}>` : src;
          return `![${alt}](${wrappedSrc})`;
        },
      );
      next = next.replace(
        /<(?:video|audio)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:video|audio)>)/gi,
        (full, attrs: string, inner: string | undefined) => {
          const directSrc = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs);
          const nestedSrc = inner ? /<source\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(inner) : null;
          const src = (
            directSrc
              ? (directSrc[1] ?? directSrc[2] ?? directSrc[3] ?? '')
              : nestedSrc
                ? (nestedSrc[1] ?? nestedSrc[2] ?? nestedSrc[3] ?? '')
                : ''
          ).trim();
          if (!src) return full;
          const titleMatch = /\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
          const label = (titleMatch ? (titleMatch[1] ?? titleMatch[2] ?? '') : fileNameFromPath(src)).replace(/[\[\]]/g, '');
          const wrappedSrc = /\s/.test(src) ? `<${src}>` : src;
          return `\n![${label}](${wrappedSrc})\n`;
        },
      );
    }

    // 3. Wrap unbracketed local image/video/audio destinations containing spaces:
    //    ![alt](/Users/me/My Shots/demo 01.png) -> ![alt](</Users/me/My Shots/demo 01.png>)
    next = next.replace(
      /!\[([^\]]*)\]\(([^)<>\r\n]+)\)/g,
      (full, alt: string, dest: string) => {
        const trimmed = dest.trim();
        if (!trimmed || trimmed.startsWith('<')) return full;
        if (/^(?:https?|data|blob):/i.test(trimmed)) return full;
        // Separate optional trailing title `"..."` if present
        const titleMatch = /^(.*?\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif|mp4|m4v|webm|mov|mkv|ogv|mp3|wav|m4a|aac|ogg|oga|opus|flac|weba))(\s+"[^"]*")?$/i.exec(trimmed);
        if (!titleMatch) return full;
        const pathPart = titleMatch[1].trim();
        const titlePart = titleMatch[2] ?? '';
        if (!/\s/.test(pathPart)) return full;
        return `![${alt}](<${pathPart}>${titlePart})`;
      },
    );

    return next;
  });
}

/**
 * Checks whether the final fenced code block in a streaming markdown string is
 * still open (no closing fence yet) so HTML/SVG/Mermaid blocks don't flash or
 * reload iframes mid-stream.
 */
export function hasUnclosedTrailingCodeFence(markdown: string): boolean {
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  for (const line of markdown.split('\n')) {
    const trimmed = line.trimStart();
    if (!inFence) {
      const m = /^(`{3,}|~{3,})/.exec(trimmed);
      if (m) {
        inFence = true;
        fenceChar = m[1][0];
        fenceLen = m[1].length;
      }
    } else {
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(trimmed)) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
    }
  }
  return inFence;
}

/**
 * Inspects SVG source ink luminance (adapted from Kettu's `VL` in markdown-impl)
 * to decide whether a transparent SVG with dark strokes/fills needs a light paper
 * card background when rendered in dark mode.
 */
export function svgNeedsLightPaper(svgCode: string): boolean {
  const cleaned = svgCode.replace(/<!--[\s\S]*?-->/g, '');
  // If root <svg> already paints an explicit background color/rect, trust its own canvas.
  if (/<svg\b[^>]*style="[^"]*background/i.test(cleaned)) {
    return false;
  }
  const hasFullBgRect = /<rect\b[^>]*width\s*=\s*["']100%["'][^>]*fill\s*=\s*["'](?!none|transparent)/i.test(cleaned);
  if (hasFullBgRect) {
    return false;
  }

  const colors: string[] = [];
  const attrRe = /\b(?:fill|stroke)\s*=\s*["']([^"']+)["']/gi;
  for (const m of cleaned.matchAll(attrRe)) {
    colors.push(m[1].trim().toLowerCase());
  }
  const styleColorRe = /\b(?:fill|stroke|color)\s*:\s*([^;}"']+)/gi;
  for (const m of cleaned.matchAll(styleColorRe)) {
    colors.push(m[1].trim().toLowerCase());
  }

  if (colors.length === 0) {
    // Default SVG fill in browsers is black (#000) when omitted.
    return true;
  }

  let darkCount = 0;
  let lightCount = 0;
  for (const c of colors) {
    if (!c || c === 'none' || c === 'transparent' || c === 'currentcolor' || c.startsWith('url(')) {
      continue;
    }
    const lum = estimateCssColorLuminance(c);
    if (lum === null) continue;
    if (lum < 0.32) darkCount += 1;
    else if (lum > 0.65) lightCount += 1;
  }
  return darkCount > 0 && darkCount >= lightCount;
}

function estimateCssColorLuminance(color: string): number | null {
  if (color === 'black') return 0;
  if (color === 'white') return 1;
  const hex3 = /^#([0-9a-f]{3})$/i.exec(color);
  if (hex3) {
    const [r, g, b] = hex3[1].split('').map((ch) => parseInt(ch + ch, 16) / 255);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const hex6 = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
  if (hex6) {
    const h = hex6[1];
    const r = parseInt(h.slice(0, 2), 16) / 255;
    const g = parseInt(h.slice(2, 4), 16) / 255;
    const b = parseInt(h.slice(4, 6), 16) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(color);
  if (rgb) {
    const r = Number(rgb[1]) / 255;
    const g = Number(rgb[2]) / 255;
    const b = Number(rgb[3]) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  return null;
}

/**
 * Global single-playback coordinator (ported from Kettu's `Z` in local-media):
 * ensures only one `<video>` or `<audio>` element plays at a time across the
 * entire chat window.
 */
let singlePlaybackInstalled = false;

export function ensureSingleMediaPlayback(): void {
  if (singlePlaybackInstalled || typeof document === 'undefined') return;
  singlePlaybackInstalled = true;
  document.addEventListener(
    'play',
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLMediaElement)) return;
      document.querySelectorAll('video, audio').forEach((node) => {
        if (node !== target && node instanceof HTMLMediaElement && !node.paused) {
          node.pause();
        }
      });
    },
    true,
  );
}

/**
 * Copies an image URL or inline SVG source to the system clipboard as PNG
 * (rasterizing WebP/SVG/JPEG through an offscreen canvas when needed, matching
 * Kettu's `media-viewer` copy handler).
 */
export async function copyImageToClipboard(src: string, svgSource?: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.write) {
    return false;
  }

  let blob: Blob;
  if (svgSource) {
    const svgBlob = new Blob([svgSource], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    try {
      blob = await rasterizeImageUrlToPng(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  } else {
    const res = await fetch(src);
    if (!res.ok) return false;
    const fetched = await res.blob();
    if (fetched.type === 'image/png') {
      blob = fetched;
    } else {
      const objUrl = URL.createObjectURL(fetched);
      try {
        blob = await rasterizeImageUrlToPng(objUrl);
      } finally {
        URL.revokeObjectURL(objUrl);
      }
    }
  }

  const ClipboardItemCtor = window.ClipboardItem;
  if (!ClipboardItemCtor) return false;
  await navigator.clipboard.write([new ClipboardItemCtor({ 'image/png': blob })]);
  return true;
}

function rasterizeImageUrlToPng(url: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const w = img.naturalWidth || img.width || 1024;
      const h = img.naturalHeight || img.height || 768;
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas context unavailable'));
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      canvas.toBlob((out) => {
        if (out) resolve(out);
        else reject(new Error('Failed to encode PNG'));
      }, 'image/png');
    };
    img.onerror = () => reject(new Error('Failed to load image for clipboard copy'));
    img.src = url;
  });
}

/**
 * Triggers a browser download for a URL or in-memory text content.
 */
export function triggerDownload(urlOrContent: string, filename: string, mimeType?: string): void {
  const a = document.createElement('a');
  if (mimeType) {
    const blob = new Blob([urlOrContent], { type: mimeType });
    const objUrl = URL.createObjectURL(blob);
    a.href = objUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
  } else {
    a.href = urlOrContent;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
}
