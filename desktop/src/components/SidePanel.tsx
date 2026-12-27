import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { ChevronRight, FileText, Folder, GitBranch, Loader2, RefreshCw, Terminal, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { bridgeApi } from '@desktop/lib/bridgeApi';
import type { FileTreeNode, GitStatusData, ProjectRecord, SidePanelTab } from '@desktop/lib/types';

function FileTreeItem({
  node,
  depth,
  selectedPath,
  onSelectFile,
}: {
  node: FileTreeNode;
  depth: number;
  selectedPath: string | null;
  onSelectFile: (path: string) => void;
}) {
  const [open, setOpen] = useState(depth < 1);

  if (node.type === 'directory') {
    return (
      <div>
        <button
          type="button"
          className="k-nav-item"
          style={{ paddingLeft: 8 + depth * 14, height: 26, fontSize: 12.5 }}
          onClick={() => setOpen((o) => !o)}
        >
          <ChevronRight
            size={12}
            style={{
              transform: open ? 'rotate(90deg)' : 'none',
              transition: 'transform 140ms ease',
            }}
          />
          <Folder size={13} />
          <span className="k-nav-item__text">{node.name}</span>
        </button>
        {open &&
          (node.children ?? []).map((child) => (
            <FileTreeItem
              key={child.path}
              node={child}
              depth={depth + 1}
              selectedPath={selectedPath}
              onSelectFile={onSelectFile}
            />
          ))}
      </div>
    );
  }

  return (
    <button
      type="button"
      className="k-nav-item"
      aria-current={selectedPath === node.path ? 'page' : undefined}
      style={{ paddingLeft: 24 + depth * 14, height: 26, fontSize: 12.5 }}
      onClick={() => onSelectFile(node.path)}
    >
      <FileText size={12.5} />
      <span className="k-nav-item__text">{node.name}</span>
    </button>
  );
}

function EmbeddedTerminal({ projectPath, isDark }: { projectPath: string; isDark: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || !projectPath) return;

    const term = new XTerm({
      fontFamily: '"JetBrains Mono Variable", Menlo, Monaco, monospace',
      fontSize: 12.5,
      cursorBlink: true,
      theme: isDark
        ? { background: '#141416', foreground: '#e4e4e7', cursor: '#f4f4f5' }
        : { background: '#fafafa', foreground: '#18181b', cursor: '#18181b' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();

    const token = window.localStorage.getItem('auth-token') || '';
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/shell${token ? `?token=${encodeURIComponent(token)}` : ''}`);

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: 'init',
          projectPath,
          isPlainShell: true,
          cols: term.cols,
          rows: term.rows,
        }),
      );
    };

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(String(evt.data)) as { type?: string; data?: string };
        if (msg.type === 'output' && typeof msg.data === 'string') {
          term.write(msg.data);
        }
      } catch {
        term.write(String(evt.data));
      }
    };

    const dataSub = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      } catch {
        // Ignore resize error during unmount.
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      dataSub.dispose();
      ws.close();
      term.dispose();
    };
  }, [projectPath, isDark]);

  return <div ref={hostRef} style={{ width: '100%', height: '100%', minHeight: 280 }} />;
}

export function SidePanel({
  open,
  tab,
  project,
  isDark,
  onChangeTab,
  onClose,
}: {
  open: boolean;
  tab: SidePanelTab;
  project: ProjectRecord | null;
  isDark: boolean;
  onChangeTab: (tab: SidePanelTab) => void;
  onClose: () => void;
}) {
  const [files, setFiles] = useState<FileTreeNode[]>([]);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string>('');
  const [gitStatus, setGitStatus] = useState<GitStatusData | null>(null);
  const [selectedDiffFile, setSelectedDiffFile] = useState<string | null>(null);
  const [diffText, setDiffText] = useState<string>('');
  const [loading, setLoading] = useState(false);

  const loadFiles = useCallback(async () => {
    if (!project) return;
    setLoading(true);
    try {
      setFiles(await bridgeApi.getProjectFiles(project.projectId));
    } catch {
      setFiles([]);
    } finally {
      setLoading(false);
    }
  }, [project]);

  const loadGit = useCallback(async () => {
    if (!project) return;
    setLoading(true);
    try {
      setGitStatus(await bridgeApi.getGitStatus(project.projectId));
    } catch {
      setGitStatus(null);
    } finally {
      setLoading(false);
    }
  }, [project]);

  useEffect(() => {
    if (!open || !project) return;
    if (tab === 'files') void loadFiles();
    if (tab === 'git') void loadGit();
  }, [open, tab, project, loadFiles, loadGit]);

  const openFile = async (filePath: string) => {
    if (!project) return;
    setSelectedFile(filePath);
    try {
      setFileContent(await bridgeApi.readProjectFile(project.projectId, filePath));
    } catch {
      setFileContent('无法读取文件内容');
    }
  };

  const openDiff = async (file: string) => {
    if (!project) return;
    setSelectedDiffFile(file);
    try {
      setDiffText(await bridgeApi.getGitDiff(project.projectId, file));
    } catch {
      setDiffText('无法获取 diff');
    }
  };

  const gitFiles = [
    ...(gitStatus?.modified ?? []).map((f) => ({ file: f, tag: 'M' })),
    ...(gitStatus?.added ?? []).map((f) => ({ file: f, tag: 'A' })),
    ...(gitStatus?.deleted ?? []).map((f) => ({ file: f, tag: 'D' })),
    ...(gitStatus?.untracked ?? []).map((f) => ({ file: f, tag: 'U' })),
  ];

  return (
    <aside className="k-panel" aria-hidden={!open}>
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
              onClick={() => (tab === 'files' ? void loadFiles() : void loadGit())}
            >
              <RefreshCw size={13} className={loading ? 'k-spin' : undefined} />
            </button>
          )}
          <button type="button" className="k-icon-btn" title="关闭右侧面板" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="k-panel__body" style={tab === 'terminal' ? { padding: 8, overflow: 'hidden' } : undefined}>
        {!project ? (
          <div style={{ padding: '40px 12px', textAlign: 'center', color: 'var(--faint)' }}>
            请先选择一个项目对话
          </div>
        ) : tab === 'terminal' ? (
          open && <EmbeddedTerminal projectPath={project.fullPath} isDark={isDark} />
        ) : tab === 'files' ? (
          loading && files.length === 0 ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 24, color: 'var(--faint)' }}>
              <Loader2 size={15} className="k-spin" />
            </div>
          ) : selectedFile ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                type="button"
                className="k-pill-btn"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => setSelectedFile(null)}
              >
                ← 返回文件树
              </button>
              <div style={{ fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--muted)', wordBreak: 'break-all' }}>
                {selectedFile}
              </div>
              <pre className="k-code-card__pre" style={{ background: 'var(--bg-code-block)', borderRadius: 8 }}>
                <code>{fileContent.slice(0, 20000)}</code>
              </pre>
            </div>
          ) : (
            files.map((node) => (
              <FileTreeItem
                key={node.path}
                node={node}
                depth={0}
                selectedPath={selectedFile}
                onSelectFile={(p) => void openFile(p)}
              />
            ))
          )
        ) : selectedDiffFile ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button
              type="button"
              className="k-pill-btn"
              style={{ alignSelf: 'flex-start' }}
              onClick={() => setSelectedDiffFile(null)}
            >
              ← 返回变更列表
            </button>
            <div style={{ fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--muted)' }}>
              {selectedDiffFile}
            </div>
            <pre className="k-code-card__pre" style={{ background: 'var(--bg-code-block)', borderRadius: 8 }}>
              <code>{diffText || '暂无差异输出'}</code>
            </pre>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {gitStatus?.branch && (
              <div style={{ fontSize: 12, color: 'var(--muted)', padding: '2px 8px 6px' }}>
                分支：<strong style={{ color: 'var(--ink)' }}>{gitStatus.branch}</strong>
              </div>
            )}
            {gitFiles.length === 0 ? (
              <div style={{ padding: '28px 12px', textAlign: 'center', color: 'var(--faint)' }}>
                工作区干净，无未提交改动
              </div>
            ) : (
              gitFiles.map((item) => (
                <button
                  key={`${item.tag}-${item.file}`}
                  type="button"
                  className="k-nav-item"
                  style={{ height: 28, fontSize: 12.5 }}
                  onClick={() => void openDiff(item.file)}
                >
                  <span
                    style={{
                      width: 16,
                      fontFamily: 'var(--font-mono)',
                      fontSize: 11,
                      fontWeight: 600,
                      color: item.tag === 'D' ? 'var(--danger)' : item.tag === 'A' || item.tag === 'U' ? 'var(--success)' : 'var(--warn)',
                    }}
                  >
                    {item.tag}
                  </span>
                  <span className="k-nav-item__text">{item.file}</span>
                </button>
              ))
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
