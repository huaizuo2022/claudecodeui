import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import { Download, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';

import { api } from '@/shared/api';
import type { ChatImage } from '@/shared/types';

type ChatMessageImagesProps = {
  images: ChatImage[];
  projectId?: string | null;
  align?: 'start' | 'end';
};

/**
 * Resolves one chat image to a displayable src. Inline data URLs are used
 * directly; path-based attachments are fetched as blobs (a bare <img src>
 * cannot carry the auth header) — first from the global assets route
 * (`~/.cloudcli/assets`), then from the project files route as a fallback for
 * sessions recorded before attachments moved to the global store.
 */
function useChatImageSrc(image: ChatImage, projectId?: string | null): { src: string | null; failed: boolean } {
  const [src, setSrc] = useState<string | null>(image.data || null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (image.data) {
      setSrc(image.data);
      setFailed(false);
      return;
    }

    const imagePath = image.path;
    if (!imagePath) {
      setSrc(null);
      setFailed(true);
      return;
    }

    const filename = imagePath.split(/[\\/]/).pop() || '';
    let objectUrl: string | null = null;
    const controller = new AbortController();

    const candidateRequests: Array<() => Promise<Response>> = [
      () => api.assets.image(filename, { signal: controller.signal }),
      ...(projectId
        ? [() => api.readFileBlob(projectId, imagePath, { signal: controller.signal })]
        : []),
    ];

    const load = async () => {
      setFailed(false);
      for (const requestCandidate of candidateRequests) {
        try {
          const response = await requestCandidate();
          if (!response.ok) {
            continue;
          }
          const blob = await response.blob();
          objectUrl = URL.createObjectURL(blob);
          setSrc(objectUrl);
          return;
        } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') {
            return;
          }
        }
      }
      setSrc(null);
      setFailed(true);
    };

    void load();

    return () => {
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [image.data, image.path, projectId]);

  return { src, failed };
}

/**
 * Fullscreen image overlay in the claude.ai style: dark backdrop, centered
 * image, closes on backdrop click, close button, or Escape.
 *
 * Used by chat's ChatMessageImages and ComposerAttachment to expand a
 * thumbnail to full size.
 */
export function ImageLightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const { t } = useTranslation();
  // Zoom multiplier controlled by toolbar buttons, wheel scroll, and double-click.
  const [scale, setScale] = useState(1);

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      } else if (event.key === '+' || event.key === '=') {
        setScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))));
      } else if (event.key === '-') {
        setScale((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))));
      } else if (event.key === '0') {
        setScale(1);
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose]);

  const handleDownload = () => {
    const link = document.createElement('a');
    link.href = src;
    link.download = alt && /\.[a-z0-9]{2,5}$/i.test(alt) ? alt : 'image.png';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-black/82 backdrop-blur-md"
      onClick={onClose}
      onWheel={(event) => {
        if (!event.ctrlKey && Math.abs(event.deltaY) < 4) return;
        setScale((s) => {
          const delta = event.deltaY < 0 ? 0.15 : -0.15;
          return Math.min(4, Math.max(0.5, Number((s + delta).toFixed(2))));
        });
      }}
      role="dialog"
      aria-modal="true"
      aria-label={alt}
    >
      {/* Floating Kettu-style top toolbar */}
      <div
        className="absolute left-1/2 top-4 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full border border-white/15 bg-black/60 px-2 py-1 text-white shadow-lg backdrop-blur-md"
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))))}
          className="rounded-full p-1.5 text-white/80 transition-colors hover:bg-white/15 hover:text-white"
          title="缩小 (-)"
          aria-label="缩小"
        >
          <ZoomOut className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => setScale(1)}
          className="min-w-[48px] rounded-full px-2 py-1 text-center text-xs font-medium tabular-nums text-white/90 hover:bg-white/15"
          title="重置缩放 (0)"
        >
          {Math.round(scale * 100)}%
        </button>
        <button
          type="button"
          onClick={() => setScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))))}
          className="rounded-full p-1.5 text-white/80 transition-colors hover:bg-white/15 hover:text-white"
          title="放大 (+)"
          aria-label="放大"
        >
          <ZoomIn className="h-4 w-4" />
        </button>
        {scale !== 1 && (
          <button
            type="button"
            onClick={() => setScale(1)}
            className="rounded-full p-1.5 text-white/80 transition-colors hover:bg-white/15 hover:text-white"
            title="恢复原尺寸"
            aria-label="恢复原尺寸"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        )}
        <div className="mx-0.5 h-3.5 w-px bg-white/15" />
        <button
          type="button"
          onClick={handleDownload}
          className="rounded-full p-1.5 text-white/80 transition-colors hover:bg-white/15 hover:text-white"
          title="保存图片"
          aria-label="保存图片"
        >
          <Download className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('chat:misc.closeImagePreview')}
          className="rounded-full p-1.5 text-white/80 transition-colors hover:bg-white/15 hover:text-white"
          title="关闭 (Esc)"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div
        className="flex max-h-[86vh] max-w-[92vw] items-center justify-center overflow-auto"
        onClick={(event) => event.stopPropagation()}
      >
        <img
          src={src}
          alt={alt}
          onDoubleClick={() => setScale((s) => (s === 1 ? 2 : 1))}
          style={{ transform: `scale(${scale})`, transformOrigin: 'center center' }}
          className="max-h-[84vh] max-w-[90vw] cursor-zoom-in rounded-xl object-contain shadow-2xl transition-transform duration-150"
        />
      </div>

      {alt && (
        <div className="pointer-events-none absolute bottom-4 max-w-[80vw] truncate rounded-full bg-black/55 px-3.5 py-1 text-xs text-white/80 backdrop-blur-md">
          {alt}
        </div>
      )}
    </div>,
    document.body,
  );
}

function ChatMessageImage({ image, projectId }: { image: ChatImage; projectId?: string | null }) {
  const { t } = useTranslation();
  const { src, failed } = useChatImageSrc(image, projectId);
  const [expanded, setExpanded] = useState(false);
  const alt = image.name || 'Attached image';

  if (failed) {
    return (
      <div className="flex h-28 w-28 items-center justify-center rounded-xl border border-border/50 bg-muted px-2 text-center text-[10px] text-muted-foreground">
        {alt}
      </div>
    );
  }

  if (!src) {
    return <div className="h-28 w-28 animate-pulse rounded-xl border border-border/50 bg-muted" />;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setExpanded(true)}
        aria-label={t('chat:misc.expandImage', { name: alt })}
        className="block overflow-hidden rounded-xl border border-border/50 shadow-sm focus:outline-none focus:ring-2 focus:ring-primary/60"
      >
        <img
          src={src}
          alt={alt}
          className="h-28 w-28 cursor-zoom-in object-cover transition-transform duration-200 hover:scale-105"
        />
      </button>
      {expanded && <ImageLightbox src={src} alt={alt} onClose={() => setExpanded(false)} />}
    </>
  );
}

/**
 * Used by chat's MessageComponent to show user and assistant image
 * attachments as thumbnails that expand to a fullscreen lightbox.
 */
export default function ChatMessageImages({ images, projectId, align = 'end' }: ChatMessageImagesProps) {
  if (!images || images.length === 0) {
    return null;
  }

  return (
    <div className={`flex flex-wrap gap-2 ${align === 'start' ? 'justify-start' : 'justify-end'}`}>
      {images.map((image, index) => (
        <ChatMessageImage key={image.path || image.name || index} image={image} projectId={projectId} />
      ))}
    </div>
  );
}
