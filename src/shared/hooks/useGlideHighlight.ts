import { useCallback, useEffect, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';

type GlideHighlightOptions = {
  /** CSS selector for interactive rows inside the container that should attract the gliding pill. */
  itemSelector?: string;
  /** Optional border radius override for the pill (defaults to the CSS class radius of 8px). */
  borderRadius?: string;
};

type GlideHighlightHandlers = {
  containerRef: RefObject<HTMLDivElement>;
  pillRef: RefObject<HTMLSpanElement>;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerLeave: () => void;
};

/**
 * Shared by the sidebar and chat composer menus to replicate Kettu's
 * `.kettu-glide-fill` sliding hover pill across fine-pointer lists.
 */
export function useGlideHighlight(options: GlideHighlightOptions = {}): GlideHighlightHandlers {
  const { itemSelector = '[data-glide-item]', borderRadius } = options;
  const containerRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const activeElementRef = useRef<HTMLElement | null>(null);
  const hasVisiblePillRef = useRef(false);

  const hidePill = useCallback(() => {
    const pill = pillRef.current;
    activeElementRef.current = null;
    hasVisiblePillRef.current = false;
    if (!pill) return;
    pill.style.opacity = '0';
  }, []);

  const positionPill = useCallback((target: HTMLElement) => {
    const container = containerRef.current;
    const pill = pillRef.current;
    if (!container || !pill) return;

    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const scaleX = container.offsetWidth > 0 ? containerRect.width / container.offsetWidth : 1;
    const scaleY = container.offsetHeight > 0 ? containerRect.height / container.offsetHeight : 1;
    const left = (targetRect.left - containerRect.left) / scaleX - container.clientLeft + container.scrollLeft;
    const top = (targetRect.top - containerRect.top) / scaleY - container.clientTop + container.scrollTop;
    const width = targetRect.width / scaleX;
    const height = targetRect.height / scaleY;

    // Snap immediately on first entry from outside; glide smoothly between sibling rows.
    pill.dataset.glide = hasVisiblePillRef.current ? 'true' : 'false';
    pill.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    pill.style.width = `${width}px`;
    pill.style.height = `${height}px`;
    if (borderRadius) {
      pill.style.borderRadius = borderRadius;
    }
    pill.style.opacity = '1';
    hasVisiblePillRef.current = true;
  }, [borderRadius]);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === 'touch') return;
    const container = containerRef.current;
    if (!container) return;

    const hit = (event.target as HTMLElement | null)?.closest?.(itemSelector) as HTMLElement | null;
    if (!hit || !container.contains(hit) || hit.hasAttribute('disabled')) {
      if (activeElementRef.current) {
        hidePill();
      }
      return;
    }

    if (hit !== activeElementRef.current) {
      activeElementRef.current = hit;
      positionPill(hit);
    }
  }, [hidePill, itemSelector, positionPill]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    const handleScroll = () => {
      if (activeElementRef.current && container.contains(activeElementRef.current)) {
        positionPill(activeElementRef.current);
      }
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
    };
  }, [positionPill]);

  return {
    containerRef,
    pillRef,
    onPointerMove,
    onPointerLeave: hidePill,
  };
}
