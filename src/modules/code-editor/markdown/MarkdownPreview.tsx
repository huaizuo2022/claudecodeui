import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Components } from 'react-markdown';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { ImageOff, List, MessageSquareQuote, X } from 'lucide-react';

import { api } from '@/shared/api';
import {
  acquireCachedImageUrl,
  getCachedImageDimensions,
  invalidateCachedImageUrl,
  peekCachedImageUrl,
  rememberImageDimensions,
} from '@/shared/utils';
import { ImageLightbox } from '@/shared/ui';
import { usePaletteOps } from '@/modules/command-palette';
import MarkdownCodeBlock from '@/modules/code-editor/markdown/MarkdownCodeBlock';
import {
  extractMarkdownHeadings,
  resolveDocumentLink,
  resolveRelativePath,
  slugifyHeading,
} from '@/modules/code-editor/utils/markdownDocument';

type MarkdownPreviewProps = {
  content: string;
  /** Path of the currently open markdown file, used to resolve relative `.md` and image paths. */
  filePath?: string;
  /** Project identifier used to fetch relative workspace images through the authenticated file route. */
  projectId?: string | null;
};

type ReaderSelection = {
  text: string;
  top: number;
  left: number;
};

const isBrowserLoadableSrc = (src: string): boolean => /^(https?:|data:|blob:)/i.test(src);

const escapeAttrValue = (value: string): string => (
  typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&')
);

function childrenToPlainText(children: ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map(childrenToPlainText).join('');
  }
  if (children && typeof children === 'object' && 'props' in children) {
    return childrenToPlainText((children as { props?: { children?: ReactNode } }).props?.children);
  }
  return '';
}

function ReaderImage({
  src,
  alt,
  title,
  filePath,
  projectId,
}: {
  src?: string;
  alt?: string;
  title?: string;
  filePath?: string;
  projectId?: string | null;
}) {
  const source = src ?? '';
  const passthrough = isBrowserLoadableSrc(source);
  const resolvedPath = !passthrough && source ? resolveRelativePath(filePath, source) : source;
  const cacheKey = passthrough ? source : `${projectId ?? ''}:${resolvedPath}`;
  const syncCached = !passthrough && source ? peekCachedImageUrl(cacheKey) : null;

  // Holds the resolved blob URL or failure state; seeded synchronously from the LRU cache.
  const [loaded, setLoaded] = useState<{ key: string; url: string | null; failed: boolean } | null>(() => (
    syncCached ? { key: cacheKey, url: syncCached, failed: false } : null
  ));
  // Tracks whether the fullscreen image lightbox modal is currently open.
  const [expanded, setExpanded] = useState(false);
  // Tracks the cacheKey whose <img> failed at runtime so broken images degrade to an inline chip.
  const [brokenKey, setBrokenKey] = useState<string | null>(null);

  useEffect(() => {
    if (passthrough || !source) {
      return;
    }

    let cancelled = false;
    const handle = acquireCachedImageUrl(cacheKey, async (signal) => {
      let response: Response | null = null;
      if (projectId) {
        response = await api.readFileBlob(projectId, resolvedPath, { signal });
      }
      if ((!response || !response.ok) && api.assets?.localMedia) {
        response = await api.assets.localMedia(resolvedPath, { signal });
      }
      if (!response || !response.ok) {
        return null;
      }
      return response.blob();
    });

    if (handle.url) {
      setLoaded((prev) => (prev?.key === cacheKey && prev.url === handle.url && !prev.failed
        ? prev
        : { key: cacheKey, url: handle.url, failed: false }));
    } else {
      void handle.promise.then((url) => {
        if (cancelled) {
          return;
        }
        setLoaded(url ? { key: cacheKey, url, failed: false } : { key: cacheKey, url: null, failed: true });
      });
    }

    return () => {
      cancelled = true;
      handle.release();
    };
  }, [cacheKey, passthrough, projectId, resolvedPath, source]);

  if (!source) {
    return null;
  }

  const label = alt || title || source;
  const displayUrl = passthrough ? source : (syncCached ?? (loaded?.key === cacheKey ? loaded.url : null));
  const isFailed = (!passthrough && loaded?.key === cacheKey && loaded.failed) || brokenKey === cacheKey;
  const cachedDims = cacheKey ? getCachedImageDimensions(cacheKey) : null;

  if (isFailed) {
    return (
      <span
        className="my-1 inline-flex max-w-full items-center gap-1.5 rounded-md border border-border/60 bg-muted px-2 py-1 text-xs text-muted-foreground"
        title={source}
      >
        <ImageOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">{label}</span>
      </span>
    );
  }

  if (!displayUrl) {
    return (
      <span
        className="k-img-skeleton my-2 block max-w-md rounded-xl border border-border/50 bg-muted"
        style={cachedDims
          ? { aspectRatio: `${cachedDims.width} / ${cachedDims.height}`, maxHeight: '24rem' }
          : { height: '10rem' }}
      />
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setExpanded(true)}
        aria-label={label}
        style={cachedDims
          ? { aspectRatio: `${cachedDims.width} / ${cachedDims.height}`, maxHeight: '28rem' }
          : undefined}
        className="relative my-3 block max-w-full overflow-hidden rounded-xl border border-border/50 bg-muted/20 shadow-sm focus:outline-none focus:ring-2 focus:ring-primary/60"
      >
        <img
          src={displayUrl}
          alt={alt ?? ''}
          title={title}
          loading="lazy"
          decoding="async"
          width={cachedDims?.width}
          height={cachedDims?.height}
          onLoad={(event) => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            if (naturalWidth > 0 && naturalHeight > 0) {
              rememberImageDimensions(cacheKey, { width: naturalWidth, height: naturalHeight });
            }
          }}
          onError={() => {
            invalidateCachedImageUrl(cacheKey);
            setBrokenKey(cacheKey);
          }}
          className="block max-h-[28rem] max-w-full cursor-zoom-in object-contain"
        />
      </button>
      {expanded && <ImageLightbox src={displayUrl} alt={label} onClose={() => setExpanded(false)} />}
    </>
  );
}

/**
 * Used by the prd-editor module, and by CodeEditorSurface inside code-editor,
 * to render markdown documents in-window with TOC outline navigation, relative
 * `.md` link routing, anchor scrolling, zero-flicker workspace images, and
 * select-to-quote back into the active chat composer.
 */
export default function MarkdownPreview({ content, filePath, projectId = null }: MarkdownPreviewProps) {
  const { openFileInEditor, openDirectory, insertComposerText } = usePaletteOps();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);

  const headings = useMemo(() => extractMarkdownHeadings(content), [content]);
  const hasToc = headings.length >= 2;

  // Controls whether the collapsible document outline (TOC) drawer is visible.
  const [tocOpen, setTocOpen] = useState(false);
  // Tracks the currently active heading id for ScrollSpy highlighting inside the TOC.
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  // Tracks an active text selection inside the reader so the user can quote it into chat.
  const [selectionPopover, setSelectionPopover] = useState<ReaderSelection | null>(null);

  const remarkPlugins = useMemo(() => [remarkGfm, [remarkMath, { singleDollarTextMath: false }]] as any, []);
  const rehypePlugins = useMemo(() => [rehypeKatex], []);

  const scrollToHeadingId = useCallback((rawId: string) => {
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
    const decoded = (() => {
      try {
        return decodeURIComponent(rawId);
      } catch {
        return rawId;
      }
    })().trim();
    const target = container.querySelector<HTMLElement>(`[id="${escapeAttrValue(decoded)}"]`)
      ?? container.querySelector<HTMLElement>(`[id="${escapeAttrValue(slugifyHeading(decoded))}"]`);
    if (!target) {
      return;
    }
    setActiveHeadingId(target.id);
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  // ScrollSpy: keeps the active TOC heading synchronized as the user reads.
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !hasToc || !tocOpen) {
      return undefined;
    }

    let frameId = 0;
    const updateActive = () => {
      frameId = 0;
      const containerRect = container.getBoundingClientRect();
      let currentId = headings[0]?.id ?? null;
      for (const heading of headings) {
        const el = container.querySelector<HTMLElement>(`[id="${escapeAttrValue(heading.id)}"]`);
        if (!el) continue;
        const offsetTop = el.getBoundingClientRect().top - containerRect.top;
        if (offsetTop <= 56) {
          currentId = heading.id;
        } else {
          break;
        }
      }
      setActiveHeadingId(currentId);
    };

    const handleScroll = () => {
      if (!frameId) {
        frameId = requestAnimationFrame(updateActive);
      }
    };

    updateActive();
    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      if (frameId) {
        cancelAnimationFrame(frameId);
      }
    };
  }, [hasToc, headings, tocOpen]);

  // Select-to-quote listener: floats a compact "引用到会话" button above selected reader prose.
  const handleReaderPointerUp = useCallback(() => {
    const article = articleRef.current;
    const container = scrollContainerRef.current;
    if (!article || !container) {
      return;
    }
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setSelectionPopover(null);
      return;
    }
    const text = selection.toString().trim();
    if (!text) {
      setSelectionPopover(null);
      return;
    }
    const range = selection.getRangeAt(0);
    if (!article.contains(range.commonAncestorContainer)) {
      setSelectionPopover(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelectionPopover(null);
      return;
    }
    setSelectionPopover({
      text,
      top: Math.max(8, rect.top - containerRect.top + container.scrollTop - 38),
      left: Math.max(12, Math.min(containerRect.width - 140, rect.left - containerRect.left + rect.width / 2 - 56)),
    });
  }, []);

  const handleQuoteSelection = useCallback(() => {
    if (!selectionPopover) {
      return;
    }
    const fileLabel = filePath ? filePath.replace(/\\/g, '/').split('/').pop() : null;
    const quotedLines = selectionPopover.text
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
    const prefix = fileLabel ? `参考 \`${fileLabel}\`：\n` : '';
    insertComposerText(`${prefix}${quotedLines}\n\n`);
    window.getSelection()?.removeAllRanges();
    setSelectionPopover(null);
  }, [filePath, insertComposerText, selectionPopover]);

  const components = useMemo<Components>(() => {
    const usedIds = new Map<string, number>();
    const allocateHeadingId = (children: ReactNode): string => {
      const base = slugifyHeading(childrenToPlainText(children));
      const seen = usedIds.get(base) ?? 0;
      usedIds.set(base, seen + 1);
      return seen === 0 ? base : `${base}-${seen}`;
    };

    return {
      code: MarkdownCodeBlock,
      pre: ({ children }) => <>{children}</>,
      img: ({ src, alt, title }) => (
        <ReaderImage src={src} alt={alt} title={title} filePath={filePath} projectId={projectId} />
      ),
      h1: ({ children }) => (
        <h1 id={allocateHeadingId(children)} className="scroll-mt-6">
          {children}
        </h1>
      ),
      h2: ({ children }) => (
        <h2 id={allocateHeadingId(children)} className="scroll-mt-6">
          {children}
        </h2>
      ),
      h3: ({ children }) => (
        <h3 id={allocateHeadingId(children)} className="scroll-mt-6">
          {children}
        </h3>
      ),
      h4: ({ children }) => (
        <h4 id={allocateHeadingId(children)} className="scroll-mt-6">
          {children}
        </h4>
      ),
      blockquote: ({ children }) => (
        <blockquote className="my-2 border-l-2 border-border pl-4 italic text-muted-foreground">
          {children}
        </blockquote>
      ),
      a: ({ href, children }) => {
        if (href?.startsWith('#')) {
          return (
            <a
              href={href}
              className="cursor-pointer text-blue-600 hover:underline dark:text-blue-400"
              onClick={(event) => {
                event.preventDefault();
                scrollToHeadingId(href.slice(1));
              }}
            >
              {children}
            </a>
          );
        }

        const resolvedDoc = resolveDocumentLink(href, filePath);
        if (resolvedDoc) {
          return (
            <a
              href={href}
              className="cursor-pointer text-blue-600 hover:underline dark:text-blue-400"
              onClick={(event) => {
                event.preventDefault();
                if (resolvedDoc.path.endsWith('/')) {
                  openDirectory(resolvedDoc.path);
                  return;
                }
                openFileInEditor(resolvedDoc.path, resolvedDoc.line);
              }}
            >
              {children}
            </a>
          );
        }

        return (
          <a href={href} className="text-blue-600 hover:underline dark:text-blue-400" target="_blank" rel="noopener noreferrer">
            {children}
          </a>
        );
      },
      table: ({ children }) => (
        <div className="my-3 overflow-x-auto">
          <table className="min-w-full border-collapse text-sm">{children}</table>
        </div>
      ),
      thead: ({ children }) => <thead>{children}</thead>,
      th: ({ children }) => (
        <th className="border-b border-border px-3 py-2 text-left text-xs font-semibold text-muted-foreground first:pl-0">
          {children}
        </th>
      ),
      td: ({ children }) => (
        <td className="border-b border-border/60 px-3 py-2 align-top text-sm first:pl-0">
          {children}
        </td>
      ),
    };
  }, [filePath, openDirectory, openFileInEditor, projectId, scrollToHeadingId]);

  const minLevel = useMemo(
    () => headings.reduce((min, item) => Math.min(min, item.level), 6),
    [headings],
  );

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      {hasToc && (
        <div className="flex shrink-0 items-center justify-between border-b border-border/60 bg-muted/20 px-4 py-1.5">
          <button
            type="button"
            onClick={() => setTocOpen((prev) => !prev)}
            aria-expanded={tocOpen}
            className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium transition-colors ${
              tocOpen
                ? 'bg-primary/10 text-primary'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            <List className="h-3.5 w-3.5" aria-hidden="true" />
            <span>目录 ({headings.length})</span>
          </button>
          {filePath && (
            <span className="truncate text-[11px] text-muted-foreground/75">
              划选文本可引用到当前会话
            </span>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {hasToc && tocOpen && (
          <nav
            aria-label="Document outline"
            className="w-52 shrink-0 overflow-y-auto border-r border-border/60 bg-muted/15 px-2.5 py-3"
          >
            <div className="mb-2 flex items-center justify-between px-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                目录
              </span>
              <button
                type="button"
                onClick={() => setTocOpen(false)}
                aria-label="关闭目录"
                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <ul className="space-y-0.5">
              {headings.map((heading) => {
                const indent = Math.max(0, heading.level - minLevel);
                const isActive = activeHeadingId === heading.id;
                return (
                  <li key={heading.id}>
                    <button
                      type="button"
                      onClick={() => scrollToHeadingId(heading.id)}
                      style={{ paddingLeft: `${8 + indent * 12}px` }}
                      className={`block w-full truncate rounded-md py-1 pr-2 text-left text-xs transition-colors ${
                        isActive
                          ? 'bg-primary/10 font-medium text-primary'
                          : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground'
                      }`}
                      title={heading.text}
                    >
                      {heading.text}
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
        )}

        <div
          ref={scrollContainerRef}
          className="relative min-h-0 flex-1 overflow-y-auto"
          onPointerUp={handleReaderPointerUp}
        >
          <article
            ref={articleRef}
            className="prose prose-sm mx-auto max-w-3xl px-7 py-6 dark:prose-invert prose-headings:font-semibold prose-a:text-blue-600 prose-code:text-sm prose-pre:bg-transparent prose-img:rounded-xl dark:prose-a:text-blue-400"
          >
            <ReactMarkdown
              remarkPlugins={remarkPlugins}
              rehypePlugins={rehypePlugins}
              components={components}
            >
              {content}
            </ReactMarkdown>
          </article>

          {selectionPopover && (
            <div
              style={{ top: `${selectionPopover.top}px`, left: `${selectionPopover.left}px` }}
              className="absolute z-20 flex items-center gap-1 rounded-lg border border-border bg-popover px-1.5 py-1 shadow-lg"
            >
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={handleQuoteSelection}
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted"
              >
                <MessageSquareQuote className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span>引用到会话</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
