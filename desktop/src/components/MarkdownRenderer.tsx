import 'katex/dist/katex.min.css';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  Info,
  Lightbulb,
  Loader2,
  Maximize2,
  ShieldAlert,
  WrapText,
} from 'lucide-react';
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { PrismAsyncLight as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';

import { HtmlPreviewCard, LocalHtmlFileCard } from '@desktop/components/HtmlPreviewCard';
import {
  LocalAudioCard,
  LocalImageCard,
  LocalImageGrid,
  LocalVideoCard,
  type LocalImageGridItem,
  type MediaOpenHandler,
} from '@desktop/components/LocalMedia';
import {
  decodeLocalFileUrl,
  decodeLocalMediaUrl,
  encodeLocalFileUrl,
  encodeLocalMediaUrl,
  fileNameFromPath,
  getMediaKindFromPath,
  hasUnclosedTrailingCodeFence,
  isExplicitLocalFileRef,
  isHtmlFilePath,
  isLocalPath,
  normalizeDedupeKey,
  preprocessMarkdownContent,
  triggerDownload,
} from '@desktop/lib/mediaUtils';
import type { AirhelmDesktopIPC } from '@desktop/lib/types';

function getDesktopIPC(): AirhelmDesktopIPC | undefined {
  return (window as unknown as { airhelmDesktop?: AirhelmDesktopIPC }).airhelmDesktop;
}

type MdastNode = {
  type?: string;
  url?: string;
  children?: MdastNode[];
};

type HastNode = {
  type?: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  position?: {
    start?: { line?: number; offset?: number };
    end?: { line?: number; offset?: number };
  };
};

/**
 * Remark plugin (ported from Kettu's `S` & `kt`): rewrites local image/media
 * and local file link URLs into safe internal prefixes (`/#local-media:...` and
 * `/#local-file:...`) before ReactMarkdown's URL sanitizer runs, so `file://`,
 * `~/`, `/abs`, `./rel`, and Windows drive paths are never stripped.
 */
function remarkLocalMediaAndFiles() {
  return (tree: MdastNode) => {
    const visit = (node: MdastNode) => {
      if (node.type === 'image' && typeof node.url === 'string' && isLocalPath(node.url)) {
        node.url = encodeLocalMediaUrl(node.url);
      } else if (node.type === 'link' && typeof node.url === 'string' && isLocalPath(node.url)) {
        node.url = encodeLocalFileUrl(node.url);
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) visit(child);
      }
    };
    visit(tree);
  };
}

/** Per-message deduplication context so extracted media references never duplicate explicit markdown media. */
const MessageMediaClaimContext = createContext<Set<string> | null>(null);

function hastTextContent(node: HastNode | undefined): string {
  if (!node) return '';
  if (node.type === 'text') return node.value ?? '';
  if (!Array.isArray(node.children)) return '';
  return node.children.map(hastTextContent).join('');
}

const BLOCK_BOUNDARY_TAGS = new Set(['p', 'li', 'ul', 'ol', 'table', 'pre', 'blockquote']);

type ExtractedRef = {
  rawPath: string;
  kind: 'image' | 'video' | 'audio' | 'html';
};

/**
 * Scans a paragraph, list item, or table AST node for referenced local media
 * (`<a>` links and inline `<code>` spans) — matching Kettu's `Wt` extractor.
 * Also stitches directory + filename pairs (e.g., `` `/tmp/out/` `` + `` `demo.mp4` ``).
 */
function extractLocalRefsFromBlock(node: HastNode | undefined, projectPath?: string | null): ExtractedRef[] {
  if (!node) return [];
  const found: ExtractedRef[] = [];
  const seenLocal = new Set<string>();
  let lastDir: string | null = null;

  const pushCandidate = (candidate: string) => {
    const trimmed = candidate.trim().replace(/^['"`(]+|['"`),.;:!?]+$/g, '');
    if (!trimmed || !isExplicitLocalFileRef(trimmed)) return;

    // Require an explicit path separator, scheme, or known project context for bare filenames
    const hasPathHint =
      /[/\\]/.test(trimmed) || /^file:/i.test(trimmed) || /^~/.test(trimmed) || Boolean(projectPath);
    if (!hasPathHint) return;

    const mediaKind = getMediaKindFromPath(trimmed);
    const htmlMatch = !mediaKind && isHtmlFilePath(trimmed);
    if (!mediaKind && !htmlMatch) return;

    // For relative bare filenames (no slash), require projectPath or a remembered directory prefix
    if (!/[/\\]/.test(trimmed) && !/^file:/i.test(trimmed)) {
      if (lastDir) {
        pushCandidate(`${lastDir}${trimmed}`);
        return;
      }
      if (!projectPath) return;
    }

    const key = normalizeDedupeKey(trimmed, projectPath);
    if (seenLocal.has(key)) return;
    seenLocal.add(key);
    found.push({ rawPath: trimmed, kind: mediaKind ?? 'html' });
  };

  const PLAIN_TEXT_LOCAL_PATH_RE =
    /(?:^|[\s:：,，;；(（[【"'`])((?:file:\/\/[^\s<>()"'`]+|(?:\/|~\/)[^\s<>()"'`]+\.(?:png|jpe?g|gif|webp|svg|bmp|avif|mp4|m4v|webm|mov|mkv|ogv|mp3|wav|m4a|aac|ogg|oga|opus|flac|weba|html|htm)))(?=$|[\s,，.。;；)）\]】"'`!?！？])/gi;

  const walk = (cur: HastNode, isRoot: boolean) => {
    if (cur.type === 'text') {
      const value = cur.value ?? '';
      if (value.includes('/') || value.includes('file:')) {
        for (const m of value.matchAll(PLAIN_TEXT_LOCAL_PATH_RE)) {
          const matched = m[1];
          // Avoid false positives on URL paths like https://example.com/a.png
          if (!matched) continue;
          const fullStart = m.index ?? 0;
          const prefix = value.slice(Math.max(0, fullStart - 8), fullStart + 2);
          if (/https?:\/?$/i.test(prefix)) continue;
          pushCandidate(matched);
        }
      }
      return;
    }
    if (cur.type !== 'element') return;
    const tag = cur.tagName ?? '';
    if (!isRoot && BLOCK_BOUNDARY_TAGS.has(tag)) return;
    if (tag === 'img') return;

    if (tag === 'code') {
      const text = hastTextContent(cur).trim();
      if (text.length >= 2 && /[/\\]$/.test(text) && !/^file:/i.test(text) && isExplicitLocalFileRef(text)) {
        lastDir = text;
        return;
      }
      pushCandidate(text);
      return;
    }

    if (tag === 'a') {
      const href = typeof cur.properties?.href === 'string' ? cur.properties.href : '';
      const decoded = decodeLocalFileUrl(href);
      if (decoded) {
        pushCandidate(decoded);
      }
      return;
    }

    if (Array.isArray(cur.children)) {
      for (const child of cur.children) walk(child, false);
    }
  };

  walk(node, true);
  return found;
}

/**
 * Checks whether a `<p>` node consists strictly of 2+ image elements (separated
 * only by whitespace or `<br>`), so we can render Kettu's 3-column thumbnail grid.
 */
function extractPureImageParagraph(node: HastNode | undefined): LocalImageGridItem[] | null {
  if (!node || !Array.isArray(node.children)) return null;
  const images: LocalImageGridItem[] = [];

  for (const child of node.children) {
    if (child.type === 'text') {
      if ((child.value ?? '').trim() === '') continue;
      return null;
    }
    if (child.type === 'element' && child.tagName === 'br') {
      continue;
    }
    if (child.type === 'element' && child.tagName === 'img') {
      const rawSrc = typeof child.properties?.src === 'string' ? child.properties.src : '';
      const decodedLocal = decodeLocalMediaUrl(rawSrc);
      const mediaKind = getMediaKindFromPath(decodedLocal || rawSrc);
      if (mediaKind && mediaKind !== 'image') return null;
      const alt = typeof child.properties?.alt === 'string' ? child.properties.alt : undefined;
      images.push({
        src: decodedLocal ? '' : rawSrc,
        rawPath: decodedLocal ?? undefined,
        alt,
      });
      continue;
    }
    return null;
  }

  return images.length >= 2 ? images : null;
}

/**
 * Normalizes `\[...\]` and `\(...\)` LaTeX math delimiters outside fenced/inline
 * code spans into `$$...$$` and `$...$` so `remark-math` + `rehype-katex` renders them.
 */
function normalizeMathDelimiters(markdown: string): string {
  if (!markdown.includes('\\(') && !markdown.includes('\\[')) return markdown;
  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg;
      return seg
        .replace(/\\\[([\s\S]+?)\\\]/g, (_m, expr: string) => `\n$$\n${expr.trim()}\n$$\n`)
        .replace(/\\\(([^()\n]+?(?:\([^()\n]*\)[^()\n]*)*)\\\)/g, (_m, expr: string) => `$${expr.trim()}$`);
    })
    .join('');
}

function parseCodeHeaderMeta(
  className: string | undefined,
  metaStr: string | undefined,
): { lang: string; file: { folder: string; name: string } | null } {
  const rawClass = className || '';
  const langMatch = /language-([^\s]+)/.exec(rawClass);
  const rawToken = langMatch?.[1] ?? '';
  let lang = rawToken;
  let filePath = '';

  if (rawToken.includes(':')) {
    const colonIdx = rawToken.indexOf(':');
    lang = rawToken.slice(0, colonIdx);
    filePath = rawToken.slice(colonIdx + 1);
  }

  if (!filePath && metaStr) {
    const titleMatch = /(?:title|file|path)=["']?([^\s"']+)["']?/i.exec(metaStr);
    if (titleMatch?.[1]) {
      filePath = titleMatch[1];
    }
  }

  lang = lang.replace(/[^a-zA-Z0-9_+-]/g, '').toLowerCase();
  if (!filePath) return { lang, file: null };

  const norm = filePath.replace(/\\/g, '/');
  const slash = norm.lastIndexOf('/');
  return {
    lang,
    file: slash >= 0 ? { folder: norm.slice(0, slash + 1), name: norm.slice(slash + 1) } : { folder: '', name: norm },
  };
}

/** Collapsible code block matching Kettu 0.1.108 `thread.code` header + Prism highlighting. */
const COLLAPSE_LINE_THRESHOLD = 22;

function useIsDarkTheme(): boolean {
  const [dark, setDark] = useState(
    () => typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark',
  );
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(() => {
      setDark(document.documentElement.getAttribute('data-theme') === 'dark');
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

function CodeBlock({
  code,
  lang,
  file,
  streaming,
}: {
  code: string;
  lang: string;
  file?: { folder: string; name: string } | null;
  streaming?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const isDark = useIsDarkTheme();
  const lineCount = useMemo(() => code.split('\n').length, [code]);
  const isLong = lineCount > COLLAPSE_LINE_THRESHOLD;
  const [collapsed, setCollapsed] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const canHighlight = Boolean(lang && lang !== 'text' && lang !== 'plaintext' && !streaming && code.length < 40_000);

  return (
    <div className="k-codeblock" data-wrapped={wrapped ? 'true' : undefined}>
      <div className="k-codeblock__bar">
        {file ? (
          <span className="k-codeblock__file" title={`${file.folder}${file.name}`}>
            {file.folder && <span className="k-codeblock__folder">{file.folder}</span>}
            {file.name}
          </span>
        ) : null}
        <span className="k-codeblock__lang">
          {lang || 'text'}
          {lineCount > 1 && <span className="k-codeblock__lines"> · {lineCount} 行</span>}
        </span>
        <div style={{ flex: 1 }} />
        <div className="k-codeblock__actions">
          <button
            type="button"
            className="k-codeblock__btn"
            aria-pressed={wrapped}
            onClick={() => setWrapped((w) => !w)}
            title={wrapped ? '关闭自动换行' : '开启自动换行'}
          >
            <WrapText size={13} />
          </button>
          {isLong && (
            <button
              type="button"
              className="k-codeblock__btn"
              onClick={() => setCollapsed((c) => !c)}
              title={collapsed ? '展开全部代码' : '折叠代码'}
            >
              {collapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
            </button>
          )}
          <button type="button" className="k-codeblock__btn" onClick={handleCopy} title={copied ? '已复制' : '复制代码'}>
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </button>
        </div>
      </div>
      {!collapsed &&
        (canHighlight ? (
          <SyntaxHighlighter
            language={lang}
            style={isDark ? oneDark : oneLight}
            PreTag="pre"
            wrapLongLines={wrapped}
            customStyle={{
              margin: 0,
              padding: '12px 14px',
              background: 'transparent',
              fontSize: '12.5px',
              lineHeight: 1.6,
              fontFamily: 'var(--font-mono)',
              overflowX: wrapped ? 'hidden' : 'auto',
            }}
            codeTagProps={{
              style: {
                fontFamily: 'var(--font-mono)',
                background: 'transparent',
                whiteSpace: wrapped ? 'pre-wrap' : 'pre',
                wordBreak: wrapped ? 'break-word' : 'normal',
              },
            }}
          >
            {code}
          </SyntaxHighlighter>
        ) : (
          <pre className="k-codeblock__pre">
            <code>{code}</code>
          </pre>
        ))}
    </div>
  );
}

/** Lazy Mermaid renderer with streaming protection, Preview/Source toggle, and Lightbox support. */
let mermaidInitialized = false;
let mermaidSeq = 0;

function MermaidBlock({
  code,
  isStreamingIncomplete,
  onOpenMedia,
}: {
  code: string;
  isStreamingIncomplete: boolean;
  onOpenMedia?: MediaOpenHandler;
}) {
  const [view, setView] = useState<'preview' | 'code'>('preview');
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [hostDark, setHostDark] = useState(() => document.documentElement.dataset.theme === 'dark');

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setHostDark(document.documentElement.dataset.theme === 'dark');
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (isStreamingIncomplete || view !== 'preview') return;
    let cancelled = false;
    setError(null);

    void import('mermaid')
      .then(async (mod) => {
        const mermaid = mod.default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: hostDark ? 'dark' : 'default',
          fontFamily: 'var(--font-sans)',
        });
        mermaidInitialized = true;
        const id = `k-mmd-${++mermaidSeq}`;
        const rendered = await mermaid.render(id, code.trim());
        if (!cancelled) setSvg(rendered.svg);
      })
      .catch((err) => {
        if (!cancelled) {
          setSvg(null);
          setError(err instanceof Error ? err.message : 'Mermaid 语法解析失败');
        }
      });

    return () => {
      cancelled = true;
      void mermaidInitialized;
    };
  }, [code, hostDark, isStreamingIncomplete, view]);

  if (isStreamingIncomplete) {
    return (
      <div className="k-artifact k-artifact--streaming">
        <div className="k-artifact__bar">
          <span className="k-artifact__title">
            <Loader2 size={12.5} className="k-spin" style={{ color: 'var(--accent)' }} />
            <span>正在绘制 Mermaid 图表…</span>
          </span>
        </div>
      </div>
    );
  }

  const handleOpenLightbox = () => {
    if (!svg || !onOpenMedia) return;
    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    onOpenMedia({
      id: `mermaid:${code.slice(0, 48)}`,
      kind: 'image',
      src: dataUrl,
      name: 'mermaid-diagram.svg',
      alt: 'Mermaid 图表',
      mimeType: 'image/svg+xml',
      svgSource: svg,
    });
  };

  return (
    <div className="k-artifact">
      <div className="k-artifact__bar">
        <span className="k-artifact__title">
          <FileCode2 size={13} style={{ color: 'var(--accent)' }} />
          <span>Mermaid 图表</span>
        </span>
        <div className="k-artifact__controls">
          <div className="k-artifact__seg" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={view === 'preview'}
              className="k-artifact__seg-btn"
              onClick={() => setView('preview')}
            >
              <Eye size={11.5} /> 图表
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'code'}
              className="k-artifact__seg-btn"
              onClick={() => setView('code')}
            >
              <Code2 size={11.5} /> 源码
            </button>
          </div>
          <button
            type="button"
            className="k-artifact__tool"
            onClick={() => {
              void navigator.clipboard.writeText(code).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              });
            }}
            title="复制 Mermaid 源码"
          >
            {copied ? <Check size={12.5} /> : <Copy size={12.5} />}
          </button>
          {svg && onOpenMedia && (
            <button
              type="button"
              className="k-artifact__tool"
              onClick={handleOpenLightbox}
              title="放大查看图表"
            >
              <Maximize2 size={12.5} />
            </button>
          )}
        </div>
      </div>

      {view === 'preview' && !error ? (
        <div
          className="k-mermaid-canvas"
          onClick={handleOpenLightbox}
          title={onOpenMedia ? '点击放大查看' : undefined}
        >
          {svg ? (
            <div className="k-mermaid-canvas__svg" dangerouslySetInnerHTML={{ __html: svg }} />
          ) : (
            <div className="k-mermaid-canvas__loading">
              <Loader2 size={14} className="k-spin" /> 渲染图表中…
            </div>
          )}
        </div>
      ) : (
        <>
          {error && (
            <div className="k-mermaid-err">
              图表渲染失败：{error}（已回退显示源码）
            </div>
          )}
          <pre className="k-artifact__code">
            <code>{code}</code>
          </pre>
        </>
      )}
    </div>
  );
}

/** Smart Table wrapper with Copy Markdown and Download CSV actions (Kettu `lz`/`cz`). */
function SmartTable({ children }: { children?: ReactNode }) {
  const tableRef = useRef<HTMLTableElement | null>(null);
  const [copied, setCopied] = useState(false);

  const extractRows = (): string[][] => {
    const table = tableRef.current;
    if (!table) return [];
    const rows: string[][] = [];
    table.querySelectorAll('tr').forEach((tr) => {
      const cells: string[] = [];
      tr.querySelectorAll('th, td').forEach((cell) => {
        cells.push((cell.textContent ?? '').replace(/\s+/g, ' ').trim());
      });
      if (cells.length > 0) rows.push(cells);
    });
    return rows;
  };

  const handleCopyMarkdown = () => {
    const rows = extractRows();
    if (rows.length === 0) return;
    const esc = (v: string) => v.replace(/\|/g, '\\|');
    const header = `| ${rows[0].map(esc).join(' | ')} |`;
    const sep = `| ${rows[0].map(() => '---').join(' | ')} |`;
    const body = rows.slice(1).map((r) => `| ${r.map(esc).join(' | ')} |`);
    const md = [header, sep, ...body].join('\n');
    void navigator.clipboard.writeText(md).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const handleDownloadCsv = () => {
    const rows = extractRows();
    if (rows.length === 0) return;
    const csvCell = (v: string) =>
      /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    const csv = rows.map((r) => r.map(csvCell).join(',')).join('\n');
    triggerDownload(`\uFEFF${csv}`, 'table.csv', 'text/csv;charset=utf-8');
  };

  return (
    <div className="k-table-wrap">
      <div className="k-table-wrap__tools">
        <button type="button" className="k-table-wrap__btn" onClick={handleCopyMarkdown} title="复制为 Markdown 表格">
          {copied ? <Check size={11.5} /> : <Copy size={11.5} />}
          <span>{copied ? '已复制' : 'Markdown'}</span>
        </button>
        <button type="button" className="k-table-wrap__btn" onClick={handleDownloadCsv} title="导出 CSV">
          <Download size={11.5} />
          <span>CSV</span>
        </button>
      </div>
      <div className="k-table-wrap__scroll">
        <table ref={tableRef}>{children}</table>
      </div>
    </div>
  );
}

/** Renders deduplicated inline media & local HTML blocks extracted from text links / code tokens. */
function ExtractedLocalRefsStrip({
  refs,
  projectPath,
  onOpenMedia,
}: {
  refs: ExtractedRef[];
  projectPath?: string | null;
  onOpenMedia?: MediaOpenHandler;
}) {
  if (refs.length === 0) return null;

  const images = refs.filter((r) => r.kind === 'image');
  const videos = refs.filter((r) => r.kind === 'video');
  const audios = refs.filter((r) => r.kind === 'audio');
  const htmls = refs.filter((r) => r.kind === 'html');

  return (
    <div className="k-extracted-media">
      {images.length >= 2 ? (
        <LocalImageGrid
          items={images.map((r) => ({ src: '', rawPath: r.rawPath, alt: fileNameFromPath(r.rawPath) }))}
          projectPath={projectPath}
          onOpenMedia={onOpenMedia}
        />
      ) : (
        images.map((r) => (
          <LocalImageCard
            key={`img:${r.rawPath}`}
            src=""
            rawPath={r.rawPath}
            alt={fileNameFromPath(r.rawPath)}
            projectPath={projectPath}
            onOpenMedia={onOpenMedia}
          />
        ))
      )}

      {videos.map((r) => (
        <LocalVideoCard
          key={`vid:${r.rawPath}`}
          src=""
          rawPath={r.rawPath}
          title={fileNameFromPath(r.rawPath)}
          projectPath={projectPath}
          onOpenMedia={onOpenMedia}
        />
      ))}

      {audios.map((r) => (
        <LocalAudioCard
          key={`aud:${r.rawPath}`}
          src=""
          rawPath={r.rawPath}
          title={fileNameFromPath(r.rawPath)}
          projectPath={projectPath}
        />
      ))}

      {htmls.slice(0, 2).map((r) => (
        <LocalHtmlFileCard key={`html:${r.rawPath}`} rawPath={r.rawPath} projectPath={projectPath} />
      ))}
    </div>
  );
}

function classifyGithubAlert(node: HastNode | undefined): {
  kind: 'note' | 'tip' | 'important' | 'warning' | 'caution';
  label: string;
} | null {
  if (!node || !Array.isArray(node.children)) return null;
  const firstPara = node.children.find((c) => c.type === 'element' && c.tagName === 'p');
  if (!firstPara) return null;
  const text = hastTextContent(firstPara).trimStart();
  const match = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s|$)/i.exec(text);
  if (!match) return null;
  const tag = match[1].toLowerCase() as 'note' | 'tip' | 'important' | 'warning' | 'caution';
  const labels: Record<typeof tag, string> = {
    note: '说明',
    tip: '提示',
    important: '重要',
    warning: '注意',
    caution: '警告',
  };
  return { kind: tag, label: labels[tag] };
}

function AlertIcon({ kind }: { kind: 'note' | 'tip' | 'important' | 'warning' | 'caution' }) {
  if (kind === 'tip') return <Lightbulb size={13.5} />;
  if (kind === 'important') return <ShieldAlert size={13.5} />;
  if (kind === 'warning') return <AlertTriangle size={13.5} />;
  if (kind === 'caution') return <AlertTriangle size={13.5} />;
  return <Info size={13.5} />;
}

/**
 * Strips a leading `[!NOTE]` marker from React children when rendering a
 * GitHub-style alert blockquote.
 */
function stripAlertMarker(children: ReactNode): ReactNode {
  const stripFromNode = (item: ReactNode, state: { stripped: boolean }): ReactNode => {
    if (state.stripped) return item;
    if (typeof item === 'string') {
      const m = /^\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i.exec(item);
      if (m) {
        state.stripped = true;
        return item.slice(m[0].length);
      }
      return item;
    }
    if (Array.isArray(item)) {
      return item.map((child) => stripFromNode(child, state));
    }
    if (item && typeof item === 'object' && 'props' in item) {
      const el = item as React.ReactElement<{ children?: ReactNode }>;
      if (el.props?.children !== undefined) {
        const nextChildren = stripFromNode(el.props.children, state);
        if (state.stripped) {
          return { ...el, props: { ...el.props, children: nextChildren } };
        }
      }
    }
    return item;
  };
  return stripFromNode(children, { stripped: false });
}

function shouldRenderHtmlPreview(lang: string, code: string): 'html' | 'svg' | null {
  if (lang === 'svg' || lang === 'xml+svg') return 'svg';
  if (lang === 'html' || lang === 'htm') {
    const trimmed = code.trim();
    // Skip tiny inline tag snippets (e.g., `<div>foo</div>` used in docs) unless
    // they contain real structure, styles, scripts, or multi-line layout.
    if (
      trimmed.length >= 60 ||
      /<!doctype|<html\b|<style\b|<script\b|<canvas\b|<svg\b/i.test(trimmed) ||
      trimmed.includes('\n')
    ) {
      return 'html';
    }
  }
  return null;
}

export type MarkdownRendererProps = {
  content: string;
  projectPath?: string | null;
  streaming?: boolean;
  onOpenMedia?: MediaOpenHandler;
};

const MarkdownRendererInner = function MarkdownRenderer({
  content,
  projectPath,
  streaming = false,
  onOpenMedia,
}: MarkdownRendererProps) {
  const processedContent = useMemo(
    () => normalizeMathDelimiters(preprocessMarkdownContent(content)),
    [content],
  );
  const unclosedFence = useMemo(
    () => streaming && hasUnclosedTrailingCodeFence(processedContent),
    [streaming, processedContent],
  );

  // Per-render deduplication set (pre-seeded with explicit markdown image/media URLs
  // so inline text references to the same path don't render duplicates).
  const claimedKeys = useMemo(() => {
    const set = new Set<string>();
    const explicitRe = /!\[[^\]]*\]\((?:<([^>\r\n]+)>|([^)\r\n]+))\)/g;
    for (const m of processedContent.matchAll(explicitRe)) {
      const dest = (m[1] ?? m[2] ?? '').trim();
      if (dest) set.add(normalizeDedupeKey(dest, projectPath));
    }
    return set;
  }, [processedContent, projectPath]);

  const claimedDuringRender = new Set<string>(claimedKeys);

  const claimExtractedRefs = (node: HastNode | undefined): ExtractedRef[] => {
    if (streaming) return [];
    const refs = extractLocalRefsFromBlock(node, projectPath);
    const unique: ExtractedRef[] = [];
    for (const ref of refs) {
      const key = normalizeDedupeKey(ref.rawPath, projectPath);
      if (claimedDuringRender.has(key)) continue;
      claimedDuringRender.add(key);
      unique.push(ref);
    }
    return unique;
  };

  const openLocalFile = (rawPath: string) => {
    const ipc = getDesktopIPC();
    if (ipc?.openFile) {
      void ipc.openFile(rawPath);
    } else if (ipc?.showInFolder) {
      void ipc.showInFolder(rawPath);
    }
  };

  return (
    <MessageMediaClaimContext.Provider value={claimedDuringRender}>
      <div className="k-prose">
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkMath, remarkLocalMediaAndFiles]}
          rehypePlugins={[rehypeKatex]}
          components={{
            pre({ children }) {
              return <>{children}</>;
            },
            code({ className, children, node }) {
              const raw = String(children ?? '').replace(/\n$/, '');
              const hastNode = node as (HastNode & { data?: { meta?: string } }) | undefined;
              const { lang, file } = parseCodeHeaderMeta(className, hastNode?.data?.meta);
              const isBlock = Boolean(/language-/.test(className || '')) || raw.includes('\n');

              if (!isBlock) {
                return <code>{children}</code>;
              }

              const endOffset = hastNode?.position?.end?.offset;
              const isTrailingBlock =
                typeof endOffset === 'number' && endOffset >= processedContent.trimEnd().length - 2;
              const isStreamingIncomplete = Boolean(unclosedFence && isTrailingBlock);

              if (lang === 'mermaid') {
                return (
                  <MermaidBlock
                    code={raw}
                    isStreamingIncomplete={isStreamingIncomplete}
                    onOpenMedia={onOpenMedia}
                  />
                );
              }

              const previewLang = shouldRenderHtmlPreview(lang, raw);
              if (previewLang) {
                return (
                  <HtmlPreviewCard
                    code={raw}
                    lang={previewLang}
                    isStreamingIncomplete={isStreamingIncomplete}
                  />
                );
              }

              return <CodeBlock code={raw} lang={lang} file={file} streaming={streaming} />;
            },
            p({ children, node }) {
              const hastNode = node as HastNode | undefined;
              const imageGrid = extractPureImageParagraph(hastNode);
              if (imageGrid) {
                return (
                  <LocalImageGrid
                    items={imageGrid}
                    projectPath={projectPath}
                    onOpenMedia={onOpenMedia}
                  />
                );
              }

              const extracted = claimExtractedRefs(hastNode);
              // Avoid nesting block media elements inside `<p>` (invalid HTML) when a paragraph
              // contains an inline-upgraded LocalImageCard/LocalVideoCard/LocalAudioCard.
              const hasMediaChild =
                Array.isArray(hastNode?.children) &&
                hastNode.children.some((c) => c.type === 'element' && c.tagName === 'img');

              return (
                <>
                  {hasMediaChild ? <div className="k-prose__media-p">{children}</div> : <p>{children}</p>}
                  {extracted.length > 0 && (
                    <ExtractedLocalRefsStrip
                      refs={extracted}
                      projectPath={projectPath}
                      onOpenMedia={onOpenMedia}
                    />
                  )}
                </>
              );
            },
            li({ children, node }) {
              const extracted = claimExtractedRefs(node as HastNode | undefined);
              return (
                <li>
                  {children}
                  {extracted.length > 0 && (
                    <ExtractedLocalRefsStrip
                      refs={extracted}
                      projectPath={projectPath}
                      onOpenMedia={onOpenMedia}
                    />
                  )}
                </li>
              );
            },
            table({ children, node }) {
              const extracted = claimExtractedRefs(node as HastNode | undefined);
              return (
                <>
                  <SmartTable>{children}</SmartTable>
                  {extracted.length > 0 && (
                    <ExtractedLocalRefsStrip
                      refs={extracted}
                      projectPath={projectPath}
                      onOpenMedia={onOpenMedia}
                    />
                  )}
                </>
              );
            },
            blockquote({ children, node }) {
              const alert = classifyGithubAlert(node as HastNode | undefined);
              if (alert) {
                return (
                  <div className={`k-alert k-alert--${alert.kind}`} role="note">
                    <div className="k-alert__title">
                      <AlertIcon kind={alert.kind} />
                      <span>{alert.label}</span>
                    </div>
                    <div className="k-alert__body">{stripAlertMarker(children)}</div>
                  </div>
                );
              }
              return <blockquote>{children}</blockquote>;
            },
            a({ href, children }) {
              const rawHref = (href ?? '').trim();
              const decodedLocal = decodeLocalFileUrl(rawHref);

              if (decodedLocal) {
                const fileName = fileNameFromPath(decodedLocal);
                return (
                  <a
                    href="#local-file"
                    className="k-file-link"
                    title={`点击打开本地文件：${decodedLocal}`}
                    onClick={(e) => {
                      e.preventDefault();
                      openLocalFile(decodedLocal);
                    }}
                  >
                    <FileText size={12} className="k-file-link__icon" />
                    <span>{children || fileName}</span>
                  </a>
                );
              }

              const isHttp = /^https?:\/\//i.test(rawHref);
              const isMailOrTel = /^(mailto|tel):/i.test(rawHref);

              if (!rawHref || rawHref.startsWith('#')) {
                return <span className="k-prose-deadlink">{children}</span>;
              }

              return (
                <a
                  href={rawHref}
                  target="_blank"
                  rel="noreferrer"
                  className={isHttp ? 'k-ext-link' : undefined}
                  title={rawHref}
                  onClick={(e) => {
                    const ipc = getDesktopIPC();
                    if ((isHttp || isMailOrTel) && ipc?.openExternal) {
                      e.preventDefault();
                      void ipc.openExternal(rawHref);
                    }
                  }}
                >
                  {children}
                  {isHttp && <ExternalLink size={11} className="k-ext-link__icon" />}
                </a>
              );
            },
            img({ src, alt }) {
              const rawSrc = (src ?? '').trim();
              if (!rawSrc) return null;
              const decodedLocal = decodeLocalMediaUrl(rawSrc);
              const target = decodedLocal ?? rawSrc;
              const mediaKind = getMediaKindFromPath(target);

              if (mediaKind === 'video') {
                return (
                  <LocalVideoCard
                    src={decodedLocal ? '' : rawSrc}
                    rawPath={decodedLocal ?? undefined}
                    title={alt || fileNameFromPath(target)}
                    projectPath={projectPath}
                    onOpenMedia={onOpenMedia}
                  />
                );
              }

              if (mediaKind === 'audio') {
                return (
                  <LocalAudioCard
                    src={decodedLocal ? '' : rawSrc}
                    rawPath={decodedLocal ?? undefined}
                    title={alt || fileNameFromPath(target)}
                    projectPath={projectPath}
                  />
                );
              }

              return (
                <LocalImageCard
                  src={decodedLocal ? '' : rawSrc}
                  rawPath={decodedLocal ?? undefined}
                  alt={alt}
                  projectPath={projectPath}
                  onOpenMedia={onOpenMedia}
                />
              );
            },
          }}
        >
          {processedContent}
        </ReactMarkdown>
      </div>
    </MessageMediaClaimContext.Provider>
  );
};

// Keep memoization strict so non-streaming messages never re-render while streaming text grows
export const MarkdownRenderer = memo(MarkdownRendererInner);

export function useMessageMediaClaims(): Set<string> | null {
  return useContext(MessageMediaClaimContext);
}
