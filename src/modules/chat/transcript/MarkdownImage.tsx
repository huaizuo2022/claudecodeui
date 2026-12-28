import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Film, ImageOff, Music } from 'lucide-react';

import { api } from '@/shared/api';
import {
  acquireCachedImageUrl,
  getCachedImageDimensions,
  invalidateCachedImageUrl,
  peekCachedImageUrl,
  rememberImageDimensions,
} from '@/shared/utils';
import { ImageLightbox } from '@/shared/ui';
import { useMarkdownWorkspaceProjectId } from '@/modules/chat/context/MarkdownWorkspaceContext';

type MarkdownImageProps = {
  node?: unknown;
  src?: string;
  alt?: string;
  title?: string;
};

const VIDEO_EXT_PATTERN = /\.(?:mp4|m4v|webm|mov|mkv|ogv)(?:[?#].*)?$/i;
const AUDIO_EXT_PATTERN = /\.(?:mp3|wav|m4a|aac|ogg|oga|opus|flac|weba)(?:[?#].*)?$/i;

// Sources the browser can load on its own. Anything else is a workspace or local
// file reference and has to go through the authenticated file/media routes.
const isBrowserLoadableSrc = (src: string): boolean => /^(https?:|data:|blob:)/i.test(src);

// Turn the markdown src into the path the file-tree route expects. Relative
// paths are resolved against the project root server-side; absolute paths are
// accepted as long as they stay inside it.
const toWorkspacePath = (src: string): string => {
  let workspacePath = src.trim();
  if (workspacePath.startsWith('file://')) {
    workspacePath = workspacePath.slice('file://'.length);
  }
  if (workspacePath.startsWith('./')) {
    workspacePath = workspacePath.slice(2);
  }
  try {
    workspacePath = decodeURI(workspacePath);
  } catch {
    // Keep the raw value when it is not valid percent-encoding.
  }
  return workspacePath;
};

type LoadedImage = { key: string; url: string | null; failed: boolean };

/**
 * Resolves a markdown image src to something an <img> can display. Web, data
 * and blob URLs pass through untouched; workspace paths are fetched as blobs
 * through the module-level ref-counted LRU cache so remounting across stream
 * ticks or scroll boundaries paints synchronously on frame 1 without flicker.
 */
function useMarkdownImageSrc(
  src: string,
  projectId: string | null,
): { src: string | null; failed: boolean; cacheKey: string; fromCache: boolean } {
  const passthrough = isBrowserLoadableSrc(src);
  const key = `${projectId ?? ''}:${src}`;
  const cachedSync = !passthrough && src ? peekCachedImageUrl(key) : null;

  // Holds the latest fetched ObjectURL and failure status for the active key;
  // seeded from the synchronous cache so remounts never regress to a skeleton.
  const [loaded, setLoaded] = useState<LoadedImage | null>(() => (
    cachedSync ? { key, url: cachedSync, failed: false } : null
  ));

  useEffect(() => {
    if (passthrough || !src) {
      return;
    }

    let cancelled = false;
    const handle = acquireCachedImageUrl(key, async (signal) => {
      let response: Response | null = null;
      if (projectId) {
        response = await api.readFileBlob(projectId, toWorkspacePath(src), { signal });
      }
      // Fall back to `/api/assets/local-media` for absolute / file:// paths outside
      // the current workspace (e.g. Antigravity brain screenshots or /tmp captures).
      if ((!response || !response.ok) && api.assets?.localMedia) {
        response = await api.assets.localMedia(src, { signal });
      }
      if (!response || !response.ok) {
        return null;
      }
      return response.blob();
    });

    if (handle.url) {
      setLoaded((prev) => (prev?.key === key && prev.url === handle.url && !prev.failed
        ? prev
        : { key, url: handle.url, failed: false }));
    } else {
      void handle.promise.then((url) => {
        if (cancelled) {
          return;
        }
        if (url) {
          setLoaded({ key, url, failed: false });
        } else {
          setLoaded({ key, url: null, failed: true });
        }
      });
    }

    return () => {
      cancelled = true;
      handle.release();
    };
  }, [key, passthrough, projectId, src]);

  if (passthrough) {
    return { src, failed: false, cacheKey: src, fromCache: true };
  }
  if (cachedSync) {
    return { src: cachedSync, failed: false, cacheKey: key, fromCache: true };
  }
  const current = loaded && loaded.key === key ? loaded : null;
  return {
    src: current?.url ?? null,
    failed: current?.failed ?? false,
    cacheKey: key,
    fromCache: false,
  };
}

function MarkdownMediaPlayer({ kind, source, label }: { kind: 'video' | 'audio'; source: string; label: string }) {
  // Tracks decode/network failure so unsupported codecs degrade to a clean file pill.
  const [mediaFailed, setMediaFailed] = useState(false);
  const mediaUrl = isBrowserLoadableSrc(source) ? source : api.assets.localMediaUrl(source);

  if (mediaFailed) {
    return (
      <span
        className="my-1 inline-flex max-w-full items-center gap-1.5 rounded-md border border-border/60 bg-muted px-2 py-1 text-xs text-muted-foreground"
        title={source}
      >
        {kind === 'video' ? (
          <Film className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <Music className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        )}
        <span className="truncate">{label}</span>
      </span>
    );
  }

  if (kind === 'audio') {
    return (
      <div className="my-2 max-w-md rounded-xl border border-border/60 bg-muted/30 p-2.5 shadow-sm">
        <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-foreground/85">
          <Music className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
          <span className="truncate" title={source}>{label}</span>
        </div>
        <audio
          src={mediaUrl}
          controls
          preload="metadata"
          className="h-8 w-full"
          onError={() => setMediaFailed(true)}
        />
      </div>
    );
  }

  return (
    <figure className="my-2 max-w-xl overflow-hidden rounded-xl border border-border/60 bg-black shadow-sm">
      <video
        src={mediaUrl}
        controls
        playsInline
        preload="metadata"
        className="block max-h-[420px] w-full bg-black object-contain"
        onLoadedMetadata={(event) => {
          if (event.currentTarget.videoWidth === 0 || event.currentTarget.videoHeight === 0) {
            setMediaFailed(true);
          }
        }}
        onError={() => setMediaFailed(true)}
      />
      <figcaption className="flex items-center gap-1.5 bg-muted/90 px-3 py-1.5 text-xs text-muted-foreground">
        <Film className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate" title={source}>{label}</span>
      </figcaption>
    </figure>
  );
}

/**
 * `img` renderer for chat markdown. Shows images, videos, and audio the model
 * references by workspace or local path inline, with Kettu-style zero-flicker
 * LRU caching, 200ms delayed skeleton, aspect-ratio memory, and click-to-expand
 * lightbox. Used by Markdown.
 */
export function MarkdownImage({ node: _node, src, alt, title }: MarkdownImageProps) {
  const { t } = useTranslation();
  const projectId = useMarkdownWorkspaceProjectId();
  const source = src ?? '';
  const isVideo = VIDEO_EXT_PATTERN.test(source);
  const isAudio = !isVideo && AUDIO_EXT_PATTERN.test(source);
  const { src: resolved, failed, cacheKey, fromCache } = useMarkdownImageSrc(
    isVideo || isAudio ? '' : source,
    projectId,
  );
  // Controls whether the full-screen image lightbox modal is open.
  const [expanded, setExpanded] = useState(false);
  // Tracks the cacheKey whose <img> failed at runtime so broken blobs degrade cleanly.
  const [brokenKey, setBrokenKey] = useState<string | null>(null);
  // Remembers natural dimensions once decoded so subsequent mounts lock aspect-ratio immediately.
  const cachedDims = cacheKey ? getCachedImageDimensions(cacheKey) : null;
  // Tracks whether this image has decoded once (already-cached images skip fade-in to avoid blink).
  const [decodedKey, setDecodedKey] = useState<string | null>(() => (
    fromCache && cachedDims ? cacheKey : null
  ));

  if (!source) {
    return null;
  }

  const label = alt || title || source;

  if (isVideo) {
    return <MarkdownMediaPlayer kind="video" source={source} label={label} />;
  }

  if (isAudio) {
    return <MarkdownMediaPlayer kind="audio" source={source} label={label} />;
  }

  if (failed || brokenKey === cacheKey) {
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

  if (!resolved) {
    return (
      <span
        className="k-img-skeleton my-2 block max-w-md rounded-xl border border-border/50 bg-muted"
        style={cachedDims
          ? { aspectRatio: `${cachedDims.width} / ${cachedDims.height}`, maxHeight: '24rem' }
          : { height: '10rem' }}
      />
    );
  }

  const isDecoded = decodedKey === cacheKey || (fromCache && Boolean(cachedDims));

  return (
    <>
      <button
        type="button"
        onClick={() => setExpanded(true)}
        aria-label={t('chat:misc.expandImage', { name: label })}
        style={cachedDims
          ? { aspectRatio: `${cachedDims.width} / ${cachedDims.height}`, maxHeight: '24rem' }
          : undefined}
        className="relative my-2 block max-w-full overflow-hidden rounded-xl border border-border/50 bg-muted/30 shadow-sm focus:outline-none focus:ring-2 focus:ring-primary/60"
      >
        <img
          src={resolved}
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
            setDecodedKey(cacheKey);
          }}
          onError={() => {
            invalidateCachedImageUrl(cacheKey);
            setBrokenKey(cacheKey);
          }}
          className={`block max-h-96 max-w-full cursor-zoom-in object-contain transition-opacity duration-150 ${
            isDecoded ? 'opacity-100' : 'opacity-95'
          }`}
        />
      </button>
      {expanded && <ImageLightbox src={resolved} alt={label} onClose={() => setExpanded(false)} />}
    </>
  );
}
