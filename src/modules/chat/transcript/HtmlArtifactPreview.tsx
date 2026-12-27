import React, { useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  Globe,
  Maximize2,
  RefreshCw,
  Shapes,
  X,
} from 'lucide-react';

import { copyTextToClipboard } from '@/shared/utils';

type ArtifactKind = 'html' | 'svg';

type HtmlArtifactPreviewProps = {
  kind: ArtifactKind;
  code: string;
  codeView: React.ReactNode;
};

const MIN_FRAME_HEIGHT = 180;
const MAX_FRAME_HEIGHT = 560;
const DEFAULT_FRAME_HEIGHT = 320;

const HEIGHT_REPORT_SCRIPT = (frameId: string) => `<script>
(function(){
  var id = ${JSON.stringify(frameId)};
  function report(){
    try {
      var h = Math.max(
        document.documentElement ? document.documentElement.scrollHeight : 0,
        document.body ? document.body.scrollHeight : 0
      );
      if (h > 0) window.parent.postMessage({ type: 'airhelm-artifact-height', id: id, height: h }, '*');
    } catch (e) {}
  }
  window.addEventListener('load', function(){ report(); setTimeout(report, 120); });
  if (typeof ResizeObserver !== 'undefined') {
    var ro = new ResizeObserver(report);
    if (document.documentElement) ro.observe(document.documentElement);
    if (document.body) ro.observe(document.body);
  }
  setTimeout(report, 60);
})();
</script>`;

function buildSandboxedDocument(kind: ArtifactKind, code: string, frameId: string): string {
  const reporter = HEIGHT_REPORT_SCRIPT(frameId);

  if (kind === 'svg') {
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 18px;
      min-height: 160px;
      display: flex;
      align-items: center;
      justify-content: center;
      background-color: #ffffff;
      background-image:
        linear-gradient(45deg, #f3f4f6 25%, transparent 25%),
        linear-gradient(-45deg, #f3f4f6 25%, transparent 25%),
        linear-gradient(45deg, transparent 75%, #f3f4f6 75%),
        linear-gradient(-45deg, transparent 75%, #f3f4f6 75%);
      background-size: 16px 16px;
      background-position: 0 0, 0 8px, 8px -8px, -8px 0;
    }
    svg {
      max-width: 100%;
      height: auto;
      display: block;
    }
  </style>
</head>
<body>${code}${reporter}</body>
</html>`;
  }

  const trimmed = code.trim();
  const hasDocumentShell = /<!doctype|<html[\s>]/i.test(trimmed);
  if (hasDocumentShell) {
    if (/<\/body>/i.test(trimmed)) {
      return trimmed.replace(/<\/body>/i, `${reporter}</body>`);
    }
    return `${trimmed}${reporter}`;
  }

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 16px;
      background: #ffffff;
      color: #141a33;
      font-family: "Inter", -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
  </style>
</head>
<body>${trimmed}${reporter}</body>
</html>`;
}

function downloadArtifactFile(kind: ArtifactKind, code: string): void {
  const mime = kind === 'svg' ? 'image/svg+xml;charset=utf-8' : 'text/html;charset=utf-8';
  const ext = kind === 'svg' ? 'svg' : 'html';
  const blob = new Blob([code], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `airhelm-artifact.${ext}`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Kettu-style live sandboxed Artifact preview card for HTML and SVG code blocks.
 * Supports Preview / Code segmented toggle, auto-resizing sandbox iframe,
 * reload, copy, download, and fullscreen interactive viewer modal.
 * Used by chat's Markdown renderer (`Markdown.tsx`).
 */
export function HtmlArtifactPreview({ kind, code, codeView }: HtmlArtifactPreviewProps) {
  const frameId = useId();
  // Active tab inside the card: live preview by default, switchable to raw syntax-highlighted code.
  const [tab, setTab] = useState<'preview' | 'code'>('preview');
  // Incremented to force-remount the sandboxed iframe when the user clicks Reload.
  const [reloadNonce, setReloadNonce] = useState(0);
  // Tracks auto-measured content height reported from the sandboxed iframe.
  const [frameHeight, setFrameHeight] = useState(DEFAULT_FRAME_HEIGHT);
  // Controls whether the fullscreen artifact modal is open.
  const [fullscreen, setFullscreen] = useState(false);
  // Temporary check feedback after copying source code to the clipboard.
  const [copied, setCopied] = useState(false);

  const srcDoc = useMemo(
    () => buildSandboxedDocument(kind, code, frameId),
    [frameId, kind, code],
  );

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; id?: string; height?: number } | null;
      if (!data || data.type !== 'airhelm-artifact-height' || data.id !== frameId) {
        return;
      }
      if (typeof data.height === 'number' && Number.isFinite(data.height) && data.height > 0) {
        setFrameHeight(Math.min(Math.max(Math.ceil(data.height) + 4, MIN_FRAME_HEIGHT), MAX_FRAME_HEIGHT));
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [frameId]);

  useEffect(() => {
    if (!fullscreen) return undefined;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setFullscreen(false);
      }
    };
    document.addEventListener('keydown', handleKey, true);
    return () => document.removeEventListener('keydown', handleKey, true);
  }, [fullscreen]);

  const title = kind === 'svg' ? 'SVG 矢量图' : 'HTML 实时预览';
  const Icon = kind === 'svg' ? Shapes : Globe;

  const handleCopy = () => {
    void copyTextToClipboard(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <>
      <div className="my-3.5 overflow-hidden rounded-[14px] border border-black/[0.09] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04),0_6px_18px_-10px_rgba(0,0,0,0.09)] dark:border-white/[0.10] dark:bg-[#1a1a1e] dark:shadow-[0_2px_10px_rgba(0,0,0,0.35)]">
        {/* Kettu-style artifact card header */}
        <div className="flex items-center justify-between gap-2 border-b border-black/[0.06] bg-[#fafafa] px-3 py-2 dark:border-white/[0.08] dark:bg-[#212125]">
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md bg-black/[0.05] text-foreground/75 dark:bg-white/[0.08]">
              <Icon className="h-3.5 w-3.5" aria-hidden />
            </span>
            <span className="truncate text-[12.5px] font-semibold text-foreground">{title}</span>
          </div>

          <div className="flex items-center gap-1.5">
            {/* Segmented Preview / Code switch */}
            <div className="inline-flex items-center rounded-lg bg-black/[0.05] p-0.5 dark:bg-white/[0.08]">
              <button
                type="button"
                onClick={() => setTab('preview')}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium transition-all ${
                  tab === 'preview'
                    ? 'bg-white text-foreground shadow-sm dark:bg-[#34343a]'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Eye className="h-3 w-3" aria-hidden />
                <span>预览</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('code')}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium transition-all ${
                  tab === 'code'
                    ? 'bg-white text-foreground shadow-sm dark:bg-[#34343a]'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Code2 className="h-3 w-3" aria-hidden />
                <span>代码</span>
              </button>
            </div>

            {tab === 'preview' && (
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
                title="重新渲染"
                aria-label="重新渲染"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
              title="复制源码"
              aria-label="复制源码"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              onClick={() => downloadArtifactFile(kind, code)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
              title={`下载 .${kind}`}
              aria-label={`下载 .${kind}`}
            >
              <Download className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setFullscreen(true)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
              title="全屏预览"
              aria-label="全屏预览"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Card Body */}
        {tab === 'preview' ? (
          <div className="relative w-full bg-white">
            <iframe
              key={`${frameId}-${reloadNonce}`}
              title={title}
              srcDoc={srcDoc}
              sandbox="allow-scripts allow-forms"
              className="block w-full border-0 bg-white"
              style={{ height: `${frameHeight}px` }}
            />
          </div>
        ) : (
          <div className="[&>div]:my-0 [&>div]:rounded-none [&>div]:ring-0">
            {codeView}
          </div>
        )}
      </div>

      {fullscreen && createPortal(
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm sm:p-6"
          onClick={() => setFullscreen(false)}
          role="dialog"
          aria-modal="true"
          aria-label={title}
        >
          <div
            className="flex h-[88vh] w-[92vw] max-w-6xl flex-col overflow-hidden rounded-2xl border border-black/[0.12] bg-white shadow-2xl dark:border-white/[0.14] dark:bg-[#1a1a1e]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-black/[0.07] bg-[#fafafa] px-4 py-2.5 dark:border-white/[0.08] dark:bg-[#212125]">
              <div className="flex items-center gap-2">
                <Icon className="h-4 w-4 text-foreground/75" aria-hidden />
                <span className="text-sm font-semibold text-foreground">{title}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setReloadNonce((n) => n + 1)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-muted-foreground hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>刷新</span>
                </button>
                <button
                  type="button"
                  onClick={() => downloadArtifactFile(kind, code)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-muted-foreground hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>下载</span>
                </button>
                <button
                  type="button"
                  onClick={() => setFullscreen(false)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
                  aria-label="关闭全屏预览"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <iframe
              key={`fs-${frameId}-${reloadNonce}`}
              title={`${title} (全屏)`}
              srcDoc={srcDoc}
              sandbox="allow-scripts allow-forms"
              className="min-h-0 w-full flex-1 border-0 bg-white"
            />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
