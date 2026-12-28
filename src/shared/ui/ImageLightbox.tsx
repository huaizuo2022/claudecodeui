import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Download, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';

type ImageLightboxProps = {
  src: string;
  alt: string;
  onClose: () => void;
};

/**
 * Fullscreen image overlay with zoom, wheel-scaling, double-click zoom, and
 * download controls. Used by chat's ChatMessageImages, MarkdownImage,
 * ComposerAttachment, and code-editor's MarkdownPreview.
 */
export function ImageLightbox({ src, alt, onClose }: ImageLightboxProps) {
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
          decoding="async"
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
