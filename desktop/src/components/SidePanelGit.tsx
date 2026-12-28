import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  History,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { formatRelativeAgo } from '@desktop/components/ThreadCards';
import { bridgeApi } from '@desktop/lib/bridgeApi';
import type {
  GitCommitItem,
  GitStatusData,
  ProjectRecord,
  WorkingChangeFile,
  WorkingChangesSummary,
} from '@desktop/lib/types';

function splitPath(fullPath: string): { folder: string; name: string } {
  const norm = fullPath.replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  if (idx < 0) return { folder: '', name: norm };
  return { folder: norm.slice(0, idx + 1), name: norm.slice(idx + 1) };
}

function ColoredUnifiedDiff({ diffText }: { diffText: string }) {
  const lines = useMemo(() => diffText.split('\n').slice(0, 600), [diffText]);
  return (
    <pre className="k-git-diff-pre">
      {lines.map((line, i) => (
        <div
          key={i}
          className={
            line.startsWith('+') && !line.startsWith('+++')
              ? 'k-diff-line k-diff-line--add'
              : line.startsWith('-') && !line.startsWith('---')
                ? 'k-diff-line k-diff-line--del'
                : line.startsWith('@@')
                  ? 'k-diff-line k-diff-line--hunk'
                  : 'k-diff-line'
          }
        >
          {line}
        </div>
      ))}
    </pre>
  );
}

export function SidePanelGit({
  project,
  refreshSignal,
  onNotify,
  onBranchChanged,
}: {
  project: ProjectRecord;
  refreshSignal: number;
  onNotify?: (msg: string) => void;
  onBranchChanged?: (branch: string) => void;
}) {
  const [subTab, setSubTab] = useState<'changes' | 'history'>('changes');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notRepo, setNotRepo] = useState(false);

  const [status, setStatus] = useState<GitStatusData | null>(null);
  const [summary, setSummary] = useState<WorkingChangesSummary | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');

  const [commitMessage, setCommitMessage] = useState('');
  const [committing, setCommitting] = useState(false);
  const [generatingMsg, setGeneratingMsg] = useState(false);
  const [syncBusy, setSyncBusy] = useState<'fetch' | 'pull' | 'push' | null>(null);

  const [selectedDiffFile, setSelectedDiffFile] = useState<string | null>(null);
  const [diffText, setDiffText] = useState('');
  const [diffLoading, setDiffLoading] = useState(false);

  const [commits, setCommits] = useState<GitCommitItem[]>([]);
  const [commitsLoading, setCommitsLoading] = useState(false);
  const [commitSearch, setCommitSearch] = useState('');
  const [selectedCommitHash, setSelectedCommitHash] = useState<string | null>(null);
  const [commitDiffText, setCommitDiffText] = useState('');
  const [commitDiffLoading, setCommitDiffLoading] = useState(false);

  const loadGitData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const st = await bridgeApi.getGitStatus(project.projectId);
      if (st.notGitRepository) {
        setNotRepo(true);
        setStatus(st);
        setSummary(null);
        setBranches([]);
        return;
      }
      if (st.error) {
        setNotRepo(false);
        setError(st.details || st.error);
        setStatus(st);
        return;
      }
      setNotRepo(false);
      setStatus(st);
      if (st.branch) onBranchChanged?.(st.branch);

      const [sum, br] = await Promise.all([
        bridgeApi.getGitChangesSummary(project.projectId).catch(() => null),
        bridgeApi.getGitBranches(project.projectId).catch(() => ({ branches: [], localBranches: [], remoteBranches: [] })),
      ]);
      if (sum) setSummary(sum);
      setBranches(br.localBranches?.length ? br.localBranches : br.branches ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取 Git 状态失败');
    } finally {
      setLoading(false);
    }
  }, [project.projectId, onBranchChanged]);

  const loadCommits = useCallback(async () => {
    if (notRepo) return;
    setCommitsLoading(true);
    try {
      const list = await bridgeApi.getGitCommits(project.projectId, 40);
      setCommits(list);
    } catch (err) {
      onNotify?.(err instanceof Error ? `读取提交历史失败：${err.message}` : '读取提交历史失败');
    } finally {
      setCommitsLoading(false);
    }
  }, [project.projectId, notRepo, onNotify]);

  useEffect(() => {
    setSelectedDiffFile(null);
    setSelectedCommitHash(null);
    setBranchMenuOpen(false);
    void loadGitData();
  }, [project.projectId, loadGitData]);

  useEffect(() => {
    if (refreshSignal === 0) return;
    void loadGitData();
    if (subTab === 'history') void loadCommits();
  }, [refreshSignal]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (subTab === 'history' && !notRepo) {
      void loadCommits();
    }
  }, [subTab, notRepo, loadCommits]);

  const statsByPath = useMemo(() => {
    const map = new Map<string, WorkingChangeFile>();
    for (const f of summary?.files ?? []) {
      map.set(f.path, f);
    }
    return map;
  }, [summary]);

  const stagedSet = useMemo(() => new Set(status?.staged ?? []), [status?.staged]);

  const { stagedFiles, unstagedFiles } = useMemo(() => {
    const staged: Array<{ path: string; status: string }> = [];
    const unstaged: Array<{ path: string; status: string }> = [];
    const seenStaged = new Set<string>();
    const seenUnstaged = new Set<string>();

    const pushStaged = (p: string, tag: string) => {
      if (seenStaged.has(p)) return;
      seenStaged.add(p);
      staged.push({ path: p, status: tag });
    };
    const pushUnstaged = (p: string, tag: string) => {
      if (seenUnstaged.has(p)) return;
      seenUnstaged.add(p);
      unstaged.push({ path: p, status: tag });
    };

    for (const p of status?.staged ?? []) {
      const tag = status?.added?.includes(p) ? 'A' : status?.deleted?.includes(p) ? 'D' : 'M';
      pushStaged(p, tag);
    }
    for (const p of status?.modified ?? []) {
      if (!stagedSet.has(p)) pushUnstaged(p, 'M');
    }
    for (const p of status?.added ?? []) {
      if (!stagedSet.has(p)) pushUnstaged(p, 'A');
    }
    for (const p of status?.deleted ?? []) {
      if (!stagedSet.has(p)) pushUnstaged(p, 'D');
    }
    for (const p of status?.untracked ?? []) {
      pushUnstaged(p, 'U');
    }
    return { stagedFiles: staged, unstagedFiles: unstaged };
  }, [status, stagedSet]);

  const allChangedPaths = useMemo(
    () => Array.from(new Set([...stagedFiles.map((f) => f.path), ...unstagedFiles.map((f) => f.path)])),
    [stagedFiles, unstagedFiles],
  );

  const openFileDiff = async (filePath: string) => {
    setSelectedDiffFile(filePath);
    setDiffLoading(true);
    try {
      const d = await bridgeApi.getGitDiff(project.projectId, filePath);
      setDiffText(d || '（该文件暂无文本差异，可能为二进制或空文件）');
    } catch (err) {
      setDiffText(err instanceof Error ? `读取 Diff 失败：${err.message}` : '读取 Diff 失败');
    } finally {
      setDiffLoading(false);
    }
  };

  const openCommitDiff = async (hash: string) => {
    if (selectedCommitHash === hash) {
      setSelectedCommitHash(null);
      return;
    }
    setSelectedCommitHash(hash);
    setCommitDiffLoading(true);
    try {
      const d = await bridgeApi.getGitCommitDiff(project.projectId, hash);
      setCommitDiffText(d || '（无差异内容）');
    } catch (err) {
      setCommitDiffText(err instanceof Error ? `读取失败：${err.message}` : '读取失败');
    } finally {
      setCommitDiffLoading(false);
    }
  };

  const handleStage = async (files: string[]) => {
    if (files.length === 0) return;
    try {
      await bridgeApi.stageGitFiles(project.projectId, files);
      await loadGitData();
    } catch (err) {
      onNotify?.(err instanceof Error ? `暂存失败：${err.message}` : '暂存失败');
    }
  };

  const handleUnstage = async (files: string[]) => {
    if (files.length === 0) return;
    try {
      await bridgeApi.unstageGitFiles(project.projectId, files);
      await loadGitData();
    } catch (err) {
      onNotify?.(err instanceof Error ? `取消暂存失败：${err.message}` : '取消暂存失败');
    }
  };

  const handleDiscard = async (file: string) => {
    if (!window.confirm(`确定丢弃 ${file} 的改动？（未跟踪文件将被删除）`)) return;
    try {
      await bridgeApi.discardGitFile(project.projectId, file);
      if (selectedDiffFile === file) setSelectedDiffFile(null);
      await loadGitData();
      onNotify?.(`已丢弃 ${file} 的改动`);
    } catch (err) {
      onNotify?.(err instanceof Error ? `撤销失败：${err.message}` : '撤销失败');
    }
  };

  const handleCommit = async () => {
    const msg = commitMessage.trim();
    const targetFiles = stagedFiles.length > 0 ? stagedFiles.map((f) => f.path) : allChangedPaths;
    if (!msg || targetFiles.length === 0) return;
    setCommitting(true);
    try {
      await bridgeApi.commitGitFiles(project.projectId, msg, targetFiles);
      setCommitMessage('');
      setSelectedDiffFile(null);
      await loadGitData();
      onNotify?.(`已提交 ${targetFiles.length} 个文件`);
    } catch (err) {
      onNotify?.(err instanceof Error ? `提交失败：${err.message}` : '提交失败');
    } finally {
      setCommitting(false);
    }
  };

  const handleGenerateMessage = async () => {
    const targetFiles = stagedFiles.length > 0 ? stagedFiles.map((f) => f.path) : allChangedPaths;
    if (targetFiles.length === 0) return;
    setGeneratingMsg(true);
    try {
      const msg = await bridgeApi.generateGitCommitMessage(project.projectId, targetFiles);
      if (msg.trim()) setCommitMessage(msg.trim());
    } catch (err) {
      onNotify?.(err instanceof Error ? `生成提交说明失败：${err.message}` : '生成提交说明失败');
    } finally {
      setGeneratingMsg(false);
    }
  };

  const handleSync = async (kind: 'fetch' | 'pull' | 'push') => {
    setSyncBusy(kind);
    try {
      if (kind === 'fetch') await bridgeApi.fetchGit(project.projectId);
      if (kind === 'pull') await bridgeApi.pullGit(project.projectId);
      if (kind === 'push') await bridgeApi.pushGit(project.projectId);
      await loadGitData();
      onNotify?.(kind === 'fetch' ? 'Fetch 完成' : kind === 'pull' ? 'Pull 完成' : 'Push 完成');
    } catch (err) {
      onNotify?.(err instanceof Error ? `${kind} 失败：${err.message}` : `${kind} 失败`);
    } finally {
      setSyncBusy(null);
    }
  };

  const handleSwitchBranch = async (branch: string) => {
    setBranchMenuOpen(false);
    if (branch === status?.branch) return;
    try {
      await bridgeApi.checkoutGitBranch(project.projectId, branch);
      await loadGitData();
      onNotify?.(`已切换到分支 ${branch}`);
    } catch (err) {
      onNotify?.(err instanceof Error ? `切换分支失败：${err.message}` : '切换分支失败');
    }
  };

  const handleCreateBranch = async () => {
    const name = newBranchName.trim();
    if (!name) return;
    try {
      await bridgeApi.createGitBranch(project.projectId, name);
      setNewBranchName('');
      setBranchMenuOpen(false);
      await loadGitData();
      onNotify?.(`已创建并切换到分支 ${name}`);
    } catch (err) {
      onNotify?.(err instanceof Error ? `创建分支失败：${err.message}` : '创建分支失败');
    }
  };

  const filteredCommits = useMemo(() => {
    const q = commitSearch.trim().toLowerCase();
    if (!q) return commits;
    return commits.filter(
      (c) =>
        c.message.toLowerCase().includes(q) ||
        c.author.toLowerCase().includes(q) ||
        c.hash.toLowerCase().includes(q),
    );
  }, [commits, commitSearch]);

  if (notRepo) {
    return (
      <div className="k-panel-empty" style={{ padding: '44px 18px', gap: 12 }}>
        <FolderGit2 size={28} style={{ color: 'var(--faint)' }} />
        <div style={{ color: 'var(--ink)', fontWeight: 500 }}>当前目录不是 Git 仓库</div>
        <div style={{ fontSize: 12, color: 'var(--muted)', textAlign: 'center' }}>
          初始化仓库后即可在此查看变更、行级 Diff、提交与分支管理。
        </div>
        <button
          type="button"
          className="k-btn k-btn--primary"
          onClick={async () => {
            try {
              await bridgeApi.initGitRepo(project.projectId);
              await loadGitData();
              onNotify?.('已初始化 Git 仓库');
            } catch (err) {
              onNotify?.(err instanceof Error ? `初始化失败：${err.message}` : '初始化失败');
            }
          }}
        >
          <GitBranch size={13} /> 初始化 Git 仓库
        </button>
      </div>
    );
  }

  if (error) {
    return (
      <div className="k-panel-error">
        <AlertCircle size={15} />
        <span>{error}</span>
        <button type="button" className="k-btn k-btn--outline" onClick={() => void loadGitData()}>
          <RefreshCw size={12} /> 重试
        </button>
      </div>
    );
  }

  return (
    <div className="k-git-ws">
      {/* Top Toolbar: Branch + Pull/Push + Changes/History switch */}
      <div className="k-git-bar">
        <div className="k-popover-anchor" style={{ position: 'relative' }}>
          <button
            type="button"
            className="k-git-branch-btn"
            onClick={() => setBranchMenuOpen((o) => !o)}
            title="切换或新建分支"
          >
            <GitBranch size={12.5} style={{ flex: 'none' }} />
            <span>{status?.branch || 'HEAD'}</span>
            <ChevronDown size={12} style={{ flex: 'none', color: 'var(--faint)' }} />
          </button>

          {branchMenuOpen && (
            <div className="k-git-branch-menu">
              <div className="k-git-branch-menu__create">
                <input
                  type="text"
                  value={newBranchName}
                  placeholder="新建分支名…"
                  onChange={(e) => setNewBranchName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleCreateBranch();
                    if (e.key === 'Escape') setBranchMenuOpen(false);
                  }}
                />
                <button
                  type="button"
                  className="k-icon-btn"
                  disabled={!newBranchName.trim()}
                  onClick={() => void handleCreateBranch()}
                  title="创建并切换"
                >
                  <Plus size={13} />
                </button>
              </div>
              <div className="k-git-branch-menu__list">
                {branches.map((b) => (
                  <button
                    key={b}
                    type="button"
                    className="k-git-branch-menu__item"
                    data-active={b === status?.branch ? 'true' : undefined}
                    onClick={() => void handleSwitchBranch(b)}
                  >
                    <span className="k-git-branch-menu__name">{b}</span>
                    {b === status?.branch && <Check size={12.5} style={{ color: 'var(--accent)' }} />}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div style={{ flex: 1 }} />

        <button
          type="button"
          className="k-icon-btn"
          title="Pull 拉取"
          disabled={syncBusy !== null}
          onClick={() => void handleSync('pull')}
        >
          {syncBusy === 'pull' ? <Loader2 size={13} className="k-spin" /> : <ArrowDown size={13.5} />}
        </button>
        <button
          type="button"
          className="k-icon-btn"
          title="Push 推送"
          disabled={syncBusy !== null}
          onClick={() => void handleSync('push')}
        >
          {syncBusy === 'push' ? <Loader2 size={13} className="k-spin" /> : <ArrowUp size={13.5} />}
        </button>

        <div className="k-git-subtabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'changes'}
            onClick={() => setSubTab('changes')}
          >
            <GitCommitHorizontal size={12} /> 变更
            {allChangedPaths.length > 0 && <span className="k-git-count">{allChangedPaths.length}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'history'}
            onClick={() => setSubTab('history')}
          >
            <History size={12} /> 历史
          </button>
        </div>
      </div>

      {subTab === 'changes' ? (
        selectedDiffFile ? (
          <div className="k-git-diff-view">
            <div className="k-git-diff-view__head">
              <button
                type="button"
                className="k-pill-btn"
                style={{ height: 24, fontSize: 11.5 }}
                onClick={() => setSelectedDiffFile(null)}
              >
                ← 变更列表
              </button>
              <span className="k-git-diff-view__file" title={selectedDiffFile}>
                {selectedDiffFile}
              </span>
              <button
                type="button"
                className="k-icon-btn"
                title="撤销该文件改动"
                onClick={() => void handleDiscard(selectedDiffFile)}
              >
                <Undo2 size={13} />
              </button>
            </div>
            <div className="k-git-diff-view__body">
              {diffLoading ? (
                <div className="k-panel-empty">
                  <Loader2 size={14} className="k-spin" /> 读取差异中…
                </div>
              ) : (
                <ColoredUnifiedDiff diffText={diffText} />
              )}
            </div>
          </div>
        ) : (
          <div className="k-git-changes-body">
            {/* Commit Box */}
            {allChangedPaths.length > 0 && (
              <div className="k-git-commit-card">
                <textarea
                  className="k-git-commit-card__ta"
                  rows={2}
                  value={commitMessage}
                  placeholder={
                    stagedFiles.length > 0
                      ? `提交 ${stagedFiles.length} 个已暂存文件… (⌘Enter 提交)`
                      : `提交全部 ${allChangedPaths.length} 个变更文件… (⌘Enter 提交)`
                  }
                  onChange={(e) => setCommitMessage(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      void handleCommit();
                    }
                  }}
                />
                <div className="k-git-commit-card__foot">
                  <button
                    type="button"
                    className="k-pill-btn"
                    style={{ height: 24, fontSize: 11.5 }}
                    disabled={generatingMsg}
                    onClick={() => void handleGenerateMessage()}
                  >
                    {generatingMsg ? <Loader2 size={11.5} className="k-spin" /> : <Sparkles size={11.5} />}
                    AI 生成
                  </button>
                  <button
                    type="button"
                    className="k-btn k-btn--primary"
                    style={{ height: 26, fontSize: 12, padding: '0 10px' }}
                    disabled={committing || !commitMessage.trim()}
                    onClick={() => void handleCommit()}
                  >
                    {committing ? <Loader2 size={12} className="k-spin" /> : <Check size={12} />}
                    提交
                  </button>
                </div>
              </div>
            )}

            {loading && !status ? (
              <div className="k-panel-empty">
                <Loader2 size={15} className="k-spin" /> 读取 Git 状态…
              </div>
            ) : allChangedPaths.length === 0 ? (
              <div className="k-panel-empty">工作区干净，无未提交改动</div>
            ) : (
              <>
                {stagedFiles.length > 0 && (
                  <div className="k-git-group">
                    <div className="k-git-group__head">
                      <span>已暂存 ({stagedFiles.length})</span>
                      <button
                        type="button"
                        className="k-link-btn"
                        onClick={() => void handleUnstage(stagedFiles.map((f) => f.path))}
                      >
                        全部取消
                      </button>
                    </div>
                    {stagedFiles.map((item) => {
                      const { folder, name } = splitPath(item.path);
                      const stat = statsByPath.get(item.path);
                      return (
                        <div key={`s-${item.path}`} className="k-git-file-row">
                          <button
                            type="button"
                            className="k-git-file-row__main"
                            onClick={() => void openFileDiff(item.path)}
                            title={item.path}
                          >
                            <span className="k-change-badge" data-status={item.status}>
                              {item.status}
                            </span>
                            <span className="k-git-file-row__path">
                              {folder && <span className="k-changes-item__folder">{folder}</span>}
                              {name}
                            </span>
                            {stat && (
                              <span className="k-change-nums">
                                {stat.added > 0 && <span className="k-change-add">+{stat.added}</span>}
                                {stat.removed > 0 && <span className="k-change-del">−{stat.removed}</span>}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            className="k-git-file-row__act"
                            title="取消暂存"
                            onClick={() => void handleUnstage([item.path])}
                          >
                            <Minus size={12} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {unstagedFiles.length > 0 && (
                  <div className="k-git-group">
                    <div className="k-git-group__head">
                      <span>未暂存 ({unstagedFiles.length})</span>
                      <button
                        type="button"
                        className="k-link-btn"
                        onClick={() => void handleStage(unstagedFiles.map((f) => f.path))}
                      >
                        全部暂存
                      </button>
                    </div>
                    {unstagedFiles.map((item) => {
                      const { folder, name } = splitPath(item.path);
                      const stat = statsByPath.get(item.path);
                      return (
                        <div key={`u-${item.path}`} className="k-git-file-row">
                          <button
                            type="button"
                            className="k-git-file-row__main"
                            onClick={() => void openFileDiff(item.path)}
                            title={item.path}
                          >
                            <span className="k-change-badge" data-status={item.status}>
                              {item.status}
                            </span>
                            <span className="k-git-file-row__path">
                              {folder && <span className="k-changes-item__folder">{folder}</span>}
                              {name}
                            </span>
                            {stat && (
                              <span className="k-change-nums">
                                {stat.added > 0 && <span className="k-change-add">+{stat.added}</span>}
                                {stat.removed > 0 && <span className="k-change-del">−{stat.removed}</span>}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            className="k-git-file-row__act"
                            title="暂存"
                            onClick={() => void handleStage([item.path])}
                          >
                            <Plus size={12} />
                          </button>
                          <button
                            type="button"
                            className="k-git-file-row__act"
                            title="撤销改动"
                            onClick={() => void handleDiscard(item.path)}
                          >
                            <Undo2 size={12} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        )
      ) : (
        /* History View */
        <div className="k-git-history-body">
          <div className="k-files-search" style={{ margin: '0 0 8px' }}>
            <Search size={12.5} style={{ flex: 'none', color: 'var(--faint)' }} />
            <input
              type="text"
              value={commitSearch}
              placeholder="搜索提交信息、作者或 Hash…"
              onChange={(e) => setCommitSearch(e.target.value)}
            />
            {commitSearch && (
              <button type="button" onClick={() => setCommitSearch('')} aria-label="清空">
                <X size={11.5} />
              </button>
            )}
          </div>

          {commitsLoading && commits.length === 0 ? (
            <div className="k-panel-empty">
              <Loader2 size={15} className="k-spin" /> 加载提交历史…
            </div>
          ) : filteredCommits.length === 0 ? (
            <div className="k-panel-empty">暂无匹配的提交记录</div>
          ) : (
            <div className="k-git-commit-list">
              {filteredCommits.map((c) => {
                const open = selectedCommitHash === c.hash;
                return (
                  <div key={c.hash} className="k-git-commit-item" data-open={open ? 'true' : undefined}>
                    <button
                      type="button"
                      className="k-git-commit-item__btn"
                      onClick={() => void openCommitDiff(c.hash)}
                    >
                      <div className="k-git-commit-item__top">
                        <span className="k-git-commit-item__msg">{c.message}</span>
                        <span className="k-git-commit-item__hash">{c.hash.slice(0, 7)}</span>
                      </div>
                      <div className="k-git-commit-item__meta">
                        <span>{c.author}</span>
                        <span>· {formatRelativeAgo(c.date)}</span>
                        {c.stats && <span>· {c.stats}</span>}
                      </div>
                    </button>
                    {open && (
                      <div className="k-git-commit-item__diff">
                        {commitDiffLoading ? (
                          <div className="k-changes-item__diff-loading">
                            <Loader2 size={12} className="k-spin" /> 读取 Commit Diff…
                          </div>
                        ) : (
                          <ColoredUnifiedDiff diffText={commitDiffText} />
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
