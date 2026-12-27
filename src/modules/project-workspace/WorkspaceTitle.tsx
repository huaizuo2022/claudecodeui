import { useTranslation } from 'react-i18next';

import { LLMProviderLogo } from '@/shared/ui';
import type { AppTab, Project, ProjectSession } from '@/shared/types';
import { usePlugins } from '@/modules/plugins';
import { getSessionTitle } from '@/shared/utils';
import { useSessionTitleRename } from '@/modules/project-workspace/hooks/useSessionTitleRename';

type WorkspaceTitleProps = {
  activeTab: AppTab;
  selectedProject: Project;
  selectedSession: ProjectSession | null;
  shouldShowTasksTab: boolean;
  /** Persists a new title for a session; resolves false when the backend refuses it. */
  onRenameSession: (sessionId: string, summary: string) => Promise<boolean>;
};

function getTabTitle(activeTab: AppTab, shouldShowTasksTab: boolean, t: (key: string) => string, pluginDisplayName?: string) {
  if (activeTab.startsWith('plugin:') && pluginDisplayName) {
    return pluginDisplayName;
  }

  if (activeTab === 'files') {
    return t('mainContent.projectFiles');
  }

  if (activeTab === 'git') {
    return t('tabs.git');
  }

  if (activeTab === 'tasks' && shouldShowTasksTab) {
    return 'TaskMaster';
  }

  if (activeTab === 'browser') {
    return t('tabs.browser');
  }

  return t('misc.projectFallback');
}

/**
 * Rendered by WorkspaceHeader to label the workspace with the active session or
 * tab name. On the chat tab the session title can be double-clicked to rename
 * the session in place, as a second way in beside the sidebar's rename.
 */
export default function WorkspaceTitle({
  activeTab,
  selectedProject,
  selectedSession,
  shouldShowTasksTab,
  onRenameSession,
}: WorkspaceTitleProps) {
  const { t } = useTranslation();
  const { plugins } = usePlugins();

  const pluginDisplayName = activeTab.startsWith('plugin:')
    ? plugins.find((p) => p.name === activeTab.replace('plugin:', ''))?.displayName
    : undefined;

  const showSessionIcon = activeTab === 'chat' && Boolean(selectedSession);
  const showChatNewSession = activeTab === 'chat' && !selectedSession;
  const sessionTitle = selectedSession ? getSessionTitle(selectedSession) : '';

  const {
    isEditing: isRenaming,
    draft: renameDraft,
    isSaving: isSavingRename,
    inputRef: renameInputRef,
    startEditing: startRenaming,
    updateDraft: updateRenameDraft,
    cancelEditing: cancelRenaming,
    handleInputKeyDown: handleRenameKeyDown,
  } = useSessionTitleRename({
    sessionId: selectedSession?.id ?? null,
    currentTitle: sessionTitle,
    onRenameSession,
  });

  return (
    <div className="scrollbar-hide flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
      {showSessionIcon && (
        <div className="flex h-5 w-5 flex-shrink-0 items-center justify-center">
          <LLMProviderLogo provider={selectedSession?.__provider} className="h-4 w-4" />
        </div>
      )}

      <div className="min-w-0 flex-1">
        {activeTab === 'chat' && selectedSession ? (
          <div className="flex min-w-0 items-baseline gap-2">
            {isRenaming ? (
              <input
                ref={renameInputRef}
                type="text"
                value={renameDraft}
                onChange={(event) => updateRenameDraft(event.target.value)}
                onKeyDown={handleRenameKeyDown}
                // Clicking anywhere else cancels, as the sidebar's rename does.
                onBlur={cancelRenaming}
                readOnly={isSavingRename}
                aria-busy={isSavingRename}
                aria-label={t('mainContent.renameSessionLabel')}
                // Blur cancels, so a touch keyboard needs a key that commits.
                enterKeyHint="done"
                className="w-full max-w-md rounded-md bg-background px-1.5 py-0.5 text-[13px] font-medium leading-tight text-foreground shadow-[0_0_0_1px_var(--k-line-strong)] focus:outline-none focus:ring-2 focus:ring-primary/35"
              />
            ) : (
              <h2
                title={t('mainContent.renameSessionHint', { title: sessionTitle })}
                onDoubleClick={startRenaming}
                className="min-w-0 cursor-text truncate text-[13.5px] font-medium leading-tight tracking-[-0.005em] text-foreground"
              >
                {sessionTitle}
              </h2>
            )}
            <span className="hidden flex-shrink-0 text-[12px] text-foreground/30 sm:inline">/</span>
            <span className="hidden max-w-[180px] flex-shrink-0 truncate text-[12px] font-normal text-foreground/45 sm:inline">
              {selectedProject.displayName}
            </span>
          </div>
        ) : showChatNewSession ? (
          <div className="flex min-w-0 items-baseline gap-2">
            <h2 className="truncate text-[13.5px] font-medium leading-tight tracking-[-0.005em] text-foreground">
              {t('mainContent.newSession')}
            </h2>
            <span className="hidden flex-shrink-0 text-[12px] text-foreground/30 sm:inline">/</span>
            <span className="hidden max-w-[180px] flex-shrink-0 truncate text-[12px] font-normal text-foreground/45 sm:inline">
              {selectedProject.displayName}
            </span>
          </div>
        ) : (
          <div className="flex min-w-0 items-baseline gap-2">
            <h2 className="truncate text-[13.5px] font-medium leading-tight tracking-[-0.005em] text-foreground">
              {getTabTitle(activeTab, shouldShowTasksTab, t, pluginDisplayName)}
            </h2>
            <span className="hidden flex-shrink-0 text-[12px] text-foreground/30 sm:inline">/</span>
            <span className="hidden max-w-[180px] flex-shrink-0 truncate text-[12px] font-normal text-foreground/45 sm:inline">
              {selectedProject.displayName}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
