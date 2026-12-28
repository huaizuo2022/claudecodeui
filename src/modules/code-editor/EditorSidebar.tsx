import { useCallback, useState, useEffect, useRef } from 'react';
import type { MouseEvent, MutableRefObject } from 'react';
import { FileCode2, FileText, X } from 'lucide-react';

import type { CodeEditorFile } from '@/shared/types';
import CodeEditor from '@/modules/code-editor/CodeEditor';

type EditorSidebarProps = {
  openFiles?: CodeEditorFile[];
  editingFile: CodeEditorFile | null;
  isMobile: boolean;
  editorExpanded: boolean;
  editorWidth: number;
  hasManualWidth: boolean;
  resizeHandleRef: MutableRefObject<HTMLDivElement | null>;
  onResizeStart: (event: MouseEvent<HTMLDivElement>) => void;
  onSelectTab?: (file: CodeEditorFile) => void;
  onCloseTab?: (file: CodeEditorFile) => void;
  onCloseEditor: () => void;
  onToggleEditorExpand: () => void;
  // Forwarded to CodeEditor so useEditorSidebar can refuse to swap a dirty
  // buffer for another file without asking.
  onUnsavedChangesChange?: (hasUnsavedChanges: boolean) => void;
  projectPath?: string;
  fillSpace?: boolean;
};

function getTabKey(file: CodeEditorFile): string {
  return `${file.projectId ?? ''}::${file.path}::${file.diffInfo ? 'diff' : 'file'}`;
}

function isMarkdownTab(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase();
  return ext === 'md' || ext === 'markdown' || ext === 'mdx';
}

// Minimum width for the left content (file tree, chat, etc.)
const MIN_LEFT_CONTENT_WIDTH = 200;
// Minimum width for the editor sidebar
const MIN_EDITOR_WIDTH = 280;

/** Used by the project-workspace module to dock the code editor beside the workspace content, with drag-to-resize and pop-out behaviour. */
export default function EditorSidebar({
  openFiles = [],
  editingFile,
  isMobile,
  editorExpanded,
  editorWidth,
  hasManualWidth,
  resizeHandleRef,
  onResizeStart,
  onSelectTab,
  onCloseTab,
  onCloseEditor,
  onToggleEditorExpand,
  onUnsavedChangesChange,
  projectPath,
  fillSpace,
}: EditorSidebarProps) {
  const [poppedOut, setPoppedOut] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  // Only the ceiling is state; the applied width is derived below. Holding a
  // second copy of the width meant every drag frame rendered twice, and keeping
  // `editorWidth` in this effect's dependencies rebuilt the ResizeObserver on
  // every one of those frames.
  const [maxEditorWidth, setMaxEditorWidth] = useState<number | null>(null);

  // Track how much room the container can spare so the left content keeps at
  // least MIN_LEFT_CONTENT_WIDTH as the window resizes.
  useEffect(() => {
    if (!editingFile || isMobile || poppedOut) return;

    const updateAvailableWidth = () => {
      if (!containerRef.current) return;
      const parentElement = containerRef.current.parentElement;
      if (!parentElement) return;

      const availableWidth = parentElement.clientWidth - MIN_LEFT_CONTENT_WIDTH;

      if (availableWidth < MIN_EDITOR_WIDTH) {
        // Not enough space - pop out the editor so user can still see everything
        setPoppedOut(true);
        return;
      }

      setMaxEditorWidth(availableWidth);
    };

    updateAvailableWidth();
    window.addEventListener('resize', updateAvailableWidth);

    // Also use ResizeObserver for more accurate detection
    const resizeObserver = new ResizeObserver(updateAvailableWidth);
    const parentEl = containerRef.current?.parentElement;
    if (parentEl) {
      resizeObserver.observe(parentEl);
    }

    return () => {
      window.removeEventListener('resize', updateAvailableWidth);
      resizeObserver.disconnect();
    };
  }, [editingFile, isMobile, poppedOut]);

  const effectiveWidth = maxEditorWidth === null
    ? editorWidth
    : Math.min(editorWidth, maxEditorWidth);

  // Closing always leaves the floating layout behind so the next file opens
  // docked again; stable identities keep the editor's keyboard shortcuts and
  // toolbar extension from being rebuilt on every render.
  const handleClose = useCallback(() => {
    setPoppedOut(false);
    onCloseEditor();
  }, [onCloseEditor]);

  const handlePopOut = useCallback(() => setPoppedOut(true), []);

  if (!editingFile) {
    return null;
  }

  // One CodeEditor element in one position for every layout; only the wrappers
  // change, so switching layouts never remounts it and drops the buffer.
  const isFloating = isMobile || poppedOut;

  // In files tab, fill the remaining width unless user has dragged manually.
  const useFlexLayout = editorExpanded || (fillSpace && !hasManualWidth);

  // The resize handle sits in a fixed child slot, so dropping it never shifts
  // the editor's position and remounts it. `contents` makes the wrappers give
  // up their own boxes while the floating editor covers the viewport by itself.
  return (
    <div
      ref={containerRef}
      className={isFloating ? 'contents' : `flex h-full min-w-0 ${editorExpanded ? 'flex-1' : ''}`}
    >
      {!isFloating && !editorExpanded && (
        <div
          ref={resizeHandleRef}
          onMouseDown={onResizeStart}
          className="group relative w-1 flex-shrink-0 cursor-col-resize bg-gray-200 transition-colors hover:bg-blue-500 dark:bg-gray-700 dark:hover:bg-blue-600"
          title="Drag to resize"
        >
          <div className="absolute inset-y-0 left-1/2 w-1 -translate-x-1/2 bg-blue-500 opacity-0 transition-opacity group-hover:opacity-100 dark:bg-blue-600" />
        </div>
      )}

      <div
        className={isFloating
          ? 'contents'
          : `flex h-full flex-col overflow-hidden border-l border-gray-200 dark:border-gray-700 ${useFlexLayout ? 'min-w-0 flex-1' : ''}`}
        style={isFloating || useFlexLayout ? undefined : { width: `${effectiveWidth}px`, minWidth: `${MIN_EDITOR_WIDTH}px` }}
      >
        {!isFloating && openFiles.length > 1 && onSelectTab && onCloseTab && (
          <div
            role="tablist"
            aria-label="Open documents"
            className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border/70 bg-muted/35 px-1.5 py-1 scrollbar-hide"
          >
            {openFiles.map((tab) => {
              const tabKey = getTabKey(tab);
              const isActive = getTabKey(editingFile) === tabKey;
              const isMd = isMarkdownTab(tab.name);
              return (
                <div
                  key={tabKey}
                  role="tab"
                  aria-selected={isActive}
                  onAuxClick={(event) => {
                    if (event.button === 1) {
                      event.preventDefault();
                      onCloseTab(tab);
                    }
                  }}
                  className={`group flex max-w-[180px] shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors ${
                    isActive
                      ? 'bg-background font-medium text-foreground shadow-sm ring-1 ring-border/70'
                      : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectTab(tab)}
                    title={tab.path}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    {isMd ? (
                      <FileText className="h-3.5 w-3.5 shrink-0 text-sky-500/85" aria-hidden="true" />
                    ) : (
                      <FileCode2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    )}
                    <span className="truncate">{tab.name}</span>
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      onCloseTab(tab);
                    }}
                    aria-label={`Close ${tab.name}`}
                    className={`rounded p-0.5 transition-opacity hover:bg-muted ${
                      isActive ? 'opacity-70 hover:opacity-100' : 'opacity-0 group-hover:opacity-70 hover:!opacity-100'
                    }`}
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <div className={isFloating ? 'contents' : 'min-h-0 flex-1 overflow-hidden'}>
          <CodeEditor
            file={editingFile}
            onClose={handleClose}
            onUnsavedChangesChange={onUnsavedChangesChange}
            projectPath={projectPath}
            isSidebar={!isFloating}
            isExpanded={!isFloating && editorExpanded}
            onToggleExpand={isFloating ? null : onToggleEditorExpand}
            onPopOut={isFloating ? null : handlePopOut}
          />
        </div>
      </div>
    </div>
  );
}
