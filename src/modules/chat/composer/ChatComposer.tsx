import { useTranslation } from 'react-i18next';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChangeEvent,
  ClipboardEvent,
  FormEvent,
  KeyboardEvent,
  MouseEvent,
  ReactNode,
  RefObject,
  TouchEvent,
} from 'react';
import { EraserIcon, PaperclipIcon, MessageSquareIcon, XIcon, Loader2, PencilIcon } from 'lucide-react';

import { useVoiceInput } from '@/modules/chat/hooks/useVoiceInput';
import { useVoiceAvailable } from '@/modules/chat/hooks/useVoiceAvailable';
import { MCP_ELICITATION_TOOL_NAME } from '@/shared/constants';
import type { AttachmentRejection, BackgroundSendChoice, BackgroundSendPrompt, PendingSteer, QueuedDraft, ScheduledMessage, SlashCommand, SessionActivity, PendingPermissionRequest, PermissionMode, ProviderModelOption, TurnPhaseSnapshot } from '@/shared/types';
import {
  PromptInput,
  PromptInputHeader,
  PromptInputBody,
  PromptInputTextarea,
  PromptInputFooter,
  PromptInputTools,
  PromptInputButton,
  PromptInputSubmit,
} from '@/modules/chat/composer/PromptInput';
import CommandMenu from '@/modules/chat/composer/CommandMenu';
import ActivityIndicator from '@/modules/chat/composer/ActivityIndicator';
import ComposerAttachment from '@/modules/chat/composer/ComposerAttachment';
import AttachmentRejectionNotice from '@/modules/chat/composer/AttachmentRejectionNotice';
import VoiceInputButton from '@/modules/chat/composer/VoiceInputButton';
import PermissionRequestsBanner from '@/modules/chat/composer/PermissionRequestsBanner';
import TokenUsageSummary from '@/modules/chat/composer/TokenUsageSummary';
import QueuedMessageCard from '@/modules/chat/composer/QueuedMessageCard';
import SteeredMessageCard from '@/modules/chat/composer/SteeredMessageCard';
import BackgroundSendDialog from '@/modules/chat/composer/BackgroundSendDialog';
import { ScheduleMessagePopover } from '@/modules/chat/composer/ScheduleMessagePopover';
import { ScheduledMessageList } from '@/modules/chat/composer/ScheduledMessageList';
import ComposerModelMenu from '@/modules/chat/composer/ComposerModelMenu';
import ComposerPermissionMenu from '@/modules/chat/composer/ComposerPermissionMenu';
import ComposerSendMenu from '@/modules/chat/composer/ComposerSendMenu';
import PromptStashPopover from '@/modules/chat/composer/PromptStashPopover';

const MIN_MANUAL_TEXTAREA_HEIGHT = 76;
const MAX_MANUAL_TEXTAREA_HEIGHT = 480;
const KEYBOARD_GRIP_STEP = 28;

type MentionableFile = {
  name: string;
  path: string;
};

// A stable empty default, so a composer with no steered messages (every
// caller but the chat tab) does not get a new array each render.
const NO_PENDING_STEERS: PendingSteer[] = [];

type ChatComposerProps = {
  pendingPermissionRequests: PendingPermissionRequest[];
  handlePermissionDecision: (
    requestIds: string | string[],
    decision: { allow?: boolean; message?: string; rememberEntry?: string | null; updatedInput?: unknown },
  ) => void;
  handleGrantToolPermission: (suggestion: { entry: string; toolName: string }) => { success: boolean };
  activity: SessionActivity | null;
  /** Semantic turn phase snapshot for Kettu-style 3x3 phase dots & thinking token readout. */
  turnPhase?: TurnPhaseSnapshot;
  isLoading: boolean;
  onAbortSession: () => void;
  /** Whether the viewed session can currently be interrupted; threaded to the send menu's Stop row, which otherwise looks actionable while `onAbortSession` already no-ops. Defaults to true so existing callers and tests, which never had a non-interruptible turn, keep working. */
  canAbortSession?: boolean;
  permissionMode: PermissionMode;
  availablePermissionModes: PermissionMode[];
  onSelectPermissionMode: (mode: PermissionMode) => void;
  providerLabel: string;
  effort: string;
  availableEffortOptions: NonNullable<ProviderModelOption['effort']>['values'];
  onSelectEffort: (effort: string) => void;
  model: string;
  availableModelOptions: ProviderModelOption[];
  onSelectModel: (model: string) => void;
  modelsLoading: boolean;
  tokenBudget: Record<string, unknown> | null;
  onShowTokenUsage: () => void;
  /** Clears the session's context; absent when the session cannot be cleared. */
  onClearContext?: () => void;
  slashCommandsCount: number;
  onToggleCommandMenu: () => void;
  hasInput: boolean;
  onClearInput: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement> | MouseEvent<HTMLButtonElement> | TouchEvent<HTMLButtonElement>) => void;
  isDragActive: boolean;
  queuedDraft: QueuedDraft | null;
  backgroundSendPrompt: BackgroundSendPrompt | null;
  onResolveBackgroundSendPrompt: (choice: BackgroundSendChoice) => void;
  /** Set while the composer is replacing an already-sent message. */
  isEditingSentMessage: boolean;
  onCancelEditMessage: () => void;
  /** Messages waiting to be sent to this session later. */
  scheduledMessages: ScheduledMessage[];
  onScheduleMessage: (scheduledFor: Date) => void;
  onCancelScheduledMessage: (id: string) => void;
  onEditQueuedDraft: () => void;
  onDeleteQueuedDraft: () => void;
  /** Handle send menu choices (queue, steer, side question, send). */
  onSendMenuChoice?: (choice: 'queue' | 'steer' | 'sideQuestion' | 'send') => void;
  /** False until the capability matrix has loaded, or for a provider it does not list; passed through to the send menu and the background-send dialog so neither offers a side question that would be refused. */
  supportsSideQuestions?: boolean;
  /** Whether the provider can take a message into a running turn; gates the send menu's Steer row the same way `supportsSideQuestions` gates its row. */
  supportsSteering?: boolean;
  /** Messages sent into the running turn that the agent has not read yet, each shown as a card above the composer until its echo lands in the transcript. */
  pendingSteers?: PendingSteer[];
  attachedFiles: File[];
  onRemoveAttachment: (index: number) => void;
  /** Files the latest attach attempt refused (too large, or past the count limit), listed in a notice above the chips. */
  attachmentRejections: AttachmentRejection[];
  onDismissAttachmentRejections: () => void;
  showFileDropdown: boolean;
  filteredFiles: MentionableFile[];
  selectedFileIndex: number;
  onSelectFile: (file: MentionableFile) => void;
  filteredCommands: SlashCommand[];
  selectedCommandIndex: number;
  onCommandSelect: (command: SlashCommand, index: number, isHover: boolean) => void;
  onCloseCommandMenu: () => void;
  isCommandMenuOpen: boolean;
  frequentCommands: SlashCommand[];
  getRootProps: (...args: unknown[]) => Record<string, unknown>;
  getInputProps: (...args: unknown[]) => Record<string, unknown>;
  openAttachmentPicker: () => void;
  inputHighlightRef: RefObject<HTMLDivElement>;
  renderInputWithMentions: (text: string) => ReactNode;
  textareaRef: RefObject<HTMLTextAreaElement>;
  input: string;
  onVoiceTranscript?: (text: string, send?: boolean) => void;
  onInputChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  onTextareaClick: (event: MouseEvent<HTMLTextAreaElement>) => void;
  onTextareaKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onTextareaPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  onTextareaScrollSync: (target: HTMLTextAreaElement) => void;
  onTextareaInput: (event: FormEvent<HTMLTextAreaElement>) => void;
  isInputFocused?: boolean;
  onInputFocusChange?: (focused: boolean) => void;
  placeholder: string;
  isTextareaExpanded: boolean;
  sendByCtrlEnter?: boolean;
  /** Optional direct setter used by Prompt Stash to stash or swap drafts cleanly. */
  onReplaceInput?: (nextText: string) => void;
};

/**
 * Rendered by chat's ChatInterface as the whole input area: textarea, pending
 * attachments, queued message, permission banner, voice input and the
 * model/permission popovers that drive the next turn.
 */
export default function ChatComposer({
  pendingPermissionRequests,
  handlePermissionDecision,
  handleGrantToolPermission,
  activity,
  turnPhase,
  isLoading,
  onAbortSession,
  canAbortSession = true,
  permissionMode,
  availablePermissionModes,
  onSelectPermissionMode,
  providerLabel,
  effort,
  availableEffortOptions,
  onSelectEffort,
  model,
  availableModelOptions,
  onSelectModel,
  modelsLoading,
  tokenBudget,
  onClearContext,
  onShowTokenUsage,
  slashCommandsCount,
  onToggleCommandMenu,
  hasInput,
  onClearInput,
  onSubmit,
  isDragActive,
  queuedDraft,
  backgroundSendPrompt,
  onResolveBackgroundSendPrompt,
  isEditingSentMessage,
  onCancelEditMessage,
  scheduledMessages,
  onScheduleMessage,
  onCancelScheduledMessage,
  onEditQueuedDraft,
  onDeleteQueuedDraft,
  onSendMenuChoice,
  supportsSideQuestions,
  supportsSteering = false,
  pendingSteers = NO_PENDING_STEERS,
  attachedFiles,
  onRemoveAttachment,
  attachmentRejections,
  onDismissAttachmentRejections,
  showFileDropdown,
  filteredFiles,
  selectedFileIndex,
  onSelectFile,
  filteredCommands,
  selectedCommandIndex,
  onCommandSelect,
  onCloseCommandMenu,
  isCommandMenuOpen,
  frequentCommands,
  getRootProps,
  getInputProps,
  openAttachmentPicker,
  inputHighlightRef,
  renderInputWithMentions,
  textareaRef,
  input,
  onVoiceTranscript,
  onInputChange,
  onTextareaClick,
  onTextareaKeyDown,
  onTextareaPaste,
  onTextareaScrollSync,
  onTextareaInput,
  isInputFocused = false,
  onInputFocusChange,
  placeholder,
  isTextareaExpanded,
  sendByCtrlEnter,
  onReplaceInput,
}: ChatComposerProps) {
  const { t } = useTranslation('chat');
  const fileDropdownRef = useRef<HTMLDivElement | null>(null);
  const selectedFileRef = useRef<HTMLDivElement | null>(null);
  // Holds optional user-dragged composer textarea height (null falls back to auto-grow).
  const [manualHeight, setManualHeight] = useState<number | null>(null);
  // Highlights Kettu's top composer resize grip pill while pointer drag is active.
  const [isGripDragging, setIsGripDragging] = useState(false);

  const handleGripPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const startY = event.clientY;
    const startHeight = manualHeight ?? (textareaRef.current?.offsetHeight || 88);
    setIsGripDragging(true);
    document.body.style.userSelect = 'none';

    const onMove = (moveEvent: PointerEvent) => {
      const next = Math.round(
        Math.min(MAX_MANUAL_TEXTAREA_HEIGHT, Math.max(MIN_MANUAL_TEXTAREA_HEIGHT, startHeight + (startY - moveEvent.clientY))),
      );
      setManualHeight(next);
    };

    const onUp = () => {
      setIsGripDragging(false);
      document.body.style.userSelect = '';
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      if (target.hasPointerCapture(event.pointerId)) {
        target.releasePointerCapture(event.pointerId);
      }
    };

    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  }, [manualHeight, textareaRef]);

  const handleGripKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Home') {
      event.preventDefault();
      setManualHeight(null);
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const current = manualHeight ?? (textareaRef.current?.offsetHeight || 88);
    const step = (event.shiftKey ? 3 : 1) * KEYBOARD_GRIP_STEP;
    const next = Math.min(
      MAX_MANUAL_TEXTAREA_HEIGHT,
      Math.max(MIN_MANUAL_TEXTAREA_HEIGHT, current + (event.key === 'ArrowUp' ? step : -step)),
    );
    setManualHeight(next);
  }, [manualHeight, textareaRef]);
  const commandMenuPosition = useMemo(() => {
    if (!isCommandMenuOpen) {
      return { top: 0, left: 16, bottom: 90 };
    }
    const textareaRect = textareaRef.current?.getBoundingClientRect();
    return {
      top: textareaRect ? Math.max(16, textareaRect.top - 316) : 0,
      left: textareaRect ? textareaRect.left : 16,
      bottom: textareaRect ? window.innerHeight - textareaRect.top + 8 : 90,
    };
  }, [isCommandMenuOpen, textareaRef]);

  useEffect(() => {
    const dropdown = fileDropdownRef.current;
    const selectedFile = selectedFileRef.current;
    if (!showFileDropdown || !dropdown || !selectedFile) {
      return;
    }

    const itemTop = selectedFile.offsetTop;
    const itemBottom = itemTop + selectedFile.offsetHeight;
    const visibleTop = dropdown.scrollTop;
    const visibleBottom = visibleTop + dropdown.clientHeight;

    if (itemTop < visibleTop) {
      dropdown.scrollTop = itemTop;
    } else if (itemBottom > visibleBottom) {
      dropdown.scrollTop = itemBottom - dropdown.clientHeight;
    }
  }, [selectedFileIndex, showFileDropdown]);

  // Voice state is hosted here (not in the mic button) so the main Send button can stop
  // recording and send the transcript in one tap, the way the mic button drops it in the box.
  const voiceAvailable = useVoiceAvailable();
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const voiceErrorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleVoiceError = useCallback((msg: string) => {
    setVoiceError(msg);
    if (voiceErrorTimer.current) clearTimeout(voiceErrorTimer.current);
    voiceErrorTimer.current = setTimeout(() => setVoiceError(null), 4000);
  }, []);
  useEffect(() => () => {
    if (voiceErrorTimer.current) clearTimeout(voiceErrorTimer.current);
  }, []);
  const noopTranscript = useCallback(() => {}, []);
  const { state: voiceState, toggle: voiceToggle, stop: voiceStop } = useVoiceInput(
    onVoiceTranscript ?? noopTranscript,
    handleVoiceError,
  );
  const isRecording = voiceState === 'recording';
  const isTranscribing = voiceState === 'transcribing';

  // Detect if an interactive panel that takes the person's answer is active:
  // a question from the agent, or an MCP server's request for input.
  const hasQuestionPanel = pendingPermissionRequests.some(
    (r) => r.toolName === 'AskUserQuestion' || r.toolName === MCP_ELICITATION_TOOL_NAME
  );

  // Hide the thinking/status bar while any permission request is pending
  const hasPendingPermissions = pendingPermissionRequests.length > 0;
  const hasActivityIndicator = Boolean(activity && !hasPendingPermissions);

  const hasQueuedDraft = Boolean(queuedDraft);
  const hasAnyInput = Boolean(input.trim() || attachedFiles.length > 0);
  const canQueueDraft = isLoading && hasAnyInput;
  const submitHint = canQueueDraft
    ? hasQueuedDraft
      ? t('input.hintText.appendQueued', { defaultValue: 'Enter to add to the queued message' })
      : t('input.hintText.queue', { defaultValue: 'Enter to queue your next message' })
    : sendByCtrlEnter
      ? t('input.hintText.ctrlEnter')
      : t('input.hintText.enter');
  // With an empty composer during a turn the green button is the one-tap Stop,
  // so it says so to screen readers as it did before the send menu existed.
  const submitAriaLabel =
    isLoading && !hasAnyInput && !isRecording && !isTranscribing ? t('input.stop') : t('input.send');

  return (
    <div className="chat-composer-shell relative flex-shrink-0 px-2 pb-2 pt-0 sm:px-4 sm:pb-4 md:px-4 md:pb-6">
      {!hasPendingPermissions && (
        // The outer box is inset by the shell's horizontal padding so it matches the
        // shell's content box. The input below takes its percentage width from that
        // content box, so the tabs line up with the input's edges at every pane width.
        <div className="pointer-events-none absolute inset-x-2 bottom-full z-10 translate-y-px bg-transparent sm:inset-x-4">
          <div className="chat-content-width mx-auto">
            <ActivityIndicator
              activity={activity}
              turnPhase={turnPhase}
              onAbort={onAbortSession}
              isInputFocused={isInputFocused}
            />
          </div>
        </div>
      )}

      {pendingPermissionRequests.length > 0 && (
        <div className="mx-auto mb-3 chat-content-width">
          <PermissionRequestsBanner
            pendingPermissionRequests={pendingPermissionRequests}
            providerLabel={providerLabel}
            handlePermissionDecision={handlePermissionDecision}
            handleGrantToolPermission={handleGrantToolPermission}
          />
        </div>
      )}

      <ScheduledMessageList
        scheduledMessages={scheduledMessages}
        onCancel={onCancelScheduledMessage}
      />

      {isEditingSentMessage && (
        <div className="mx-auto mb-2 flex chat-content-width items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
          <PencilIcon className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="min-w-0 flex-1">
            {t('composer.editing.title')}
            {' — '}
            <span className="text-muted-foreground">{t('composer.editing.filesNotReverted')}</span>
          </span>
          <button
            type="button"
            onClick={onCancelEditMessage}
            className="shrink-0 rounded-md px-2 py-1 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {t('composer.editing.cancel')}
          </button>
        </div>
      )}

      <BackgroundSendDialog
        prompt={backgroundSendPrompt}
        supportsSideQuestions={supportsSideQuestions}
        hasText={Boolean(input.trim())}
        onResolve={onResolveBackgroundSendPrompt}
      />

      {pendingSteers.map((steer) => (
        <SteeredMessageCard key={steer.messageId} steer={steer} providerLabel={providerLabel} />
      ))}

      {queuedDraft && (
        <QueuedMessageCard
          content={queuedDraft.content}
          attachmentCount={
            queuedDraft.uploadedAttachments?.length ?? queuedDraft.attachments.length
          }
          onEdit={onEditQueuedDraft}
          onDelete={onDeleteQueuedDraft}
        />
      )}

      {/* The question panel replaces the input, but how to answer often depends on
          how much context is left, so the token usage stays reachable below it. */}
      {hasQuestionPanel && (
        <div className="mx-auto flex chat-content-width justify-end">
          <TokenUsageSummary usage={tokenBudget} onClick={onShowTokenUsage} />
        </div>
      )}

      {!hasQuestionPanel && <div className="relative mx-auto chat-content-width">
        {showFileDropdown && filteredFiles.length > 0 && (
          <div
            ref={fileDropdownRef}
            className="k-surface-pop k-scroll-fade-y absolute bottom-full left-0 right-0 z-50 mb-2 max-h-56 overflow-y-auto rounded-[12px] p-1"
          >
            {filteredFiles.map((file, index) => (
              <div
                key={file.path}
                ref={index === selectedFileIndex ? selectedFileRef : undefined}
                className={`flex cursor-pointer touch-manipulation items-baseline justify-between gap-3 rounded-[7px] px-2.5 py-1.5 transition-colors ${
                  index === selectedFileIndex
                    ? 'bg-black/[0.06] text-foreground dark:bg-white/[0.10]'
                    : 'text-foreground/85 hover:bg-black/[0.035] dark:hover:bg-white/[0.05]'
                }`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onSelectFile(file);
                }}
              >
                <span className="truncate text-[13px] font-medium">{file.name}</span>
                <span className="truncate font-mono text-[11px] text-foreground/45">{file.path}</span>
              </div>
            ))}
          </div>
        )}

        <CommandMenu
          commands={filteredCommands}
          selectedIndex={selectedCommandIndex}
          onSelect={onCommandSelect}
          onClose={onCloseCommandMenu}
          position={commandMenuPosition}
          isOpen={isCommandMenuOpen}
          frequentCommands={frequentCommands}
        />

        {/* Kettu two-layer nested composer: outer soft-gray tray wrapping the crisp writing card */}
        <div className={`k-composer-tray ${hasActivityIndicator ? 'rounded-t-none' : ''}`}>
          {/* Hidden top drag handle to manually resize composer height (double-click resets) */}
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="horizontal"
            aria-label="调整输入框高度"
            aria-valuenow={manualHeight ?? undefined}
            title="向上拖动调高输入框 · 双击重置"
            data-dragging={isGripDragging ? 'true' : undefined}
            className="k-prompt-grip"
            onPointerDown={handleGripPointerDown}
            onDoubleClick={() => setManualHeight(null)}
            onKeyDown={handleGripKeyDown}
          />

          <PromptInput
            onSubmit={onSubmit as (event: FormEvent<HTMLFormElement>) => void}
            status={isLoading ? 'streaming' : 'ready'}
            className={[
              isTextareaExpanded ? 'chat-input-expanded' : '',
              hasActivityIndicator ? 'rounded-t-none' : '',
            ].filter(Boolean).join(' ')}
            {...getRootProps()}
          >
            {isDragActive && (
              <div className="absolute inset-0 z-50 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/50 bg-primary/15">
                <div className="k-surface-pop rounded-xl p-4">
                  <svg className="mx-auto mb-2 h-8 w-8 text-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"
                    />
                  </svg>
                  <p className="text-sm font-medium">Drop files here</p>
                </div>
              </div>
            )}

            {(attachmentRejections.length > 0 || attachedFiles.length > 0) && (
              <PromptInputHeader className="flex flex-col gap-2">
                <AttachmentRejectionNotice
                  rejections={attachmentRejections}
                  onDismiss={onDismissAttachmentRejections}
                />
                {attachedFiles.length > 0 && (
                  <div className="rounded-xl bg-black/[0.03] p-2 dark:bg-white/[0.04]">
                    <div className="flex flex-wrap gap-2">
                      {attachedFiles.map((file, index) => (
                        <ComposerAttachment
                          key={`${file.name}-${file.lastModified}-${index}`}
                          file={file}
                          onRemove={() => onRemoveAttachment(index)}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </PromptInputHeader>
            )}

            <input {...getInputProps()} />

            <PromptInputBody>
              {/* Exact padding, font-size, and line-height match PromptInputTextarea so @mentions align pixel-perfectly */}
              <div ref={inputHighlightRef} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-xl">
                <div className="chat-input-placeholder block w-full whitespace-pre-wrap break-words px-4 pb-2 pt-3.5 text-[length:var(--airhelm-chat-font-size,15px)] leading-[1.58] text-transparent">
                  {renderInputWithMentions(input)}
                </div>
              </div>

              <PromptInputTextarea
                ref={textareaRef}
                dir="auto"
                value={input}
                style={manualHeight !== null ? { height: manualHeight, maxHeight: MAX_MANUAL_TEXTAREA_HEIGHT } : undefined}
                onChange={onInputChange}
                onClick={onTextareaClick}
                onKeyDown={onTextareaKeyDown}
                onPaste={onTextareaPaste}
                onScroll={(event) => onTextareaScrollSync(event.target as HTMLTextAreaElement)}
                onFocus={() => onInputFocusChange?.(true)}
                onBlur={() => onInputFocusChange?.(false)}
                onInput={onTextareaInput}
                placeholder={placeholder}
              />
            </PromptInputBody>

            <PromptInputFooter className="flex-wrap gap-y-1">
              <PromptInputTools className="min-w-0">
                <PromptInputButton
                  tooltip={{ content: t('input.attachFiles') }}
                  onClick={openAttachmentPicker}
                  aria-label={t('input.attachFiles')}
                >
                  <PaperclipIcon />
                </PromptInputButton>

                {onVoiceTranscript && voiceAvailable && (
                  <VoiceInputButton state={voiceState} onToggle={voiceToggle} errorMsg={voiceError} />
                )}

                <PromptInputButton
                  tooltip={{ content: t('input.showAllCommands') }}
                  onClick={onToggleCommandMenu}
                  className="relative"
                >
                  <MessageSquareIcon />
                  {slashCommandsCount > 0 && (
                    <span
                      className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-foreground/80 px-0.5 text-[9px] font-medium text-background"
                    >
                      {slashCommandsCount}
                    </span>
                  )}
                </PromptInputButton>

                {hasInput && (
                  <PromptInputButton
                    tooltip={{ content: t('input.clearInput', { defaultValue: 'Clear input' }) }}
                    onClick={onClearInput}
                    className="hidden sm:flex"
                  >
                    <XIcon />
                  </PromptInputButton>
                )}
              </PromptInputTools>

              <div className="ml-auto flex shrink-0 items-center gap-1">
                <ScheduleMessagePopover
                  disabled={!input.trim()}
                  onSchedule={onScheduleMessage}
                />

                <ComposerModelMenu
                  effort={effort}
                  effortOptions={availableEffortOptions}
                  onSelectEffort={onSelectEffort}
                  model={model}
                  modelOptions={availableModelOptions}
                  onSelectModel={onSelectModel}
                  modelsLoading={modelsLoading}
                />

                <ComposerPermissionMenu
                  permissionMode={permissionMode}
                  permissionModes={availablePermissionModes}
                  onSelectPermissionMode={onSelectPermissionMode}
                  providerLabel={providerLabel}
                />

                {(isLoading || activity?.background) && hasAnyInput && !isRecording && !isTranscribing ? (
                  // The caret-trigger menu only replaces the plain button when there is
                  // something to send: an empty composer during a turn keeps the
                  // one-tap ■ Stop below, and an empty composer during background
                  // work keeps the plain disabled ↑, exactly as on `main`.
                  <ComposerSendMenu
                    state={isLoading ? 'responding' : 'background'}
                    hasInput={hasAnyInput}
                    hasText={Boolean(input.trim())}
                    canAbortSession={canAbortSession}
                    supportsSideQuestions={supportsSideQuestions}
                    supportsSteering={supportsSteering}
                    sendByCtrlEnter={sendByCtrlEnter}
                    onSelect={(choice) => {
                      if (choice === 'stop') {
                        onAbortSession();
                        return;
                      }
                      onSendMenuChoice?.(choice);
                    }}
                  />
                ) : (
                  <PromptInputSubmit
                    onClick={
                      isTranscribing
                        ? undefined
                        : isLoading && !isRecording
                          ? onAbortSession
                          : isRecording
                            ? (e: MouseEvent<HTMLButtonElement>) => {
                                e.preventDefault();
                                voiceStop({ send: true });
                              }
                            : undefined
                    }
                    disabled={
                      // Transcribing shows the same spinner as a running turn, but it
                      // is not a turn: disable the button so a tap cannot reach
                      // `onAbortSession` and end an unrelated in-flight turn.
                      isTranscribing
                        ? true
                        : isLoading
                          // With an empty composer this button is the one-tap Stop
                          // (see `onClick` above), so it disables on `canAbortSession`
                          // exactly like the send menu's Stop row does. Recording
                          // keeps its own voice-stop behavior either way.
                          ? !isRecording && !canAbortSession
                          : isRecording
                            ? false
                            : !hasAnyInput
                    }
                    aria-label={submitAriaLabel}
                    title={submitAriaLabel}
                  >
                    {isTranscribing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : undefined}
                  </PromptInputSubmit>
                )}
              </div>
            </PromptInputFooter>
          </PromptInput>

          {/* Kettu bottom gray tray: context usage meter, clear context, send hint & Prompt Stash */}
          <div className="k-composer-tray-foot flex h-8 items-center justify-between gap-2 px-2.5 text-[11.5px] text-foreground/45">
            <div className="flex min-w-0 items-center gap-1">
              <TokenUsageSummary usage={tokenBudget} onClick={onShowTokenUsage} />
              {onClearContext && (
                <button
                  type="button"
                  onClick={onClearContext}
                  disabled={isLoading}
                  aria-label={t('misc.clearContext')}
                  title={t('misc.clearContext')}
                  className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11.5px] text-foreground/45 transition-colors hover:bg-black/[0.045] hover:text-foreground disabled:opacity-40 dark:hover:bg-white/[0.07]"
                >
                  <EraserIcon className="h-3 w-3" />
                  <span className="hidden sm:inline">清空上下文</span>
                </button>
              )}
            </div>

            <div className="flex flex-shrink-0 items-center gap-1.5">
              <span className="hidden truncate text-[11px] text-foreground/35 lg:inline">
                {submitHint}
              </span>
              <PromptStashPopover currentInput={input} onReplaceInput={onReplaceInput} />
            </div>
          </div>
        </div>
      </div>}
    </div>
  );
}
