import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { test } from 'vitest';

import { useKeyboardInset } from '@/shared/hooks/useKeyboardInset';

test('useKeyboardInset sets --keyboard-inset, --keyboard-height and tight attribute on visualViewport shrink', () => {
  const listeners = new Map<string, Set<() => void>>();
  const fakeViewport = {
    height: 800,
    offsetTop: 0,
    addEventListener(type: string, cb: () => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type: string, cb: () => void) {
      listeners.get(type)?.delete(cb);
    },
  };

  const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'visualViewport');
  const originalInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
  Object.defineProperty(window, 'visualViewport', { value: fakeViewport, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });

  const { unmount } = renderHook(() => useKeyboardInset());

  try {
    assert.equal(document.documentElement.hasAttribute('data-keyboard-inset'), false);

    // Simulate soft keyboard taking 540px (leaving 260px visible -> tight mode).
    act(() => {
      fakeViewport.height = 260;
      listeners.get('resize')?.forEach((fn) => fn());
    });

    assert.equal(document.documentElement.hasAttribute('data-keyboard-inset'), true);
    assert.equal(document.documentElement.hasAttribute('data-keyboard-tight'), true);
    assert.equal(document.documentElement.style.getPropertyValue('--keyboard-inset'), '540px');
    assert.equal(document.documentElement.style.getPropertyValue('--keyboard-height'), '540px');

    // Simulate keyboard closing.
    act(() => {
      fakeViewport.height = 800;
      listeners.get('resize')?.forEach((fn) => fn());
    });

    assert.equal(document.documentElement.hasAttribute('data-keyboard-inset'), false);
    assert.equal(document.documentElement.hasAttribute('data-keyboard-tight'), false);
    assert.equal(document.documentElement.style.getPropertyValue('--keyboard-inset'), '');
  } finally {
    unmount();
    if (originalDescriptor) {
      Object.defineProperty(window, 'visualViewport', originalDescriptor);
    } else {
      delete (window as { visualViewport?: unknown }).visualViewport;
    }
    if (originalInnerHeight) {
      Object.defineProperty(window, 'innerHeight', originalInnerHeight);
    }
  }
});
