import {
  AlertCircle,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  CornerDownLeft,
  File as FileIcon,
  FileCode2,
  FileText,
  Film,
  Gauge,
  GitBranch,
  Laptop,
  Loader2,
  MessageCircle,
  Music,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Undo2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { MacFolderIcon, ProviderBadge } from '@desktop/components/ProviderBadge';
import { bridgeApi } from '@desktop/lib/bridgeApi';
import { formatFileSize, getMediaKindFromPath } from '@desktop/lib/mediaUtils';
import { PROVIDER_META } from '@desktop/lib/prefs';
import type {
  ComposerNotice,
  FileTreeNode,
  ProjectRecord,
  ProviderCapability,
  ProviderId,
  ProviderModelOption,
  QueuedComposerMessage,
  SlashCommandItem,
  TokenUsageSnapshot,
  UsageWindow,
} from '@desktop/lib/types';

export type ComposerAttachmentKind = 'image' | 'video' | 'audio' | 'file' | 'pasted-text';

export type ComposerAttachment = {
  id: string;
  kind: ComposerAttachmentKind;
  name: string;
  url: string;
  /** Server-verified absolute path inside `~/.cloudcli/assets` (required by backend chat.send). */
  path?: string;
  data?: string;
  mediaType?: string;
  mimeType?: string;
  size?: number;
  status: 'uploading' | 'ready' | 'error';
  error?: string;
  /** Original File kept in memory solely so the user can retry a failed upload. */
  file?: File;
  /** Preserved for large pasted-text chips so the user can expand back into the editor. */
  pastedText?: string;
};

type ComposerProps = {
  /** Stable key (e.g. sessionId / botId / 'start') so switching threads preserves unsent drafts. */
  draftKey?: string;
  provider: ProviderId;
  canChangeProvider: boolean;
  projects: ProjectRecord[];
  recentProjectIds?: string[];
  selectedProjectId: string | null;
  canChangeProject: boolean;
  projectSwitchHint?: string;
  gitBranch?: string | null;
  capabilities: ProviderCapability[];
  models: ProviderModelOption[];
  selectedModel: string;
  selectedEffort: string;
  permissionMode: string;
  isBusy: boolean;
  tokenUsage?: TokenUsageSnapshot | null;
  streamingSpeed?: number | null;
  tightestUsage?: UsageWindow | null;
  queuedMessages?: QueuedComposerMessage[];
  notices?: ComposerNotice[];
  placeholder?: string;
  autoFocus?: boolean;
  onProviderChange: (p: ProviderId) => void;
  onProjectChange: (projectId: string) => void;
  onModelMenuOpen: () => void;
  onModelChange: (model: string) => void;
  onEffortChange: (effort: string) => void;
  onPermissionModeChange: (mode: string) => void;
  onSend: (text: string, attachments: ComposerAttachment[]) => void;
  onSteer?: (text: string, attachments: ComposerAttachment[]) => void;
  onQueueMessage?: (text: string, attachments: ComposerAttachment[]) => void;
  onRemoveQueued?: (id: string) => void;
  onEditQueued?: (id: string) => QueuedComposerMessage | null;
  onSendQueuedNow?: (id: string) => void;
  onOpenUsage?: () => void;
  onDismissNotice?: (id: string) => void;
  onAbort: () => void;
};

const PROVIDERS: ProviderId[] = ['claude', 'codex', 'antigravity', 'cursor', 'opencode'];
const MAX_ATTACHMENTS = 20;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const LARGE_PASTE_CHAR_THRESHOLD = 10_000;

type DraftState = {
  text: string;
  attachments: ComposerAttachment[];
};

const draftStore = new Map<string, DraftState>();
const sentHistoryStore = new Map<string, string[]>();
const projectFilesCache = new Map<string, string[]>();

function isImeComposing(e: React.KeyboardEvent): boolean {
  return Boolean(e.nativeEvent.isComposing || e.keyCode === 229);
}

/**
 * Matches Kettu's slash trigger rules (`slash-CK1TWMSO.js`): allows `/` (or `$` for Codex)
 * at start of text, after whitespace, OR immediately after non-ASCII / CJK characters.
 */
type TriggerMatch = {
  start: number;
  end: number;
  query: string;
};

function isBoundaryBeforeTrigger(value: string, triggerIndex: number): boolean {
  if (triggerIndex <= 0) return true;
  const prevChar = value[triggerIndex - 1];
  if (/\s/.test(prevChar)) return true;
  return prevChar.charCodeAt(0) > 127;
}

function detectSlashTrigger(value: string, cursorPos: number, provider: ProviderId): TriggerMatch | null {
  const before = value.slice(0, cursorPos);
  const triggerChars = provider === 'codex' ? ['/', '$'] : ['/'];
  for (let i = before.length - 1; i >= 0; i -= 1) {
    const ch = before[i];
    if (/\s/.test(ch)) return null;
    if (triggerChars.includes(ch)) {
      if (!isBoundaryBeforeTrigger(before, i)) return null;
      return {
        start: i,
        end: cursorPos,
        query: before.slice(i + 1),
      };
    }
  }
  return null;
}

function detectMentionTrigger(value: string, cursorPos: number): TriggerMatch | null {
  const before = value.slice(0, cursorPos);
  for (let i = before.length - 1; i >= 0; i -= 1) {
    const ch = before[i];
    if (/\s/.test(ch)) return null;
    if (ch === '@') {
      if (!isBoundaryBeforeTrigger(before, i)) return null;
      return {
        start: i,
        end: cursorPos,
        query: before.slice(i + 1),
      };
    }
  }
  return null;
}

function filterSlashItems(items: SlashCommandItem[], query: string): SlashCommandItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;

  const stripPrefix = (name: string) => name.replace(/^[/$]/, '').toLowerCase();
  const prefixMatches: SlashCommandItem[] = [];
  const nameMatches: SlashCommandItem[] = [];
  const descMatches: SlashCommandItem[] = [];

  for (const item of items) {
    const bare = stripPrefix(item.name);
    if (bare.startsWith(q) || item.name.toLowerCase().startsWith(q)) {
      prefixMatches.push(item);
    } else if (bare.includes(q)) {
      nameMatches.push(item);
    } else if ((item.description ?? '').toLowerCase().includes(q)) {
      descMatches.push(item);
    }
  }

  return [...prefixMatches, ...nameMatches, ...descMatches];
}

function flattenFileTree(nodes: FileTreeNode[], out: string[] = [], limit = 2500): string[] {
  for (const node of nodes) {
    if (out.length >= limit) break;
    if (node.type === 'file') {
      out.push(node.path);
    } else if (node.children && node.children.length > 0) {
      flattenFileTree(node.children, out, limit);
    }
  }
  return out;
}

function filterFilePaths(paths: string[], query: string, limit = 16): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return paths.slice(0, limit);

  const basePrefix: string[] = [];
  const baseContains: string[] = [];
  const pathContains: string[] = [];

  for (const p of paths) {
    const lower = p.toLowerCase();
    const base = lower.slice(lower.lastIndexOf('/') + 1);
    if (base.startsWith(q)) basePrefix.push(p);
    else if (base.includes(q)) baseContains.push(p);
    else if (lower.includes(q)) pathContains.push(p);
    if (basePrefix.length + baseContains.length + pathContains.length >= limit * 3) break;
  }

  return [...basePrefix, ...baseContains, ...pathContains].slice(0, limit);
}

function classifyUploadFile(file: File): ComposerAttachmentKind {
  const mediaKind = getMediaKindFromPath(file.name, file.type);
  if (mediaKind === 'image') return 'image';
  if (mediaKind === 'video') return 'video';
  if (mediaKind === 'audio') return 'audio';
  return 'file';
}

function isUploadableImageMime(file: File): boolean {
  return ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml'].includes(
    (file.type || '').toLowerCase(),
  );
}

type PopoverLayout = {
  direction: 'up' | 'down';
  maxHeight: number;
};

const POPOVER_GAP_PX = 8;
const POPOVER_EDGE_MARGIN_PX = 12;
const POPOVER_MAX_HEIGHT_PX = 440;
const POPOVER_MIN_HEIGHT_PX = 160;

/**
 * Measures available space above and below an anchor relative to its nearest
 * clipping/scrollable container (such as `.k-start` or `.k-main`) intersected
 * with the viewport, so popovers automatically flip downward on StartScreen
 * instead of clipping above the topbar.
 */
function computePopoverLayout(anchorEl: HTMLElement | null, preferredHeight: number): PopoverLayout {
  if (!anchorEl || typeof window === 'undefined') {
    return { direction: 'up', maxHeight: 380 };
  }

  let clipTop = 0;
  let clipBottom = window.innerHeight;
  let parent = anchorEl.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const style = window.getComputedStyle(parent);
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
      const parentRect = parent.getBoundingClientRect();
      clipTop = Math.max(clipTop, parentRect.top);
      clipBottom = Math.min(clipBottom, parentRect.bottom);
    }
    parent = parent.parentElement;
  }

  const rect = anchorEl.getBoundingClientRect();
  const spaceAbove = rect.top - clipTop - POPOVER_GAP_PX - POPOVER_EDGE_MARGIN_PX;
  const spaceBelow = clipBottom - rect.bottom - POPOVER_GAP_PX - POPOVER_EDGE_MARGIN_PX;

  let direction: 'up' | 'down';
  if (spaceAbove >= preferredHeight) {
    direction = 'up';
  } else if (spaceBelow >= spaceAbove) {
    direction = 'down';
  } else {
    direction = 'up';
  }

  const available = direction === 'down' ? spaceBelow : spaceAbove;
  const maxHeight = Math.max(
    POPOVER_MIN_HEIGHT_PX,
    Math.min(POPOVER_MAX_HEIGHT_PX, Math.floor(available)),
  );
  return { direction, maxHeight };
}

function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}K`;
  return String(n);
}

function ContextUsageRing({
  percent,
  level,
}: {
  percent: number;
  level: 'ok' | 'mid' | 'high' | 'full';
}) {
  const radius = 5.2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, percent));
  const dashOffset = circumference * (1 - clamped / 100);
  return (
    <svg
      className="k-ring"
      data-level={level}
      width="14"
      height="14"
      viewBox="0 0 14 14"
      aria-hidden="true"
    >
      <circle className="k-ring__track" cx="7" cy="7" r={radius} fill="none" strokeWidth="1.6" />
      <circle
        className="k-ring__fill"
        cx="7"
        cy="7"
        r={radius}
        fill="none"
        strokeWidth="1.6"
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
        strokeLinecap="round"
        transform="rotate(-90 7 7)"
      />
    </svg>
  );
}

export function Composer({
  draftKey = '__default__',
  provider,
  canChangeProvider,
  projects,
  recentProjectIds = [],
  selectedProjectId,
  canChangeProject,
  projectSwitchHint,
  gitBranch,
  capabilities,
  models,
  selectedModel,
  selectedEffort,
  permissionMode,
  isBusy,
  tokenUsage,
  streamingSpeed,
  tightestUsage,
  queuedMessages = [],
  notices = [],
  placeholder,
  autoFocus,
  onProviderChange,
  onProjectChange,
  onModelMenuOpen,
  onModelChange,
  onEffortChange,
  onPermissionModeChange,
  onSend,
  onSteer,
  onQueueMessage,
  onRemoveQueued,
  onEditQueued,
  onSendQueuedNow,
  onOpenUsage,
  onDismissNotice,
  onAbort,
}: ComposerProps) {
  const [text, setText] = useState<string>(() => draftStore.get(draftKey)?.text ?? '');
  const [attachments, setAttachments] = useState<ComposerAttachment[]>(
    () => draftStore.get(draftKey)?.attachments ?? [],
  );
  const [queueOpen, setQueueOpen] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [openMenu, setOpenMenu] = useState<'model' | 'project' | null>(null);
  const [popoverLayout, setPopoverLayout] = useState<PopoverLayout>({
    direction: 'up',
    maxHeight: 380,
  });
  const [projectSearch, setProjectSearch] = useState('');
  const [isDragOver, setIsDragOver] = useState(false);

  // Slash command completion state
  const [slashCommands, setSlashCommands] = useState<SlashCommandItem[]>([]);
  const [slashLoading, setSlashLoading] = useState(false);
  const [slashTrigger, setSlashTrigger] = useState<TriggerMatch | null>(null);
  const [dismissedSlashStart, setDismissedSlashStart] = useState<number | null>(null);
  const [slashSelectedIdx, setSlashSelectedIdx] = useState(0);

  // @ file mention completion state
  const [projectFiles, setProjectFiles] = useState<string[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [mentionTrigger, setMentionTrigger] = useState<TriggerMatch | null>(null);
  const [dismissedMentionStart, setDismissedMentionStart] = useState<number | null>(null);
  const [mentionSelectedIdx, setMentionSelectedIdx] = useState(0);

  // Prompt history recall state (ArrowUp on line 1)
  const [historyCursor, setHistoryCursor] = useState<number | null>(null);
  const savedBeforeHistoryRef = useRef<string>('');

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const slashMenuRef = useRef<HTMLDivElement | null>(null);
  const mentionMenuRef = useRef<HTMLDivElement | null>(null);
  const modelAnchorRef = useRef<HTMLDivElement | null>(null);
  const projectAnchorRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef(0);
  const activeDraftKeyRef = useRef(draftKey);
  const textRef = useRef(text);
  const attachmentsRef = useRef(attachments);
  textRef.current = text;
  attachmentsRef.current = attachments;

  // Persist and restore per-session drafts whenever `draftKey` switches
  useEffect(() => {
    const prevKey = activeDraftKeyRef.current;
    if (prevKey !== draftKey) {
      draftStore.set(prevKey, { text: textRef.current, attachments: attachmentsRef.current });
      activeDraftKeyRef.current = draftKey;
      const restored = draftStore.get(draftKey);
      setText(restored?.text ?? '');
      setAttachments(restored?.attachments ?? []);
      setComposerError(null);
      setSlashTrigger(null);
      setDismissedSlashStart(null);
      setMentionTrigger(null);
      setDismissedMentionStart(null);
      setHistoryCursor(null);
    }
  }, [draftKey]);

  // Keep draft store synchronized as user types or attaches files
  useEffect(() => {
    draftStore.set(draftKey, { text, attachments });
  }, [draftKey, text, attachments]);

  const selectableProjects = useMemo(
    () =>
      projects.filter(
        (p) => !p.fullPath.includes('/.cloudcli/bots/') && !p.fullPath.endsWith('/.cloudcli/bots'),
      ),
    [projects],
  );
  const activeProject =
    selectableProjects.find((p) => p.projectId === selectedProjectId) ??
    projects.find((p) => p.projectId === selectedProjectId) ??
    selectableProjects[0] ??
    projects[0] ??
    null;

  const cap = capabilities.find((c) => c.provider === provider);
  const currentModelObj = models.find((m) => m.value === selectedModel) ?? models[0];
  const effortValues = useMemo(() => {
    if (currentModelObj?.effort?.values && currentModelObj.effort.values.length > 0) {
      return currentModelObj.effort.values;
    }
    if (cap?.effortLevels && cap.effortLevels.length > 0) {
      return cap.effortLevels.map((v) => ({ value: v, label: v }));
    }
    return [];
  }, [currentModelObj, cap]);

  const isAutoMode = permissionMode === 'bypassPermissions' || permissionMode === 'acceptEdits';
  const isPlanMode = permissionMode === 'plan';
  const isPlanSupported = cap?.permissionModes ? cap.permissionModes.includes('plan') : true;

  // Focus textarea when autoFocus is enabled
  useEffect(() => {
    if (autoFocus) {
      textareaRef.current?.focus();
    }
  }, [autoFocus]);

  // Kettu-style glitch-free auto-height sizing using useLayoutEffect
  const resizeTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const prevScrollTop = el.scrollTop;
    el.style.height = '0px';
    const nextHeight = Math.min(220, Math.max(58, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
    el.scrollTop = prevScrollTop;
  }, []);

  useLayoutEffect(() => {
    resizeTextarea();
  }, [text, resizeTextarea]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => resizeTextarea());
    ro.observe(el);
    return () => ro.disconnect();
  }, [resizeTextarea]);

  useEffect(() => {
    if (openMenu === 'model') onModelMenuOpen();
  }, [openMenu, onModelMenuOpen]);

  useLayoutEffect(() => {
    if (!openMenu) return;
    const anchor = openMenu === 'model' ? modelAnchorRef.current : projectAnchorRef.current;
    const preferredHeight = openMenu === 'model' ? 360 : 320;
    const updateLayout = () => {
      setPopoverLayout(computePopoverLayout(anchor, preferredHeight));
    };
    updateLayout();
    window.addEventListener('resize', updateLayout);
    window.addEventListener('scroll', updateLayout, true);
    return () => {
      window.removeEventListener('resize', updateLayout);
      window.removeEventListener('scroll', updateLayout, true);
    };
  }, [openMenu]);

  // Close popovers on outside click or Escape
  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  // Load slash commands & skills for the current provider + project
  useEffect(() => {
    let cancelled = false;
    setSlashLoading(true);
    void bridgeApi
      .listSlashCommands(provider, activeProject?.fullPath)
      .then((list) => {
        if (!cancelled) setSlashCommands(list);
      })
      .catch(() => {
        if (!cancelled) setSlashCommands([]);
      })
      .finally(() => {
        if (!cancelled) setSlashLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [provider, activeProject?.fullPath]);

  // Load project file list lazily when @ mention opens for a project
  useEffect(() => {
    if (!mentionTrigger || !activeProject?.projectId) return;
    const pid = activeProject.projectId;
    const cached = projectFilesCache.get(pid);
    if (cached) {
      setProjectFiles(cached);
      return;
    }
    let cancelled = false;
    setFilesLoading(true);
    void bridgeApi
      .getProjectFiles(pid)
      .then((tree) => {
        const flat = flattenFileTree(tree);
        projectFilesCache.set(pid, flat);
        if (!cancelled) setProjectFiles(flat);
      })
      .catch(() => {
        if (!cancelled) setProjectFiles([]);
      })
      .finally(() => {
        if (!cancelled) setFilesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mentionTrigger, activeProject?.projectId]);

  const filteredSlashItems = useMemo(
    () => (slashTrigger ? filterSlashItems(slashCommands, slashTrigger.query) : []),
    [slashCommands, slashTrigger],
  );
  const slashOpen = Boolean(slashTrigger && slashTrigger.start !== dismissedSlashStart);

  const filteredMentionFiles = useMemo(
    () => (mentionTrigger ? filterFilePaths(projectFiles, mentionTrigger.query) : []),
    [projectFiles, mentionTrigger],
  );
  const mentionOpen = Boolean(
    !slashOpen && mentionTrigger && mentionTrigger.start !== dismissedMentionStart && activeProject,
  );

  // Keep highlighted option scrolled into view
  useEffect(() => {
    if (slashOpen && slashMenuRef.current) {
      const activeEl = slashMenuRef.current.querySelector<HTMLElement>('[data-selected="true"]');
      activeEl?.scrollIntoView({ block: 'nearest' });
    }
  }, [slashOpen, slashSelectedIdx]);

  useEffect(() => {
    if (mentionOpen && mentionMenuRef.current) {
      const activeEl = mentionMenuRef.current.querySelector<HTMLElement>('[data-selected="true"]');
      activeEl?.scrollIntoView({ block: 'nearest' });
    }
  }, [mentionOpen, mentionSelectedIdx]);

  const updateTriggers = useCallback(
    (nextValue: string, cursorPos: number) => {
      const slash = detectSlashTrigger(nextValue, cursorPos, provider);
      if (slash) {
        if (dismissedSlashStart !== null && slash.start !== dismissedSlashStart) {
          setDismissedSlashStart(null);
        }
        setSlashTrigger(slash);
        setSlashSelectedIdx(0);
        setMentionTrigger(null);
        return;
      }
      setSlashTrigger(null);
      if (dismissedSlashStart !== null) setDismissedSlashStart(null);

      const mention = detectMentionTrigger(nextValue, cursorPos);
      if (mention) {
        if (dismissedMentionStart !== null && mention.start !== dismissedMentionStart) {
          setDismissedMentionStart(null);
        }
        setMentionTrigger(mention);
        setMentionSelectedIdx(0);
      } else {
        setMentionTrigger(null);
        if (dismissedMentionStart !== null) setDismissedMentionStart(null);
      }
    },
    [provider, dismissedSlashStart, dismissedMentionStart],
  );

  const insertSlashCommand = (item: SlashCommandItem) => {
    if (!slashTrigger) return;
    const prefix = item.name.startsWith('/') || item.name.startsWith('$') ? '' : '/';
    const inserted = `${prefix}${item.name} `;
    const nextText = `${text.slice(0, slashTrigger.start)}${inserted}${text.slice(slashTrigger.end)}`;
    const nextCursor = slashTrigger.start + inserted.length;
    setText(nextText);
    setSlashTrigger(null);
    setDismissedSlashStart(slashTrigger.start);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const insertFileMention = (filePath: string) => {
    if (!mentionTrigger) return;
    const inserted = `@${filePath} `;
    const nextText = `${text.slice(0, mentionTrigger.start)}${inserted}${text.slice(mentionTrigger.end)}`;
    const nextCursor = mentionTrigger.start + inserted.length;
    setText(nextText);
    setMentionTrigger(null);
    setDismissedMentionStart(mentionTrigger.start);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  /** Uploads a single file item (image -> /api/assets/images, others -> /api/assets/files). */
  const uploadAttachmentEntry = useCallback(async (entryId: string, file: File) => {
    const useImageEndpoint = isUploadableImageMime(file);
    try {
      const record = useImageEndpoint
        ? await bridgeApi.uploadImage(file)
        : (await bridgeApi.uploadFiles([file]))[0];
      setAttachments((prev) =>
        prev.map((item) =>
          item.id === entryId
            ? {
                ...item,
                path: record.path,
                url: item.url.startsWith('blob:') ? item.url : record.url,
                mimeType: record.mimeType || item.mimeType,
                mediaType: record.mimeType || item.mediaType,
                size: record.size || item.size,
                status: 'ready',
                error: undefined,
              }
            : item,
        ),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : '上传失败';
      setAttachments((prev) =>
        prev.map((item) =>
          item.id === entryId
            ? { ...item, status: 'error', error: msg }
            : item,
        ),
      );
    }
  }, []);

  const addFiles = useCallback(
    (incomingFiles: FileList | File[], options?: { pastedTextOverride?: string }) => {
      const list = Array.from(incomingFiles);
      if (list.length === 0) return;
      setComposerError(null);

      const currentCount = attachmentsRef.current.length;
      const available = MAX_ATTACHMENTS - currentCount;
      if (available <= 0) {
        setComposerError(`单条消息最多附加 ${MAX_ATTACHMENTS} 个文件`);
        return;
      }

      const clipped = list.slice(0, available);
      if (list.length > available) {
        setComposerError(`已达上限（最多 ${MAX_ATTACHMENTS} 个附件），已忽略多余文件`);
      }

      const newEntries: ComposerAttachment[] = [];
      for (const file of clipped) {
        const kind: ComposerAttachmentKind = options?.pastedTextOverride
          ? 'pasted-text'
          : classifyUploadFile(file);
        const maxBytes = kind === 'image' ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
        if (file.size > maxBytes) {
          setComposerError(
            `「${file.name}」超过大小限制（上限 ${Math.round(maxBytes / (1024 * 1024))} MB）`,
          );
          continue;
        }
        const previewUrl =
          kind === 'image' || kind === 'video' || kind === 'audio'
            ? URL.createObjectURL(file)
            : '';
        const entry: ComposerAttachment = {
          id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          kind,
          name: file.name || (kind === 'image' ? 'image.png' : 'attachment'),
          url: previewUrl,
          mimeType: file.type || 'application/octet-stream',
          mediaType: file.type || 'application/octet-stream',
          size: file.size,
          status: 'uploading',
          file,
          pastedText: options?.pastedTextOverride,
        };
        newEntries.push(entry);
      }

      if (newEntries.length === 0) return;
      setAttachments((prev) => [...prev, ...newEntries]);
      for (const entry of newEntries) {
        if (entry.file) {
          void uploadAttachmentEntry(entry.id, entry.file);
        }
      }
    },
    [uploadAttachmentEntry],
  );

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => {
      const target = prev.find((a) => a.id === id);
      if (target?.url.startsWith('blob:')) {
        URL.revokeObjectURL(target.url);
      }
      return prev.filter((a) => a.id !== id);
    });
    setComposerError(null);
  }, []);

  const retryAttachment = useCallback(
    (item: ComposerAttachment) => {
      if (!item.file) return;
      setComposerError(null);
      setAttachments((prev) =>
        prev.map((a) => (a.id === item.id ? { ...a, status: 'uploading', error: undefined } : a)),
      );
      void uploadAttachmentEntry(item.id, item.file);
    },
    [uploadAttachmentEntry],
  );

  const expandPastedTextAttachment = useCallback((item: ComposerAttachment) => {
    if (!item.pastedText) return;
    setText((prev) => (prev ? `${prev}\n${item.pastedText}` : item.pastedText!));
    removeAttachment(item.id);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [removeAttachment]);

  // Kettu Smart Paste:
  // 1. Ignore clipboard image when clipboard also holds multi-line or tabular plain text (Excel/Sheets!)
  // 2. Attach pasted images/videos/files directly
  // 3. Convert huge pasted text (>10,000 chars) into a clean "已粘贴文本" attachment chip
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const dt = e.clipboardData;
    if (!dt) return;

    const plainText = dt.getData('text/plain') || '';
    const pastedFiles: File[] = [];

    if (dt.files && dt.files.length > 0) {
      for (const f of Array.from(dt.files)) {
        pastedFiles.push(f);
      }
    } else if (dt.items) {
      for (const item of Array.from(dt.items)) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) pastedFiles.push(f);
        }
      }
    }

    if (pastedFiles.length > 0) {
      const allImages = pastedFiles.every((f) => f.type.startsWith('image/'));
      const hasRichPlainTableOrLines =
        plainText.length > 0 && (plainText.includes('\t') || plainText.includes('\n'));
      if (allImages && hasRichPlainTableOrLines) {
        // Prefer pasting structured text instead of an unwanted spreadsheet screenshot.
        return;
      }
      e.preventDefault();
      addFiles(pastedFiles);
      return;
    }

    if (plainText.length > LARGE_PASTE_CHAR_THRESHOLD) {
      e.preventDefault();
      const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
      const textFile = new File([plainText], `pasted-${stamp}.txt`, { type: 'text/plain' });
      addFiles([textFile], { pastedTextOverride: plainText });
    }
  };

  const hasUploading = attachments.some((a) => a.status === 'uploading');
  const hasFailed = attachments.some((a) => a.status === 'error');
  const readyAttachments = attachments.filter((a) => a.status === 'ready' && a.path);

  const canSubmit =
    !hasUploading && !hasFailed && (text.trim().length > 0 || readyAttachments.length > 0);
  const canSteerNow = Boolean(isBusy && onSteer && canSubmit);

  const clearComposerAfterSend = (submittedText: string) => {
    if (submittedText) {
      const prevHist = sentHistoryStore.get(draftKey) ?? [];
      const deduped = [submittedText, ...prevHist.filter((h) => h !== submittedText)].slice(0, 30);
      sentHistoryStore.set(draftKey, deduped);
    }
    setText('');
    setAttachments([]);
    setComposerError(null);
    setSlashTrigger(null);
    setDismissedSlashStart(null);
    setMentionTrigger(null);
    setDismissedMentionStart(null);
    setHistoryCursor(null);
    draftStore.delete(draftKey);
  };

  const submit = () => {
    if (hasUploading) {
      setComposerError('附件仍在上传中，请稍候…');
      return;
    }
    if (hasFailed) {
      setComposerError('有上传失败的附件，请点击重试或移除后再发送');
      return;
    }
    const trimmed = text.trim();
    if (!trimmed && readyAttachments.length === 0) return;

    if (isBusy) {
      if (onQueueMessage) {
        onQueueMessage(trimmed, readyAttachments);
        clearComposerAfterSend(trimmed);
      } else if (onSteer) {
        onSteer(trimmed, readyAttachments);
        clearComposerAfterSend(trimmed);
      }
      return;
    }

    onSend(trimmed, readyAttachments);
    clearComposerAfterSend(trimmed);
  };

  const submitSteerNow = () => {
    if (!isBusy || !onSteer || hasUploading || hasFailed) return;
    const trimmed = text.trim();
    const readyAttachments = attachments.filter((a) => a.status === 'ready');
    if (!trimmed && readyAttachments.length === 0) return;
    onSteer(trimmed, readyAttachments);
    clearComposerAfterSend(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Critical for Chinese/Japanese/Korean IME on macOS Electron!
    if (isImeComposing(e)) return;

    // 1. Slash command popover navigation
    if (slashOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        setDismissedSlashStart(slashTrigger?.start ?? null);
        return;
      }
      if (filteredSlashItems.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSlashSelectedIdx((idx) => (idx + 1) % filteredSlashItems.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSlashSelectedIdx((idx) => (idx - 1 + filteredSlashItems.length) % filteredSlashItems.length);
          return;
        }
        if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
          e.preventDefault();
          const chosen = filteredSlashItems[Math.min(slashSelectedIdx, filteredSlashItems.length - 1)];
          if (chosen) insertSlashCommand(chosen);
          return;
        }
      }
    }

    // 2. @ file mention popover navigation
    if (mentionOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        setDismissedMentionStart(mentionTrigger?.start ?? null);
        return;
      }
      if (filteredMentionFiles.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setMentionSelectedIdx((idx) => (idx + 1) % filteredMentionFiles.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setMentionSelectedIdx((idx) => (idx - 1 + filteredMentionFiles.length) % filteredMentionFiles.length);
          return;
        }
        if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
          e.preventDefault();
          const chosen = filteredMentionFiles[Math.min(mentionSelectedIdx, filteredMentionFiles.length - 1)];
          if (chosen) insertFileMention(chosen);
          return;
        }
      }
    }

    // 3. Backspace on empty input removes last attachment chip (Kettu pattern)
    if (
      e.key === 'Backspace' &&
      !e.repeat &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      text.length === 0 &&
      attachments.length > 0
    ) {
      const el = e.currentTarget;
      if (el.selectionStart === 0 && el.selectionEnd === 0) {
        e.preventDefault();
        removeAttachment(attachments[attachments.length - 1].id);
        return;
      }
    }

    // 4. Prompt history recall (ArrowUp when empty or browsing history)
    const history = sentHistoryStore.get(draftKey) ?? [];
    if (history.length > 0 && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const el = e.currentTarget;
      const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
      if (e.key === 'ArrowUp' && (text.length === 0 || (historyCursor !== null && atStart))) {
        e.preventDefault();
        if (historyCursor === null) {
          savedBeforeHistoryRef.current = text;
          setHistoryCursor(0);
          setText(history[0]);
        } else if (historyCursor + 1 < history.length) {
          const nextIdx = historyCursor + 1;
          setHistoryCursor(nextIdx);
          setText(history[nextIdx]);
        }
        return;
      }
      if (e.key === 'ArrowDown' && historyCursor !== null) {
        e.preventDefault();
        if (historyCursor === 0) {
          setHistoryCursor(null);
          setText(savedBeforeHistoryRef.current);
        } else {
          const nextIdx = historyCursor - 1;
          setHistoryCursor(nextIdx);
          setText(history[nextIdx]);
        }
        return;
      }
      if (e.key === 'Escape' && historyCursor !== null) {
        e.preventDefault();
        setHistoryCursor(null);
        setText(savedBeforeHistoryRef.current);
        return;
      }
    }

    // 5. Enter submits (Shift+Enter inserts newline)
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      if (canSubmit) submit();
    }
  };

  // Drag-and-drop handlers with depth counter so hovering child nodes never flickers
  const handleDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragOver(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragOver(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragOver(false);
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      addFiles(e.dataTransfer.files);
      textareaRef.current?.focus();
    }
  };

  // Build project sections for the project popover
  const projectSearchLower = projectSearch.trim().toLowerCase();
  const recentIdSet = useMemo(() => new Set(recentProjectIds), [recentProjectIds]);
  const { recentProjects, otherProjects } = useMemo(() => {
    const matchSearch = (p: ProjectRecord) =>
      !projectSearchLower ||
      p.displayName.toLowerCase().includes(projectSearchLower) ||
      p.fullPath.toLowerCase().includes(projectSearchLower);
    const rec: ProjectRecord[] = [];
    for (const id of recentProjectIds) {
      const p = selectableProjects.find((x) => x.projectId === id);
      if (p && matchSearch(p)) rec.push(p);
    }
    const others = selectableProjects.filter((p) => !recentIdSet.has(p.projectId) && matchSearch(p));
    return { recentProjects: rec, otherProjects: others };
  }, [selectableProjects, recentProjectIds, recentIdSet, projectSearchLower]);

  const modelLabel =
    currentModelObj?.label ||
    (selectedModel ? selectedModel.split('/').pop() : null) ||
    PROVIDER_META[provider]?.name ||
    provider;

  const activeEffortLabel = selectedEffort
    ? effortValues.find((e) => e.value === selectedEffort)?.label || selectedEffort
    : null;

  return (
    <div
      className="k-composer-shell"
      ref={rootRef}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Floating Slash Command & Skill Completion Menu */}
      {slashOpen && (
        <div className="k-slash-menu" role="listbox" aria-label="快捷指令与技能">
          <div className="k-slash-menu__head">
            <span>技能与指令</span>
            <span className="k-slash-menu__hint">↑↓ 选择 · Enter / Tab 插入 · Esc 关闭</span>
          </div>
          <div className="k-slash-menu__list" ref={slashMenuRef}>
            {slashLoading && filteredSlashItems.length === 0 ? (
              <div className="k-slash-menu__empty">正在加载可用技能与指令…</div>
            ) : filteredSlashItems.length === 0 ? (
              <div className="k-slash-menu__empty">
                未找到匹配「/{slashTrigger?.query ?? ''}」的指令或技能
              </div>
            ) : (
              filteredSlashItems.map((item, idx) => {
                const isActive = idx === Math.min(slashSelectedIdx, filteredSlashItems.length - 1);
                const isSkill = item.type === 'skill';
                return (
                  <button
                    key={`${item.type}-${item.name}-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    data-selected={isActive ? 'true' : undefined}
                    className="k-slash-menu__item"
                    onMouseEnter={() => setSlashSelectedIdx(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      insertSlashCommand(item);
                    }}
                  >
                    <span className="k-slash-menu__icon">
                      {isSkill ? <Wand2 size={13} /> : <Terminal size={13} />}
                    </span>
                    <span className="k-slash-menu__body">
                      <span className="k-slash-menu__top">
                        <span className="k-slash-menu__name">{item.name}</span>
                        <span className="k-slash-menu__badge" data-type={item.type}>
                          {isSkill ? '技能' : item.type === 'built-in' ? '内置' : '命令'}
                        </span>
                      </span>
                      {item.description && (
                        <span className="k-slash-menu__desc">{item.description}</span>
                      )}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Floating @ Project File Mention Menu */}
      {mentionOpen && (
        <div className="k-slash-menu" role="listbox" aria-label="引用项目文件">
          <div className="k-slash-menu__head">
            <span>引用项目文件 · {activeProject?.displayName}</span>
            <span className="k-slash-menu__hint">↑↓ 选择 · Enter / Tab 插入 · Esc 关闭</span>
          </div>
          <div className="k-slash-menu__list" ref={mentionMenuRef}>
            {filesLoading && filteredMentionFiles.length === 0 ? (
              <div className="k-slash-menu__empty">正在索引项目文件…</div>
            ) : filteredMentionFiles.length === 0 ? (
              <div className="k-slash-menu__empty">
                未找到匹配「@{mentionTrigger?.query ?? ''}」的文件
              </div>
            ) : (
              filteredMentionFiles.map((filePath, idx) => {
                const isActive = idx === Math.min(mentionSelectedIdx, filteredMentionFiles.length - 1);
                const slashPos = filePath.lastIndexOf('/');
                const fileName = slashPos >= 0 ? filePath.slice(slashPos + 1) : filePath;
                const dirPath = slashPos >= 0 ? filePath.slice(0, slashPos) : '';
                return (
                  <button
                    key={filePath}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    data-selected={isActive ? 'true' : undefined}
                    className="k-slash-menu__item"
                    onMouseEnter={() => setMentionSelectedIdx(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      insertFileMention(filePath);
                    }}
                  >
                    <span className="k-slash-menu__icon">
                      <FileCode2 size={13} />
                    </span>
                    <span className="k-slash-menu__body">
                      <span className="k-slash-menu__name">{fileName}</span>
                      {dirPath && <span className="k-slash-menu__desc">{dirPath}</span>}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Kettu 0.1.108 `composer.notice` (above) */}
      {notices
        .filter((n) => n.place === 'above')
        .map((n) => (
          <div key={n.id} className="k-notice-wrap k-notice-wrap--above">
            <div className="k-notice" data-place="above" data-tone={n.tone || 'info'}>
              <AlertCircle size={15} className="k-notice__icon" />
              <div className="k-notice__words">
                <b>{n.title}</b>
                {n.error ? (
                  <span className="k-notice__error">{n.error}</span>
                ) : n.note ? (
                  <span className="k-notice__note">{n.note}</span>
                ) : null}
              </div>
              {n.closable && onDismissNotice && (
                <button
                  type="button"
                  className="k-notice__close"
                  onClick={() => onDismissNotice(n.id)}
                  aria-label="关闭提示"
                >
                  <X size={13} />
                </button>
              )}
              {n.buttons && n.buttons.length > 0 && (
                <div className="k-notice__buttons">
                  {n.buttons.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      data-main={b.main ? 'true' : undefined}
                      onClick={b.onClick}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}

      {/* Kettu 0.1.108 `composer.queue` top queued messages drawer */}
      {queuedMessages.length > 0 && (
        <div className="k-composer-queue" data-open={queueOpen ? 'true' : 'false'}>
          {(queueOpen ? queuedMessages : queuedMessages.slice(0, 1)).map((item, idx) => {
            const isFront = idx === 0;
            const total = queuedMessages.length;
            const summary = item.text.trim() || '（仅附件）';
            return (
              <div key={item.id} className="k-composer-queue__row">
                <span className="k-composer-queue__num">{idx + 1}</span>
                <span className="k-composer-queue__text" title={summary}>
                  {summary}
                </span>
                {item.attachments.length > 0 && (
                  <span className="k-composer-queue__dim">
                    {item.attachments.length} 个附件
                  </span>
                )}
                {isFront && total > 1 && (
                  <button
                    type="button"
                    className="k-composer-queue__count"
                    onClick={() => setQueueOpen((o) => !o)}
                    title={queueOpen ? '收起队列' : '展开全部排队消息'}
                  >
                    <span>共 {total} 条</span>
                    {queueOpen ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
                  </button>
                )}
                <span
                  className="k-composer-queue__actions"
                  data-single={total === 1 ? 'true' : 'false'}
                >
                  {onSendQueuedNow && (
                    <button
                      type="button"
                      title="立即发送/插话"
                      aria-label="立即发送"
                      onClick={() => onSendQueuedNow(item.id)}
                    >
                      <CornerDownLeft size={13.5} />
                    </button>
                  )}
                  {onEditQueued && (
                    <button
                      type="button"
                      title="退回输入框编辑"
                      aria-label="退回编辑"
                      onClick={() => {
                        const popped = onEditQueued(item.id);
                        if (popped) {
                          setText((cur) => (cur.trim() ? `${popped.text}\n${cur}` : popped.text));
                          if (popped.attachments.length > 0) {
                            setAttachments((cur) => [...popped.attachments, ...cur]);
                          }
                          textareaRef.current?.focus();
                        }
                      }}
                    >
                      <Undo2 size={13.5} />
                    </button>
                  )}
                  {onRemoveQueued && (
                    <button
                      type="button"
                      title="从队列移除"
                      aria-label="移除"
                      onClick={() => onRemoveQueued(item.id)}
                    >
                      <X size={13.5} />
                    </button>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Elevated White / Dark Composer Card */}
      <div
        className="k-composer-card"
        data-has-queue={queuedMessages.length > 0 ? 'true' : undefined}
        data-drag-over={isDragOver ? 'true' : undefined}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button, input, a, video, audio')) return;
          textareaRef.current?.focus();
        }}
      >
        {isDragOver && (
          <div className="k-composer__drop-overlay" aria-hidden="true">
            <Upload size={18} />
            <span>松开即可添加附件（图片、视频、音频或任意文件）</span>
          </div>
        )}

        {attachments.length > 0 && (
          <div className="k-composer__attachments">
            {attachments.map((att) => (
              <div
                key={att.id}
                className="k-att-chip"
                data-kind={att.kind}
                data-status={att.status}
                title={att.error ? `${att.name}: ${att.error}` : att.name}
              >
                {att.kind === 'image' && att.url ? (
                  <img src={att.url} alt={att.name} className="k-att-chip__thumb" />
                ) : att.kind === 'video' && att.url ? (
                  <div className="k-att-chip__video-thumb">
                    <video src={att.url} muted playsInline preload="metadata" />
                    <Film size={11} className="k-att-chip__video-badge" />
                  </div>
                ) : (
                  <span className="k-att-chip__icon">
                    {att.kind === 'audio' ? (
                      <Music size={14} />
                    ) : att.kind === 'pasted-text' ? (
                      <FileText size={14} />
                    ) : (
                      <FileIcon size={14} />
                    )}
                  </span>
                )}

                <div className="k-att-chip__info">
                  <span className="k-att-chip__name">
                    {att.kind === 'pasted-text' ? '已粘贴文本' : att.name}
                  </span>
                  <span className="k-att-chip__sub">
                    {att.status === 'uploading' ? (
                      <>
                        <Loader2 size={10} className="k-spin" /> 上传中…
                      </>
                    ) : att.status === 'error' ? (
                      <>
                        <AlertCircle size={10} /> {att.error || '上传失败'}
                      </>
                    ) : att.kind === 'pasted-text' && att.pastedText ? (
                      `${att.pastedText.length.toLocaleString()} 字符`
                    ) : (
                      formatFileSize(att.size) || att.kind
                    )}
                  </span>
                </div>

                {att.kind === 'pasted-text' && att.pastedText && (
                  <button
                    type="button"
                    className="k-att-chip__action"
                    onClick={() => expandPastedTextAttachment(att)}
                    title="展开为正文"
                  >
                    展开
                  </button>
                )}

                {att.status === 'error' && att.file && (
                  <button
                    type="button"
                    className="k-att-chip__icon-btn"
                    onClick={() => retryAttachment(att)}
                    title="重试上传"
                  >
                    <RefreshCw size={11.5} />
                  </button>
                )}

                <button
                  type="button"
                  className="k-att-chip__remove"
                  onClick={() => removeAttachment(att.id)}
                  title="移除附件"
                  aria-label={`移除 ${att.name}`}
                >
                  <X size={11.5} />
                </button>
              </div>
            ))}
          </div>
        )}

        {notices
          .filter((n) => n.place === 'box')
          .map((n) => (
            <div key={n.id} className="k-notice" data-place="box" data-tone={n.tone || 'info'}>
              <AlertCircle size={15} className="k-notice__icon" />
              <div className="k-notice__words">
                <b>{n.title}</b>
                {n.error ? (
                  <span className="k-notice__error">{n.error}</span>
                ) : n.note ? (
                  <span className="k-notice__note">{n.note}</span>
                ) : null}
              </div>
              {n.buttons && n.buttons.length > 0 && (
                <div className="k-notice__buttons">
                  {n.buttons.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      data-main={b.main ? 'true' : undefined}
                      onClick={b.onClick}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
              )}
              {n.closable && onDismissNotice && (
                <button
                  type="button"
                  className="k-notice__close"
                  onClick={() => onDismissNotice(n.id)}
                  aria-label="关闭提示"
                >
                  <X size={13} />
                </button>
              )}
            </div>
          ))}

        {composerError && (
          <div className="k-notice" data-place="box" data-tone="danger" role="alert">
            <AlertCircle size={15} className="k-notice__icon" />
            <div className="k-notice__words">
              <span className="k-notice__error">{composerError}</span>
            </div>
            <button
              type="button"
              className="k-notice__close"
              onClick={() => setComposerError(null)}
              aria-label="关闭提示"
            >
              <X size={13} />
            </button>
          </div>
        )}

        <textarea
          ref={textareaRef}
          className="k-composer__input"
          rows={1}
          value={text}
          placeholder={
            isBusy
              ? onQueueMessage
                ? '正在回复中… 输入内容按 Enter 加入待发队列（也可点击插话立即注入）'
                : onSteer
                  ? '正在回复中… 输入内容可直接插话注入当前轮次'
                  : placeholder || '正在回复中…'
              : placeholder || '描述任务，输入 / 调用技能，@ 引用项目文件，或拖入图片/视频/文件…'
          }
          onChange={(e) => {
            const val = e.target.value;
            setText(val);
            if (historyCursor !== null) setHistoryCursor(null);
            updateTriggers(val, e.target.selectionStart ?? val.length);
          }}
          onClick={(e) => {
            const el = e.currentTarget;
            updateTriggers(el.value, el.selectionStart ?? el.value.length);
          }}
          onKeyUp={(e) => {
            if (isImeComposing(e)) return;
            if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
              const el = e.currentTarget;
              updateTriggers(el.value, el.selectionStart ?? el.value.length);
            }
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
        />

        <div className="k-composer__card-bar">
          <div className="k-composer__card-left">
            <button
              type="button"
              className="k-composer__plus"
              title="添加附件（图片、视频、音频或任意文件，也可直接粘贴/拖入）"
              onClick={() => fileInputRef.current?.click()}
            >
              <Plus size={15} />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </div>

          <div className="k-composer__card-right">
            {/* Compact Agent + Model + Effort Trigger */}
            <div className="k-popover-anchor" ref={modelAnchorRef}>
              <button
                type="button"
                className="k-model-trigger"
                aria-expanded={openMenu === 'model'}
                onClick={() => setOpenMenu((m) => (m === 'model' ? null : 'model'))}
                title="切换智能体、模型与思考深度"
              >
                <ProviderBadge provider={provider} size={15} />
                <span className="k-model-trigger__label">{modelLabel}</span>
                {activeEffortLabel && (
                  <span className="k-effort-pill">{activeEffortLabel}</span>
                )}
                <ChevronDown size={13} style={{ color: 'var(--faint)', flex: 'none' }} />
              </button>

              {openMenu === 'model' && (
                <div
                  className={
                    popoverLayout.direction === 'down'
                      ? 'k-popover k-popover--down'
                      : 'k-popover'
                  }
                  style={{ maxHeight: popoverLayout.maxHeight }}
                  role="menu"
                >
                  {canChangeProvider && (
                    <div className="k-popover__pinned">
                      <div className="k-popover__section">智能体引擎</div>
                      <div className="k-provider-grid" role="group" aria-label="智能体引擎">
                        {PROVIDERS.map((p) => {
                          const checked = p === provider;
                          return (
                            <button
                              key={p}
                              type="button"
                              className="k-provider-chip"
                              role="menuitemradio"
                              aria-checked={checked}
                              data-active={checked ? 'true' : undefined}
                              title={PROVIDER_META[p].name}
                              onClick={() => {
                                onProviderChange(p);
                              }}
                            >
                              <ProviderBadge provider={p} size={14} />
                              <span>{p === 'claude' ? 'Claude' : PROVIDER_META[p].name}</span>
                            </button>
                          );
                        })}
                      </div>
                      <div className="k-popover__sep" />
                    </div>
                  )}

                  {models.length > 0 && (
                    <>
                      <div className="k-popover__section">模型</div>
                      <div className="k-popover__scroll">
                        {models.map((m) => {
                          const checked = (selectedModel || models[0]?.value) === m.value;
                          return (
                            <button
                              key={m.value}
                              type="button"
                              className="k-popover__item"
                              role="menuitemradio"
                              aria-checked={checked}
                              onClick={() => {
                                onModelChange(m.value);
                                setOpenMenu(null);
                              }}
                            >
                              <span style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {m.label}
                                </div>
                                {m.description && (
                                  <div
                                    style={{
                                      fontSize: 11,
                                      color: 'var(--faint)',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    {m.description}
                                  </div>
                                )}
                              </span>
                              {checked && <Check size={13.5} style={{ color: 'var(--accent)', flex: 'none' }} />}
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}

                  {effortValues.length > 0 && (() => {
                    const effortOptions = [
                      { value: '', label: '默认' },
                      ...effortValues.map((e) => ({ value: e.value, label: e.label || e.value })),
                    ];
                    const activeIdx = Math.max(
                      0,
                      effortOptions.findIndex((o) => o.value === selectedEffort),
                    );
                    return (
                      <div className="k-popover__pinned">
                        <div className="k-popover__sep" />
                        <div className="k-effort-segment">
                          <div className="k-effort-segment__label">思考深度</div>
                          <div
                            className="k-effort-segment__track"
                            style={
                              {
                                '--count': effortOptions.length,
                                '--index': activeIdx,
                              } as React.CSSProperties
                            }
                            role="radiogroup"
                            aria-label="思考深度"
                          >
                            <span className="k-effort-segment__thumb" aria-hidden="true" />
                            {effortOptions.map((opt) => {
                              const chosen = opt.value === selectedEffort;
                              return (
                                <button
                                  key={opt.value || '__default__'}
                                  type="button"
                                  role="radio"
                                  aria-checked={chosen}
                                  data-chosen={chosen ? 'true' : 'false'}
                                  className="k-effort-segment__level"
                                  onClick={() => {
                                    onEffortChange(opt.value);
                                    setOpenMenu(null);
                                  }}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>

            {isBusy ? (
              <>
                {canSteerNow && onSteer && (
                  <button
                    type="button"
                    className="k-pill-btn"
                    style={{ height: 28, fontSize: 12, padding: '0 9px' }}
                    title="不等待当前轮次结束，直接插话注入"
                    onClick={submitSteerNow}
                  >
                    插话
                  </button>
                )}
                {canSubmit && onQueueMessage && (
                  <button
                    type="button"
                    className="k-send-btn"
                    data-state="queue"
                    data-enabled="true"
                    title="加入待发队列，当前轮次完成后自动发送 (Enter)"
                    onClick={submit}
                  >
                    <span className="k-send-btn__face" data-state="queue" data-enabled="true">
                      <ArrowUp size={15} strokeWidth={2.1} />
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  className="k-send-btn"
                  data-state="stop"
                  title="停止当前生成"
                  aria-label="停止当前生成"
                  onClick={onAbort}
                >
                  <span className="k-send-btn__face" data-state="stop" data-enabled="true">
                    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                      <rect x="4" y="4" width="8" height="8" rx="1.6" fill="currentColor" />
                    </svg>
                  </span>
                </button>
              </>
            ) : (
              <button
                type="button"
                className="k-send-btn"
                disabled={!canSubmit && !hasUploading}
                title={
                  hasUploading
                    ? '等待附件上传完成…'
                    : hasFailed
                      ? '请先重试或移除失败附件'
                      : '发送 (Enter)'
                }
                aria-label="发送消息"
                onClick={submit}
              >
                <span
                  className="k-send-btn__face"
                  data-state={hasUploading ? 'sending' : 'send'}
                  data-enabled={canSubmit || hasUploading ? 'true' : 'false'}
                >
                  {hasUploading ? (
                    <span className="k-dots k-dots--on-send">
                      <i />
                      <i />
                      <i />
                    </span>
                  ) : (
                    <ArrowUp size={15} strokeWidth={2.1} />
                  )}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Kettu 0.1.108 `composer.foot` Bottom Status Bar BELOW the card */}
      <div className="k-composer-tray">
        <div className="k-composer-tray__left">
          <span className="k-tray-chip" title="本机环境运行">
            <Laptop size={13} style={{ flex: 'none' }} />
            <span>本机</span>
          </span>

          {activeProject && (
            <div className="k-popover-anchor" ref={projectAnchorRef}>
              {canChangeProject ? (
                <button
                  type="button"
                  className="k-tray-chip k-tray-chip--clickable"
                  aria-expanded={openMenu === 'project'}
                  onClick={() => {
                    setProjectSearch('');
                    setOpenMenu((m) => (m === 'project' ? null : 'project'));
                  }}
                  title={projectSwitchHint || activeProject.fullPath}
                >
                  <MacFolderIcon size={13} />
                  <span className="k-tray-chip__text">{activeProject.displayName}</span>
                  <ChevronDown size={11.5} style={{ flex: 'none', opacity: 0.7 }} />
                </button>
              ) : (
                <span className="k-tray-chip" title={activeProject.fullPath}>
                  <MacFolderIcon size={13} />
                  <span className="k-tray-chip__text">{activeProject.displayName}</span>
                </span>
              )}

              {openMenu === 'project' && canChangeProject && (
                <div
                  className={
                    popoverLayout.direction === 'down'
                      ? 'k-popover k-popover--left k-popover--down'
                      : 'k-popover k-popover--left'
                  }
                  role="menu"
                  style={{ width: 290, maxHeight: popoverLayout.maxHeight }}
                >
                  <div className="k-popover__section">
                    {projectSwitchHint || '切换工作目录'}
                  </div>
                  {selectableProjects.length > 6 && (
                    <div style={{ padding: '4px 4px 6px', flex: 'none' }}>
                      <input
                        type="text"
                        value={projectSearch}
                        onChange={(e) => setProjectSearch(e.target.value)}
                        placeholder="搜索项目名或路径…"
                        autoFocus
                        style={{
                          width: '100%',
                          height: 28,
                          padding: '0 8px',
                          borderRadius: 7,
                          border: '1px solid var(--line)',
                          background: 'var(--bg-subtle)',
                          color: 'var(--ink)',
                          fontSize: 12,
                          outline: 'none',
                        }}
                      />
                    </div>
                  )}
                  <div className="k-popover__scroll">
                    {recentProjects.length > 0 && (
                      <>
                        <div className="k-popover__section" style={{ fontSize: 10.5, paddingTop: 2 }}>
                          最近使用
                        </div>
                        {recentProjects.map((p) => (
                          <button
                            key={p.projectId}
                            type="button"
                            className="k-popover__item"
                            role="menuitemradio"
                            aria-checked={p.projectId === activeProject.projectId}
                            onClick={() => {
                              onProjectChange(p.projectId);
                              setOpenMenu(null);
                            }}
                          >
                            <MacFolderIcon size={14} />
                            <span style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {p.displayName}
                              </div>
                              <div
                                style={{
                                  fontSize: 10.5,
                                  color: 'var(--faint)',
                                  fontFamily: 'var(--font-mono)',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {p.fullPath}
                              </div>
                            </span>
                            {p.projectId === activeProject.projectId && (
                              <Check size={13} style={{ color: 'var(--accent)', flex: 'none' }} />
                            )}
                          </button>
                        ))}
                      </>
                    )}
                    {otherProjects.length > 0 && (
                      <>
                        {recentProjects.length > 0 && (
                          <div className="k-popover__section" style={{ fontSize: 10.5, paddingTop: 6 }}>
                            全部项目
                          </div>
                        )}
                        {otherProjects.map((p) => (
                          <button
                            key={p.projectId}
                            type="button"
                            className="k-popover__item"
                            role="menuitemradio"
                            aria-checked={p.projectId === activeProject.projectId}
                            onClick={() => {
                              onProjectChange(p.projectId);
                              setOpenMenu(null);
                            }}
                          >
                            <MacFolderIcon size={14} />
                            <span style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {p.displayName}
                              </div>
                              <div
                                style={{
                                  fontSize: 10.5,
                                  color: 'var(--faint)',
                                  fontFamily: 'var(--font-mono)',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {p.fullPath}
                              </div>
                            </span>
                            {p.projectId === activeProject.projectId && (
                              <Check size={13} style={{ color: 'var(--accent)', flex: 'none' }} />
                            )}
                          </button>
                        ))}
                      </>
                    )}
                    {recentProjects.length === 0 && otherProjects.length === 0 && (
                      <div style={{ padding: '12px 8px', fontSize: 12, color: 'var(--faint)', textAlign: 'center' }}>
                        未找到匹配的项目
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {gitBranch && (
            <span className="k-tray-chip k-tray-chip--mono" title={`当前 Git 分支：${gitBranch}`}>
              <GitBranch size={12.5} style={{ flex: 'none' }} />
              <span className="k-tray-chip__text">{gitBranch}</span>
            </span>
          )}
        </div>

        <div className="k-composer-foot-right">
          {streamingSpeed !== null && streamingSpeed !== undefined && streamingSpeed > 0 && (
            <span className="k-foot-link" title="实时生成速率">
              <Gauge size={12.5} />
              <span>
                {Math.round(streamingSpeed)}
                <small> tok/s</small>
              </span>
            </span>
          )}

          {tightestUsage && (() => {
            const pct = Math.round(tightestUsage.usedPercent);
            const level: 'ok' | 'mid' | 'high' | 'full' =
              pct >= 92 ? 'full' : pct >= 75 ? 'high' : pct >= 45 ? 'mid' : 'ok';
            return (
              <button
                type="button"
                className="k-foot-link k-foot-limit"
                data-level={level}
                title={`${tightestUsage.label} 额度已用 ${pct}%，点击查看用量概览`}
                aria-label={`${tightestUsage.label} 额度已用 ${pct}%`}
                onClick={onOpenUsage}
              >
                <span className="k-mini-bar" data-level={level}>
                  <i style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
                </span>
                <span>{pct}%</span>
              </button>
            );
          })()}

          {tokenUsage && (() => {
            const pct = Math.round(tokenUsage.percent);
            const level: 'ok' | 'mid' | 'high' | 'full' =
              pct >= 88 ? 'full' : pct >= 70 ? 'high' : pct >= 45 ? 'mid' : 'ok';
            return (
              <button
                type="button"
                className="k-foot-link k-foot-context"
                data-level={level}
                title={`上下文窗口已用 ${formatCompactCount(tokenUsage.used)} / ${formatCompactCount(tokenUsage.total)} tokens (${pct}%)`}
                onClick={onOpenUsage}
              >
                <ContextUsageRing percent={pct} level={level} />
                <span>{pct}%</span>
              </button>
            );
          })()}

          <div className="k-mode-pills" role="group" aria-label="交互模式">
            <button
              type="button"
              className="k-mode-pills__btn"
              aria-pressed={!isAutoMode && !isPlanMode}
              onClick={() => onPermissionModeChange('default')}
              title="标准对话模式（危险命令需手动审批）"
            >
              <MessageCircle size={12.5} />
              <span>对话</span>
            </button>
            <button
              type="button"
              className="k-mode-pills__btn"
              data-full={isAutoMode ? 'true' : undefined}
              aria-pressed={isAutoMode}
              onClick={() => onPermissionModeChange('bypassPermissions')}
              title="全自动执行（自动批准命令与文件编辑，避免审批卡断）"
            >
              <ShieldCheck size={12.5} />
              <span>自动</span>
            </button>
            {isPlanSupported && (
              <button
                type="button"
                className="k-mode-pills__btn"
                aria-pressed={isPlanMode}
                onClick={() => onPermissionModeChange('plan')}
                title="仅规划，不直接修改文件"
              >
                <Sparkles size={12.5} />
                <span>规划</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
