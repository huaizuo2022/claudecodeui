import {
  AlertCircle,
  Download,
  ExternalLink,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Maximize2,
  Music,
  Play,
  RefreshCw,
} from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';

import { bridgeApi, buildLocalMediaUrl } from '@desktop/lib/bridgeApi';
import {
  ensureSingleMediaPlayback,
  fileNameFromPath,
  formatFileSize,
  formatMediaTime,
  isLocalPath,
  isTransparentImageCandidate,
  triggerDownload,
  type MediaKind,
  type ViewerMediaItem,
} from '@desktop/lib/mediaUtils';
import type { AirhelmDesktopIPC } from '@desktop/lib/types';

function getDesktopIPC(): AirhelmDesktopIPC | undefined {
  return (window as unknown as { airhelmDesktop?: AirhelmDesktopIPC }).airhelmDesktop;
}

export type MediaOpenHandler = (item: ViewerMediaItem, groupItems?: ViewerMediaItem[]) => void;

type MediaFallbackProps = {
  kind: MediaKind;
  name: string;
  rawPath?: string;
  src?: string;
  size?: number;
  reason?: string;
  onRetry?: () => void;
};

/**
 * Kettu-style clean fallback card shown when an image/video/audio file is
 * missing, outside allowed roots, or uses a codec Chromium cannot decode —
 * never a broken browser image icon or dead black video box.
 */
export function MediaFallbackCard({
  kind,
  name,
  rawPath,
  src,
  size,
  reason,
  onRetry,
}: MediaFallbackProps) {
  const Icon = kind === 'video' ? Film : kind === 'audio' ? Music : ImageIcon;
  const kindLabel = kind === 'video' ? '视频' : kind === 'audio' ? '音频' : '图片';
  const canReveal = Boolean(rawPath && getDesktopIPC()?.showInFolder);
  const canOpenFile = Boolean(rawPath && getDesktopIPC()?.openFile);

  return (
    <div className="k-media-fallback">
      <div className="k-media-fallback__icon">
        <Icon size={16} />
      </div>
      <div className="k-media-fallback__info">
        <div className="k-media-fallback__name" title={rawPath || name}>
          {name}
        </div>
        <div className="k-media-fallback__sub">
          <AlertCircle size={11.5} style={{ flex: 'none' }} />
          <span>{reason || `无法加载${kindLabel}`}</span>
          {size !== undefined && size > 0 && <span>· {formatFileSize(size)}</span>}
        </div>
      </div>
      <div className="k-media-fallback__actions">
        {onRetry && (
          <button
            type="button"
            className="k-pill-btn"
            style={{ height: 24, fontSize: 11.5, padding: '0 8px' }}
            onClick={onRetry}
            title="重试加载"
          >
            <RefreshCw size={11.5} /> 重试
          </button>
        )}
        {canReveal && rawPath && (
          <button
            type="button"
            className="k-pill-btn"
            style={{ height: 24, fontSize: 11.5, padding: '0 8px' }}
            onClick={() => void getDesktopIPC()?.showInFolder?.(rawPath)}
            title="在访达中显示"
          >
            <FolderOpen size={11.5} /> 访达
          </button>
        )}
        {(canOpenFile || src) && (
          <button
            type="button"
            className="k-pill-btn"
            style={{ height: 24, fontSize: 11.5, padding: '0 8px' }}
            onClick={() => {
              if (canOpenFile && rawPath) {
                void getDesktopIPC()?.openFile?.(rawPath);
              } else if (src) {
                triggerDownload(src, name);
              }
            }}
            title={canOpenFile ? '使用系统默认应用打开' : '下载文件'}
          >
            {canOpenFile ? <ExternalLink size={11.5} /> : <Download size={11.5} />}
            {canOpenFile ? '打开' : '下载'}
          </button>
        )}
      </div>
    </div>
  );
}

function resolveMediaSourceUrl(
  src: string,
  rawPath: string | undefined,
  projectPath: string | null | undefined,
  retryTick: number,
): { resolvedSrc: string; usesLocalMediaApi: boolean } {
  if (src) {
    if (retryTick > 0 && src.startsWith('/api/')) {
      const sep = src.includes('?') ? '&' : '?';
      return { resolvedSrc: `${src}${sep}_v=${retryTick}`, usesLocalMediaApi: false };
    }
    return { resolvedSrc: src, usesLocalMediaApi: false };
  }
  if (rawPath && isLocalPath(rawPath)) {
    return {
      resolvedSrc: buildLocalMediaUrl(rawPath, { projectPath, cacheBust: retryTick }),
      usesLocalMediaApi: true,
    };
  }
  return { resolvedSrc: '', usesLocalMediaApi: false };
}

export type LocalImageCardProps = {
  src: string;
  rawPath?: string;
  alt?: string;
  projectPath?: string | null;
  mimeType?: string;
  compact?: boolean;
  onOpenMedia?: MediaOpenHandler;
};

type ImageDims = { w: number; h: number };

const MAX_LOADED_IMAGE_CACHE = 400;
const LOADED_IMAGE_CACHE = new Map<string, ImageDims>();

function rememberLoadedImage(url: string, dims: ImageDims): void {
  if (!url) return;
  if (LOADED_IMAGE_CACHE.has(url)) {
    LOADED_IMAGE_CACHE.delete(url);
  } else if (LOADED_IMAGE_CACHE.size >= MAX_LOADED_IMAGE_CACHE) {
    const oldest = LOADED_IMAGE_CACHE.keys().next().value;
    if (oldest !== undefined) LOADED_IMAGE_CACHE.delete(oldest);
  }
  LOADED_IMAGE_CACHE.set(url, dims);
}

/**
 * Kettu-style inline image card: natural aspect ratio sizing (up to 600px wide,
 * 420px tall), transparency checkerboard for PNG/SVG/WebP, skeleton loading,
 * click-to-lightbox, and clean retryable fallback card on error.
 */
export const LocalImageCard = memo(function LocalImageCard({
  src,
  rawPath,
  alt,
  projectPath,
  mimeType,
  compact = false,
  onOpenMedia,
}: LocalImageCardProps) {
  const [retryTick, setRetryTick] = useState(0);
  const { resolvedSrc, usesLocalMediaApi } = resolveMediaSourceUrl(src, rawPath, projectPath, retryTick);
  const cachedDims = resolvedSrc ? LOADED_IMAGE_CACHE.get(resolvedSrc) ?? null : null;

  const [imgState, setImgState] = useState<{
    src: string;
    loaded: boolean;
    failed: boolean;
    failureReason?: string;
    dims: ImageDims | null;
  } | null>(null);

  const stateForSrc = imgState && imgState.src === resolvedSrc ? imgState : null;
  const effectiveDims = stateForSrc?.dims ?? cachedDims;
  const effectiveLoaded = Boolean(stateForSrc?.loaded || cachedDims);
  const failed = Boolean(stateForSrc?.failed);
  const failureReason = stateForSrc?.failureReason;

  const displayName = alt?.trim() || fileNameFromPath(rawPath || src);
  const transparent = isTransparentImageCandidate(rawPath || src, mimeType);

  const handleError = () => {
    if (resolvedSrc) LOADED_IMAGE_CACHE.delete(resolvedSrc);
    const failedSrc = resolvedSrc;
    setImgState({ src: failedSrc, loaded: true, failed: true, dims: null });
    if (usesLocalMediaApi && rawPath) {
      void bridgeApi
        .getLocalMediaMeta(rawPath, projectPath)
        .then(() =>
          setImgState((prev) =>
            prev && prev.src === failedSrc
              ? { ...prev, failureReason: '图片解码失败，文件可能已损坏' }
              : prev,
          ),
        )
        .catch((err) => {
          const msg = err instanceof Error ? err.message : '';
          const reason = /404|not found/i.test(msg)
            ? '文件不存在或已被移动'
            : /403|denied/i.test(msg)
              ? '路径超出允许访问范围'
              : '无法加载图片';
          setImgState((prev) =>
            prev && prev.src === failedSrc ? { ...prev, failureReason: reason } : prev,
          );
        });
    } else {
      setImgState({ src: failedSrc, loaded: true, failed: true, failureReason: '图片加载失败', dims: null });
    }
  };

  if (failed) {
    return (
      <MediaFallbackCard
        kind="image"
        name={displayName}
        rawPath={rawPath}
        src={resolvedSrc}
        reason={failureReason}
        onRetry={() => {
          if (resolvedSrc) LOADED_IMAGE_CACHE.delete(resolvedSrc);
          setRetryTick((n) => n + 1);
        }}
      />
    );
  }

  // Kettu aspect-ratio sizing: never stretch tiny icons, cap tall portraits at 420px
  const maxW = compact ? 360 : 600;
  const maxH = compact ? 260 : 420;
  const computedWidth = effectiveDims
    ? Math.min(maxW, effectiveDims.w, Math.round(maxH * (effectiveDims.w / Math.max(1, effectiveDims.h))))
    : undefined;

  return (
    <figure className="k-media-img-card">
      <button
        type="button"
        className={`k-media-img-card__frame ${transparent ? 'k-media-checker' : ''}`}
        data-loaded={effectiveLoaded ? 'true' : undefined}
        style={computedWidth ? { width: `min(100%, ${computedWidth}px)` } : undefined}
        onClick={() =>
          onOpenMedia?.({
            id: `img:${rawPath || resolvedSrc}`,
            kind: 'image',
            src: resolvedSrc,
            rawPath,
            alt: alt || displayName,
            name: fileNameFromPath(rawPath || resolvedSrc),
            mimeType,
            width: effectiveDims?.w,
            height: effectiveDims?.h,
          })
        }
        title="点击放大查看"
      >
        {!effectiveLoaded && <span className="k-media-img-card__skeleton" aria-hidden="true" />}
        <img
          src={resolvedSrc}
          alt={alt || displayName}
          loading="lazy"
          decoding="async"
          className="k-media-img-card__img"
          onLoad={(e) => {
            const el = e.currentTarget;
            const dims =
              el.naturalWidth && el.naturalHeight
                ? { w: el.naturalWidth, h: el.naturalHeight }
                : effectiveDims;
            if (dims) {
              rememberLoadedImage(resolvedSrc, dims);
            }
            setImgState((prev) => {
              if (
                prev &&
                prev.src === resolvedSrc &&
                prev.loaded &&
                !prev.failed &&
                prev.dims?.w === dims?.w &&
                prev.dims?.h === dims?.h
              ) {
                return prev;
              }
              return { src: resolvedSrc, loaded: true, failed: false, dims: dims ?? null };
            });
          }}
          onError={handleError}
        />
      </button>
      {(alt?.trim() || effectiveDims) && (
        <figcaption className="k-media-img-card__cap">
          {alt?.trim() && <span className="k-media-img-card__alt">{alt.trim()}</span>}
          {alt?.trim() && effectiveDims && <span aria-hidden="true">·</span>}
          {effectiveDims && (
            <span className="k-media-img-card__dim">
              {effectiveDims.w} × {effectiveDims.h}
            </span>
          )}
        </figcaption>
      )}
    </figure>
  );
});

export type LocalImageGridItem = {
  src: string;
  rawPath?: string;
  alt?: string;
  mimeType?: string;
};

/**
 * Kettu-style 3-column thumbnail grid when a paragraph or user bubble contains
 * 2+ consecutive images, showing a `+N` overflow badge on tile 3 and opening
 * all images together in the unified gallery lightbox.
 */
export const LocalImageGrid = memo(function LocalImageGrid({
  items,
  projectPath,
  onOpenMedia,
}: {
  items: LocalImageGridItem[];
  projectPath?: string | null;
  onOpenMedia?: MediaOpenHandler;
}) {
  const viewerItems: ViewerMediaItem[] = items.map((item, idx) => {
    const resolvedSrc =
      item.src || (item.rawPath && isLocalPath(item.rawPath)
        ? buildLocalMediaUrl(item.rawPath, { projectPath })
        : '');
    return {
      id: `grid:${idx}:${item.rawPath || resolvedSrc}`,
      kind: 'image',
      src: resolvedSrc,
      rawPath: item.rawPath,
      alt: item.alt || fileNameFromPath(item.rawPath || resolvedSrc),
      name: fileNameFromPath(item.rawPath || resolvedSrc),
      mimeType: item.mimeType,
    };
  });

  const visibleCount = Math.min(items.length, 3);
  const overflow = items.length - visibleCount;

  return (
    <div
      className="k-media-grid"
      style={{ gridTemplateColumns: `repeat(${Math.min(items.length, 3)}, minmax(0, 1fr))` }}
    >
      {viewerItems.slice(0, visibleCount).map((entry, idx) => {
        const isLastWithOverflow = idx === visibleCount - 1 && overflow > 0;
        const transparent = isTransparentImageCandidate(entry.rawPath || entry.src, entry.mimeType);
        return (
          <button
            key={entry.id}
            type="button"
            className={`k-media-grid__tile ${transparent ? 'k-media-checker' : ''}`}
            onClick={() => onOpenMedia?.(entry, viewerItems)}
            title={entry.alt || '点击查看大图'}
          >
            <img src={entry.src} alt={entry.alt || ''} loading="lazy" className="k-media-grid__img" />
            {isLastWithOverflow && (
              <span className="k-media-grid__more">+{overflow}</span>
            )}
          </button>
        );
      })}
    </div>
  );
});

const PLAYBACK_SPEEDS = [1, 1.5, 2] as const;

export type LocalVideoCardProps = {
  src: string;
  rawPath?: string;
  title?: string;
  projectPath?: string | null;
  mimeType?: string;
  size?: number;
  onOpenMedia?: MediaOpenHandler;
};

/**
 * Kettu-style inline video card (`we` in Kettu's local-media):
 * - Dynamic aspect ratio from `videoWidth / videoHeight` (defaults 16:9, max 600×460)
 * - Sleek poster overlay with centered Play button, bottom gradient, duration,
 *   1x/1.5x/2x playback rate toggle, Open externally, and click-to-lightbox
 * - Transitions to native `<video controls>` once playback starts
 * - Global single-playback coordinator pauses other media automatically
 * - Detects unsupported codecs (`videoWidth === 0`) and network errors, falling
 *   back cleanly to `MediaFallbackCard` (with Reveal in Finder / Open externally)
 */
export const LocalVideoCard = memo(function LocalVideoCard({
  src,
  rawPath,
  title,
  projectPath,
  mimeType,
  size: initialSize,
  onOpenMedia,
}: LocalVideoCardProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);
  const [failureReason, setFailureReason] = useState<string | undefined>(undefined);
  const [duration, setDuration] = useState<number>(0);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [aspectRatio, setAspectRatio] = useState<number>(16 / 9);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(null);
  const [metaSize, setMetaSize] = useState<number | undefined>(initialSize);

  const { resolvedSrc, usesLocalMediaApi } = resolveMediaSourceUrl(src, rawPath, projectPath, retryTick);
  const displayName = title?.trim() || fileNameFromPath(rawPath || src);

  useEffect(() => {
    ensureSingleMediaPlayback();
  }, []);

  useEffect(() => {
    setStarted(false);
    setFailed(false);
    setFailureReason(undefined);
    setDuration(0);
    setCurrentTime(0);
  }, [resolvedSrc]);

  useEffect(() => {
    if (!usesLocalMediaApi || !rawPath || initialSize !== undefined) return;
    let cancelled = false;
    void bridgeApi
      .getLocalMediaMeta(rawPath, projectPath)
      .then((meta) => {
        if (!cancelled) setMetaSize(meta.size);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [usesLocalMediaApi, rawPath, projectPath, initialSize, retryTick]);

  const handleOpenLightbox = () => {
    onOpenMedia?.({
      id: `vid:${rawPath || resolvedSrc}`,
      kind: 'video',
      src: resolvedSrc,
      rawPath,
      alt: displayName,
      name: fileNameFromPath(rawPath || resolvedSrc),
      mimeType,
      size: metaSize,
      width: videoDims?.w,
      height: videoDims?.h,
      sourceVideoEl: videoRef.current,
    });
  };

  const handlePlayPoster = () => {
    const el = videoRef.current;
    if (!el) return;
    setStarted(true);
    el.playbackRate = PLAYBACK_SPEEDS[speedIdx];
    void el.play().catch(() => {
      // Native controls are now visible so user can start playback manually.
    });
  };

  const handleCycleSpeed = (e: React.MouseEvent) => {
    e.stopPropagation();
    const nextIdx = (speedIdx + 1) % PLAYBACK_SPEEDS.length;
    setSpeedIdx(nextIdx);
    if (videoRef.current) {
      videoRef.current.playbackRate = PLAYBACK_SPEEDS[nextIdx];
    }
  };

  const handleVideoError = () => {
    setFailed(true);
    if (usesLocalMediaApi && rawPath) {
      void bridgeApi
        .getLocalMediaMeta(rawPath, projectPath)
        .then((meta) => {
          setMetaSize(meta.size);
          setFailureReason('当前视频编码暂不支持内嵌播放，可使用系统默认播放器打开');
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : '';
          if (/404|not found/i.test(msg)) setFailureReason('视频文件不存在或已被移动');
          else if (/403|denied/i.test(msg)) setFailureReason('路径超出允许访问范围');
          else setFailureReason('视频加载失败');
        });
    } else {
      setFailureReason('视频无法播放或编码不受支持');
    }
  };

  if (failed) {
    return (
      <MediaFallbackCard
        kind="video"
        name={displayName}
        rawPath={rawPath}
        src={resolvedSrc}
        size={metaSize}
        reason={failureReason}
        onRetry={() => setRetryTick((n) => n + 1)}
      />
    );
  }

  const maxW = 600;
  const maxH = 440;
  const frameWidth = Math.min(maxW, Math.round(maxH * aspectRatio));
  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const canOpenFile = Boolean(rawPath && getDesktopIPC()?.openFile);

  return (
    <figure className="k-media-video-card">
      <div
        className="k-media-video-card__frame"
        style={{
          width: `min(100%, ${Math.max(260, frameWidth)}px)`,
          aspectRatio: String(aspectRatio),
        }}
      >
        <video
          ref={videoRef}
          src={resolvedSrc}
          controls={started}
          playsInline
          preload="metadata"
          className="k-media-video-card__video"
          onLoadedMetadata={(e) => {
            const el = e.currentTarget;
            if (el.videoWidth === 0 || el.videoHeight === 0) {
              // Audio-only container or unsupported codec (e.g. HEVC/MKV without video track)
              setFailureReason('浏览器无法解码此视频画面，请用系统播放器打开');
              setFailed(true);
              return;
            }
            setVideoDims({ w: el.videoWidth, h: el.videoHeight });
            setAspectRatio(Math.max(0.5, Math.min(2.4, el.videoWidth / el.videoHeight)));
            if (Number.isFinite(el.duration)) setDuration(el.duration);
          }}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onPlay={() => setStarted(true)}
          onError={handleVideoError}
        />

        {!started && (
          <div className="k-media-video-card__poster" onClick={handlePlayPoster}>
            <button
              type="button"
              className="k-media-video-card__play"
              aria-label={`播放 ${displayName}`}
              onClick={(e) => {
                e.stopPropagation();
                handlePlayPoster();
              }}
            >
              <Play size={22} fill="currentColor" style={{ marginLeft: 2 }} />
            </button>

            <div className="k-media-video-card__hud" onClick={(e) => e.stopPropagation()}>
              <div className="k-media-video-card__progress">
                <div
                  className="k-media-video-card__progress-fill"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <div className="k-media-video-card__hud-row">
                <span className="k-media-video-card__time">
                  {formatMediaTime(currentTime)}
                  {duration > 0 ? ` / ${formatMediaTime(duration)}` : ''}
                </span>
                <div className="k-media-video-card__hud-btns">
                  <button
                    type="button"
                    className="k-media-video-card__hud-btn"
                    onClick={handleCycleSpeed}
                    title="切换播放倍速"
                  >
                    {PLAYBACK_SPEEDS[speedIdx]}x
                  </button>
                  {onOpenMedia && (
                    <button
                      type="button"
                      className="k-media-video-card__hud-btn"
                      onClick={handleOpenLightbox}
                      title="放大播放"
                    >
                      <Maximize2 size={12.5} />
                    </button>
                  )}
                  {canOpenFile && rawPath && (
                    <button
                      type="button"
                      className="k-media-video-card__hud-btn"
                      onClick={() => void getDesktopIPC()?.openFile?.(rawPath)}
                      title="使用默认应用打开"
                    >
                      <ExternalLink size={12.5} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {started && onOpenMedia && (
          <button
            type="button"
            className="k-media-video-card__expand"
            onClick={handleOpenLightbox}
            title="在影院模式打开"
          >
            <Maximize2 size={13} />
          </button>
        )}
      </div>

      <figcaption className="k-media-video-card__bar">
        <span className="k-media-video-card__name" title={rawPath || displayName}>
          <Film size={12.5} style={{ flex: 'none', color: 'var(--faint)' }} />
          <span>{displayName}</span>
        </span>
        <span className="k-media-video-card__meta">
          {videoDims ? `${videoDims.w}×${videoDims.h}` : ''}
          {videoDims && metaSize ? ' · ' : ''}
          {metaSize ? formatFileSize(metaSize) : ''}
        </span>
        <span className="k-media-video-card__actions">
          {rawPath && getDesktopIPC()?.showInFolder && (
            <button
              type="button"
              className="k-media-video-card__action-btn"
              onClick={() => void getDesktopIPC()?.showInFolder?.(rawPath)}
              title="在访达中显示"
            >
              <FolderOpen size={12} />
            </button>
          )}
          <button
            type="button"
            className="k-media-video-card__action-btn"
            onClick={() => {
              if (canOpenFile && rawPath) {
                void getDesktopIPC()?.openFile?.(rawPath);
              } else {
                triggerDownload(
                  usesLocalMediaApi && rawPath ? buildLocalMediaUrl(rawPath, { projectPath, download: true }) : resolvedSrc,
                  fileNameFromPath(rawPath || resolvedSrc),
                );
              }
            }}
            title={canOpenFile ? '使用系统播放器打开' : '下载视频'}
          >
            {canOpenFile ? <ExternalLink size={12} /> : <Download size={12} />}
          </button>
        </span>
      </figcaption>
    </figure>
  );
});

export type LocalAudioCardProps = {
  src: string;
  rawPath?: string;
  title?: string;
  projectPath?: string | null;
  size?: number;
};

/**
 * Kettu-style inline audio card (`ve` in Kettu's local-media):
 * compact native `<audio controls preload="metadata">` + metadata bar with
 * duration, file size, Reveal in Finder, and Download.
 */
export const LocalAudioCard = memo(function LocalAudioCard({
  src,
  rawPath,
  title,
  projectPath,
  size: initialSize,
}: LocalAudioCardProps) {
  const [retryTick, setRetryTick] = useState(0);
  const [failed, setFailed] = useState(false);
  const [duration, setDuration] = useState<number>(0);
  const [metaSize, setMetaSize] = useState<number | undefined>(initialSize);

  const { resolvedSrc, usesLocalMediaApi } = resolveMediaSourceUrl(src, rawPath, projectPath, retryTick);
  const displayName = title?.trim() || fileNameFromPath(rawPath || src);

  useEffect(() => {
    ensureSingleMediaPlayback();
  }, []);

  useEffect(() => {
    setFailed(false);
  }, [resolvedSrc]);

  useEffect(() => {
    if (!usesLocalMediaApi || !rawPath || initialSize !== undefined) return;
    let cancelled = false;
    void bridgeApi
      .getLocalMediaMeta(rawPath, projectPath)
      .then((meta) => {
        if (!cancelled) setMetaSize(meta.size);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [usesLocalMediaApi, rawPath, projectPath, initialSize, retryTick]);

  if (failed) {
    return (
      <MediaFallbackCard
        kind="audio"
        name={displayName}
        rawPath={rawPath}
        src={resolvedSrc}
        size={metaSize}
        reason="音频无法加载或格式不受支持"
        onRetry={() => setRetryTick((n) => n + 1)}
      />
    );
  }

  return (
    <div className="k-media-audio-card">
      <div className="k-media-audio-card__head">
        <span className="k-media-audio-card__title" title={rawPath || displayName}>
          <Music size={13} style={{ flex: 'none', color: 'var(--accent)' }} />
          <span>{displayName}</span>
        </span>
        <span className="k-media-audio-card__meta">
          {duration > 0 ? formatMediaTime(duration) : ''}
          {duration > 0 && metaSize ? ' · ' : ''}
          {metaSize ? formatFileSize(metaSize) : ''}
        </span>
        <span className="k-media-audio-card__actions">
          {rawPath && getDesktopIPC()?.showInFolder && (
            <button
              type="button"
              className="k-media-video-card__action-btn"
              onClick={() => void getDesktopIPC()?.showInFolder?.(rawPath)}
              title="在访达中显示"
            >
              <FolderOpen size={12} />
            </button>
          )}
          <button
            type="button"
            className="k-media-video-card__action-btn"
            onClick={() =>
              triggerDownload(
                usesLocalMediaApi && rawPath ? buildLocalMediaUrl(rawPath, { projectPath, download: true }) : resolvedSrc,
                fileNameFromPath(rawPath || resolvedSrc),
              )
            }
            title="下载音频"
          >
            <Download size={12} />
          </button>
        </span>
      </div>
      <audio
        src={resolvedSrc}
        controls
        preload="metadata"
        className="k-media-audio-card__player"
        onLoadedMetadata={(e) => {
          if (Number.isFinite(e.currentTarget.duration)) {
            setDuration(e.currentTarget.duration);
          }
        }}
        onError={() => setFailed(true)}
      />
    </div>
  );
});
