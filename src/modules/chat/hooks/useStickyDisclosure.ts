import { useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

import { findMessageScroller, getParentStickyOffset } from '@/modules/chat/utils/reasoningPresentation';

const MIN_STICKY_CONTENT_HEIGHT_PX = 220;
const STICKY_VIEWPORT_RATIO = 0.4;
const STICKY_HYSTERESIS_PX = 40;

type UseStickyDisclosureArgs = {
  kind: 'card' | 'group';
  open: boolean;
  enabled?: boolean;
  rootRef: RefObject<HTMLElement | null>;
  headerRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLElement | null>;
};

type UseStickyDisclosureResult = {
  sticky: boolean;
  stuck: boolean;
};

/**
 * Mirrors Kettu's dynamic sticky disclosure hook (`ta` / `di` in threads):
 * only activates sticky headers and bottom collapse footers when expanded
 * content exceeds a meaningful fraction of the viewport, writes parent group
 * header height into `--k-group-sticky-top` so nested headers stack cleanly,
 * and tracks `stuck` for crisp sticky divider styling.
 */
export function useStickyDisclosure({
  kind,
  open,
  enabled = true,
  rootRef,
  headerRef,
  contentRef,
}: UseStickyDisclosureArgs): UseStickyDisclosureResult {
  const active = open && enabled;
  // Tracks whether expanded content is tall enough to warrant a sticky header & bottom collapse row.
  const [sticky, setSticky] = useState(false);
  // Tracks whether the sticky header is currently pinned against the top of the message scroller.
  const [stuck, setStuck] = useState(false);
  const stickyRef = useRef(false);

  useLayoutEffect(() => {
    if (!active) {
      stickyRef.current = false;
      setSticky(false);
      setStuck(false);
      const root = rootRef.current;
      if (kind === 'group' && root) {
        root.style.removeProperty('--k-group-sticky-top');
      }
      return undefined;
    }

    const root = rootRef.current;
    const header = headerRef.current;
    const content = contentRef.current;
    if (!root || !header || !content) return undefined;

    const scroller = findMessageScroller(root);
    let frameId = 0;

    const measureSticky = () => {
      const contentHeight = content.scrollHeight || content.offsetHeight;
      const viewportHeight = scroller?.clientHeight || window.innerHeight || 720;
      const enterThreshold = Math.max(MIN_STICKY_CONTENT_HEIGHT_PX, Math.round(viewportHeight * STICKY_VIEWPORT_RATIO));
      const exitThreshold = Math.max(140, enterThreshold - STICKY_HYSTERESIS_PX);
      const nextSticky = stickyRef.current
        ? contentHeight >= exitThreshold
        : contentHeight >= enterThreshold;

      if (nextSticky !== stickyRef.current) {
        stickyRef.current = nextSticky;
        setSticky(nextSticky);
        if (!nextSticky) {
          setStuck(false);
        }
      }

      if (kind === 'group') {
        const headerHeight = Math.round(header.offsetHeight);
        if (nextSticky && headerHeight > 0) {
          root.style.setProperty('--k-group-sticky-top', `${headerHeight}px`);
        } else {
          root.style.removeProperty('--k-group-sticky-top');
        }
      }
    };

    const measureStuck = () => {
      frameId = 0;
      if (!stickyRef.current || !scroller || !root.isConnected || !header.isConnected) {
        setStuck(false);
        return;
      }
      const rootRect = root.getBoundingClientRect();
      const viewportTop = scroller.getBoundingClientRect().top;
      const parentOffset = kind === 'group' ? 0 : getParentStickyOffset(root);
      const headerHeight = header.offsetHeight || 36;
      const isPinned =
        rootRect.top <= viewportTop + parentOffset + 1
        && rootRect.bottom > viewportTop + parentOffset + headerHeight + 8;
      setStuck(isPinned);
    };

    const scheduleStuck = () => {
      if (frameId !== 0 || typeof requestAnimationFrame !== 'function') return;
      frameId = requestAnimationFrame(measureStuck);
    };

    measureSticky();
    scheduleStuck();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        measureSticky();
        scheduleStuck();
      });
      resizeObserver.observe(content);
      if (kind === 'group') {
        resizeObserver.observe(header);
      }
      if (scroller) {
        resizeObserver.observe(scroller);
      }
    }

    scroller?.addEventListener('scroll', scheduleStuck, { passive: true });

    return () => {
      scroller?.removeEventListener('scroll', scheduleStuck);
      resizeObserver?.disconnect();
      if (frameId !== 0 && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(frameId);
      }
      if (kind === 'group') {
        root.style.removeProperty('--k-group-sticky-top');
      }
    };
  }, [active, contentRef, headerRef, kind, rootRef]);

  return { sticky: active && sticky, stuck: active && sticky && stuck };
}
