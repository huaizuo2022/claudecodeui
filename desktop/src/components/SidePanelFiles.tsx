import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Loader2,
  PanelLeft,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { PrismAsyncLight as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';

import {
  LocalAudioCard,
  LocalImageCard,
  LocalVideoCard,
} from '@desktop/components/LocalMedia';
import { MarkdownRenderer } from '@desktop/components/MarkdownRenderer';
import { bridgeApi } from '@desktop/lib/bridgeApi';
import { formatFileSize, getMediaKindFromPath } from '@desktop/lib/mediaUtils';
import type { AirhelmDesktopIPC, DirectoryEntryItem, ProjectRecord } from '@desktop/lib/types';

function getDesktopIPC(): AirhelmDesktopIPC | undefined {
  return (window as unknown as { airhelmDesktop?: AirhelmDesktopIPC }).airhelmDesktop;
}

type OpenFileTab = {
  relativePath: string;
  absPath: string;
  name: string;
  loading: boolean;
  error: string | null;
  content: string;
  draft: string;
  mode: 'preview' | 'edit';
  saving: boolean;
  mediaKind: 'image' | 'video' | 'audio' | null;
  isMarkdown: boolean;
};

function detectLanguageFromPath(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    jsx: 'jsx',
    mjs: 'javascript',
    cjs: 'javascript',
    json: 'json',
    css: 'css',
    scss: 'scss',
    html: 'markup',
    xml: 'markup',
    svg: 'markup',
    md: 'markdown',
    mdx: 'markdown',
    py: 'python',
    rs: 'rust',
    go: 'go',
    java: 'java',
    kt: 'kotlin',
    swift: 'swift',
    dart: 'dart',
    sh: 'bash',
    zsh: 'bash',
    bash: 'bash',
    yml: 'yaml',
    yaml: 'yaml',
    toml: 'toml',
    sql: 'sql',
    c: 'c',
    h: 'c',
    cpp: 'cpp',
    hpp: 'cpp',
    rb: 'ruby',
    php: 'php',
    dockerfile: 'docker',
  };
  return map[ext] || 'text';
}

function FileIconForName({ name, isDir, isOpen }: { name: string; isDir: boolean; isOpen?: boolean }) {
  if (isDir) {
    return isOpen ? (
      <FolderOpen size={13.5} style={{ flex: 'none', color: 'var(--accent)' }} />
    ) : (
      <Folder size={13.5} style={{ flex: 'none', color: 'var(--muted)' }} />
    );
  }
  const media = getMediaKindFromPath(name);
  if (media === 'image') return <ImageIcon size={13} style={{ flex: 'none', color: 'var(--success)' }} />;
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (['ts', 'tsx', 'js', 'jsx', 'py', 'rs', 'go', 'swift', 'dart', 'json', 'css', 'html'].includes(ext)) {
    return <FileCode2 size={13} style={{ flex: 'none', color: 'var(--muted)' }} />;
  }
  return <FileText size={13} style={{ flex: 'none', color: 'var(--faint)' }} />;
}

export function SidePanelFiles({
  project,
  isDark,
  refreshSignal,
  onNotify,
}: {
  project: ProjectRecord;
  isDark: boolean;
  refreshSignal: number;
  onNotify?: (msg: string) => void;
}) {
  const [dirMap, setDirMap] = useState<Record<string, DirectoryEntryItem[]>>({});
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set(['']));
  const [rootError, setRootError] = useState<string | null>(null);
  const [includeHidden, setIncludeHidden] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [creating, setCreating] = useState<{ type: 'file' | 'directory'; parentPath: string } | null>(null);
  const [createName, setCreateName] = useState('');
  const [treeCollapsed, setTreeCollapsed] = useState(false);

  const [tabs, setTabs] = useState<OpenFileTab[]>([]);
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);

  const loadDir = useCallback(
    async (relPath: string, hiddenFlag: boolean) => {
      setLoadingDirs((prev) => ({ ...prev, [relPath]: true }));
      if (relPath === '') setRootError(null);
      try {
        const res = await bridgeApi.listProjectDir(project.projectId, relPath, hiddenFlag);
        setDirMap((prev) => ({ ...prev, [relPath]: res.entries }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : '读取目录失败';
        if (relPath === '') setRootError(msg);
        else onNotify?.(msg);
      } finally {
        setLoadingDirs((prev) => ({ ...prev, [relPath]: false }));
      }
    },
    [project.projectId, onNotify],
  );

  // Reset when switching project
  useEffect(() => {
    setDirMap({});
    setExpandedDirs(new Set(['']));
    setTabs([]);
    setActiveTabPath(null);
    setFilterText('');
    setTreeCollapsed(false);
    void loadDir('', includeHidden);
  }, [project.projectId, includeHidden, loadDir]);

  // External refresh button
  useEffect(() => {
    if (refreshSignal === 0) return;
    const dirsToReload = Array.from(expandedDirs);
    for (const d of dirsToReload) {
      void loadDir(d, includeHidden);
    }
  }, [refreshSignal]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleDir = (relPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) {
        next.delete(relPath);
      } else {
        next.add(relPath);
        if (!dirMap[relPath]) {
          void loadDir(relPath, includeHidden);
        }
      }
      return next;
    });
  };

  const openFileTab = useCallback(
    async (entry: DirectoryEntryItem) => {
      const existing = tabs.find((t) => t.relativePath === entry.relativePath);
      if (existing) {
        setActiveTabPath(existing.relativePath);
        return;
      }

      const mediaKind = getMediaKindFromPath(entry.name);
      const isMarkdown = /\.(md|mdx|markdown)$/i.test(entry.name);
      const nextTab: OpenFileTab = {
        relativePath: entry.relativePath,
        absPath: entry.path,
        name: entry.name,
        loading: !mediaKind,
        error: null,
        content: '',
        draft: '',
        mode: 'preview',
        saving: false,
        mediaKind,
        isMarkdown,
      };
      setTabs((prev) => [...prev, nextTab]);
      setActiveTabPath(entry.relativePath);

      if (mediaKind) return;

      try {
        const content = await bridgeApi.readProjectFile(project.projectId, entry.relativePath);
        setTabs((prev) =>
          prev.map((t) =>
            t.relativePath === entry.relativePath
              ? { ...t, loading: false, content, draft: content, error: null }
              : t,
          ),
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : '无法读取文件内容';
        setTabs((prev) =>
          prev.map((t) =>
            t.relativePath === entry.relativePath ? { ...t, loading: false, error: msg } : t,
          ),
        );
      }
    },
    [project.projectId, tabs],
  );

  const closeTab = (relPath: string) => {
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.relativePath === relPath);
      const next = prev.filter((t) => t.relativePath !== relPath);
      if (activeTabPath === relPath) {
        const fallback = next[Math.min(idx, next.length - 1)]?.relativePath ?? null;
        setActiveTabPath(fallback);
      }
      return next;
    });
  };

  const activeTab = useMemo(
    () => tabs.find((t) => t.relativePath === activeTabPath) ?? null,
    [tabs, activeTabPath],
  );

  const saveActiveTab = useCallback(async () => {
    if (!activeTab || activeTab.saving || activeTab.draft === activeTab.content) return;
    const targetPath = activeTab.relativePath;
    setTabs((prev) =>
      prev.map((t) => (t.relativePath === targetPath ? { ...t, saving: true } : t)),
    );
    try {
      await bridgeApi.saveProjectFile(project.projectId, targetPath, activeTab.draft);
      setTabs((prev) =>
        prev.map((t) =>
          t.relativePath === targetPath
            ? { ...t, saving: false, content: activeTab.draft }
            : t,
        ),
      );
      onNotify?.(`已保存 ${activeTab.name}`);
    } catch (err) {
      setTabs((prev) =>
        prev.map((t) => (t.relativePath === targetPath ? { ...t, saving: false } : t)),
      );
      onNotify?.(err instanceof Error ? `保存失败：${err.message}` : '保存失败');
    }
  }, [activeTab, project.projectId, onNotify]);

  const handleCreateEntry = async () => {
    if (!creating) return;
    const name = createName.trim();
    if (!name) return;
    try {
      const created = await bridgeApi.createProjectEntry(
        project.projectId,
        creating.parentPath,
        creating.type,
        name,
      );
      const parent = creating.parentPath;
      setCreating(null);
      setCreateName('');
      await loadDir(parent, includeHidden);
      if (creating.type === 'file') {
        const rel = parent ? `${parent}/${name}` : name;
        void openFileTab({
          name,
          path: created.path,
          relativePath: rel,
          type: 'file',
          size: 0,
          modified: null,
        });
      }
      onNotify?.(`已创建 ${name}`);
    } catch (err) {
      onNotify?.(err instanceof Error ? `创建失败：${err.message}` : '创建失败');
    }
  };

  const handleDeleteEntry = async (entry: DirectoryEntryItem) => {
    if (!window.confirm(`确定删除 ${entry.relativePath}？`)) return;
    try {
      await bridgeApi.deleteProjectEntry(project.projectId, entry.relativePath);
      const slash = entry.relativePath.lastIndexOf('/');
      const parent = slash >= 0 ? entry.relativePath.slice(0, slash) : '';
      closeTab(entry.relativePath);
      await loadDir(parent, includeHidden);
      onNotify?.(`已删除 ${entry.name}`);
    } catch (err) {
      onNotify?.(err instanceof Error ? `删除失败：${err.message}` : '删除失败');
    }
  };

  const filterLower = filterText.trim().toLowerCase();

  const renderDirNodes = (relPath: string, depth: number): React.ReactNode => {
    const entries = dirMap[relPath] ?? [];
    const visible = filterLower
      ? entries.filter(
          (e) =>
            e.type === 'directory' ||
            e.name.toLowerCase().includes(filterLower) ||
            e.relativePath.toLowerCase().includes(filterLower),
        )
      : entries;

    return visible.map((entry) => {
      const isDir = entry.type === 'directory';
      const isOpen = isDir && expandedDirs.has(entry.relativePath);
      const isLoadingDir = isDir && Boolean(loadingDirs[entry.relativePath]);
      const isSelected = !isDir && activeTabPath === entry.relativePath;

      return (
        <div key={entry.relativePath}>
          <div
            className="k-ftree-row"
            data-selected={isSelected ? 'true' : undefined}
            style={{ paddingLeft: 8 + depth * 14 }}
          >
            <button
              type="button"
              className="k-ftree-row__main"
              onClick={() => (isDir ? toggleDir(entry.relativePath) : void openFileTab(entry))}
              title={entry.relativePath}
            >
              {isDir ? (
                isLoadingDir ? (
                  <Loader2 size={11.5} className="k-spin" style={{ flex: 'none', color: 'var(--faint)' }} />
                ) : isOpen ? (
                  <ChevronDown size={12} style={{ flex: 'none', color: 'var(--faint)' }} />
                ) : (
                  <ChevronRight size={12} style={{ flex: 'none', color: 'var(--faint)' }} />
                )
              ) : (
                <span style={{ width: 12, flex: 'none' }} />
              )}
              <FileIconForName name={entry.name} isDir={isDir} isOpen={isOpen} />
              <span className="k-ftree-row__name">{entry.name}</span>
              {!isDir && entry.size > 0 && (
                <span className="k-ftree-row__size">{formatFileSize(entry.size)}</span>
              )}
            </button>
            <button
              type="button"
              className="k-ftree-row__del"
              title="删除"
              onClick={() => void handleDeleteEntry(entry)}
            >
              <Trash2 size={11.5} />
            </button>
          </div>
          {isDir && isOpen && renderDirNodes(entry.relativePath, depth + 1)}
        </div>
      );
    });
  };

  const rootEntries = dirMap[''] ?? [];
  const rootLoading = Boolean(loadingDirs['']);
  const showTree = !activeTab || !treeCollapsed;

  return (
    <div className="k-files-ws" data-has-tab={activeTab ? 'true' : 'false'}>
      {/* File Tree Rail */}
      {showTree && (
        <div className="k-files-rail" data-split={activeTab ? 'true' : 'false'}>
          <div className="k-files-rail__bar">
            <div className="k-files-search">
              <Search size={12.5} style={{ flex: 'none', color: 'var(--faint)' }} />
              <input
                type="text"
                value={filterText}
                placeholder="筛选当前目录文件…"
                onChange={(e) => setFilterText(e.target.value)}
              />
              {filterText && (
                <button type="button" onClick={() => setFilterText('')} aria-label="清空搜索">
                  <X size={11.5} />
                </button>
              )}
            </div>
            <button
              type="button"
              className="k-icon-btn"
              title="新建文件"
              onClick={() => {
                setCreating({ type: 'file', parentPath: '' });
                setCreateName('');
              }}
            >
              <FilePlus size={13.5} />
            </button>
            <button
              type="button"
              className="k-icon-btn"
              title="新建文件夹"
              onClick={() => {
                setCreating({ type: 'directory', parentPath: '' });
                setCreateName('');
              }}
            >
              <FolderPlus size={13.5} />
            </button>
            <button
              type="button"
              className="k-icon-btn"
              aria-pressed={includeHidden}
              title={includeHidden ? '隐藏点文件与 node_modules' : '显示隐藏文件'}
              onClick={() => setIncludeHidden((v) => !v)}
            >
              {includeHidden ? <Eye size={13.5} /> : <EyeOff size={13.5} />}
            </button>
          </div>

          {creating && (
            <div className="k-files-create-bar">
              <input
                type="text"
                autoFocus
                value={createName}
                placeholder={creating.type === 'file' ? '输入文件名，如 notes.md' : '输入文件夹名'}
                onChange={(e) => setCreateName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreateEntry();
                  if (e.key === 'Escape') setCreating(null);
                }}
              />
              <button type="button" className="k-btn k-btn--primary" onClick={() => void handleCreateEntry()}>
                创建
              </button>
              <button type="button" className="k-icon-btn" onClick={() => setCreating(null)}>
                <X size={13} />
              </button>
            </div>
          )}

          <div className="k-files-rail__list">
            {rootError ? (
              <div className="k-panel-error">
                <AlertCircle size={15} />
                <span>{rootError}</span>
                <button
                  type="button"
                  className="k-btn k-btn--outline"
                  onClick={() => void loadDir('', includeHidden)}
                >
                  <RefreshCw size={12} /> 重试
                </button>
              </div>
            ) : rootLoading && rootEntries.length === 0 ? (
              <div className="k-panel-empty">
                <Loader2 size={15} className="k-spin" />
                <span>正在读取目录…</span>
              </div>
            ) : rootEntries.length === 0 ? (
              <div className="k-panel-empty">目录为空</div>
            ) : (
              renderDirNodes('', 0)
            )}
          </div>
        </div>
      )}

      {/* Multi-Tab File Preview & Editor Stage (Kettu kp-ftabs + file-preview) */}
      {activeTab && (
        <div className="k-files-stage">
          <div className="k-ftabs">
            <button
              type="button"
              className="k-icon-btn"
              title={treeCollapsed ? '展开文件树' : '收起文件树'}
              onClick={() => setTreeCollapsed((c) => !c)}
            >
              <PanelLeft size={13.5} />
            </button>
            <div className="k-ftabs__strip" role="tablist">
              {tabs.map((tab) => {
                const selected = tab.relativePath === activeTab.relativePath;
                const dirty = !tab.mediaKind && tab.draft !== tab.content;
                return (
                  <div
                    key={tab.relativePath}
                    className="k-ftab"
                    data-selected={selected ? 'true' : undefined}
                    role="tab"
                    aria-selected={selected}
                  >
                    <button
                      type="button"
                      className="k-ftab__btn"
                      onClick={() => setActiveTabPath(tab.relativePath)}
                      title={tab.relativePath}
                    >
                      <FileIconForName name={tab.name} isDir={false} />
                      <span className="k-ftab__name">{tab.name}</span>
                      {dirty && <i className="k-ftab__dirty" title="有未保存改动" />}
                    </button>
                    <button
                      type="button"
                      className="k-ftab__close"
                      aria-label={`关闭 ${tab.name}`}
                      onClick={() => closeTab(tab.relativePath)}
                    >
                      <X size={11} />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="k-fdoc-bar">
            <span className="k-fdoc-bar__path" title={activeTab.relativePath}>
              {activeTab.relativePath}
            </span>
            <div className="k-fdoc-bar__acts">
              {!activeTab.mediaKind && !activeTab.error && (
                <>
                  {activeTab.draft !== activeTab.content && (
                    <>
                      <button
                        type="button"
                        className="k-pill-btn"
                        style={{ height: 24, fontSize: 11.5 }}
                        title="撤销未保存修改"
                        onClick={() =>
                          setTabs((prev) =>
                            prev.map((t) =>
                              t.relativePath === activeTab.relativePath
                                ? { ...t, draft: t.content }
                                : t,
                            ),
                          )
                        }
                      >
                        <RotateCcw size={11.5} /> 还原
                      </button>
                      <button
                        type="button"
                        className="k-pill-btn k-pill-btn--accent"
                        style={{ height: 24, fontSize: 11.5 }}
                        disabled={activeTab.saving}
                        onClick={() => void saveActiveTab()}
                      >
                        {activeTab.saving ? (
                          <Loader2 size={11.5} className="k-spin" />
                        ) : (
                          <Save size={11.5} />
                        )}{' '}
                        保存
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="k-icon-btn"
                    title={activeTab.mode === 'edit' ? '切换预览视图' : '编辑文件'}
                    onClick={() =>
                      setTabs((prev) =>
                        prev.map((t) =>
                          t.relativePath === activeTab.relativePath
                            ? { ...t, mode: t.mode === 'edit' ? 'preview' : 'edit' }
                            : t,
                        ),
                      )
                    }
                  >
                    {activeTab.mode === 'edit' ? <Code2 size={13.5} /> : <Edit3 size={13.5} />}
                  </button>
                </>
              )}
              <button
                type="button"
                className="k-icon-btn"
                title="复制相对路径"
                onClick={() => {
                  void navigator.clipboard.writeText(activeTab.relativePath);
                  setCopiedPath(true);
                  window.setTimeout(() => setCopiedPath(false), 1400);
                }}
              >
                {copiedPath ? <Check size={13} /> : <Copy size={13} />}
              </button>
              {getDesktopIPC()?.showInFolder && (
                <button
                  type="button"
                  className="k-icon-btn"
                  title="在访达中显示"
                  onClick={() => void getDesktopIPC()?.showInFolder?.(activeTab.absPath)}
                >
                  <ExternalLink size={13} />
                </button>
              )}
            </div>
          </div>

          <div className="k-fdoc-body">
            {activeTab.loading ? (
              <div className="k-panel-empty">
                <Loader2 size={15} className="k-spin" />
                <span>读取文件中…</span>
              </div>
            ) : activeTab.error ? (
              <div className="k-panel-error">
                <AlertCircle size={15} />
                <span>{activeTab.error}</span>
              </div>
            ) : activeTab.mediaKind === 'image' ? (
              <div style={{ padding: 12 }}>
                <LocalImageCard
                  src=""
                  rawPath={activeTab.absPath}
                  alt={activeTab.name}
                  projectPath={project.fullPath}
                />
              </div>
            ) : activeTab.mediaKind === 'video' ? (
              <div style={{ padding: 12 }}>
                <LocalVideoCard
                  src=""
                  rawPath={activeTab.absPath}
                  title={activeTab.name}
                  projectPath={project.fullPath}
                />
              </div>
            ) : activeTab.mediaKind === 'audio' ? (
              <div style={{ padding: 12 }}>
                <LocalAudioCard
                  src=""
                  rawPath={activeTab.absPath}
                  title={activeTab.name}
                  projectPath={project.fullPath}
                />
              </div>
            ) : activeTab.mode === 'edit' ? (
              <textarea
                className="k-fdoc-editor"
                value={activeTab.draft}
                spellCheck={false}
                onChange={(e) => {
                  const val = e.target.value;
                  setTabs((prev) =>
                    prev.map((t) =>
                      t.relativePath === activeTab.relativePath ? { ...t, draft: val } : t,
                    ),
                  );
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    void saveActiveTab();
                  }
                }}
              />
            ) : activeTab.isMarkdown ? (
              <div style={{ padding: '14px 16px' }}>
                <MarkdownRenderer content={activeTab.draft} projectPath={project.fullPath} />
              </div>
            ) : (
              <SyntaxHighlighter
                language={detectLanguageFromPath(activeTab.name)}
                style={isDark ? oneDark : oneLight}
                showLineNumbers
                customStyle={{
                  margin: 0,
                  padding: '10px 12px',
                  background: 'transparent',
                  fontSize: '12px',
                  lineHeight: 1.55,
                  fontFamily: 'var(--font-mono)',
                }}
              >
                {activeTab.draft.slice(0, 120_000)}
              </SyntaxHighlighter>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
