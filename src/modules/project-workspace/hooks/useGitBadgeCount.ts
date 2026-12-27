import { useCallback, useEffect, useState } from 'react';

import { api } from '@/shared/api';
import type { GitStatusResponse, Project } from '@/shared/types';
import { subscribeGitStatusChanged } from '@/shared/utils';

type GitBadgeState = {
  branch: string | null;
  changeCount: number;
  isRepo: boolean;
};

const EMPTY_BADGE: GitBadgeState = {
  branch: null,
  changeCount: 0,
  isRepo: false,
};

/**
 * Lightweight project-scoped Git summary used by WorkspaceHeader and
 * WorkspaceSidePanel to show the live branch name and dirty file count
 * without mounting the full GitPanel.
 */
export function useGitBadgeCount(selectedProject: Project | null): GitBadgeState {
  // Holds the latest branch and deduplicated working-tree change count for the active project.
  const [badge, setBadge] = useState<GitBadgeState>(EMPTY_BADGE);

  const projectId = selectedProject?.projectId ?? null;

  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!projectId) {
      setBadge(EMPTY_BADGE);
      return;
    }

    try {
      const response = await api.git.status(projectId, { signal });
      if (!response.ok) return;
      const data = (await response.json()) as GitStatusResponse;
      if (signal?.aborted) return;

      if (data.notGitRepository || data.error) {
        setBadge(EMPTY_BADGE);
        return;
      }

      const uniqueFiles = new Set<string>([
        ...(data.modified ?? []),
        ...(data.added ?? []),
        ...(data.deleted ?? []),
        ...(data.untracked ?? []),
        ...(data.staged ?? []),
      ]);

      setBadge({
        branch: data.branch ?? null,
        changeCount: uniqueFiles.size,
        isRepo: true,
      });
    } catch {
      // Best-effort header badge; ignore transient network or abort failures.
    }
  }, [projectId]);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);

    const handleFocus = () => {
      void refresh();
    };
    window.addEventListener('focus', handleFocus);

    const unsubscribe = subscribeGitStatusChanged((changedProjectId) => {
      if (!changedProjectId || changedProjectId === projectId) {
        void refresh();
      }
    });

    return () => {
      controller.abort();
      window.removeEventListener('focus', handleFocus);
      unsubscribe();
    };
  }, [projectId, refresh]);

  return badge;
}
