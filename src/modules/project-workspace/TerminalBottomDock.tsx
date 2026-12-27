import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from 'react';
import {
  Bot,
  ChevronDown,
  Maximize2,
  Minimize2,
  Plus,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';

import { StandaloneShell } from '@/modules/standalone-shell';
import type { Project, ProjectSession } from '@/shared/types';

const DOCK_HEIGHT_STORAGE_KEY = 'airhelm-terminal-dock-height';
const DEFAULT_DOCK_HEIGHT = 260;
const MIN_DOCK_HEIGHT = 140;
const MAX_DOCK_RATIO = 0.68;
const KEYBOARD_RESIZE_STEP = 32;

type TerminalTabItem = {
  id: string;
  label: string;
  isPlainShell: boolean;
};

type TerminalBottomDockProps = {
  isOpen: boolean;
  onClose: () => void;
  project: Project;
  session: ProjectSession | null;
  containerRef: RefObject<HTMLDivElement>;
  /** Reports the number of live terminal tabs so the header button can display a status dot. */
  onTabCountChange?: (count: number) => void;
};

function readInitialDockHeight(): number {
  if (typeof window === 'undefined') return DEFAULT_DOCK_HEIGHT;
  try {
    const raw = window.localStorage.getItem(DOCK_HEIGHT_STORAGE_KEY);
    const parsed = raw ? Number(raw) : NaN;
    if (Number.isFinite(parsed) && parsed >= MIN_DOCK_HEIGHT) {
      return Math.round(parsed);
    }
  } catch {
    // Ignore storage read failures in restricted environments.
  }
  return DEFAULT_DOCK_HEIGHT;
}

function clampDockHeight(height: number, containerHeight: number): number {
  if (!Number.isFinite(containerHeight) || containerHeight <= 0) {
    return Math.max(MIN_DOCK_HEIGHT, Math.round(height));
  }
  const maxHeight = Math.max(MIN_DOCK_HEIGHT, Math.floor(containerHeight * MAX_DOCK_RATIO));
  return Math.round(Math.min(maxHeight, Math.max(MIN_DOCK_HEIGHT, height)));
}

/**
 * Rendered by WorkspaceMain beneath the chat column to replicate Kettu's
 * persistent, resizable multi-tab bottom terminal dock.
 */
export default function TerminalBottomDock({
  isOpen,
  onClose,
  project,
  session,
  containerRef,
  onTabCountChange,
}: TerminalBottomDockProps) {
  const nextTabIndexRef = useRef(2);
  // Persists the dock's vertical pixel height across resizes and sessions.
  const [height, setHeight] = useState<number>(readInitialDockHeight);
  // Tracks whether the dock temporarily fills the center column height.
  const [isMaximized, setIsMaximized] = useState(false);
  // Highlights the drag grip while the user drags the top resizer bar.
  const [isDragging, setIsDragging] = useState(false);
  // Keeps every opened terminal tab mounted so switching tabs or hiding the dock preserves PTY state.
  const [tabs, setTabs] = useState<TerminalTabItem[]>([]);
  // Identifies which terminal tab is currently foregrounded inside the dock.
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  // Tracks inline tab renaming (id + current draft) triggered by double-clicking a tab title.
  const [renamingTab, setRenamingTab] = useState<{ id: string; draft: string } | null>(null);

  const projectKey = project.projectId;
  const lastProjectKeyRef = useRef(projectKey);

  // Reset terminal tabs when the user switches to a different project workspace.
  useEffect(() => {
    if (lastProjectKeyRef.current !== projectKey) {
      lastProjectKeyRef.current = projectKey;
      nextTabIndexRef.current = 2;
      setTabs([]);
      setActiveTabId(null);
      setIsMaximized(false);
    }
  }, [projectKey]);

  // Lazily spawn the first plain shell tab the first time the dock is opened.
  useEffect(() => {
    if (isOpen && tabs.length === 0) {
      const initialId = `term-${projectKey}-1`;
      setTabs([{ id: initialId, label: 'Shell 1', isPlainShell: true }]);
      setActiveTabId(initialId);
    }
  }, [isOpen, projectKey, tabs.length]);

  useEffect(() => {
    onTabCountChange?.(tabs.length);
  }, [onTabCountChange, tabs.length]);

  const persistHeight = useCallback((nextHeight: number) => {
    try {
      if (nextHeight === DEFAULT_DOCK_HEIGHT) {
        window.localStorage.removeItem(DOCK_HEIGHT_STORAGE_KEY);
      } else {
        window.localStorage.setItem(DOCK_HEIGHT_STORAGE_KEY, String(nextHeight));
      }
    } catch {
      // Ignore storage write errors.
    }
  }, []);

  const handleAddTab = useCallback((isPlainShell: boolean) => {
    const seq = nextTabIndexRef.current;
    nextTabIndexRef.current += 1;
    const id = `term-${projectKey}-${seq}-${Date.now()}`;
    const label = isPlainShell ? `Shell ${seq}` : `Agent CLI ${seq}`;
    setTabs((prev) => [...prev, { id, label, isPlainShell }]);
    setActiveTabId(id);
  }, [projectKey]);

  const handleCloseTab = useCallback((tabId: string) => {
    setTabs((prev) => {
      const idx = prev.findIndex((item) => item.id === tabId);
      if (idx === -1) return prev;
      const next = prev.filter((item) => item.id !== tabId);
      if (next.length === 0) {
        setActiveTabId(null);
        onClose();
      } else if (activeTabId === tabId) {
        const fallback = next[Math.min(idx, next.length - 1)];
        setActiveTabId(fallback.id);
      }
      return next;
    });
  }, [activeTabId, onClose]);

  const commitRename = useCallback(() => {
    if (!renamingTab) return;
    const trimmed = renamingTab.draft.trim();
    if (trimmed) {
      setTabs((prev) =>
        prev.map((tab) => (tab.id === renamingTab.id ? { ...tab, label: trimmed } : tab)),
      );
    }
    setRenamingTab(null);
  }, [renamingTab]);

  const handleResizePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const startY = event.clientY;
    const startHeight = height;
    const containerHeight = containerRef.current?.clientHeight ?? 0;
    setIsMaximized(false);
    setIsDragging(true);
    document.body.style.userSelect = 'none';

    let latestHeight = startHeight;

    const onMove = (moveEvent: PointerEvent) => {
      latestHeight = clampDockHeight(startHeight + (startY - moveEvent.clientY), containerHeight);
      setHeight(latestHeight);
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
      persistHeight(latestHeight);
    };

    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  }, [containerRef, height, persistHeight]);

  const handleResizeKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    const containerHeight = containerRef.current?.clientHeight ?? 0;
    if (event.key === 'Home') {
      event.preventDefault();
      setIsMaximized(false);
      setHeight(DEFAULT_DOCK_HEIGHT);
      persistHeight(DEFAULT_DOCK_HEIGHT);
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    setIsMaximized(false);
    const delta = (event.shiftKey ? 3 : 1) * KEYBOARD_RESIZE_STEP;
    const next = clampDockHeight(
      height + (event.key === 'ArrowUp' ? delta : -delta),
      containerHeight,
    );
    setHeight(next);
    persistHeight(next);
  }, [containerRef, height, persistHeight]);

  const handleResetHeight = useCallback(() => {
    setIsMaximized(false);
    setHeight(DEFAULT_DOCK_HEIGHT);
    persistHeight(DEFAULT_DOCK_HEIGHT);
  }, [persistHeight]);

  // Never render DOM until at least one tab has been opened for this project.
  if (tabs.length === 0) {
    return null;
  }

  return (
    <div
      className={`flex min-h-0 flex-col bg-white dark:bg-[#1e1e1e] ${
        !isOpen ? 'hidden' : isMaximized ? 'flex-1' : 'flex-shrink-0'
      }`}
      style={isOpen && !isMaximized ? { height } : undefined}
      data-terminal-bottom-dock="true"
    >
      {/* Kettu horizontal dock resizer */}
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="horizontal"
        aria-label="调整终端高度"
        aria-valuenow={height}
        aria-valuemin={MIN_DOCK_HEIGHT}
        title="拖动调整高度 · 双击重置"
        data-dragging={isDragging ? 'true' : undefined}
        className="k-dock-resizer"
        onPointerDown={handleResizePointerDown}
        onDoubleClick={handleResetHeight}
        onKeyDown={handleResizeKeyDown}
      >
        <div className="k-dock-resizer__grip" />
      </div>

      {/* Kettu compact multi-tab header bar */}
      <div className="flex h-9 flex-shrink-0 items-center justify-between gap-2 border-b border-black/[0.06] bg-[var(--k-surface-tray)] px-2 dark:border-white/[0.08]">
        <div
          role="tablist"
          aria-label="终端标签页"
          className="scrollbar-hide flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          {tabs.map((tab) => {
            const isSelected = tab.id === activeTabId;
            const isRenaming = renamingTab?.id === tab.id;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={isSelected}
                onClick={() => setActiveTabId(tab.id)}
                onDoubleClick={() => setRenamingTab({ id: tab.id, draft: tab.label })}
                className={`group inline-flex h-[26px] max-w-[168px] flex-shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] px-2 text-[12px] transition-colors ${
                  isSelected
                    ? 'bg-white font-medium text-foreground shadow-[var(--k-card-shadow)] dark:bg-[#2a2a2d]'
                    : 'text-foreground/60 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]'
                }`}
              >
                {tab.isPlainShell ? (
                  <TerminalIcon className="h-3.5 w-3.5 flex-shrink-0 text-foreground/45" />
                ) : (
                  <Bot className="h-3.5 w-3.5 flex-shrink-0 text-primary" />
                )}
                {isRenaming ? (
                  <input
                    type="text"
                    autoFocus
                    value={renamingTab.draft}
                    onChange={(event) =>
                      setRenamingTab({ id: tab.id, draft: event.target.value })
                    }
                    onBlur={commitRename}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') commitRename();
                      if (event.key === 'Escape') setRenamingTab(null);
                    }}
                    onClick={(event) => event.stopPropagation()}
                    className="w-24 bg-transparent text-[12px] text-foreground outline-none"
                  />
                ) : (
                  <span className="truncate">{tab.label}</span>
                )}
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    handleCloseTab(tab.id);
                  }}
                  className="ml-0.5 flex h-4 w-4 items-center justify-center rounded text-foreground/40 opacity-0 transition-opacity hover:bg-black/[0.08] hover:text-foreground group-hover:opacity-100 dark:hover:bg-white/[0.12]"
                  title="关闭标签页"
                  aria-label={`关闭 ${tab.label}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            onClick={() => handleAddTab(true)}
            className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-[6px] text-foreground/55 transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
            title="新建 Shell 终端"
            aria-label="新建 Shell 终端"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => handleAddTab(false)}
            className="flex h-6 items-center gap-1 rounded-[6px] px-1.5 text-[11px] text-foreground/50 transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
            title="新建交互式 Agent CLI 终端"
          >
            <Bot className="h-3 w-3" />
            <span className="hidden sm:inline">CLI</span>
          </button>
        </div>

        <div className="flex flex-shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => setIsMaximized((prev) => !prev)}
            className="flex h-6 w-6 items-center justify-center rounded-[6px] text-foreground/55 transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
            title={isMaximized ? '还原终端高度' : '最大化终端'}
            aria-label={isMaximized ? '还原终端高度' : '最大化终端'}
          >
            {isMaximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-[6px] text-foreground/55 transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
            title="收起终端面板 (⌘J · 后台保持运行)"
            aria-label="收起终端面板"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Persistent xterm instances: hidden tabs stay mounted so PTY processes survive */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {tabs.map((tab) => {
          const isTabActive = isOpen && tab.id === activeTabId;
          return (
            <div
              key={tab.id}
              className={`h-full w-full ${isTabActive ? 'block' : 'hidden'}`}
            >
              <StandaloneShell
                project={project}
                session={tab.isPlainShell ? null : session}
                isPlainShell={tab.isPlainShell}
                isActive={isTabActive}
                autoConnect
                minimal={tab.isPlainShell}
                showHeader={false}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
