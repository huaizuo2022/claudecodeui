import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Film, ImageOff, Music } from 'lucide-react';

import { api } from '@/shared/api';
import { useMarkdownWorkspaceProjectId } from '@/modules/chat/context/MarkdownWorkspaceContext';
import { ImageLightbox } from '@/modules/chat/transcript/ChatMessageImages';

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
 * (a bare <img src> cannot carry the auth header) and exposed as object URLs.
 */
function useMarkdownImageSrc(src: string, projectId: string | null): { src: string | null; failed: boolean } {
  const passthrough = isBrowserLoadableSrc(src);
  // Keyed by what was requested so a src change reads as "loading" until the
  // new fetch settles, without resetting state synchronously in the effect.
  const key = `${projectId ?? ''}:${src}`;
  // Tracks the latest fetched object URL and failure state for the active key.
  const [loaded, setLoaded] = useState<LoadedImage | null>(null);

  useEffect(() => {
    if (passthrough || !src) {
      return;
    }

    let objectUrl: string | null = null;
    const controller = new AbortController();

    const load = async () => {
      try {
        let response: Response | null = null;
        if (projectId) {
          response = await api.readFileBlob(projectId, toWorkspacePath(src), { signal: controller.signal });
        }
        // Fall back to `/api/assets/local-media` for absolute / file:// paths outside
        // the current workspace (e.g. Antigravity brain screenshots or /tmp captures).
        if (!response || !response.ok) {
          response = await api.assets.localMedia(src, { signal: controller.signal });
        }
        if (!response.ok) {
          setLoaded({ key, url: null, failed: true });
          return;
        }
        const blob = await response.blob();
        objectUrl = URL.createObjectURL(blob);
        setLoaded({ key, url: objectUrl, failed: false });
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          return;
        }
        setLoaded({ key, url: null, failed: true });
      }
    };

    void load();

    return () => {
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [key, passthrough, projectId, src]);

  if (passthrough) {
    return { src, failed: false };
  }
  const current = loaded && loaded.key === key ? loaded : null;
  return { src: current?.url ?? null, failed: current?.failed ?? false };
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
 * references by workspace or local path inline, with click-to-expand lightbox
 * for images and Range-streamed playback for video/audio. Used by Markdown.
 */
export function MarkdownImage({ node: _node, src, alt, title }: MarkdownImageProps) {
  const { t } = useTranslation();
  const projectId = useMarkdownWorkspaceProjectId();
  const source = src ?? '';
  const isVideo = VIDEO_EXT_PATTERN.test(source);
  const isAudio = !isVideo && AUDIO_EXT_PATTERN.test(source);
  const { src: resolved, failed } = useMarkdownImageSrc(isVideo || isAudio ? '' : source, projectId);
  // Controls whether the full-screen image lightbox modal is open.
  const [expanded, setExpanded] = useState(false);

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

  if (failed) {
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
    return <span className="my-2 block h-40 max-w-md animate-pulse rounded-xl border border-border/50 bg-muted" />;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setExpanded(true)}
        aria-label={t('chat:misc.expandImage', { name: label })}
        className="my-2 block max-w-full overflow-hidden rounded-xl border border-border/50 bg-muted/30 shadow-sm focus:outline-none focus:ring-2 focus:ring-primary/60"
      >
        <img
          src={resolved}
          alt={alt ?? ''}
          title={title}
          loading="lazy"
          className="block max-h-96 max-w-full cursor-zoom-in object-contain"
        />
      </button>
      {expanded && <ImageLightbox src={resolved} alt={label} onClose={() => setExpanded(false)} />}
    </>
  );
}
