import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import { FolderTree, GitBranch, Maximize2, Minimize2, X } from 'lucide-react';

import { FileTree } from '@/modules/file-tree';
import { GitPanel } from '@/modules/git-panel';
import type { DirectoryRevealRequest, FileOpenHandler, Project } from '@/shared/types';

export type SidePanelTab = 'git' | 'files';

const SIDE_PANEL_WIDTH_STORAGE_KEY = 'airhelm-side-panel-width';
const DEFAULT_SIDE_PANEL_WIDTH = 460;
const MIN_SIDE_PANEL_WIDTH = 320;
const MAX_SIDE_PANEL_WIDTH = 820;
const KEYBOARD_STEP = 24;

type WorkspaceSidePanelProps = {
  activePanel: SidePanelTab | null;
  onSelectPanel: (tab: SidePanelTab) => void;
  onClose: () => void;
  isMaximized: boolean;
  onToggleMaximize: () => void;
  selectedProject: Project;
  gitChangeCount: number;
  gitBranch: string | null;
  onFileOpen: FileOpenHandler;
  revealDirectory: DirectoryRevealRequest | null;
  onProjectSelect: (project: Project) => void;
  onProjectsRefresh: () => void;
};

function readInitialPanelWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_SIDE_PANEL_WIDTH;
  try {
    const raw = window.localStorage.getItem(SIDE_PANEL_WIDTH_STORAGE_KEY);
    const parsed = raw ? Number(raw) : NaN;
    if (Number.isFinite(parsed) && parsed >= MIN_SIDE_PANEL_WIDTH) {
      return Math.min(MAX_SIDE_PANEL_WIDTH, Math.round(parsed));
    }
  } catch {
    // Ignore storage read failures.
  }
  return DEFAULT_SIDE_PANEL_WIDTH;
}

function clampPanelWidth(width: number): number {
  return Math.round(Math.min(MAX_SIDE_PANEL_WIDTH, Math.max(MIN_SIDE_PANEL_WIDTH, width)));
}

/**
 * Rendered by WorkspaceMain as Kettu's glidable right-hand workbench pane
 * hosting Git and Files side-by-side with the live chat conversation.
 */
export default function WorkspaceSidePanel({
  activePanel,
  onSelectPanel,
  onClose,
  isMaximized,
  onToggleMaximize,
  selectedProject,
  gitChangeCount,
  gitBranch,
  onFileOpen,
  revealDirectory,
  onProjectSelect,
  onProjectsRefresh,
}: WorkspaceSidePanelProps) {
  // Persists the side panel's pixel width when docked alongside the chat column.
  const [panelWidth, setPanelWidth] = useState<number>(readInitialPanelWidth);
  // Tracks active pointer drag on the left vertical resizer for hairline highlight feedback.
  const [isDragging, setIsDragging] = useState(false);
  // Remembers which sub-panels have been mounted for the current project so closing hides rather than destroys state.
  const [mountedPanels, setMountedPanels] = useState<{ git: boolean; files: boolean }>({
    git: false,
    files: false,
  });

  const lastProjectIdRef = useRef(selectedProject.projectId);

  useEffect(() => {
    if (lastProjectIdRef.current !== selectedProject.projectId) {
      lastProjectIdRef.current = selectedProject.projectId;
      setMountedPanels({
        git: activePanel === 'git',
        files: activePanel === 'files',
      });
    }
  }, [activePanel, selectedProject.projectId]);

  useEffect(() => {
    if (!activePanel) return;
    setMountedPanels((prev) =>
      prev[activePanel] ? prev : { ...prev, [activePanel]: true },
    );
  }, [activePanel]);

  const persistWidth = useCallback((nextWidth: number) => {
    try {
      window.localStorage.setItem(SIDE_PANEL_WIDTH_STORAGE_KEY, String(nextWidth));
    } catch {
      // Ignore storage write failures.
    }
  }, []);

  const handleResizePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || isMaximized) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = panelWidth;
    setIsDragging(true);
    document.body.style.userSelect = 'none';

    let latestWidth = startWidth;

    const onMove = (moveEvent: PointerEvent) => {
      latestWidth = clampPanelWidth(startWidth + (startX - moveEvent.clientX));
      setPanelWidth(latestWidth);
    };

    const onUp = () => {
      setIsDragging(false);
      document.body.style.userSelect = '';
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      if (target.hasPointerCapture(event.pointerId)) {
        target.releasePointerCapture(event.pointerId);
      }
      persistWidth(latestWidth);
    };

    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  }, [isMaximized, panelWidth, persistWidth]);

  const handleResizeKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Home') {
      event.preventDefault();
      setPanelWidth(DEFAULT_SIDE_PANEL_WIDTH);
      persistWidth(DEFAULT_SIDE_PANEL_WIDTH);
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next = clampPanelWidth(
      panelWidth + (event.key === 'ArrowLeft' ? KEYBOARD_STEP : -KEYBOARD_STEP),
    );
    setPanelWidth(next);
    persistWidth(next);
  }, [panelWidth, persistWidth]);

  const handleResetWidth = useCallback(() => {
    setPanelWidth(DEFAULT_SIDE_PANEL_WIDTH);
    persistWidth(DEFAULT_SIDE_PANEL_WIDTH);
  }, [persistWidth]);

  const isVisible = activePanel !== null;
  if (!mountedPanels.git && !mountedPanels.files && !isVisible) {
    return null;
  }

  return (
    <div className={`flex min-h-0 ${!isVisible ? 'hidden' : isMaximized ? 'flex-1' : 'flex-shrink-0'}`}>
      {!isMaximized && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="调整右侧工作区宽度"
          aria-valuenow={panelWidth}
          aria-valuemin={MIN_SIDE_PANEL_WIDTH}
          aria-valuemax={MAX_SIDE_PANEL_WIDTH}
          title="拖动调整宽度 · 双击重置"
          data-dragging={isDragging ? 'true' : undefined}
          className="k-resizer"
          onPointerDown={handleResizePointerDown}
          onDoubleClick={handleResetWidth}
          onKeyDown={handleResizeKeyDown}
        />
      )}

      <aside
        className={`k-side-panel-enter flex min-h-0 flex-col border-l border-black/[0.06] bg-background dark:border-white/[0.08] ${
          isMaximized ? 'flex-1' : ''
        }`}
        style={!isMaximized ? { width: panelWidth } : undefined}
        data-workspace-side-panel="true"
      >
        {/* Kettu .kp-head--tabs style compact tab bar */}
        <div className="flex h-10 flex-shrink-0 items-center justify-between gap-2 border-b border-black/[0.06] px-2.5 dark:border-white/[0.08]">
          <div className="flex min-w-0 items-center gap-1" role="tablist" aria-label="右侧工具面板">
            <button
              type="button"
              role="tab"
              aria-selected={activePanel === 'git'}
              onClick={() => onSelectPanel('git')}
              className={`inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[12.5px] transition-colors ${
                activePanel === 'git'
                  ? 'bg-black/[0.06] font-medium text-foreground dark:bg-white/[0.09]'
                  : 'text-foreground/60 hover:bg-black/[0.035] hover:text-foreground dark:hover:bg-white/[0.05]'
              }`}
            >
              <GitBranch className="h-3.5 w-3.5" />
              <span>Git</span>
              {gitBranch && (
                <span className="max-w-[90px] truncate text-[11px] font-normal text-foreground/45">
                  {gitBranch}
                </span>
              )}
              {gitChangeCount > 0 && (
                <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-black/[0.07] px-1 text-[10.5px] font-medium tabular-nums text-foreground/75 dark:bg-white/[0.12]">
                  {gitChangeCount}
                </span>
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activePanel === 'files'}
              onClick={() => onSelectPanel('files')}
              className={`inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[12.5px] transition-colors ${
                activePanel === 'files'
                  ? 'bg-black/[0.06] font-medium text-foreground dark:bg-white/[0.09]'
                  : 'text-foreground/60 hover:bg-black/[0.035] hover:text-foreground dark:hover:bg-white/[0.05]'
              }`}
            >
              <FolderTree className="h-3.5 w-3.5" />
              <span>Files</span>
            </button>
          </div>

          <div className="flex flex-shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={onToggleMaximize}
              className="flex h-7 w-7 items-center justify-center rounded-[7px] text-foreground/50 transition-colors hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]"
              title={isMaximized ? '还原分屏' : '最大化面板'}
              aria-label={isMaximized ? '还原分屏' : '最大化面板'}
            >
              {isMaximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex h-7 w-7 items-center justify-center rounded-[7px] text-foreground/50 transition-colors hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]"
              title="关闭面板"
              aria-label="关闭面板"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Keep mounted views alive across tab switches and collapses */}
        <div className="relative min-h-0 flex-1 overflow-hidden">
          {mountedPanels.git && (
            <div className={`h-full overflow-hidden ${activePanel === 'git' ? 'block' : 'hidden'}`}>
              <GitPanel
                selectedProject={selectedProject}
                isMobile={false}
                onFileOpen={onFileOpen}
                onProjectSelect={onProjectSelect}
                onProjectsRefresh={onProjectsRefresh}
              />
            </div>
          )}

          {mountedPanels.files && (
            <div className={`h-full overflow-hidden ${activePanel === 'files' ? 'block' : 'hidden'}`}>
              <FileTree
                selectedProject={selectedProject}
                onFileOpen={onFileOpen}
                revealDirectory={revealDirectory}
              />
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
