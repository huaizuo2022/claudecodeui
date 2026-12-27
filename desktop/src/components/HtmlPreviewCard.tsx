import {
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FolderOpen,
  Loader2,
  Maximize2,
  Moon,
  RefreshCw,
  Sun,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { bridgeApi } from '@desktop/lib/bridgeApi';
import {
  fileNameFromPath,
  formatFileSize,
  svgNeedsLightPaper,
  triggerDownload,
} from '@desktop/lib/mediaUtils';
import type { AirhelmDesktopIPC } from '@desktop/lib/types';

function getDesktopIPC(): AirhelmDesktopIPC | undefined {
  return (window as unknown as { airhelmDesktop?: AirhelmDesktopIPC }).airhelmDesktop;
}

const MIN_FRAME_HEIGHT = 180;
const MAX_FRAME_HEIGHT = 680;
const DEFAULT_FRAME_HEIGHT = 340;

function readHostThemeSnapshot(): { isDark: boolean; vars: Record<string, string> } {
  const root = document.documentElement;
  const isDark = root.dataset.theme === 'dark';
  const style = getComputedStyle(root);
  const keys = ['--bg-app', '--bg-surface', '--bg-subtle', '--ink', '--muted', '--line', '--accent'];
  const vars: Record<string, string> = {};
  for (const key of keys) {
    const val = style.getPropertyValue(key).trim();
    if (val) vars[key] = val;
  }
  return { isDark, vars };
}

function makeFrameToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `ah-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Wraps raw HTML or SVG markup with Kettu's GenUI bridge:
 * - Safe base styles (box-sizing, light/dark color-scheme, clean SVG centering)
 * - Token-verified ResizeObserver height reporting via postMessage
 * - Live host theme & CSS variable sync via postMessage
 */
function buildPreviewSrcDoc(
  code: string,
  lang: 'html' | 'svg',
  token: string,
  options: { isDark: boolean; svgPaper?: 'light' | 'dark' },
): string {
  const trimmed = code.trim();
  const safeToken = JSON.stringify(token);

  const bridgeScript = `
<script>
(function () {
  var TOKEN = ${safeToken};
  function applyTheme(payload) {
    if (!payload) return;
    document.documentElement.dataset.theme = payload.isDark ? 'dark' : 'light';
    document.documentElement.style.colorScheme = payload.isDark ? 'dark' : 'light';
    if (payload.vars) {
      for (var k in payload.vars) {
        if (Object.prototype.hasOwnProperty.call(payload.vars, k)) {
          document.documentElement.style.setProperty(k, payload.vars[k]);
        }
      }
    }
  }
  window.addEventListener('message', function (ev) {
    if (!ev.data || ev.data.type !== 'airhelm-theme' || ev.data.token !== TOKEN) return;
    applyTheme(ev.data);
  });
  var lastHeight = 0;
  function reportHeight() {
    try {
      var body = document.body;
      var html = document.documentElement;
      if (!body || !html) return;
      var h = Math.max(
        body.scrollHeight || 0,
        body.offsetHeight || 0,
        html.scrollHeight || 0
      );
      if (h > 0 && Math.abs(h - lastHeight) >= 2) {
        lastHeight = h;
        window.parent.postMessage({ type: 'airhelm-height', token: TOKEN, height: h }, '*');
      }
    } catch (_) {}
  }
  function boot() {
    reportHeight();
    if (typeof ResizeObserver !== 'undefined' && document.body) {
      var ro = new ResizeObserver(function () {
        requestAnimationFrame(reportHeight);
      });
      ro.observe(document.body);
      ro.observe(document.documentElement);
    }
    setTimeout(reportHeight, 120);
    setTimeout(reportHeight, 450);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
  window.addEventListener('load', reportHeight);
})();
</script>`.trim();

  if (lang === 'svg') {
    const bg = options.svgPaper === 'dark' ? '#18181b' : '#ffffff';
    return `<!doctype html>
<html data-theme="${options.isDark ? 'dark' : 'light'}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: ${bg};
    overflow: hidden;
  }
  body {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 18px;
    min-height: 160px;
  }
  svg {
    max-width: 100%;
    height: auto;
    display: block;
  }
</style>
</head>
<body>${trimmed}${bridgeScript}</body>
</html>`;
  }

  const baseHeadStyle = `<style data-airhelm-base>
  :root { color-scheme: ${options.isDark ? 'dark' : 'light'}; }
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; }
</style>`;

  if (/<!doctype|<html\b/i.test(trimmed)) {
    let doc = trimmed;
    if (/<\/head>/i.test(doc)) {
      doc = doc.replace(/<\/head>/i, `${baseHeadStyle}\n</head>`);
    } else if (/<head\b[^>]*>/i.test(doc)) {
      doc = doc.replace(/<head\b[^>]*>/i, (m) => `${m}\n${baseHeadStyle}`);
    } else {
      doc = `${baseHeadStyle}\n${doc}`;
    }
    if (/<\/body>/i.test(doc)) {
      return doc.replace(/<\/body>/i, `${bridgeScript}\n</body>`);
    }
    return `${doc}\n${bridgeScript}`;
  }

  return `<!doctype html>
<html data-theme="${options.isDark ? 'dark' : 'light'}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
${baseHeadStyle}
<style>
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    padding: 16px;
    color: ${options.isDark ? '#e6e6e6' : '#18181b'};
    background: ${options.isDark ? '#18181b' : '#ffffff'};
  }
</style>
</head>
<body>${trimmed}${bridgeScript}</body>
</html>`;
}

export type HtmlPreviewCardProps = {
  code: string;
  lang: 'html' | 'svg';
  title?: string;
  rawPath?: string;
  size?: number;
  /** True when the markdown code fence is still streaming/unclosed — prevents iframe flicker! */
  isStreamingIncomplete?: boolean;
};

/**
 * Kettu-style HTML/SVG Artifact preview card:
 * - Streaming-safe placeholder while fence is open (no per-token iframe flicker)
 * - Auto-height iframe via ResizeObserver + token-verified postMessage
 * - Live host light/dark theme sync
 * - Dark-mode SVG ink luminance auto-detection + paper toggle
 * - Preview/Source toggle, Reload, Copy, Download, Open External, Fullscreen modal
 */
export function HtmlPreviewCard({
  code,
  lang,
  title,
  rawPath,
  size,
  isStreamingIncomplete = false,
}: HtmlPreviewCardProps) {
  const [view, setView] = useState<'preview' | 'code'>('preview');
  const [copied, setCopied] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [frameHeight, setFrameHeight] = useState<number>(DEFAULT_FRAME_HEIGHT);
  const [hostDark, setHostDark] = useState(() => document.documentElement.dataset.theme === 'dark');
  const [svgPaperOverride, setSvgPaperOverride] = useState<'light' | 'dark' | null>(null);
  const [showStreamingCode, setShowStreamingCode] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const tokenRef = useRef<string>(makeFrameToken());

  // Observe host theme attribute changes and push theme updates to the iframe
  useEffect(() => {
    const syncTheme = () => {
      const snap = readHostThemeSnapshot();
      setHostDark(snap.isDark);
      iframeRef.current?.contentWindow?.postMessage(
        { type: 'airhelm-theme', token: tokenRef.current, ...snap },
        '*',
      );
    };
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  // Listen for token-verified auto-height measurements from our iframe
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || ev.source !== win) return;
      const data = ev.data as { type?: string; token?: string; height?: number } | null;
      if (!data || data.type !== 'airhelm-height' || data.token !== tokenRef.current) return;
      const h = Number(data.height);
      if (Number.isFinite(h) && h > 0) {
        setFrameHeight(Math.max(MIN_FRAME_HEIGHT, Math.min(MAX_FRAME_HEIGHT, Math.ceil(h))));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Esc closes fullscreen preview modal
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen]);

  const autoSvgPaper: 'light' | 'dark' = useMemo(() => {
    if (lang !== 'svg') return hostDark ? 'dark' : 'light';
    if (!hostDark) return 'light';
    return svgNeedsLightPaper(code) ? 'light' : 'dark';
  }, [lang, code, hostDark]);

  const effectiveSvgPaper = svgPaperOverride ?? autoSvgPaper;

  const srcDoc = useMemo(
    () => buildPreviewSrcDoc(code, lang, tokenRef.current, { isDark: hostDark, svgPaper: effectiveSvgPaper }),
    // reloadNonce intentionally forces a clean iframe remount/rebuild
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [code, lang, hostDark, effectiveSvgPaper, reloadNonce],
  );

  // While streaming an unclosed HTML/SVG fence, show Kettu's calm pill instead of a flickering iframe
  if (isStreamingIncomplete) {
    return (
      <div className="k-artifact k-artifact--streaming">
        <div className="k-artifact__bar">
          <span className="k-artifact__title">
            <Loader2 size={12.5} className="k-spin" style={{ color: 'var(--accent)' }} />
            <span>{lang === 'svg' ? '正在绘制 SVG 图形…' : '正在生成 HTML 预览…'}</span>
          </span>
          <button
            type="button"
            className="k-pill-btn"
            style={{ height: 22, fontSize: 11.5, padding: '0 8px' }}
            onClick={() => setShowStreamingCode((v) => !v)}
          >
            <Code2 size={11.5} /> {showStreamingCode ? '收起源码' : '查看源码'}
          </button>
        </div>
        {showStreamingCode && (
          <pre className="k-artifact__code">
            <code>{code}</code>
          </pre>
        )}
      </div>
    );
  }

  const label = title || (lang === 'svg' ? 'SVG 图形预览' : 'HTML 实时预览');
  const downloadFilename =
    title && /\.(html?|svg)$/i.test(title)
      ? title
      : lang === 'svg'
        ? 'graphic.svg'
        : 'preview.html';

  const handleCopy = () => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const handleDownload = () => {
    triggerDownload(
      code,
      downloadFilename,
      lang === 'svg' ? 'image/svg+xml;charset=utf-8' : 'text/html;charset=utf-8',
    );
  };

  const handleOpenExternal = () => {
    if (rawPath && getDesktopIPC()?.openFile) {
      void getDesktopIPC()?.openFile?.(rawPath);
    }
  };

  return (
    <>
      <div className="k-artifact">
        <div className="k-artifact__bar">
          <span className="k-artifact__title" title={rawPath || label}>
            <FileCode2 size={13} style={{ flex: 'none', color: 'var(--accent)' }} />
            <span className="k-artifact__name">{label}</span>
            {size !== undefined && size > 0 && (
              <span className="k-artifact__meta">{formatFileSize(size)}</span>
            )}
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
                <Eye size={11.5} /> 预览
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

            {lang === 'svg' && view === 'preview' && (
              <button
                type="button"
                className="k-artifact__tool"
                onClick={() =>
                  setSvgPaperOverride(effectiveSvgPaper === 'light' ? 'dark' : 'light')
                }
                title={effectiveSvgPaper === 'light' ? '切换深色画布背景' : '切换浅色画布背景'}
              >
                {effectiveSvgPaper === 'light' ? <Moon size={12.5} /> : <Sun size={12.5} />}
              </button>
            )}

            {view === 'preview' && (
              <button
                type="button"
                className="k-artifact__tool"
                onClick={() => setReloadNonce((n) => n + 1)}
                title="重新加载预览"
              >
                <RefreshCw size={12.5} />
              </button>
            )}

            <button
              type="button"
              className="k-artifact__tool"
              onClick={handleCopy}
              title="复制源码"
            >
              {copied ? <Check size={12.5} /> : <Copy size={12.5} />}
            </button>

            <button
              type="button"
              className="k-artifact__tool"
              onClick={handleDownload}
              title={`下载 ${downloadFilename}`}
            >
              <Download size={12.5} />
            </button>

            {rawPath && getDesktopIPC()?.showInFolder && (
              <button
                type="button"
                className="k-artifact__tool"
                onClick={() => void getDesktopIPC()?.showInFolder?.(rawPath)}
                title="在访达中显示"
              >
                <FolderOpen size={12.5} />
              </button>
            )}

            {rawPath && getDesktopIPC()?.openFile && (
              <button
                type="button"
                className="k-artifact__tool"
                onClick={handleOpenExternal}
                title="在浏览器中打开"
              >
                <ExternalLink size={12.5} />
              </button>
            )}

            <button
              type="button"
              className="k-artifact__tool"
              onClick={() => setFullscreen(true)}
              title="全屏预览"
            >
              <Maximize2 size={12.5} />
            </button>
          </div>
        </div>

        {view === 'preview' ? (
          <iframe
            ref={iframeRef}
            key={`${reloadNonce}-${effectiveSvgPaper}`}
            className="k-artifact__frame"
            style={{ height: frameHeight }}
            sandbox="allow-scripts allow-forms"
            referrerPolicy="no-referrer"
            allow=""
            srcDoc={srcDoc}
            title={label}
            onLoad={() => {
              const snap = readHostThemeSnapshot();
              iframeRef.current?.contentWindow?.postMessage(
                { type: 'airhelm-theme', token: tokenRef.current, ...snap },
                '*',
              );
            }}
          />
        ) : (
          <pre className="k-artifact__code">
            <code>{code}</code>
          </pre>
        )}
      </div>

      {fullscreen &&
        createPortal(
          <div className="k-artifact-modal" role="dialog" aria-modal="true" onClick={() => setFullscreen(false)}>
            <div className="k-artifact-modal__sheet" onClick={(e) => e.stopPropagation()}>
              <div className="k-artifact__bar">
                <span className="k-artifact__title">
                  <FileCode2 size={13} style={{ color: 'var(--accent)' }} />
                  <span>{label}</span>
                </span>
                <div className="k-artifact__controls">
                  <button type="button" className="k-artifact__tool" onClick={handleDownload} title="下载">
                    <Download size={13} />
                  </button>
                  {rawPath && getDesktopIPC()?.openFile && (
                    <button type="button" className="k-artifact__tool" onClick={handleOpenExternal} title="浏览器打开">
                      <ExternalLink size={13} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="k-artifact__tool"
                    onClick={() => setFullscreen(false)}
                    title="关闭 (Esc)"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
              <iframe
                className="k-artifact-modal__frame"
                sandbox="allow-scripts allow-forms"
                referrerPolicy="no-referrer"
                allow=""
                srcDoc={srcDoc}
                title={`${label} (全屏)`}
              />
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

/**
 * Fetches and renders a local `.html`/`.htm` file referenced in an agent reply
 * (e.g., `docs/promo.html` or `/tmp/report.html`) inside `HtmlPreviewCard`.
 */
export function LocalHtmlFileCard({
  rawPath,
  projectPath,
}: {
  rawPath: string;
  projectPath?: string | null;
}) {
  const [state, setState] = useState<
    | { kind: 'loading' }
    | { kind: 'ready'; content: string; fileName: string; resolvedPath: string; size: number }
    | { kind: 'error'; message: string }
  >({ kind: 'loading' });
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    void bridgeApi
      .readLocalHtml(rawPath, projectPath)
      .then((res) => {
        if (!cancelled) {
          setState({
            kind: 'ready',
            content: res.content,
            fileName: res.fileName,
            resolvedPath: res.resolvedPath,
            size: res.size,
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setState({
            kind: 'error',
            message: err instanceof Error ? err.message : '无法加载 HTML 文件',
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [rawPath, projectPath, retryTick]);

  if (state.kind === 'loading') {
    return (
      <div className="k-artifact k-artifact--streaming">
        <div className="k-artifact__bar">
          <span className="k-artifact__title">
            <Loader2 size={12.5} className="k-spin" style={{ color: 'var(--accent)' }} />
            <span>正在加载 {fileNameFromPath(rawPath)}…</span>
          </span>
        </div>
      </div>
    );
  }

  if (state.kind === 'error') {
    return (
      <div className="k-media-fallback">
        <div className="k-media-fallback__icon">
          <FileCode2 size={16} />
        </div>
        <div className="k-media-fallback__info">
          <div className="k-media-fallback__name" title={rawPath}>
            {fileNameFromPath(rawPath)}
          </div>
          <div className="k-media-fallback__sub">{state.message}</div>
        </div>
        <div className="k-media-fallback__actions">
          <button
            type="button"
            className="k-pill-btn"
            style={{ height: 24, fontSize: 11.5, padding: '0 8px' }}
            onClick={() => setRetryTick((n) => n + 1)}
          >
            <RefreshCw size={11.5} /> 重试
          </button>
          {getDesktopIPC()?.openFile && (
            <button
              type="button"
              className="k-pill-btn"
              style={{ height: 24, fontSize: 11.5, padding: '0 8px' }}
              onClick={() => void getDesktopIPC()?.openFile?.(rawPath)}
            >
              <ExternalLink size={11.5} /> 打开
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <HtmlPreviewCard
      code={state.content}
      lang="html"
      title={state.fileName}
      rawPath={state.resolvedPath}
      size={state.size}
    />
  );
}
