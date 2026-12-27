import { useEffect } from 'react';

const KEYBOARD_INSET_ATTR = 'data-keyboard-inset';
const KEYBOARD_TIGHT_ATTR = 'data-keyboard-tight';
const PAGE_HIDDEN_ATTR = 'data-page-hidden';
const MIN_KEYBOARD_DELTA_PX = 60;
const KEYBOARD_TIGHT_HEIGHT_PX = 280;

/**
 * Mirrors Kettu's mobile `keyboard-inset` + page-visibility controller:
 * tracks `visualViewport` against a `100svh` hidden probe so iOS Safari and
 * mobile browsers that ignore `interactive-widget=resizes-content` still set
 * `--keyboard-inset`, `--keyboard-height`, `data-keyboard-inset`, and
 * `data-keyboard-tight`, and keeps the active composer scrolled into view.
 * Also toggles `data-page-hidden` on `<html>` so GPU shimmer/dot animations
 * pause automatically when the tab is backgrounded.
 */
export function useKeyboardInset(): void {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return undefined;
    }

    const root = document.documentElement;

    const syncVisibility = () => {
      root.toggleAttribute(PAGE_HIDDEN_ATTR, document.hidden);
    };
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);

    const visualViewport = window.visualViewport;
    if (!visualViewport) {
      return () => {
        document.removeEventListener('visibilitychange', syncVisibility);
        root.removeAttribute(PAGE_HIDDEN_ATTR);
      };
    }

    const probe = document.createElement('div');
    probe.style.cssText =
      'position:fixed;top:0;left:0;width:0;height:100svh;visibility:hidden;pointer-events:none;z-index:-1';
    document.body.appendChild(probe);

    let prevInset = 0;
    let prevVisibleHeight = Infinity;

    const updateInset = () => {
      const fullHeight = probe.getBoundingClientRect().height || window.innerHeight;
      const visibleHeight = visualViewport.height;
      const rawInset = Math.max(0, Math.round(fullHeight - visibleHeight - visualViewport.offsetTop));
      const nextInset = rawInset >= MIN_KEYBOARD_DELTA_PX ? rawInset : 0;

      if (nextInset === prevInset && Math.abs(visibleHeight - prevVisibleHeight) < 1) {
        return;
      }

      const shrank = visibleHeight < prevVisibleHeight;
      prevInset = nextInset;
      prevVisibleHeight = visibleHeight;

      const isTight = nextInset > 0 && visibleHeight < KEYBOARD_TIGHT_HEIGHT_PX;
      root.toggleAttribute(KEYBOARD_INSET_ATTR, nextInset > 0);
      root.toggleAttribute(KEYBOARD_TIGHT_ATTR, isTight);

      if (nextInset > 0) {
        const px = `${nextInset}px`;
        root.style.setProperty('--keyboard-inset', px);
        root.style.setProperty('--keyboard-height', px);
      } else {
        root.style.removeProperty('--keyboard-inset');
        root.style.removeProperty('--keyboard-height');
      }

      if (!shrank || (nextInset === 0 && !isTight)) {
        return;
      }

      const activeElement = document.activeElement as HTMLElement | null;
      const target = activeElement?.closest<HTMLElement>('[data-composer]') ?? activeElement;
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'nearest' });
      }
    };

    updateInset();
    visualViewport.addEventListener('resize', updateInset);
    visualViewport.addEventListener('scroll', updateInset);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(updateInset);
      resizeObserver.observe(probe);
    }

    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      visualViewport.removeEventListener('resize', updateInset);
      visualViewport.removeEventListener('scroll', updateInset);
      resizeObserver?.disconnect();
      probe.remove();
      root.removeAttribute(KEYBOARD_INSET_ATTR);
      root.removeAttribute(KEYBOARD_TIGHT_ATTR);
      root.removeAttribute(PAGE_HIDDEN_ATTR);
      root.style.removeProperty('--keyboard-inset');
      root.style.removeProperty('--keyboard-height');
    };
  }, []);
}
