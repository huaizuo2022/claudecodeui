import assert from 'node:assert/strict';

import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { beforeEach, test, vi } from 'vitest';

import type { Project, RecentConversationListItem } from '@/shared/types';
import { resetUserPreferences } from '@/shared/userSettings';
import {
  matchesTitleFilterPatterns,
  normalizeTitleFilterPatterns,
  readConversationTitleFilter,
  writeConversationTitleFilter,
} from '@/modules/sidebar/utils/sidebarStoredPreferences';

const recentConversationsSpy = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    recentConversations: (params: unknown) => recentConversationsSpy(params),
    archivedProjects: () => Promise.resolve({ ok: true, json: async () => ({ data: { projects: [] } }) }),
    getArchivedSessions: () => Promise.resolve({ ok: true, json: async () => ({ data: { sessions: [] } }) }),
    user: {
      savePreferences: () => Promise.resolve({ ok: true, json: async () => ({ success: true }) }),
    },
  },
}));

const { useSidebarController } = await import('@/modules/sidebar/hooks/useSidebarController');
const { default: ConversationTitleFilterDialog } = await import('@/modules/sidebar/ConversationTitleFilterDialog');

const t = ((key: string, fallback?: string | { defaultValue?: string }) =>
  typeof fallback === 'string' ? fallback : fallback?.defaultValue ?? key) as unknown as TFunction;

const conversation = (
  sessionId: string,
  sessionTitle: string,
): RecentConversationListItem => ({
  sessionId,
  provider: 'claude',
  projectId: 'project-1',
  projectDisplayName: 'VelvetChat',
  sessionTitle,
  lastActivity: '2026-09-22T09:30:00.000Z',
  isProjectStarred: true,
});

const starredProject: Project = {
  projectId: 'project-1',
  path: '/velvet',
  fullPath: '/velvet',
  displayName: 'VelvetChat',
  isStarred: true,
  sessions: [],
  sessionMeta: { hasMore: false, total: 0 },
};

const starredProjects: Project[] = [starredProject];
const emptySessionIds = new Set<string>();
const noop = () => {};

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
  recentConversationsSpy.mockReset();
  recentConversationsSpy.mockResolvedValue({
    ok: true,
    json: async () => ({
      data: {
        conversations: [
          conversation('cron-1', '线上异常巡检、修复、部署'),
          conversation('cron-2', '【每4小时】用户反馈巡检'),
          conversation('work-1', 'Skill 今日数据'),
        ],
        total: 3,
        hasMore: false,
      },
    }),
  });
});

test('title filter preference normalizes, deduplicates, and matches case-insensitively', () => {
  assert.deepEqual(
    normalizeTitleFilterPatterns(['  线上异常巡检 ', '', '每4小时', '每4小时', 'Foo', 'foo']),
    ['线上异常巡检', '每4小时', 'Foo'],
  );

  writeConversationTitleFilter({
    enabled: true,
    patterns: [' 线上异常巡检 ', '每4小时'],
  });
  assert.deepEqual(readConversationTitleFilter(), {
    enabled: true,
    patterns: ['线上异常巡检', '每4小时'],
  });

  assert.equal(matchesTitleFilterPatterns('线上异常巡检、修复、部署', ['线上异常巡检']), true);
  assert.equal(matchesTitleFilterPatterns('Skill 今日数据', ['线上异常巡检', '每4小时']), false);
});

test('useSidebarController forwards active title exclusions and refetches when toggled', async () => {
  const { result } = renderHook(() =>
    useSidebarController({
      projects: starredProjects,
      selectedProject: null,
      selectedSession: null,
      activeSessions: emptySessionIds,
      backgroundSessionIds: emptySessionIds,
      isLoading: false,
      isMobile: false,
      t,
      onRefresh: noop,
      onProjectSelect: noop,
      onSessionSelect: noop,
      setCurrentProject: noop,
      setSidebarVisible: noop,
      sidebarVisible: true,
    }),
  );

  act(() => {
    result.current.setSearchMode('conversations');
  });

  await waitFor(() => {
    assert.equal(recentConversationsSpy.mock.calls.length, 1);
  });
  assert.deepEqual(recentConversationsSpy.mock.calls[0][0], {
    limit: 40,
    offset: 0,
    provider: undefined,
    exclude: [],
  });

  act(() => {
    result.current.saveTitleFilter({ enabled: true, patterns: ['线上异常巡检', '每4小时'] });
  });

  await waitFor(() => {
    assert.equal(recentConversationsSpy.mock.calls.length, 2);
  });
  assert.deepEqual(recentConversationsSpy.mock.calls[1][0], {
    limit: 40,
    offset: 0,
    provider: undefined,
    exclude: ['线上异常巡检', '每4小时'],
  });
  // Starred view filters loaded conversations client-side using the same active rules.
  assert.deepEqual(
    result.current.starredConversations.map((item) => item.sessionId),
    ['work-1'],
  );

  act(() => {
    result.current.toggleTitleFilterEnabled();
  });

  await waitFor(() => {
    assert.equal(recentConversationsSpy.mock.calls.length, 3);
  });
  assert.deepEqual(recentConversationsSpy.mock.calls[2][0].exclude, []);
  assert.equal(result.current.starredConversations.length, 3);
});

test('ConversationTitleFilterDialog adds keywords and commits pending input on save', () => {
  const onSave = vi.fn();
  const onOpenChange = vi.fn();
  const { getByLabelText, getByPlaceholderText, getByText } = render(
    <ConversationTitleFilterDialog
      open
      onOpenChange={onOpenChange}
      titleFilter={{ enabled: true, patterns: ['线上异常巡检'] }}
      initialDraft="每4小时"
      onSave={onSave}
      t={t}
    />,
  );

  const input = getByPlaceholderText('e.g. 线上异常巡检 or 每4小时') as HTMLInputElement;
  assert.equal(input.value, '每4小时');

  fireEvent.click(getByText('Add'));
  assert.equal(input.value, '');

  fireEvent.change(input, { target: { value: 'daily-digest' } });
  fireEvent.click(getByText('Save'));

  assert.equal(onSave.mock.calls.length, 1);
  assert.deepEqual(onSave.mock.calls[0][0], {
    enabled: true,
    patterns: ['线上异常巡检', '每4小时', 'daily-digest'],
  });
  assert.equal(onOpenChange.mock.calls[0][0], false);
  assert.ok(getByLabelText('Remove 线上异常巡检'));
});
