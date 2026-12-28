/**
 * Pure markdown document helpers for the in-window Markdown Reader:
 * heading extraction with deterministic unique slugs (for TOC + #anchor jumps)
 * and relative path resolution for local `.md` / image links.
 */

export type MarkdownHeading = {
  id: string;
  level: number;
  text: string;
};

export type ResolvedDocumentLink = {
  path: string;
  line: number | null;
};

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const ATX_HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/;

/** Strips inline markdown formatting from a heading so TOC labels read cleanly. */
function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*_~]+/g, '')
    .replace(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[^<>]*)?\/?>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Converts a heading label into a URL-safe anchor slug supporting CJK and Latin text. */
export function slugifyHeading(text: string): string {
  const base = text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return base || 'section';
}

/** Extracts h1-h6 headings from markdown source while skipping fenced code blocks. */
export function extractMarkdownHeadings(content: string): MarkdownHeading[] {
  if (!content) {
    return [];
  }

  const headings: MarkdownHeading[] = [];
  const usedIds = new Map<string, number>();
  const lines = content.split(/\r?\n/);
  let openFenceMarker: string | null = null;
  let openFenceLen = 0;

  for (const line of lines) {
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!openFenceMarker) {
        openFenceMarker = marker;
        openFenceLen = len;
      } else if (marker === openFenceMarker && len >= openFenceLen && line.trim().replace(/^[`~]+/, '').trim() === '') {
        openFenceMarker = null;
        openFenceLen = 0;
      }
      continue;
    }

    if (openFenceMarker) {
      continue;
    }

    const match = ATX_HEADING_RE.exec(line);
    if (!match) {
      continue;
    }

    const level = match[1].length;
    const text = stripInlineMarkdown(match[2]);
    if (!text) {
      continue;
    }

    const baseSlug = slugifyHeading(text);
    const seen = usedIds.get(baseSlug) ?? 0;
    usedIds.set(baseSlug, seen + 1);
    const id = seen === 0 ? baseSlug : `${baseSlug}-${seen}`;

    headings.push({ id, level, text });
  }

  return headings;
}

/** Normalizes POSIX-like path segments (resolving `.` and `..`) without losing leading `/`. */
function normalizeSegments(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/');
  const isAbsolute = normalized.startsWith('/');
  const parts = normalized.split('/');
  const stack: string[] = [];

  for (const part of parts) {
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbsolute) {
        stack.push('..');
      }
      continue;
    }
    stack.push(part);
  }

  const joined = stack.join('/');
  return isAbsolute ? `/${joined}` : joined;
}

/** Joins a relative reference against the directory of `currentFilePath`. */
export function resolveRelativePath(currentFilePath: string | undefined, target: string): string {
  let cleaned = target.trim();
  if (cleaned.startsWith('file://')) {
    cleaned = cleaned.slice('file://'.length);
  }
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
    // Keep raw target if percent-encoding is partial or invalid.
  }

  if (cleaned.startsWith('/') || /^[A-Za-z]:[\\/]/.test(cleaned)) {
    return normalizeSegments(cleaned);
  }

  if (!currentFilePath) {
    return normalizeSegments(cleaned);
  }

  const baseNormalized = currentFilePath.replace(/\\/g, '/');
  const slashIndex = baseNormalized.lastIndexOf('/');
  if (slashIndex === -1) {
    return normalizeSegments(cleaned);
  }

  const baseDir = baseNormalized.slice(0, slashIndex);
  return normalizeSegments(`${baseDir}/${cleaned}`);
}

/**
 * Resolves a non-external markdown link href to a workspace/local file path
 * (with optional `:line` suffix) relative to the currently open document.
 */
export function resolveDocumentLink(
  href: string | undefined,
  currentFilePath: string | undefined,
): ResolvedDocumentLink | null {
  if (!href) {
    return null;
  }
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#') || /^(https?:|mailto:|tel:|data:|blob:)/i.test(trimmed)) {
    return null;
  }

  // Strip in-document `#fragment` from local `.md#section` links before resolving file path.
  const hashIndex = trimmed.indexOf('#');
  const withoutHash = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  if (!withoutHash) {
    return null;
  }

  const lineMatch = withoutHash.match(/:(\d+)(?::\d+)?$/);
  const line = lineMatch ? Number(lineMatch[1]) : null;
  const pathWithoutLine = lineMatch ? withoutHash.slice(0, -lineMatch[0].length) : withoutHash;

  if (!pathWithoutLine || (!/[\\/]/.test(pathWithoutLine) && !/\.[a-z0-9]+$/i.test(pathWithoutLine))) {
    return null;
  }

  return {
    path: resolveRelativePath(currentFilePath, pathWithoutLine),
    line,
  };
}
