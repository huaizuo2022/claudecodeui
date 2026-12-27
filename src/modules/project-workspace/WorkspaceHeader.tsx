import { useEffect, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import {
  Eye,
  EyeOff,
  FolderTree,
  GitBranch,
  PanelLeftOpen,
  Pin,
  QrCode,
  Terminal as TerminalIcon,
} from 'lucide-react';

import type { AppTab, Project, ProjectSession } from '@/shared/types';
import { getAirhelmDesktopBridge, isAirhelmMacDesktop } from '@/shared/utils';
import MobileMenuButton from '@/modules/project-workspace/MobileMenuButton';
import type { SidePanelTab } from '@/modules/project-workspace/WorkspaceSidePanel';
import WorkspaceConnectionStatus from '@/modules/project-workspace/WorkspaceConnectionStatus';
import WorkspaceTitle from '@/modules/project-workspace/WorkspaceTitle';

type WorkspaceHeaderProps = {
  activeTab: AppTab;
  setActiveTab: Dispatch<SetStateAction<AppTab>>;
  selectedProject: Project;
  selectedSession: ProjectSession | null;
  shouldShowTasksTab: boolean;
  shouldShowBrowserTab: boolean;
  isMobile: boolean;
  onMenuClick: () => void;
  /** Persists a new title for a session; resolves false when the backend refuses it. */
  onRenameSession: (sessionId: string, summary: string) => Promise<boolean>;
  /** Whether consecutive thinking & tool calls are currently collapsed into summary rows. */
  hideToolActivity?: boolean;
  /** Toggles tool-activity collapsing from the workspace header. */
  onToggleHideToolActivity?: () => void;
  /** Whether the desktop sidebar is currently collapsed (used for macOS traffic-light clearance & expand button). */
  isSidebarCollapsed?: boolean;
  /** Re-expands the desktop sidebar from the header button. */
  onExpandSidebar?: () => void;
  /** Currently open right-side workbench panel on desktop (`git` | `files` | null). */
  activeSidePanel?: SidePanelTab | null;
  /** Toggles a right-side workbench panel on desktop. */
  onToggleSidePanel?: (panel: SidePanelTab) => void;
  /** Whether the bottom terminal dock is expanded. */
  isTerminalDockOpen?: boolean;
  /** Number of live background terminal tabs in the dock. */
  terminalTabCount?: number;
  /** Toggles the bottom terminal dock. */
  onToggleTerminalDock?: () => void;
  /** Live working-tree change count for the header Git badge. */
  gitChangeCount?: number;
  /** Live active branch name for the header Git tooltip/pill. */
  gitBranch?: string | null;
};

const HEADER_TOOL_BTN_BASE =
  'airhelm-no-drag inline-flex h-7 items-center justify-center gap-1.5 rounded-[7px] text-[12px] font-medium transition-colors';

/** Rendered by WorkspaceMain to show the workspace title, Kettu-style workbench panel toggles, and chat connection status. */
export default function WorkspaceHeader({
  activeTab,
  setActiveTab,
  selectedProject,
  selectedSession,
  shouldShowTasksTab,
  isMobile,
  onMenuClick,
  onRenameSession,
  hideToolActivity = false,
  onToggleHideToolActivity,
  isSidebarCollapsed = false,
  onExpandSidebar,
  activeSidePanel = null,
  onToggleSidePanel,
  isTerminalDockOpen = false,
  terminalTabCount = 0,
  onToggleTerminalDock,
  gitChangeCount = 0,
  gitBranch = null,
}: WorkspaceHeaderProps) {
  const desktopBridge = getAirhelmDesktopBridge();
  const isMacDesktop = isAirhelmMacDesktop();
  // Mirrors the Electron BrowserWindow always-on-top pin state for the header toggle button.
  const [isPinned, setIsPinned] = useState(false);

  useEffect(() => {
    let active = true;
    void desktopBridge?.getAlwaysOnTop?.().then((pinned) => {
      if (active) setIsPinned(Boolean(pinned));
    });
    return () => {
      active = false;
    };
  }, [desktopBridge]);

  const showMacCollapsedExpand = !isMobile && isMacDesktop && isSidebarCollapsed && Boolean(onExpandSidebar);

  const handleGitClick = () => {
    if (isMobile) {
      setActiveTab(activeTab === 'git' ? 'chat' : 'git');
      return;
    }
    onToggleSidePanel?.('git');
  };

  const handleFilesClick = () => {
    if (isMobile) {
      setActiveTab(activeTab === 'files' ? 'chat' : 'files');
      return;
    }
    onToggleSidePanel?.('files');
  };

  const handleTerminalClick = () => {
    if (isMobile) {
      setActiveTab(activeTab === 'shell' ? 'chat' : 'shell');
      return;
    }
    onToggleTerminalDock?.();
  };

  const isGitActive = isMobile ? activeTab === 'git' : activeSidePanel === 'git';
  const isFilesActive = isMobile ? activeTab === 'files' : activeSidePanel === 'files';
  const isTerminalActive = isMobile ? activeTab === 'shell' : isTerminalDockOpen;

  return (
    <header
      className="airhelm-workspace-header pwa-header-safe flex h-[44px] flex-shrink-0 items-center border-b border-black/[0.06] bg-background/95 px-3 backdrop-blur-sm dark:border-white/[0.08] sm:px-3.5"
      onDoubleClick={() => {
        if (desktopBridge?.toggleMaximize) {
          void desktopBridge.toggleMaximize();
        }
      }}
    >
      <div
        className={`flex min-w-0 flex-1 items-center gap-1.5 ${
          showMacCollapsedExpand ? 'airhelm-mac-traffic-inset pl-[72px]' : ''
        }`}
      >
        {isMobile && <MobileMenuButton onMenuClick={onMenuClick} />}

        {showMacCollapsedExpand && (
          <button
            type="button"
            onClick={onExpandSidebar}
            className={`${HEADER_TOOL_BTN_BASE} w-7 text-foreground/55 hover:bg-black/[0.045] hover:text-foreground dark:hover:bg-white/[0.07]`}
            title="展开侧边栏 (⌘B)"
            aria-label="展开侧边栏"
          >
            <PanelLeftOpen className="h-4 w-4" />
          </button>
        )}

        <WorkspaceTitle
          activeTab={activeTab}
          selectedProject={selectedProject}
          selectedSession={selectedSession}
          shouldShowTasksTab={shouldShowTasksTab}
          onRenameSession={onRenameSession}
        />

        {/* Kettu-style right-side workbench surface toggles (Files · Git · Terminal Dock) */}
        <div className="airhelm-no-drag flex flex-shrink-0 items-center gap-1">
          {!isMobile && activeTab !== 'chat' && (
            <button
              type="button"
              onClick={() => setActiveTab('chat')}
              className={`${HEADER_TOOL_BTN_BASE} px-2 text-foreground/70 hover:bg-black/[0.045] hover:text-foreground dark:hover:bg-white/[0.07]`}
            >
              返回聊天
            </button>
          )}

          {(onToggleSidePanel || isMobile) && (
            <>
              <button
                type="button"
                onClick={handleFilesClick}
                aria-pressed={isFilesActive}
                className={`${HEADER_TOOL_BTN_BASE} px-2 ${
                  isFilesActive
                    ? 'bg-black/[0.07] text-foreground dark:bg-white/[0.11]'
                    : 'text-foreground/60 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]'
                }`}
                title="文件树 (⌘⇧E)"
              >
                <FolderTree className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">文件</span>
              </button>

              <button
                type="button"
                onClick={handleGitClick}
                aria-pressed={isGitActive}
                className={`${HEADER_TOOL_BTN_BASE} px-2 ${
                  isGitActive
                    ? 'bg-black/[0.07] text-foreground dark:bg-white/[0.11]'
                    : 'text-foreground/60 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]'
                }`}
                title={gitBranch ? `Git 控制台 · ${gitBranch} (⌘⇧G)` : 'Git 控制台 (⌘⇧G)'}
              >
                <GitBranch className="h-3.5 w-3.5" />
                <span className="hidden md:inline">Git</span>
                {gitChangeCount > 0 && (
                  <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-black/[0.08] px-1 text-[10.5px] font-medium tabular-nums text-foreground/80 dark:bg-white/[0.14]">
                    {gitChangeCount}
                  </span>
                )}
              </button>
            </>
          )}

          {(onToggleTerminalDock || isMobile) && (
            <button
              type="button"
              onClick={handleTerminalClick}
              aria-pressed={isTerminalActive}
              className={`${HEADER_TOOL_BTN_BASE} relative px-2 ${
                isTerminalActive
                  ? 'bg-black/[0.07] text-foreground dark:bg-white/[0.11]'
                  : 'text-foreground/60 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]'
              }`}
              title="终端控制台 (⌘J)"
            >
              <TerminalIcon className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">终端</span>
              {!isTerminalActive && terminalTabCount > 0 && (
                <span
                  className="h-1.5 w-1.5 rounded-full bg-emerald-500"
                  title={`${terminalTabCount} 个终端在后台运行`}
                />
              )}
            </button>
          )}

          <div className="mx-0.5 hidden h-3.5 w-[0.5px] bg-black/[0.09] dark:bg-white/[0.12] sm:block" />

          {activeTab === 'chat' && onToggleHideToolActivity && (
            <button
              type="button"
              onClick={onToggleHideToolActivity}
              className={`${HEADER_TOOL_BTN_BASE} px-2 ${
                hideToolActivity
                  ? 'text-foreground/55 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]'
                  : 'bg-black/[0.06] text-foreground dark:bg-white/[0.10]'
              }`}
              title={hideToolActivity ? '展开全部工具调用与思考过程' : '折叠工具调用与思考过程'}
              aria-pressed={hideToolActivity}
            >
              {hideToolActivity ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              <span className="hidden xl:inline">{hideToolActivity ? '极简过程' : '详细过程'}</span>
            </button>
          )}

          {desktopBridge?.toggleAlwaysOnTop && (
            <button
              type="button"
              onClick={() => {
                void desktopBridge.toggleAlwaysOnTop?.().then((next) => {
                  setIsPinned(Boolean(next));
                });
              }}
              aria-pressed={isPinned}
              className={`${HEADER_TOOL_BTN_BASE} w-7 ${
                isPinned
                  ? 'bg-[var(--k-accent-soft)] text-[var(--k-accent)] shadow-[inset_0_0_0_0.5px_rgba(0,96,226,0.28)]'
                  : 'text-foreground/55 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]'
              }`}
              title={isPinned ? '取消窗口置顶 (⌘⇧T)' : '窗口置顶 (⌘⇧T)'}
            >
              <Pin className={`h-3.5 w-3.5 ${isPinned ? 'fill-current' : ''}`} />
            </button>
          )}

          {desktopBridge?.openTrayPanel && (
            <button
              type="button"
              onClick={() => void desktopBridge.openTrayPanel?.()}
              className={`${HEADER_TOOL_BTN_BASE} w-7 text-foreground/55 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]`}
              title="连接手机（扫码）"
              aria-label="连接手机（扫码）"
            >
              <QrCode className="h-3.5 w-3.5" />
            </button>
          )}

          <WorkspaceConnectionStatus />
        </div>
      </div>
    </header>
  );
}
