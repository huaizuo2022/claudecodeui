import { Folder, GitBranch, RefreshCw, Terminal, X } from 'lucide-react';
import { useState } from 'react';

import { SidePanelFiles } from '@desktop/components/SidePanelFiles';
import { SidePanelGit } from '@desktop/components/SidePanelGit';
import { SidePanelTerminal } from '@desktop/components/SidePanelTerminal';
import type { ProjectRecord, SidePanelTab } from '@desktop/lib/types';

export function SidePanel({
  open,
  tab,
  project,
  isDark,
  onChangeTab,
  onClose,
  onResizeStart,
  onToggleTerminalDock,
  onNotify,
  onBranchChanged,
}: {
  open: boolean;
  tab: SidePanelTab;
  project: ProjectRecord | null;
  isDark: boolean;
  onChangeTab: (tab: SidePanelTab) => void;
  onClose: () => void;
  onResizeStart?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onToggleTerminalDock?: () => void;
  onNotify?: (msg: string) => void;
  onBranchChanged?: (branch: string) => void;
}) {
  const [refreshSignal, setRefreshSignal] = useState(0);

  return (
    <aside className="k-panel" aria-hidden={!open}>
      {open && onResizeStart && (
        <div
          className="k-panel-resizer"
          title="拖拽调整右侧面板宽度"
          onPointerDown={onResizeStart}
        />
      )}

      <div className="k-panel__head">
        <div className="k-seg" style={{ width: 210 }}>
          <button
            type="button"
            className="k-seg__btn"
            aria-pressed={tab === 'files'}
            onClick={() => onChangeTab('files')}
          >
            <Folder size={12} /> 文件
          </button>
          <button
            type="button"
            className="k-seg__btn"
            aria-pressed={tab === 'git'}
            onClick={() => onChangeTab('git')}
          >
            <GitBranch size={12} /> Git
          </button>
          <button
            type="button"
            className="k-seg__btn"
            aria-pressed={tab === 'terminal'}
            onClick={() => onChangeTab('terminal')}
          >
            <Terminal size={12} /> 终端
          </button>
        </div>

        <div style={{ display: 'flex', gap: 2 }}>
          {tab !== 'terminal' && (
            <button
              type="button"
              className="k-icon-btn"
              title="刷新"
              onClick={() => setRefreshSignal((n) => n + 1)}
            >
              <RefreshCw size={13} />
            </button>
          )}
          <button type="button" className="k-icon-btn" title="关闭右侧面板" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="k-panel__body k-panel__body--flush">
        {!project ? (
          <div className="k-panel-empty" style={{ padding: '44px 16px' }}>
            请先选择一个项目对话
          </div>
        ) : !open ? null : tab === 'terminal' ? (
          <SidePanelTerminal
            projectPath={project.fullPath}
            isDark={isDark}
            docked="side"
            onToggleDock={onToggleTerminalDock}
          />
        ) : tab === 'files' ? (
          <SidePanelFiles
            project={project}
            isDark={isDark}
            refreshSignal={refreshSignal}
            onNotify={onNotify}
          />
        ) : (
          <SidePanelGit
            project={project}
            refreshSignal={refreshSignal}
            onNotify={onNotify}
            onBranchChanged={onBranchChanged}
          />
        )}
      </div>
    </aside>
  );
}
