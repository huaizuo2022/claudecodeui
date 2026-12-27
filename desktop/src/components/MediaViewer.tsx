import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Maximize2,
  Minimize2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { buildLocalMediaUrl } from '@desktop/lib/bridgeApi';
import {
  copyImageToClipboard,
  ensureSingleMediaPlayback,
  fileNameFromPath,
  formatFileSize,
  isTransparentImageCandidate,
  triggerDownload,
  type ViewerMediaItem,
} from '@desktop/lib/mediaUtils';
import type { AirhelmDesktopIPC } from '@desktop/lib/types';

function getDesktopIPC(): AirhelmDesktopIPC | undefined {
  return (window as unknown as { airhelmDesktop?: AirhelmDesktopIPC }).airhelmDesktop;
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 5;
const ZOOM_STEP = 1.25;

export type MediaViewerProps = {
  items: ViewerMediaItem[];
  index: number;
  projectPath?: string | null;
  onIndexChange: (nextIndex: number) => void;
  onClose: () => void;
};

/**
 * Kettu-style unified fullscreen media lightbox supporting BOTH images
 * (zoom/pan/fit/actual/copy-as-PNG/download/reveal) AND videos (with seamless
 * `currentTime` handoff to/from inline `<video>` elements), plus multi-item
 * gallery navigation (`←`/`→`, `Home`/`End`, `1 / N`).
 */
export function MediaViewer({
  items,
  index,
  projectPath,
  onIndexChange,
  onClose,
}: MediaViewerProps) {
  const safeIndex = Math.max(0, Math.min(index, Math.max(0, items.length - 1)));
  const item = items[safeIndex] ?? null;
  const total = items.length;

  const [zoomMode, setZoomMode] = useState<'fit' | 'custom'>('fit');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);

  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    ensureSingleMediaPlayback();
  }, []);

  // Reset zoom/pan/size whenever the active item changes
  useEffect(() => {
    setZoomMode('fit');
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setNaturalSize(
      item?.width && item?.height ? { w: item.width, h: item.height } : null,
    );
    setCopied(false);
    setCopyError(false);
  }, [item?.id, item?.src, item?.width, item?.height]);

  // Video handoff (Kettu media-viewer pattern): sync currentTime from inline video on open,
  // pause inline video, and hand currentTime back on close/switch.
  useEffect(() => {
    if (!item || item.kind !== 'video') return;
    const inlineEl = item.sourceVideoEl ?? null;
    const modalEl = videoRef.current;
    if (!modalEl) return;

    const resumeTime = inlineEl && Number.isFinite(inlineEl.currentTime) ? inlineEl.currentTime : 0;
    const wasPlaying = Boolean(inlineEl && !inlineEl.paused && !inlineEl.ended);
    const playbackRate = inlineEl?.playbackRate || 1;
    if (inlineEl && !inlineEl.paused) {
      inlineEl.pause();
    }

    const syncOnReady = () => {
      if (resumeTime > 0 && Number.isFinite(modalEl.duration)) {
        modalEl.currentTime = Math.min(resumeTime, Math.max(0, modalEl.duration - 0.1));
      }
      modalEl.playbackRate = playbackRate;
      if (wasPlaying) {
        void modalEl.play().catch(() => {});
      }
    };

    if (modalEl.readyState >= 1) {
      syncOnReady();
    } else {
      modalEl.addEventListener('loadedmetadata', syncOnReady, { once: true });
    }

    return () => {
      modalEl.removeEventListener('loadedmetadata', syncOnReady);
      if (inlineEl && Number.isFinite(modalEl.currentTime)) {
        try {
          inlineEl.currentTime = modalEl.currentTime;
        } catch {
          // Ignore seek errors if inline element was unmounted.
        }
      }
      modalEl.pause();
    };
  }, [item]);

  const clampZoom = (value: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value));

  const stepZoom = useCallback((factor: number) => {
    setZoomMode('custom');
    setZoom((z) => {
      const next = clampZoom(Number((z * factor).toFixed(2)));
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  }, []);

  const resetFit = useCallback(() => {
    setZoomMode('fit');
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const toggleActualOrFit = useCallback(() => {
    if (zoomMode === 'fit' && zoom === 1) {
      setZoomMode('custom');
      setZoom(2);
    } else {
      resetFit();
    }
  }, [zoomMode, zoom, resetFit]);

  const goPrev = useCallback(() => {
    if (total <= 1) return;
    onIndexChange((safeIndex - 1 + total) % total);
  }, [total, safeIndex, onIndexChange]);

  const goNext = useCallback(() => {
    if (total <= 1) return;
    onIndexChange((safeIndex + 1) % total);
  }, [total, safeIndex, onIndexChange]);

  const handleCopyImage = useCallback(async () => {
    if (!item || item.kind !== 'image') return;
    try {
      const ok = await copyImageToClipboard(item.src, item.svgSource);
      if (ok) {
        setCopied(true);
        setCopyError(false);
        window.setTimeout(() => setCopied(false), 1800);
      } else {
        setCopyError(true);
        window.setTimeout(() => setCopyError(false), 2000);
      }
    } catch {
      setCopyError(true);
      window.setTimeout(() => setCopyError(false), 2000);
    }
  }, [item]);

  const handleDownload = useCallback(() => {
    if (!item) return;
    const filename = item.name || fileNameFromPath(item.rawPath || item.src);
    if (item.svgSource) {
      triggerDownload(item.svgSource, filename.endsWith('.svg') ? filename : `${filename}.svg`, 'image/svg+xml;charset=utf-8');
      return;
    }
    if (item.rawPath && !item.src.startsWith('data:') && !item.src.startsWith('blob:')) {
      triggerDownload(buildLocalMediaUrl(item.rawPath, { projectPath, download: true }), filename);
      return;
    }
    triggerDownload(item.src, filename);
  }, [item, projectPath]);

  const handleReveal = useCallback(() => {
    if (!item?.rawPath) return;
    void getDesktopIPC()?.showInFolder?.(item.rawPath);
  }, [item]);

  const handleOpenExternal = useCallback(() => {
    if (!item) return;
    if (item.rawPath && getDesktopIPC()?.openFile) {
      void getDesktopIPC()?.openFile?.(item.rawPath);
    } else if (/^https?:\/\//i.test(item.src) && getDesktopIPC()?.openExternal) {
      void getDesktopIPC()?.openExternal?.(item.src);
    } else {
      window.open(item.src, '_blank', 'noopener,noreferrer');
    }
  }, [item]);

  // Keyboard shortcuts (Esc respects video fullscreen first, ←/→/Home/End/+/-/0/⌘C/⌘S)
  useEffect(() => {
    if (!item) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        if (document.fullscreenElement) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'ArrowLeft') {
        if (item.kind === 'video' && document.activeElement === videoRef.current) return;
        e.preventDefault();
        goPrev();
        return;
      }
      if (e.key === 'ArrowRight') {
        if (item.kind === 'video' && document.activeElement === videoRef.current) return;
        e.preventDefault();
        goNext();
        return;
      }
      if (e.key === 'Home' && total > 1) {
        e.preventDefault();
        onIndexChange(0);
        return;
      }
      if (e.key === 'End' && total > 1) {
        e.preventDefault();
        onIndexChange(total - 1);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleDownload();
        return;
      }
      if (item.kind === 'image') {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
          e.preventDefault();
          void handleCopyImage();
          return;
        }
        if (e.key === '+' || e.key === '=') {
          e.preventDefault();
          stepZoom(ZOOM_STEP);
          return;
        }
        if (e.key === '-' || e.key === '_') {
          e.preventDefault();
          stepZoom(1 / ZOOM_STEP);
          return;
        }
        if (e.key === '0') {
          e.preventDefault();
          resetFit();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [item, total, onClose, goPrev, goNext, onIndexChange, handleDownload, handleCopyImage, stepZoom, resetFit]);

  if (!item) return null;

  const displayName = item.name || item.alt || fileNameFromPath(item.rawPath || item.src);
  const dimText = naturalSize ? `${naturalSize.w} × ${naturalSize.h}` : '';
  const sizeText = formatFileSize(item.size);
  const metaParts = [dimText, sizeText].filter(Boolean).join(' · ');
  const isTransparent = item.kind === 'image' && isTransparentImageCandidate(item.rawPath || item.name || item.src, item.mimeType);
  const canReveal = Boolean(item.rawPath && getDesktopIPC()?.showInFolder);

  return createPortal(
    <div
      className="k-media-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={displayName}
      onClick={onClose}
    >
      {/* Top Bar */}
      <div className="k-media-viewer__top" onClick={(e) => e.stopPropagation()}>
        <div className="k-media-viewer__title-wrap">
          <span className="k-media-viewer__title" title={item.rawPath || displayName}>
            {displayName}
          </span>
          {metaParts && <span className="k-media-viewer__meta">{metaParts}</span>}
          {total > 1 && (
            <span className="k-media-viewer__counter">
              {safeIndex + 1} / {total}
            </span>
          )}
        </div>
        <button
          type="button"
          className="k-media-viewer__close"
          onClick={onClose}
          title="关闭 (Esc)"
          aria-label="关闭预览"
        >
          <X size={16} />
        </button>
      </div>

      {/* Stage */}
      <div
        className="k-media-viewer__stage"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
        onWheel={(e) => {
          if (item.kind !== 'image') return;
          e.preventDefault();
          stepZoom(e.deltaY < 0 ? 1.12 : 1 / 1.12);
        }}
      >
        {total > 1 && (
          <button
            type="button"
            className="k-media-viewer__nav k-media-viewer__nav--prev"
            onClick={(e) => {
              e.stopPropagation();
              goPrev();
            }}
            title="上一项 (←)"
            aria-label="上一项"
          >
            <ChevronLeft size={20} />
          </button>
        )}

        {item.kind === 'image' ? (
          <div
            className={`k-media-viewer__img-frame ${isTransparent ? 'k-media-checker' : ''}`}
            data-zoomed={zoom > 1 ? 'true' : undefined}
            data-dragging={dragging ? 'true' : undefined}
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            }}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              e.stopPropagation();
              toggleActualOrFit();
            }}
            onPointerDown={(e) => {
              if (zoom <= 1) return;
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              setDragging(true);
              dragStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
            }}
            onPointerMove={(e) => {
              if (!dragStartRef.current) return;
              setPan({
                x: dragStartRef.current.panX + (e.clientX - dragStartRef.current.x),
                y: dragStartRef.current.panY + (e.clientY - dragStartRef.current.y),
              });
            }}
            onPointerUp={() => {
              dragStartRef.current = null;
              setDragging(false);
            }}
            onPointerCancel={() => {
              dragStartRef.current = null;
              setDragging(false);
            }}
          >
            <img
              src={item.src}
              alt={item.alt || displayName}
              draggable={false}
              className="k-media-viewer__img"
              onLoad={(e) => {
                const el = e.currentTarget;
                if (el.naturalWidth && el.naturalHeight) {
                  setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
                }
              }}
            />
          </div>
        ) : (
          <div
            className="k-media-viewer__video-frame"
            onClick={(e) => e.stopPropagation()}
          >
            <video
              ref={videoRef}
              key={item.src}
              src={item.src}
              controls
              playsInline
              preload="metadata"
              className="k-media-viewer__video"
              onLoadedMetadata={(e) => {
                const el = e.currentTarget;
                if (el.videoWidth && el.videoHeight) {
                  setNaturalSize({ w: el.videoWidth, h: el.videoHeight });
                }
              }}
            />
          </div>
        )}

        {total > 1 && (
          <button
            type="button"
            className="k-media-viewer__nav k-media-viewer__nav--next"
            onClick={(e) => {
              e.stopPropagation();
              goNext();
            }}
            title="下一项 (→)"
            aria-label="下一项"
          >
            <ChevronRight size={20} />
          </button>
        )}
      </div>

      {/* Bottom Floating Toolbar */}
      <div className="k-media-viewer__bar" onClick={(e) => e.stopPropagation()}>
        {item.kind === 'image' && (
          <>
            <button
              type="button"
              className="k-media-viewer__btn"
              onClick={() => stepZoom(1 / ZOOM_STEP)}
              title="缩小 (-)"
            >
              <ZoomOut size={14} />
            </button>
            <button
              type="button"
              className="k-media-viewer__btn k-media-viewer__btn--pct"
              onClick={resetFit}
              title="适应窗口 (0)"
            >
              {zoomMode === 'fit' ? '适应' : `${Math.round(zoom * 100)}%`}
            </button>
            <button
              type="button"
              className="k-media-viewer__btn"
              onClick={() => stepZoom(ZOOM_STEP)}
              title="放大 (+)"
            >
              <ZoomIn size={14} />
            </button>
            <button
              type="button"
              className="k-media-viewer__btn"
              onClick={toggleActualOrFit}
              title={zoom > 1 ? '适应窗口' : '放大查看细节'}
            >
              {zoom > 1 ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
            <span className="k-media-viewer__sep" />
            <button
              type="button"
              className="k-media-viewer__btn"
              onClick={() => void handleCopyImage()}
              title="复制图片 (⌘C)"
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
              <span>{copied ? '已复制' : copyError ? '复制失败' : '复制'}</span>
            </button>
          </>
        )}

        <button
          type="button"
          className="k-media-viewer__btn"
          onClick={handleDownload}
          title="保存 / 下载 (⌘S)"
        >
          <Download size={14} />
          <span>保存</span>
        </button>

        {canReveal && (
          <button
            type="button"
            className="k-media-viewer__btn"
            onClick={handleReveal}
            title="在访达中显示"
          >
            <FolderOpen size={14} />
            <span>访达</span>
          </button>
        )}

        <button
          type="button"
          className="k-media-viewer__btn"
          onClick={handleOpenExternal}
          title="使用默认应用打开"
        >
          <ExternalLink size={14} />
          <span>打开</span>
        </button>
      </div>
    </div>,
    document.body,
  );
}
