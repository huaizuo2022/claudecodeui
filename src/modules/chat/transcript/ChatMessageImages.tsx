import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';
import {
  acquireCachedImageUrl,
  invalidateCachedImageUrl,
  peekCachedImageUrl,
} from '@/shared/utils';
import { ImageLightbox } from '@/shared/ui';
import type { ChatImage } from '@/shared/types';

export { ImageLightbox };

type ChatMessageImagesProps = {
  images: ChatImage[];
  projectId?: string | null;
  align?: 'start' | 'end';
};

/**
 * Resolves one chat image to a displayable src. Inline data URLs are used
 * directly; path-based attachments go through the ref-counted LRU blob cache
 * so scrolling or re-rendering never revokes and flashes thumbnails.
 */
function useChatImageSrc(image: ChatImage, projectId?: string | null): { src: string | null; failed: boolean; cacheKey: string } {
  const imagePath = image.path || '';
  const cacheKey = image.data ? '' : `chat-img:${projectId ?? ''}:${imagePath}`;
  const syncCached = !image.data && cacheKey ? peekCachedImageUrl(cacheKey) : null;

  // Holds the resolved URL for the current attachment; seeded synchronously from cache.
  const [state, setState] = useState<{ key: string; url: string | null; failed: boolean }>(() => (
    image.data
      ? { key: 'inline', url: image.data, failed: false }
      : syncCached
        ? { key: cacheKey, url: syncCached, failed: false }
        : { key: cacheKey, url: null, failed: false }
  ));

  useEffect(() => {
    if (image.data) {
      setState({ key: 'inline', url: image.data, failed: false });
      return;
    }

    if (!imagePath) {
      setState({ key: '', url: null, failed: true });
      return;
    }

    const filename = imagePath.split(/[\\/]/).pop() || '';
    let cancelled = false;

    const handle = acquireCachedImageUrl(cacheKey, async (signal) => {
      const candidateRequests: Array<() => Promise<Response>> = [
        () => api.assets.image(filename, { signal }),
        ...(projectId
          ? [() => api.readFileBlob(projectId, imagePath, { signal })]
          : []),
      ];

      for (const requestCandidate of candidateRequests) {
        try {
          const response = await requestCandidate();
          if (!response.ok) {
            continue;
          }
          return await response.blob();
        } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') {
            return null;
          }
        }
      }
      return null;
    });

    if (handle.url) {
      setState({ key: cacheKey, url: handle.url, failed: false });
    } else {
      void handle.promise.then((url) => {
        if (cancelled) {
          return;
        }
        if (url) {
          setState({ key: cacheKey, url, failed: false });
        } else {
          setState({ key: cacheKey, url: null, failed: true });
        }
      });
    }

    return () => {
      cancelled = true;
      handle.release();
    };
  }, [cacheKey, image.data, imagePath, projectId]);

  if (image.data) {
    return { src: image.data, failed: false, cacheKey: '' };
  }
  if (syncCached) {
    return { src: syncCached, failed: false, cacheKey };
  }
  const current = state.key === cacheKey ? state : null;
  return {
    src: current?.url ?? null,
    failed: current?.failed ?? false,
    cacheKey,
  };
}

function ChatMessageImage({ image, projectId }: { image: ChatImage; projectId?: string | null }) {
  const { t } = useTranslation();
  const { src, failed, cacheKey } = useChatImageSrc(image, projectId);
  // Controls whether the fullscreen lightbox overlay is shown for this thumbnail.
  const [expanded, setExpanded] = useState(false);
  // Tracks whether the <img> failed to decode so broken cached entries can degrade cleanly.
  const [broken, setBroken] = useState(false);
  const alt = image.name || 'Attached image';

  if (failed || broken) {
    return (
      <div className="flex h-28 w-28 items-center justify-center rounded-xl border border-border/50 bg-muted px-2 text-center text-[10px] text-muted-foreground">
        {alt}
      </div>
    );
  }

  if (!src) {
    return <div className="k-img-skeleton h-28 w-28 rounded-xl border border-border/50 bg-muted" />;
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
          loading="lazy"
          decoding="async"
          onError={() => {
            if (cacheKey) {
              invalidateCachedImageUrl(cacheKey);
            }
            setBroken(true);
          }}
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
