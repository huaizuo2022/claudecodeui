import { Check, ChevronDown, GitCommit, Loader2, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

// Persists commit messages across unmount/remount, keyed by project path
const commitMessageCache = new Map<string, string>();

const MOD_KEY =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

type CommitComposerProps = {
  isMobile: boolean;
  projectPath: string;
  selectedFileCount: number;
  totalChangedFileCount?: number;
  isHidden: boolean;
  onCommit: (message: string) => Promise<boolean>;
  onGenerateMessage?: () => Promise<string | null>;
};

/** Rendered by ChangesView to compose a commit message (with optional AI generation) and commit staged files. */
export default function CommitComposer({
  isMobile,
  projectPath,
  selectedFileCount,
  totalChangedFileCount = 0,
  isHidden,
  onCommit,
  onGenerateMessage,
}: CommitComposerProps) {
  const { t } = useTranslation();
  // Holds the in-progress commit message draft, mirrored to module cache by project path.
  const [commitMessage, setCommitMessageRaw] = useState(() => commitMessageCache.get(projectPath) ?? '');
  // Tracks an in-flight git commit request to prevent duplicate submits.
  const [isCommitting, setIsCommitting] = useState(false);
  // Tracks an in-flight AI commit message generation call.
  const [isGenerating, setIsGenerating] = useState(false);
  // Surfaces inline feedback if AI commit message generation returns empty or fails.
  const [generateError, setGenerateError] = useState<string | null>(null);
  // Controls whether the composer starts collapsed on narrow mobile screens.
  const [isCollapsed, setIsCollapsed] = useState(isMobile);

  const setCommitMessage = (msg: string) => {
    setCommitMessageRaw(msg);
    if (generateError) {
      setGenerateError(null);
    }
    if (msg) {
      commitMessageCache.set(projectPath, msg);
    } else {
      commitMessageCache.delete(projectPath);
    }
  };

  const handleCommit = async (message = commitMessage) => {
    const trimmedMessage = message.trim();
    if (!trimmedMessage || selectedFileCount === 0 || isCommitting) {
      return false;
    }

    setIsCommitting(true);
    try {
      const success = await onCommit(trimmedMessage);
      if (success) {
        setCommitMessage('');
      }
      return success;
    } finally {
      setIsCommitting(false);
    }
  };

  const handleGenerate = async () => {
    if (!onGenerateMessage || isGenerating || (selectedFileCount === 0 && totalChangedFileCount === 0)) {
      return;
    }

    setIsGenerating(true);
    setGenerateError(null);
    try {
      const generated = await onGenerateMessage();
      if (generated && generated.trim()) {
        setCommitMessage(generated.trim());
      } else {
        setGenerateError(t('git:composer.generateFailed', '无法生成提交信息'));
      }
    } catch {
      setGenerateError(t('git:composer.generateFailed', '无法生成提交信息'));
    } finally {
      setIsGenerating(false);
    }
  };

  const canGenerate = Boolean(onGenerateMessage) && (selectedFileCount > 0 || totalChangedFileCount > 0);
  const canCommit = Boolean(commitMessage.trim()) && selectedFileCount > 0 && !isCommitting;

  return (
    <div
      className={`transition-all duration-200 ease-out ${
        isHidden ? 'max-h-0 -translate-y-1 overflow-hidden opacity-0' : 'max-h-96 translate-y-0 opacity-100'
      }`}
    >
      {isMobile && isCollapsed ? (
        <div className="border-b border-black/[0.06] px-3 py-2 dark:border-white/[0.08]">
          <button
            type="button"
            onClick={() => setIsCollapsed(false)}
            className="flex h-8 w-full items-center justify-center gap-2 rounded-[8px] bg-foreground px-3 text-[13px] font-medium text-background transition-opacity hover:opacity-90"
          >
            <GitCommit className="h-3.5 w-3.5" />
            <span>{t('git:composer.commitFiles', { count: selectedFileCount })}</span>
            <ChevronDown className="h-3 w-3" />
          </button>
        </div>
      ) : (
        <div className="border-b border-black/[0.06] px-3 py-2.5 dark:border-white/[0.08]">
          {isMobile && (
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[12.5px] font-medium text-foreground">{t('git:composer.title')}</span>
              <button
                type="button"
                onClick={() => setIsCollapsed(true)}
                className="rounded-[6px] p-1 text-foreground/50 transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"
              >
                <ChevronDown className="h-3.5 w-3.5 rotate-180" />
              </button>
            </div>
          )}

          <div className="k-surface-card relative rounded-[10px] transition-shadow focus-within:shadow-[0_0_0_1px_rgba(0,0,0,0.18),0_2px_6px_rgba(0,0,0,0.06)] dark:focus-within:shadow-[0_0_0_1px_rgba(255,255,255,0.18),0_2px_8px_rgba(0,0,0,0.4)]">
            <textarea
              value={commitMessage}
              onChange={(event) => setCommitMessage(event.target.value)}
              placeholder={t('git:composer.placeholder')}
              className="block w-full resize-none bg-transparent px-3 pb-2 pt-2.5 pr-9 text-[13px] leading-[1.5] text-foreground placeholder:text-foreground/35 focus:outline-none"
              rows={3}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  void handleCommit();
                }
              }}
            />

            {canGenerate && (
              <button
                type="button"
                onClick={() => void handleGenerate()}
                disabled={isGenerating}
                title={t('git:composer.generateTooltip', 'AI 生成提交信息')}
                aria-label={t('git:composer.generateTooltip', 'AI 生成提交信息')}
                className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-[6px] text-foreground/45 transition-colors hover:bg-black/[0.05] hover:text-[var(--k-fox)] disabled:opacity-50 dark:hover:bg-white/[0.08]"
              >
                {isGenerating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--k-fox)]" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
              </button>
            )}

            <div className="flex items-center justify-between border-t border-black/[0.05] px-2.5 py-1.5 dark:border-white/[0.07]">
              <span className="text-[11.5px] tabular-nums text-foreground/45">
                {generateError ? (
                  <span className="text-red-600 dark:text-red-400">{generateError}</span>
                ) : (
                  t('git:composer.filesSelected', { count: selectedFileCount })
                )}
              </span>

              <div className="flex items-center gap-1.5">
                {!isMobile && (
                  <span className="text-[10.5px] text-foreground/35" aria-hidden="true">
                    {MOD_KEY}↵
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => void handleCommit()}
                  disabled={!canCommit}
                  className="inline-flex h-7 items-center gap-1 rounded-[7px] bg-foreground px-2.5 text-[12px] font-medium text-background transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
                >
                  {isCommitting ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Check className="h-3 w-3" />
                  )}
                  <span>{isCommitting ? t('git:composer.committing') : t('git:composer.commit')}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
