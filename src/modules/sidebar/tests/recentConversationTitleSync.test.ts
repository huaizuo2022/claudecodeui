import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { beforeEach, test, vi } from 'vitest';

import type { Project, RecentConversationListItem } from '@/shared/types';

/**
 * The Conversations list keeps its own copy of each session's title and is
 * fetched only when its tab opens. A session renamed from the workspace header
 * is patched straight into `projects`, so the list has to fold that title in
 * itself, or the highlighted row would keep the old name beside the new header.
 */

const recentConversationsResponse = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    recentConversations: () => recentConversationsResponse(),
    archivedProjects: () => Promise.resolve({ ok: true, json: async () => ({ data: { projects: [] } }) }),
    getArchivedSessions: () => Promise.resolve({ ok: true, json: async () => ({ data: { sessions: [] } }) }),
  },
}));

const { useSidebarController } = await import('@/modules/sidebar/hooks/useSidebarController');

const t = ((key: string) => key) as unknown as TFunction;

const conversation = (sessionId: string, sessionTitle: string): RecentConversationListItem => ({
  sessionId,
  provider: 'claude',
  projectId: 'project-1',
  projectDisplayName: 'repo',
  sessionTitle,
  lastActivity: '2026-09-22T09:30:00.000Z',
});

const buildProject = (summaries: Record<string, string>): Project => ({
  projectId: 'project-1',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'repo',
  isStarred: false,
  sessions: Object.entries(summaries).map(([id, summary]) => ({ id, summary, __provider: 'claude' as const })),
  sessionMeta: { hasMore: false, total: Object.keys(summaries).length },
});

const renderController = (
  initialProjects: Project[],
  initialActiveSessions: ReadonlySet<string> = new Set<string>(),
  initialBackgroundSessionIds: ReadonlySet<string> = new Set<string>(),
) => renderHook(
  ({
    projects,
    activeSessions,
    backgroundSessionIds,
  }: {
    projects: Project[];
    activeSessions: ReadonlySet<string>;
    backgroundSessionIds: ReadonlySet<string>;
  }) => useSidebarController({
    projects,
    selectedProject: null,
    selectedSession: null,
    activeSessions,
    backgroundSessionIds,
    isLoading: false,
    isMobile: false,
    t,
    onRefresh: vi.fn(),
    onProjectSelect: vi.fn(),
    onSessionSelect: vi.fn(),
    setCurrentProject: vi.fn(),
    setSidebarVisible: vi.fn(),
    sidebarVisible: true,
  }),
  {
    initialProps: {
      projects: initialProjects,
      activeSessions: initialActiveSessions,
      backgroundSessionIds: initialBackgroundSessionIds,
    },
  },
);

const openConversationsTab = async (
  initialProjects: Project[],
  initialActiveSessions: ReadonlySet<string> = new Set<string>(),
  initialBackgroundSessionIds: ReadonlySet<string> = new Set<string>(),
) => {
  const rendered = renderController(initialProjects, initialActiveSessions, initialBackgroundSessionIds);
  act(() => {
    rendered.result.current.setSearchMode('conversations');
  });
  await waitFor(() => {
    assert.equal(rendered.result.current.recentConversations.length, 2);
  });
  return rendered;
};

beforeEach(() => {
  localStorage.clear();
  recentConversationsResponse.mockReset();
  recentConversationsResponse.mockResolvedValue({
    ok: true,
    json: async () => ({
      data: {
        conversations: [conversation('session-1', 'Original title'), conversation('session-2', 'session-2')],
        total: 2,
        hasMore: false,
      },
    }),
  });
});

test('a title renamed in `projects` lands on the matching conversation row', async () => {
  const { result, rerender } = await openConversationsTab([buildProject({ 'session-1': 'Original title', 'session-2': '' })]);

  rerender({
    projects: [buildProject({ 'session-1': 'Renamed from header', 'session-2': '' })],
    activeSessions: new Set<string>(),
    backgroundSessionIds: new Set<string>(),
  });

  assert.deepEqual(
    result.current.recentConversations.map((row) => row.sessionTitle),
    ['Renamed from header', 'session-2'],
  );
  // No refetch was needed for the row to catch up.
  assert.equal(recentConversationsResponse.mock.calls.length, 1);
});

test('rows keep their identity, and an unnamed session keeps its id, when nothing was renamed', async () => {
  const { result, rerender } = await openConversationsTab([buildProject({ 'session-1': 'Original title', 'session-2': '' })]);
  const rowsBefore = result.current.recentConversations;

  rerender({
    projects: [buildProject({ 'session-1': 'Original title', 'session-2': '' })],
    activeSessions: new Set<string>(),
    backgroundSessionIds: new Set<string>(),
  });

  assert.equal(result.current.recentConversations, rowsBefore);
});

test('running sessions and newer project activity move to the top in descending order', async () => {
  recentConversationsResponse.mockResolvedValue({
    ok: true,
    json: async () => ({
      data: {
        conversations: [
          { ...conversation('session-1', 'Newer idle'), lastActivity: '2026-09-22T10:00:00.000Z' },
          { ...conversation('session-2', 'Older session'), lastActivity: '2026-09-22T09:00:00.000Z' },
        ],
        total: 2,
        hasMore: false,
      },
    }),
  });

  const { result, rerender } = await openConversationsTab([buildProject({ 'session-1': 'Newer idle', 'session-2': 'Older session' })]);
  assert.deepEqual(result.current.recentConversations.map((row) => row.sessionId), ['session-1', 'session-2']);

  // Marking session-2 active promotes it above the newer idle row immediately.
  rerender({
    projects: [buildProject({ 'session-1': 'Newer idle', 'session-2': 'Older session' })],
    activeSessions: new Set(['session-2']),
    backgroundSessionIds: new Set<string>(),
  });
  assert.deepEqual(result.current.recentConversations.map((row) => row.sessionId), ['session-2', 'session-1']);

  // Once idle again, a newer lastActivity folded from `projects` keeps session-2 first.
  const updatedProject: Project = {
    projectId: 'project-1',
    path: '/repo',
    fullPath: '/repo',
    displayName: 'repo',
    isStarred: false,
    sessions: [
      { id: 'session-1', summary: 'Newer idle', lastActivity: '2026-09-22T10:00:00.000Z', __provider: 'claude' as const },
      { id: 'session-2', summary: 'Older session', lastActivity: '2026-09-22T11:00:00.000Z', __provider: 'claude' as const },
    ],
    sessionMeta: { hasMore: false, total: 2 },
  };
  rerender({
    projects: [updatedProject],
    activeSessions: new Set<string>(),
    backgroundSessionIds: new Set<string>(),
  });
  assert.deepEqual(result.current.recentConversations.map((row) => row.sessionId), ['session-2', 'session-1']);
  assert.equal(result.current.recentConversations[0]?.lastActivity, '2026-09-22T11:00:00.000Z');
});
