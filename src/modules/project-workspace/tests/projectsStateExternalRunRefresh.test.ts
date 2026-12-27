import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { GetSessionActivity, Project, SessionActivity } from '@/shared/types';

/**
 * Regression guard for external-run transcript refreshes.
 *
 * A turn running in Antigravity IDE or the Claude CLI is reported in
 * `processingSessions` with `canInterrupt: false` and emits no local bridge
 * stream frames. When its transcript changes on disk and the watcher pushes
 * `session_upserted`, `useProjectsState` must still signal the viewed chat pane
 * to reload — while still suppressing reloads during an active local bridge
 * stream (`canInterrupt: true`).
 */

const projectsResponse = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    projects: () => projectsResponse(),
    projectTaskmaster: () => Promise.resolve({ ok: false }),
    sessionDetails: () => Promise.resolve({ ok: false }),
    projectSessions: () => Promise.resolve({ ok: false }),
  },
}));

type ServerEventListener = (event: Record<string, unknown>) => void;

const listeners = new Set<ServerEventListener>();

const emit = (event: Record<string, unknown>) => {
  for (const listener of listeners) {
    listener(event);
  }
};

const SESSION_ID = 'antigravity-session-1';

const buildProject = (): Project => ({
  projectId: 'project-1',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'Repo',
  isStarred: false,
  sessions: [
    {
      id: SESSION_ID,
      summary: 'Working session',
      lastActivity: '2026-12-22T15:50:00.000Z',
      messageCount: 1,
    },
  ],
  sessionMeta: { hasMore: false, total: 1 },
});

const upsertEvent = () => ({
  kind: 'session_upserted',
  sessionId: SESSION_ID,
  providerSessionId: SESSION_ID,
  provider: 'antigravity',
  session: {
    id: SESSION_ID,
    summary: 'Working session',
    lastActivity: '2026-12-22T15:56:00.000Z',
    messageCount: 2,
  },
  project: {
    projectId: 'project-1',
    path: '/repo',
    fullPath: '/repo',
    displayName: 'Repo',
    isStarred: false,
  },
  timestamp: '2026-12-22T15:56:00.000Z',
});

const renderWithActivity = async (activity: SessionActivity | undefined) => {
  const { useProjectsState } = await import(
    '@/modules/project-workspace/hooks/useProjectsState'
  );
  const getSessionActivity: GetSessionActivity = (id) =>
    id === SESSION_ID ? activity : undefined;

  return renderHook(() =>
    useProjectsState({
      sessionId: SESSION_ID,
      navigate: vi.fn(),
      subscribe: (listener: ServerEventListener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      isMobile: false,
      isSessionProcessing: (id) => Boolean(id === SESSION_ID && activity && !activity.background),
      getSessionActivity,
    }),
  );
};

beforeEach(() => {
  localStorage.clear();
  projectsResponse.mockReset();
  projectsResponse.mockResolvedValue({
    ok: true,
    json: async () => [buildProject()],
  });
  listeners.clear();
});

afterEach(() => {
  vi.resetModules();
});

test('session_upserted refreshes the viewed session while it runs externally in Antigravity', async () => {
  const { result } = await renderWithActivity({
    statusText: 'Running in Antigravity',
    canInterrupt: false,
    startedAt: 1,
  });

  await waitFor(() => {
    assert.equal(result.current.selectedSession?.id, SESSION_ID);
  });

  const before = result.current.externalMessageUpdate;
  act(() => {
    emit(upsertEvent());
  });

  assert.equal(result.current.externalMessageUpdate, before + 1);
  assert.equal(result.current.sidebarSharedProps.attentionSessionIds.has(SESSION_ID), false);
});

test('session_upserted suppresses reload while a local bridge stream owns the viewed session', async () => {
  const { result } = await renderWithActivity({
    statusText: 'Thinking',
    canInterrupt: true,
    startedAt: 1,
  });

  await waitFor(() => {
    assert.equal(result.current.selectedSession?.id, SESSION_ID);
  });

  const before = result.current.externalMessageUpdate;
  act(() => {
    emit(upsertEvent());
  });

  assert.equal(result.current.externalMessageUpdate, before);
  assert.equal(result.current.sidebarSharedProps.attentionSessionIds.has(SESSION_ID), false);
});
