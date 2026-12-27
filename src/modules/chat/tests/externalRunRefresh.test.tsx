import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { Project, ProjectSession, SessionActivityMap } from '@/shared/types';

/**
 * External runs (Antigravity IDE / Claude CLI) appear in `processingSessions`
 * with `canInterrupt: false` and emit no live WebSocket stream frames.
 * `externalMessageUpdate` must still trigger a persisted-tail refresh for them,
 * while remaining suppressed during an active local bridge stream
 * (`canInterrupt: true`).
 */

vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      sessionTokenUsage: () => Promise.resolve({ ok: false, json: async () => ({}) }),
    },
  },
}));

const project: Project = {
  projectId: 'project-1',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'Repo',
  isStarred: false,
};

const session: ProjectSession = {
  id: 'session-ext',
  summary: 'External run',
  lastActivity: '2026-12-22T15:50:00.000Z',
  messageCount: 1,
} as ProjectSession;

function createMockStore() {
  const slot = { fetchedAt: 1, status: 'idle' as const, total: 1, hasMore: false, offset: 1 };
  return {
    fetchFromServer: vi.fn(async () => slot),
    fetchMore: vi.fn(),
    appendRealtime: vi.fn(),
    refreshLatestFromServer: vi.fn(async () => ({ slot, applied: true, changed: true, deferred: false })),
    setActiveSession: vi.fn(),
    isStale: vi.fn(() => false),
    updateStreaming: vi.fn(),
    finalizeStreaming: vi.fn(),
    getMessages: vi.fn(() => []),
    getSessionSlot: vi.fn(() => slot),
  };
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

test('externalMessageUpdate refreshes latest messages while an external Antigravity turn runs', async () => {
  const { useChatSessionState } = await import('@/modules/chat/hooks/useChatSessionState');
  const store = createMockStore();
  const processingSessions: SessionActivityMap = new Map([
    ['session-ext', { statusText: 'Running in Antigravity', canInterrupt: false, startedAt: 1 }],
  ]);

  const hook = renderHook(
    ({ externalMessageUpdate }: { externalMessageUpdate: number }) =>
      useChatSessionState({
        isActive: true,
        selectedProject: project,
        selectedSession: session,
        ws: null,
        sendMessage: vi.fn(),
        externalMessageUpdate,
        resetStreamingState: vi.fn(),
        statusCheckSentAtRef: { current: new Map() },
        lastSeqRef: { current: new Map() },
        sessionStore: store as never,
        processingSessions,
      }),
    { initialProps: { externalMessageUpdate: 0 } },
  );

  await waitFor(() => {
    assert.equal(store.fetchFromServer.mock.calls.length, 1);
  });

  await act(async () => {
    hook.rerender({ externalMessageUpdate: 1 });
  });

  await waitFor(() => {
    assert.equal(store.refreshLatestFromServer.mock.calls.length, 1);
  });
});

test('externalMessageUpdate skips tail refresh during an active local bridge stream', async () => {
  const { useChatSessionState } = await import('@/modules/chat/hooks/useChatSessionState');
  const store = createMockStore();
  const processingSessions: SessionActivityMap = new Map([
    ['session-ext', { statusText: 'Thinking', canInterrupt: true, startedAt: 1 }],
  ]);

  const hook = renderHook(
    ({ externalMessageUpdate }: { externalMessageUpdate: number }) =>
      useChatSessionState({
        isActive: true,
        selectedProject: project,
        selectedSession: session,
        ws: null,
        sendMessage: vi.fn(),
        externalMessageUpdate,
        resetStreamingState: vi.fn(),
        statusCheckSentAtRef: { current: new Map() },
        lastSeqRef: { current: new Map() },
        sessionStore: store as never,
        processingSessions,
      }),
    { initialProps: { externalMessageUpdate: 0 } },
  );

  await waitFor(() => {
    assert.equal(store.fetchFromServer.mock.calls.length, 1);
  });

  await act(async () => {
    hook.rerender({ externalMessageUpdate: 1 });
  });

  assert.equal(store.refreshLatestFromServer.mock.calls.length, 0);
});
