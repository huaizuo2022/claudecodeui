import React, { useCallback, useEffect, useRef, type Dispatch, type SetStateAction, useState } from 'react';

import { ChatInterface } from '@/modules/chat';
import { FileTree } from '@/modules/file-tree';
import { StandaloneShell } from '@/modules/standalone-shell';
import { GitPanel } from '@/modules/git-panel';
import { PluginTabContent } from '@/modules/plugins';
import { BrowserUsePanel, useBrowserUseEnabled } from '@/modules/browser-use';
import { usePaletteOpsRegister } from '@/modules/command-palette';
import { TaskMasterPanel, useTaskMasterProjectSync, useTasksSettings } from '@/modules/task-master';
import type { AppTab, DirectoryRevealRequest, Project, ProjectSession, SessionEstablishedContext, SessionNavigationOptions, SettingsMainTab } from '@/shared/types';
import { useSetUiPreference, useUiPreferences } from '@/shared/context/UiPreferencesContext';
import { subscribeOpenSidePanel } from '@/shared/utils';
import { useFileOpenResolver } from '@/modules/project-workspace/hooks/useFileOpenResolver';
import { useGitBadgeCount } from '@/modules/project-workspace/hooks/useGitBadgeCount';
import { EditorSidebar, useEditorSidebar } from '@/modules/code-editor';
import TerminalBottomDock from '@/modules/project-workspace/TerminalBottomDock';
import WorkspaceHeader from '@/modules/project-workspace/WorkspaceHeader';
import WorkspaceSidePanel, { type SidePanelTab } from '@/modules/project-workspace/WorkspaceSidePanel';
import WorkspaceStateView from '@/modules/project-workspace/WorkspaceStateView';
import WorkspaceErrorBoundary from '@/modules/project-workspace/WorkspaceErrorBoundary';

type WorkspaceMainProps = {
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  /** The session id the route names, so the composer never mistakes "not resolved yet" for "brand-new chat". */
  routeSessionId?: string | null;
  activeTab: AppTab;
  setActiveTab: Dispatch<SetStateAction<AppTab>>;
  ws: WebSocket | null;
  sendMessage: (message: unknown) => void;
  isMobile: boolean;
  onMenuClick: () => void;
  isLoading: boolean;
  onNavigateToSession: (targetSessionId: string, options?: SessionNavigationOptions) => void;
  /** Opens a blank new session in a project — used by the chat to take a quote into one. */
  onNewSession: (project: Project) => void;
  onSessionEstablished: (sessionId: string, context: SessionEstablishedContext) => void;
  onShowSettings: (tab?: SettingsMainTab) => void;
  externalMessageUpdate: number;
  newSessionTrigger: number;
  /** Switches the app to another project — used by the git panel's Worktrees view. */
  onProjectSelect: (project: Project) => void;
  /** Silently re-syncs the sidebar project list after worktree projects change. */
  onProjectsRefresh: () => void;
  /** Persists a new title for a session; resolves false when the backend refuses it. Used by the header's inline rename. */
  onRenameSession: (sessionId: string, summary: string) => Promise<boolean>;
};

/** Rendered by ProjectMainRegion to show Kettu-style multi-pane workbench: chat column + persistent bottom terminal dock + right side panel (Git/Files). */
function WorkspaceMain({
  selectedProject,
  selectedSession,
  routeSessionId = null,
  activeTab,
  setActiveTab,
  ws,
  sendMessage,
  isMobile,
  onMenuClick,
  isLoading,
  onNavigateToSession,
  onNewSession,
  onSessionEstablished,
  onShowSettings,
  externalMessageUpdate,
  newSessionTrigger,
  onProjectSelect,
  onProjectsRefresh,
  onRenameSession,
}: WorkspaceMainProps) {
  const preferences = useUiPreferences();
  const setUiPreference = useSetUiPreference();
  const { hideToolActivity, showRawParameters, showThinking, sendByCtrlEnter, sidebarVisible } = preferences;
  const centerColumnRef = useRef<HTMLDivElement>(null);

  // Tracks which right-side desktop panel (Git or Files) is currently split beside the chat.
  const [activeSidePanel, setActiveSidePanel] = useState<SidePanelTab | null>(null);
  // Tracks whether the right-side workbench panel is temporarily maximized over the chat column.
  const [sidePanelMaximized, setSidePanelMaximized] = useState(false);
  // Controls whether the persistent multi-tab terminal dock beneath the chat is expanded.
  const [terminalDockOpen, setTerminalDockOpen] = useState(false);
  // Mirrors the count of live terminal tabs inside TerminalBottomDock for the header status dot.
  const [terminalTabCount, setTerminalTabCount] = useState(0);

  const gitBadge = useGitBadgeCount(selectedProject);

  const handleToggleHideToolActivity = useCallback(() => {
    setUiPreference('hideToolActivity', !hideToolActivity);
  }, [hideToolActivity, setUiPreference]);

  const handleExpandSidebar = useCallback(() => {
    setUiPreference('sidebarVisible', true);
  }, [setUiPreference]);

  const handleToggleSidePanel = useCallback((panel: SidePanelTab) => {
    setActiveSidePanel((prev) => {
      if (prev === panel) {
        setSidePanelMaximized(false);
        return null;
      }
      return panel;
    });
  }, []);

  const handleSelectSidePanel = useCallback((panel: SidePanelTab) => {
    setActiveSidePanel(panel);
  }, []);

  const handleCloseSidePanel = useCallback(() => {
    setActiveSidePanel(null);
    setSidePanelMaximized(false);
  }, []);

  const handleToggleTerminalDock = useCallback(() => {
    setTerminalDockOpen((prev) => !prev);
  }, []);

  const { tasksEnabled, isTaskMasterInstalled } = useTasksSettings();
  const browserUseEnabled = useBrowserUseEnabled();

  useTaskMasterProjectSync(selectedProject);
  // The folder an in-chat `path/` reference asked to reveal. Held as an object
  // so that re-clicking the same folder is a new request the tree acts on.
  const [revealDirectory, setRevealDirectory] = useState<DirectoryRevealRequest | null>(null);

  const shouldShowTasksTab = Boolean(tasksEnabled && isTaskMasterInstalled);
  const shouldShowBrowserTab = browserUseEnabled;

  const {
    openFiles,
    editingFile,
    editorWidth,
    editorExpanded,
    hasManualWidth,
    resizeHandleRef,
    handleFileOpen,
    handleSelectTab,
    handleCloseTab,
    handleCloseEditor,
    handleToggleEditorExpand,
    handleResizeStart,
    handleUnsavedChangesChange,
  } = useEditorSidebar({
    selectedProject,
    isMobile,
  });

  // Resolves bare/partial file references (e.g. links inside chat messages) to
  // real project files before opening them in the in-app editor.
  const resolvedFileOpen = useFileOpenResolver(selectedProject, handleFileOpen);

  // Route desktop `git`, `files`, and `shell` tab requests (e.g. from ⌘K Command Palette)
  // straight into the non-destructive Kettu side panel or bottom terminal dock while keeping chat visible.
  useEffect(() => {
    if (isMobile) return;
    if (activeTab === 'git') {
      setActiveSidePanel('git');
      setActiveTab('chat');
    } else if (activeTab === 'files') {
      setActiveSidePanel('files');
      setActiveTab('chat');
    } else if (activeTab === 'shell') {
      setTerminalDockOpen(true);
      setActiveTab('chat');
    }
  }, [activeTab, isMobile, setActiveTab]);

  // Listen for cross-module requests (e.g., chat turn-change cards opening Git review).
  useEffect(() => {
    return subscribeOpenSidePanel((panel) => {
      if (isMobile) {
        setActiveTab(panel);
      } else {
        setActiveSidePanel(panel);
      }
    });
  }, [isMobile, setActiveTab]);

  // Kettu-style desktop workbench shortcuts: ⌘B sidebar, ⌘J / Ctrl+` terminal dock, ⌘⇧G Git, ⌘⇧E Files.
  useEffect(() => {
    if (isMobile) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      const lowerKey = event.key.toLowerCase();

      if (mod && !event.shiftKey && !event.altKey && lowerKey === 'b') {
        event.preventDefault();
        setUiPreference('sidebarVisible', !sidebarVisible);
        return;
      }

      if ((mod && !event.shiftKey && !event.altKey && lowerKey === 'j') || (event.ctrlKey && !event.metaKey && event.key === '`')) {
        event.preventDefault();
        setTerminalDockOpen((prev) => !prev);
        return;
      }

      if (mod && event.shiftKey && !event.altKey && lowerKey === 'g') {
        event.preventDefault();
        handleToggleSidePanel('git');
        return;
      }

      if (mod && event.shiftKey && !event.altKey && lowerKey === 'e') {
        event.preventDefault();
        handleToggleSidePanel('files');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleToggleSidePanel, isMobile, setUiPreference, sidebarVisible]);

  useEffect(() => {
    if (!shouldShowTasksTab && activeTab === 'tasks') {
      setActiveTab('chat');
    }
  }, [shouldShowTasksTab, activeTab, setActiveTab]);

  useEffect(() => {
    if (!shouldShowBrowserTab && activeTab === 'browser') {
      setActiveTab('chat');
    }
  }, [shouldShowBrowserTab, activeTab, setActiveTab]);

  // Stable so React.memo(ChatInterface) can bail out: an inline arrow here made
  // every WorkspaceMain render re-render the whole chat tree, including during
  // an editor-divider drag.
  const showAllTasks = useCallback(() => {
    setActiveTab('tasks');
  }, [setActiveTab]);

  const openFile = useCallback((filePath: string) => {
    if (handleFileOpen(filePath)) {
      if (isMobile) {
        setActiveTab('files');
      } else {
        setActiveSidePanel('files');
      }
    }
  }, [handleFileOpen, isMobile, setActiveTab]);

  // Opens the editor side panel in place, keeping the current tab (e.g. chat).
  const openFileInEditor = useCallback((filePath: string, line?: number | null) => {
    resolvedFileOpen(filePath, undefined, line);
  }, [resolvedFileOpen]);

  // Directories cannot be read as text: reveal them in the file tree instead.
  const openDirectory = useCallback((directoryPath: string) => {
    if (isMobile) {
      setActiveTab('files');
    } else {
      setActiveSidePanel('files');
    }
    setRevealDirectory({ path: directoryPath });
  }, [isMobile, setActiveTab]);

  // Stable arguments keep usePaletteOpsRegister's effect from tearing down and
  // rewriting the whole palette registry on every render.
  usePaletteOpsRegister({ openFile, openFileInEditor, openDirectory });

  if (isLoading) {
    return (
      <WorkspaceStateView
        mode="loading"
        isMobile={isMobile}
        onMenuClick={onMenuClick}
        onOpenSession={onNavigateToSession}
      />
    );
  }

  if (!selectedProject) {
    return (
      <WorkspaceStateView
        mode="empty"
        isMobile={isMobile}
        onMenuClick={onMenuClick}
        onOpenSession={onNavigateToSession}
      />
    );
  }

  const hideCenterColumn = editorExpanded || (!isMobile && sidePanelMaximized && activeSidePanel !== null);

  return (
    <div className="flex h-full flex-col">
      <WorkspaceHeader
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        selectedProject={selectedProject}
        selectedSession={selectedSession}
        shouldShowTasksTab={shouldShowTasksTab}
        shouldShowBrowserTab={shouldShowBrowserTab}
        isMobile={isMobile}
        onMenuClick={onMenuClick}
        onRenameSession={onRenameSession}
        hideToolActivity={hideToolActivity}
        onToggleHideToolActivity={handleToggleHideToolActivity}
        isSidebarCollapsed={!sidebarVisible}
        onExpandSidebar={handleExpandSidebar}
        activeSidePanel={activeSidePanel}
        onToggleSidePanel={handleToggleSidePanel}
        isTerminalDockOpen={terminalDockOpen}
        terminalTabCount={terminalTabCount}
        onToggleTerminalDock={handleToggleTerminalDock}
        gitChangeCount={gitBadge.changeCount}
        gitBranch={gitBadge.branch}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Center column: chat/active view on top + persistent bottom terminal dock beneath */}
        <div
          ref={centerColumnRef}
          className={`flex min-h-0 min-w-[260px] flex-1 flex-col overflow-hidden ${hideCenterColumn ? 'hidden' : ''}`}
        >
          <div className="min-h-0 flex-1 overflow-hidden">
            <div className={`h-full ${activeTab === 'chat' ? 'block' : 'hidden'}`}>
              <WorkspaceErrorBoundary showDetails>
                <ChatInterface
                  isActive={activeTab === 'chat'}
                  selectedProject={selectedProject}
                  selectedSession={selectedSession}
                  routeSessionId={routeSessionId}
                  ws={ws}
                  sendMessage={sendMessage}
                  onFileOpen={handleFileOpen}
                  onNavigateToSession={onNavigateToSession}
                  onStartNewSession={onNewSession}
                  onSessionEstablished={onSessionEstablished}
                  onShowSettings={onShowSettings}
                  showRawParameters={showRawParameters}
                  showThinking={showThinking}
                  hideToolActivity={hideToolActivity}
                  sendByCtrlEnter={sendByCtrlEnter}
                  externalMessageUpdate={externalMessageUpdate}
                  newSessionTrigger={newSessionTrigger}
                  onShowAllTasks={tasksEnabled ? showAllTasks : null}
                />
              </WorkspaceErrorBoundary>
            </div>

            {isMobile && activeTab === 'files' && (
              <div className="h-full overflow-hidden">
                <FileTree
                  selectedProject={selectedProject}
                  onFileOpen={handleFileOpen}
                  revealDirectory={revealDirectory}
                />
              </div>
            )}

            {isMobile && activeTab === 'shell' && (
              <div className="h-full w-full overflow-hidden">
                <StandaloneShell
                  project={selectedProject}
                  session={selectedSession}
                  isPlainShell
                  showHeader={false}
                  isActive={activeTab === 'shell'}
                />
              </div>
            )}

            {isMobile && activeTab === 'git' && (
              <div className="h-full overflow-hidden">
                <GitPanel
                  selectedProject={selectedProject}
                  isMobile={isMobile}
                  onFileOpen={handleFileOpen}
                  onProjectSelect={onProjectSelect}
                  onProjectsRefresh={onProjectsRefresh}
                />
              </div>
            )}

            {shouldShowTasksTab && <TaskMasterPanel isVisible={activeTab === 'tasks'} />}

            {shouldShowBrowserTab && activeTab === 'browser' && (
              <div className="h-full overflow-hidden">
                <BrowserUsePanel isVisible={activeTab === 'browser'} onShowSettings={onShowSettings} />
              </div>
            )}

            {activeTab.startsWith('plugin:') && (
              <div className="h-full overflow-hidden">
                <PluginTabContent
                  pluginName={activeTab.replace('plugin:', '')}
                  selectedProject={selectedProject}
                  selectedSession={selectedSession}
                />
              </div>
            )}
          </div>

          {!isMobile && (
            <TerminalBottomDock
              isOpen={terminalDockOpen}
              onClose={() => setTerminalDockOpen(false)}
              project={selectedProject}
              session={selectedSession}
              containerRef={centerColumnRef}
              onTabCountChange={setTerminalTabCount}
            />
          )}
        </div>

        {/* Desktop right-side split panel (Git & Files side-by-side with Chat) */}
        {!isMobile && !editorExpanded && (
          <WorkspaceSidePanel
            activePanel={activeSidePanel}
            onSelectPanel={handleSelectSidePanel}
            onClose={handleCloseSidePanel}
            isMaximized={sidePanelMaximized}
            onToggleMaximize={() => setSidePanelMaximized((prev) => !prev)}
            selectedProject={selectedProject}
            gitChangeCount={gitBadge.changeCount}
            gitBranch={gitBadge.branch}
            onFileOpen={handleFileOpen}
            revealDirectory={revealDirectory}
            onProjectSelect={onProjectSelect}
            onProjectsRefresh={onProjectsRefresh}
          />
        )}

        <EditorSidebar
          openFiles={openFiles}
          editingFile={editingFile}
          isMobile={isMobile}
          editorExpanded={editorExpanded}
          editorWidth={editorWidth}
          hasManualWidth={hasManualWidth}
          resizeHandleRef={resizeHandleRef}
          onResizeStart={handleResizeStart}
          onSelectTab={handleSelectTab}
          onCloseTab={handleCloseTab}
          onCloseEditor={handleCloseEditor}
          onToggleEditorExpand={handleToggleEditorExpand}
          onUnsavedChangesChange={handleUnsavedChangesChange}
          projectPath={selectedProject.path}
          fillSpace={activeTab === 'files'}
        />
      </div>
    </div>
  );
}

export default React.memo(WorkspaceMain);
