import { Loader2 } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type ContextMenuAnchor =
  | { kind: 'point'; x: number; y: number }
  | { kind: 'rect'; rect: DOMRect; align?: 'left' | 'right' };

export type ContextMenuEntry =
  | { kind: 'separator'; key: string }
  | { kind: 'label'; key: string; text: string }
  | {
      kind: 'item';
      key: string;
      label: string;
      sublabel?: string;
      hint?: string;
      icon?: ReactNode;
      loading?: boolean;
      disabled?: boolean;
      danger?: boolean;
      active?: boolean;
      closeOnSelect?: boolean;
      onSelect: () => void;
    };

type ContextMenuProps = {
  anchor: ContextMenuAnchor | null;
  header?: ReactNode;
  entries: ContextMenuEntry[];
  width?: number;
  onClose: () => void;
};

const VIEWPORT_MARGIN = 10;

export function ContextMenu({
  anchor,
  header,
  entries,
  width = 248,
  onClose,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number; ready: boolean }>({
    left: -9999,
    top: -9999,
    ready: false,
  });

  useLayoutEffect(() => {
    if (!anchor) return;
    const el = menuRef.current;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const menuWidth = el?.offsetWidth || width;
    const menuHeight = el?.offsetHeight || 260;

    let left: number;
    let top: number;

    if (anchor.kind === 'point') {
      left = anchor.x;
      top = anchor.y;
      if (left + menuWidth > vw - VIEWPORT_MARGIN) {
        left = anchor.x - menuWidth;
      }
      if (top + menuHeight > vh - VIEWPORT_MARGIN) {
        top = anchor.y - menuHeight;
      }
    } else {
      const alignRight = anchor.align !== 'left';
      left = alignRight ? anchor.rect.right - menuWidth : anchor.rect.left;
      top = anchor.rect.bottom + 4;
      if (top + menuHeight > vh - VIEWPORT_MARGIN) {
        const above = anchor.rect.top - menuHeight - 4;
        if (above >= VIEWPORT_MARGIN) {
          top = above;
        }
      }
    }

    const clampedLeft = Math.max(
      VIEWPORT_MARGIN,
      Math.min(left, vw - menuWidth - VIEWPORT_MARGIN),
    );
    const clampedTop = Math.max(
      VIEWPORT_MARGIN,
      Math.min(top, vh - menuHeight - VIEWPORT_MARGIN),
    );

    setCoords({ left: clampedLeft, top: clampedTop, ready: true });
  }, [anchor, entries.length, width, header]);

  useEffect(() => {
    if (!anchor) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current && menuRef.current.contains(event.target as Node)) {
        return;
      }
      if (
        event.button === 0 &&
        event.target instanceof Element &&
        event.target.closest('[data-ctx-trigger="true"]')
      ) {
        return;
      }
      onClose();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const el = menuRef.current;
      if (!el) return;
      const buttons = Array.from(
        el.querySelectorAll<HTMLButtonElement>('button.k-ctx-menu__item:not(:disabled)'),
      );
      if (buttons.length === 0) return;
      event.preventDefault();
      const activeIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const nextIndex =
        activeIndex < 0
          ? event.key === 'ArrowDown'
            ? 0
            : buttons.length - 1
          : (activeIndex + delta + buttons.length) % buttons.length;
      buttons[nextIndex]?.focus();
    };

    const handleWindowBlur = () => onClose();
    const handleScroll = (event: Event) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) {
        return;
      }
      onClose();
    };

    window.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('resize', handleWindowBlur);
    window.addEventListener('scroll', handleScroll, true);

    return () => {
      window.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('resize', handleWindowBlur);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [anchor, onClose]);

  if (!anchor || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      className="k-ctx-menu"
      style={{
        left: coords.left,
        top: coords.top,
        width,
        opacity: coords.ready ? 1 : 0,
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {header && <div className="k-ctx-menu__head">{header}</div>}
      <div className="k-ctx-menu__list">
        {entries.map((entry) => {
          if (entry.kind === 'separator') {
            return <div key={entry.key} role="separator" className="k-ctx-menu__sep" />;
          }
          if (entry.kind === 'label') {
            return (
              <div key={entry.key} className="k-ctx-menu__section">
                {entry.text}
              </div>
            );
          }

          return (
            <button
              key={entry.key}
              type="button"
              role="menuitem"
              disabled={entry.disabled}
              className="k-ctx-menu__item"
              data-danger={entry.danger ? 'true' : undefined}
              data-active={entry.active ? 'true' : undefined}
              onClick={() => {
                if (entry.disabled) return;
                entry.onSelect();
                if (entry.closeOnSelect !== false) {
                  onClose();
                }
              }}
            >
              <span className="k-ctx-menu__icon">
                {entry.loading ? <Loader2 size={13.5} className="k-spin" /> : entry.icon}
              </span>
              <span className="k-ctx-menu__text">
                <span className="k-ctx-menu__label">{entry.label}</span>
                {entry.sublabel && <span className="k-ctx-menu__sublabel">{entry.sublabel}</span>}
              </span>
              {entry.hint && <span className="k-ctx-menu__hint">{entry.hint}</span>}
            </button>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
