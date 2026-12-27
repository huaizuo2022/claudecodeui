import { AlertCircle, Check, ChevronDown, Download, GitBranch, Plus, RefreshCw, RotateCcw, Search, Upload, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ConfirmationRequest, GitRemoteStatus } from '@/shared/types';
import NewBranchModal from '@/modules/git-panel/modals/NewBranchModal';

type GitPanelHeaderProps = {
  isMobile: boolean;
  currentBranch: string;
  branches: string[];
  remoteStatus: GitRemoteStatus | null;
  isLoading: boolean;
  isCreatingBranch: boolean;
  isFetching: boolean;
  isPulling: boolean;
  isPushing: boolean;
  isPublishing: boolean;
  isRevertingLocalCommit: boolean;
  operationError: string | null;
  onRefresh: () => void;
  onRevertLocalCommit: () => Promise<void>;
  onSwitchBranch: (branchName: string) => Promise<boolean>;
  onCreateBranch: (branchName: string) => Promise<boolean>;
  onFetch: () => Promise<void>;
  onPull: () => Promise<void>;
  onPush: () => Promise<void>;
  onPublish: () => Promise<void>;
  onClearError: () => void;
  onRequestConfirmation: (request: ConfirmationRequest) => void;
};

/** Rendered by GitPanel to host the branch switcher and the fetch/pull/push/publish/revert actions. */
export default function GitPanelHeader({
  isMobile,
  currentBranch,
  branches,
  remoteStatus,
  isLoading,
  isCreatingBranch,
  isFetching,
  isPulling,
  isPushing,
  isPublishing,
  isRevertingLocalCommit,
  operationError,
  onRefresh,
  onRevertLocalCommit,
  onSwitchBranch,
  onCreateBranch,
  onFetch,
  onPull,
  onPush,
  onPublish,
  onClearError,
  onRequestConfirmation,
}: GitPanelHeaderProps) {
  const { t } = useTranslation();
  const [showBranchDropdown, setShowBranchDropdown] = useState(false);
  const [showNewBranchModal, setShowNewBranchModal] = useState(false);
  const [branchSearchQuery, setBranchSearchQuery] = useState('');
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const branchSearchInputRef = useRef<HTMLInputElement | null>(null);

  // Focus the search box on open; drop any stale query on close.
  useEffect(() => {
    if (showBranchDropdown) {
      branchSearchInputRef.current?.focus();
    } else {
      setBranchSearchQuery('');
    }
  }, [showBranchDropdown]);

  const filteredBranches = useMemo(() => {
    const query = branchSearchQuery.trim().toLowerCase();
    if (!query) {
      return branches;
    }
    return branches.filter((branch) => branch.toLowerCase().includes(query));
  }, [branches, branchSearchQuery]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setShowBranchDropdown(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const aheadCount = remoteStatus?.ahead ?? 0;
  const behindCount = remoteStatus?.behind ?? 0;
  const remoteName = remoteStatus?.remoteName ?? 'remote';
  const anyPending = isFetching || isPulling || isPushing || isPublishing;

  const requestPullConfirmation = () => {
    onRequestConfirmation({
      type: 'pull',
      message: t('git:header.confirmPull', { count: behindCount, remote: remoteName }),
      onConfirm: onPull,
    });
  };

  const requestPushConfirmation = () => {
    onRequestConfirmation({
      type: 'push',
      message: t('git:header.confirmPush', { count: aheadCount, remote: remoteName }),
      onConfirm: onPush,
    });
  };

  const requestPublishConfirmation = () => {
    onRequestConfirmation({
      type: 'publish',
      message: t('git:header.confirmPublish', { branch: currentBranch, remote: remoteName }),
      onConfirm: onPublish,
    });
  };

  const requestRevertLocalCommitConfirmation = () => {
    onRequestConfirmation({
      type: 'revertLocalCommit',
      message: t('git:header.confirmRevert'),
      onConfirm: onRevertLocalCommit,
    });
  };

  const handleSwitchBranch = async (branchName: string) => {
    try {
      const success = await onSwitchBranch(branchName);
      if (success) setShowBranchDropdown(false);
    } catch (error) {
      console.error('[GitPanelHeader] Failed to switch branch:', error);
    }
  };

  return (
    <>
      {/* Branch row + Kettu hairline action buttons */}
      <div className={`flex items-center justify-between border-b border-black/[0.06] dark:border-white/[0.08] ${isMobile ? 'px-3 py-2' : 'h-10 px-3'}`}>
        {/* Branch selector */}
        <div className="relative min-w-0" ref={dropdownRef}>
          <button
            onClick={() => setShowBranchDropdown((prev) => !prev)}
            className={`flex max-w-full items-center rounded-[7px] transition-colors hover:bg-black/[0.045] dark:hover:bg-white/[0.07] ${isMobile ? 'gap-1 px-2 py-1' : 'h-7 gap-1.5 px-2'}`}
          >
            <GitBranch className={`flex-shrink-0 text-foreground/50 ${isMobile ? 'h-3 w-3' : 'h-3.5 w-3.5'}`} />
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={`truncate font-medium text-foreground ${isMobile ? 'text-xs' : 'text-[12.5px]'}`}>{currentBranch}</span>
              {remoteStatus?.hasRemote && (
                <span className="flex flex-shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums">
                  {aheadCount > 0 && (
                    <span className="text-emerald-600 dark:text-emerald-400" title={t('git:header.aheadTitle', { n: aheadCount })}>
                      ↑{aheadCount}
                    </span>
                  )}
                  {behindCount > 0 && (
                    <span className="text-amber-600 dark:text-amber-400" title={t('git:header.behindTitle', { n: behindCount })}>
                      ↓{behindCount}
                    </span>
                  )}
                  {remoteStatus.isUpToDate && (
                    <span className="text-foreground/35" title={t('git:header.upToDate')}>✓</span>
                  )}
                </span>
              )}
            </span>
            <ChevronDown className={`h-3 w-3 flex-shrink-0 text-foreground/45 transition-transform ${showBranchDropdown ? 'rotate-180' : ''}`} />
          </button>

          {showBranchDropdown && (
            <div className="k-surface-pop absolute left-0 top-full z-50 mt-1.5 w-64 overflow-hidden rounded-[11px] p-1">
              <div className="flex items-center gap-1.5 border-b border-black/[0.06] px-2 pb-1.5 pt-1 dark:border-white/[0.08]">
                <Search className="h-3.5 w-3.5 shrink-0 text-foreground/40" />
                <input
                  ref={branchSearchInputRef}
                  type="text"
                  value={branchSearchQuery}
                  onChange={(event) => setBranchSearchQuery(event.target.value)}
                  placeholder={t('git:header.searchBranches')}
                  className="w-full bg-transparent text-[12.5px] text-foreground placeholder:text-foreground/40 focus:outline-none"
                />
                {branchSearchQuery && (
                  <button
                    onClick={() => setBranchSearchQuery('')}
                    className="shrink-0 text-foreground/45 transition-colors hover:text-foreground"
                    title={t('git:header.clearSearch')}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <div className="k-scroll-fade-y max-h-60 overflow-y-auto py-1">
                {filteredBranches.length === 0 ? (
                  <div className="px-3 py-3 text-center text-[12px] text-foreground/45">{t('git:header.noMatchingBranches')}</div>
                ) : (
                  filteredBranches.map((branch) => (
                    <button
                      key={branch}
                      onClick={() => void handleSwitchBranch(branch)}
                      className={`flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                        branch === currentBranch
                          ? 'bg-black/[0.06] font-medium text-foreground dark:bg-white/[0.09]'
                          : 'text-foreground/75 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]'
                      }`}
                    >
                      <span className="flex w-3.5 flex-shrink-0 items-center justify-center">
                        {branch === currentBranch && <Check className="h-3 w-3 text-foreground" />}
                      </span>
                      <span className="truncate">{branch}</span>
                    </button>
                  ))
                )}
              </div>
              <div className="border-t border-black/[0.06] pt-1 dark:border-white/[0.08]">
                <button
                  onClick={() => {
                    setShowNewBranchModal(true);
                    setShowBranchDropdown(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] text-foreground/75 transition-colors hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]"
                >
                  <Plus className="h-3.5 w-3.5 text-foreground/50" />
                  <span>{t('git:header.createNewBranch')}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Kettu hairline action pills */}
        <div className="flex flex-shrink-0 items-center gap-1">
          {remoteStatus?.hasRemote && (
            <>
              {!remoteStatus.hasUpstream ? (
                <button
                  onClick={requestPublishConfirmation}
                  disabled={anyPending}
                  className="inline-flex h-7 items-center gap-1 rounded-[7px] bg-foreground px-2 text-[12px] font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-45"
                  title={t('git:header.publishTitle', { branch: currentBranch, remote: remoteName })}
                >
                  <Upload className={`h-3 w-3 ${isPublishing ? 'animate-pulse' : ''}`} />
                  {!isMobile && <span>{isPublishing ? t('git:header.publishing') : t('git:header.publish')}</span>}
                </button>
              ) : (
                <>
                  <button
                    onClick={() => void onFetch()}
                    disabled={anyPending}
                    className="inline-flex h-7 items-center gap-1 rounded-[7px] bg-black/[0.04] px-2 text-[12px] font-medium text-foreground/75 shadow-[inset_0_0_0_0.5px_rgba(0,0,0,0.08)] transition-colors hover:bg-black/[0.07] hover:text-foreground disabled:opacity-45 dark:bg-white/[0.06] dark:shadow-[inset_0_0_0_0.5px_rgba(255,255,255,0.10)] dark:hover:bg-white/[0.11]"
                    title={t('git:header.fetchTitle', { remote: remoteName })}
                  >
                    <RefreshCw className={`h-3 w-3 ${isFetching ? 'animate-spin' : ''}`} />
                    {!isMobile && <span>{isFetching ? t('git:header.fetching') : t('git:header.fetch')}</span>}
                  </button>

                  {behindCount > 0 && (
                    <button
                      onClick={requestPullConfirmation}
                      disabled={anyPending}
                      className="inline-flex h-7 items-center gap-1 rounded-[7px] bg-emerald-500/12 px-2 text-[12px] font-medium text-emerald-700 shadow-[inset_0_0_0_0.5px_rgba(16,185,129,0.28)] transition-colors hover:bg-emerald-500/20 disabled:opacity-45 dark:text-emerald-300"
                      title={t('git:header.pullTitle', { n: behindCount, remote: remoteName })}
                    >
                      <Download className={`h-3 w-3 ${isPulling ? 'animate-pulse' : ''}`} />
                      {!isMobile && <span className="tabular-nums">{isPulling ? t('git:header.pulling') : t('git:header.pullCount', { n: behindCount })}</span>}
                    </button>
                  )}

                  {aheadCount > 0 && (
                    <button
                      onClick={requestPushConfirmation}
                      disabled={anyPending}
                      className="inline-flex h-7 items-center gap-1 rounded-[7px] bg-[var(--k-fox)]/12 px-2 text-[12px] font-medium text-[var(--k-fox)] shadow-[inset_0_0_0_0.5px_rgba(232,121,60,0.32)] transition-colors hover:bg-[var(--k-fox)]/20 disabled:opacity-45"
                      title={t('git:header.pushTitle', { n: aheadCount, remote: remoteName })}
                    >
                      <Upload className={`h-3 w-3 ${isPushing ? 'animate-pulse' : ''}`} />
                      {!isMobile && <span className="tabular-nums">{isPushing ? t('git:header.pushing') : t('git:header.pushCount', { n: aheadCount })}</span>}
                    </button>
                  )}
                </>
              )}
            </>
          )}

          <button
            onClick={requestRevertLocalCommitConfirmation}
            disabled={isRevertingLocalCommit}
            className="flex h-7 w-7 items-center justify-center rounded-[7px] text-foreground/50 transition-colors hover:bg-black/[0.05] hover:text-foreground disabled:opacity-45 dark:hover:bg-white/[0.08]"
            title={t('git:header.revertTitle')}
          >
            <RotateCcw className={`h-3.5 w-3.5 ${isRevertingLocalCommit ? 'animate-pulse' : ''}`} />
          </button>

          <button
            onClick={onRefresh}
            disabled={isLoading}
            className="flex h-7 w-7 items-center justify-center rounded-[7px] text-foreground/50 transition-colors hover:bg-black/[0.05] hover:text-foreground disabled:opacity-45 dark:hover:bg-white/[0.08]"
            title={t('git:header.refreshTitle')}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Inline error banner */}
      {operationError && (
        <div className="flex items-start gap-2 border-b border-destructive/20 bg-destructive/10 px-4 py-2.5 text-sm text-destructive">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="flex-1 leading-snug">{operationError}</span>
          <button
            onClick={onClearError}
            className="shrink-0 rounded p-0.5 hover:bg-destructive/20"
            aria-label={t('git:header.dismissError')}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <NewBranchModal
        isOpen={showNewBranchModal}
        currentBranch={currentBranch}
        isCreatingBranch={isCreatingBranch}
        onClose={() => setShowNewBranchModal(false)}
        onCreateBranch={onCreateBranch}
      />
    </>
  );
}
