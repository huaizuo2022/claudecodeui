import {
  Bot,
  Check,
  Copy,
  Eraser,
  Folder,
  GitBranch,
  GitFork,
  MessageSquarePlus,
  PanelLeftOpen,
  Pencil,
  Pin,
  ShieldAlert,
  Star,
  Terminal,
  WifiOff,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { BotsView } from '@desktop/components/BotsView';
import { CommandPalette } from '@desktop/components/CommandPalette';
import { Composer, type ComposerAttachment } from '@desktop/components/Composer';
import { LivePlanDock, PlanChip } from '@desktop/components/PlanChip';
import { ProviderBadge } from '@desktop/components/ProviderBadge';
import { SettingsPage, UsageView } from '@desktop/components/SettingsPage';
import { SidePanel } from '@desktop/components/SidePanel';
import { SidePanelTerminal } from '@desktop/components/SidePanelTerminal';
import { Sidebar } from '@desktop/components/Sidebar';
import { StartScreen } from '@desktop/components/StartScreen';
import { ThreadView } from '@desktop/components/ThreadView';
import { BridgeSocket, bridgeApi } from '@desktop/lib/bridgeApi';
import { extractSessionPlan, isPlanToolName, shouldDisplayPlan } from '@desktop/lib/planState';
import {
  ZOOM_OPTIONS,
  PROVIDER_META,
  applyPrefsToDocument,
  getDesktopIPC,
  loadPrefs,
  normalizeZoom,
  playChime,
  resolveDarkMode,
  savePrefs,
} from '@desktop/lib/prefs';
import {
  copyTextToClipboard,
  formatShortSessionId,
  resolveProviderSessionId,
} from '@desktop/lib/sessionActions';
import type {
  ArchivedSessionItem,
  BotRecord,
  ComposerNotice,
  ConversationItem,
  DesktopPrefs,
  MainScreen,
  NormalizedMessage,
  PendingApproval,
  ProjectRecord,
  ProviderCapability,
  ProviderId,
  ProviderModelOption,
  QueuedComposerMessage,
  RunningSessionItem,
  SettingsSectionId,
  SidePanelTab,
  SideQuestionItem,
  StreamingMetrics,
  TokenUsageSnapshot,
  UsageWindow,
  WorkingChangesSummary,
} from '@desktop/lib/types';

const THREAD_HISTORY_PAGE_SIZE = 160;

function areStringSetsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) {
    if (!b.has(v)) return false;
  }
  return true;
}

function areRunningSessionsEqual(a: RunningSessionItem[], b: RunningSessionItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].sessionId !== b[i].sessionId ||
      a[i].provider !== b[i].provider ||
      a[i].statusText !== b[i].statusText ||
      a[i].sessionTitle !== b[i].sessionTitle
    ) {
      return false;
    }
  }
  return true;
}

function areMessagesShallowEqual(a: NormalizedMessage[], b: NormalizedMessage[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.kind !== y.kind ||
      x.role !== y.role ||
      x.content !== y.content ||
      x.text !== y.text ||
      x.displayText !== y.displayText ||
      x.toolResult?.content !== y.toolResult?.content ||
      x.toolResult?.isError !== y.toolResult?.isError ||
      ((isPlanToolName(x.toolName) || isPlanToolName(y.toolName)) &&
        JSON.stringify(x.toolInput) !== JSON.stringify(y.toolInput)) ||
      x.compact?.phase !== y.compact?.phase ||
      x.subagent?.status !== y.subagent?.status
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Merges a freshly fetched latest tail page onto already-loaded messages without
 * discarding older pages the user has scrolled up to read.
 */
function mergeLatestHistoryPage(
  prev: NormalizedMessage[],
  latest: NormalizedMessage[],
  hasMoreInLatest: boolean,
  preserveLocalEcho: boolean,
): NormalizedMessage[] {
  const lastLocal = preserveLocalEcho ? prev[prev.length - 1] : undefined;
  const pendingLocal =
    lastLocal &&
    lastLocal.id.startsWith('local-') &&
    lastLocal.role === 'user' &&
    !latest.some((m) => m.role === 'user' && (m.content ?? m.text) === lastLocal.content)
      ? lastLocal
      : null;

  if (!hasMoreInLatest || prev.length === 0 || latest.length === 0) {
    return pendingLocal ? [...latest, pendingLocal] : latest;
  }

  const prevServer = prev.filter((m) => !m.id.startsWith('local-'));
  const latestIds = new Set(latest.map((m) => m.id));
  let overlapIdx = -1;
  for (let i = 0; i < latest.length; i += 1) {
    const idx = prevServer.findIndex((m) => m.id === latest[i].id);
    if (idx >= 0) {
      overlapIdx = idx;
      break;
    }
  }

  let merged: NormalizedMessage[];
  if (overlapIdx > 0) {
    const olderPrefix = prevServer.slice(0, overlapIdx).filter((m) => !latestIds.has(m.id));
    merged = [...olderPrefix, ...latest];
  } else if (overlapIdx === 0) {
    merged = latest;
  } else {
    const latestFirstTime = Date.parse(latest[0].timestamp || '');
    const olderPrefix = Number.isFinite(latestFirstTime)
      ? prevServer.filter((m) => {
          const ts = Date.parse(m.timestamp || '');
          return Number.isFinite(ts) && ts < latestFirstTime && !latestIds.has(m.id);
        })
      : [];
    merged = olderPrefix.length > 0 ? [...olderPrefix, ...latest] : latest;
  }

  return pendingLocal ? [...merged, pendingLocal] : merged;
}

function splitAttachmentsForOptimisticMessage(attachments: ComposerAttachment[]) {
  const images = attachments
    .filter((a) => a.kind === 'image')
    .map((a) => ({
      path: a.path,
      url: a.url,
      data: a.data,
      mimeType: a.mimeType || a.mediaType,
      mediaType: a.mediaType || a.mimeType,
      name: a.name,
      size: a.size,
    }));
  const files = attachments
    .filter((a) => a.kind !== 'image')
    .map((a) => ({
      path: a.path,
      url: a.url,
      mimeType: a.mimeType || a.mediaType,
      mediaType: a.mediaType || a.mimeType,
      name: a.name,
      size: a.size,
    }));
  return { images, files };
}

function buildSocketAttachmentOptions(attachments: ComposerAttachment[]) {
  const verified = attachments
    .filter((a): a is ComposerAttachment & { path: string } => Boolean(a.path))
    .map((a) => ({
      path: a.path,
      name: a.name,
      mimeType: a.mimeType || a.mediaType,
      size: a.size,
    }));
  const images = verified.filter(
    (item) =>
      (item.mimeType || '').startsWith('image/') ||
      /\.(?:png|jpe?g|gif|webp)$/i.test(item.path),
  );
  const files = verified.filter((item) => !images.includes(item));
  return {
    ...(images.length > 0 ? { images } : {}),
    ...(files.length > 0 ? { files } : {}),
    ...(verified.length > 0 ? { attachments: verified } : {}),
  };
}

export function App() {
  const [prefs, setPrefs] = useState<DesktopPrefs>(() => loadPrefs());
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [screen, setScreen] = useState<MainScreen>({ kind: 'start' });
  const [prevNonSettingsScreen, setPrevNonSettingsScreen] = useState<MainScreen>({ kind: 'start' });

  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<SidePanelTab>('files');
  const [panelWidth, setPanelWidth] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('airhelm-desktop-panel-width'));
      return Number.isFinite(saved) && saved >= 340 && saved <= 860 ? saved : 480;
    } catch {
      return 480;
    }
  });
  const [terminalDockMode, setTerminalDockMode] = useState<'side' | 'bottom'>('side');
  const [bottomTerminalOpen, setBottomTerminalOpen] = useState(false);
  const [bottomTerminalHeight, setBottomTerminalHeight] = useState(250);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);

  // Bridge workspace state
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [pinned, setPinned] = useState<ConversationItem[]>([]);
  const [starred, setStarred] = useState<ConversationItem[]>([]);
  const [recent, setRecent] = useState<ConversationItem[]>([]);
  const [archived, setArchived] = useState<ArchivedSessionItem[]>([]);
  const [running, setRunning] = useState<RunningSessionItem[]>([]);
  const [capabilities, setCapabilities] = useState<ProviderCapability[]>([]);
  const [bots, setBots] = useState<BotRecord[]>([]);
  const [botCreateSignal, setBotCreateSignal] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Composer selection state (scoped per-provider so switching providers never leaks an incompatible model ID)
  const [selectedProvider, setSelectedProvider] = useState<ProviderId>(() => loadPrefs().defaultProvider);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [modelsByProvider, setModelsByProvider] = useState<Partial<Record<ProviderId, ProviderModelOption[]>>>({});
  const [selectedModelByProvider, setSelectedModelByProvider] = useState<Partial<Record<ProviderId, string>>>({});
  const [selectedEffortByProvider, setSelectedEffortByProvider] = useState<Partial<Record<ProviderId, string>>>({});
  const [isCreatingSession, setIsCreatingSession] = useState(false);

  const resolveProviderModel = useCallback(
    (provider: ProviderId, fallback?: string | null): string | undefined => {
      const candidate = (selectedModelByProvider[provider] || fallback || '').trim();
      if (!candidate) return undefined;
      const known = modelsByProvider[provider];
      if (known && known.length > 0 && !known.some((m) => m.value === candidate)) {
        return undefined;
      }
      return candidate;
    },
    [modelsByProvider, selectedModelByProvider],
  );

  const resolveProviderEffort = useCallback(
    (provider: ProviderId, fallback?: string | null): string | undefined => {
      const candidate = (selectedEffortByProvider[provider] || fallback || '').trim();
      return candidate || undefined;
    },
    [selectedEffortByProvider],
  );

  const setProviderModel = useCallback((provider: ProviderId, model: string) => {
    setSelectedModelByProvider((prev) => ({ ...prev, [provider]: model }));
  }, []);

  const setProviderEffort = useCallback((provider: ProviderId, effort: string) => {
    setSelectedEffortByProvider((prev) => ({ ...prev, [provider]: effort }));
  }, []);

  // Active thread state
  const [messages, setMessages] = useState<NormalizedMessage[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [totalMessages, setTotalMessages] = useState(0);
  const [isLoadingOlderMessages, setIsLoadingOlderMessages] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [isThreadLoading, setIsThreadLoading] = useState(false);
  const [busySessionIds, setBusySessionIds] = useState<Set<string>>(() => new Set());
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const [tokenUsage, setTokenUsage] = useState<TokenUsageSnapshot | null>(null);
  const [sideQuestions, setSideQuestions] = useState<SideQuestionItem[]>([]);
  const [sideDrawerOpen, setSideDrawerOpen] = useState(false);
  const [headerRenaming, setHeaderRenaming] = useState(false);
  const [headerTitleDraft, setHeaderTitleDraft] = useState('');
  const [headerCopiedId, setHeaderCopiedId] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [branchByProjectId, setBranchByProjectId] = useState<Record<string, string>>({});
  const [workingChanges, setWorkingChanges] = useState<WorkingChangesSummary | null>(null);
  const [queuedBySession, setQueuedBySession] = useState<Record<string, QueuedComposerMessage[]>>({});
  const [tightestUsageByProvider, setTightestUsageByProvider] = useState<
    Partial<Record<string, UsageWindow>>
  >({});
  const [streamingMetrics, setStreamingMetrics] = useState<StreamingMetrics>({
    startedAt: null,
    lastChunkAt: null,
    tokensPerSec: null,
    outputTokens: null,
    label: '正在处理中…',
  });
  const [wsConnected, setWsConnected] = useState(true);
  const [sendSeq, setSendSeq] = useState(0);

  const socketRef = useRef<BridgeSocket | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  const activeProjectIdRef = useRef<string | null>(null);
  const streamTokenCounterRef = useRef<{ startedAt: number; chars: number }>({ startedAt: 0, chars: 0 });
  const queuedBySessionRef = useRef(queuedBySession);
  queuedBySessionRef.current = queuedBySession;
  const sendInThreadRef = useRef<(text: string, attachments: ComposerAttachment[]) => void>(() => {});
  const lastSeqBySessionRef = useRef<Map<string, number>>(new Map());
  const loadedServerOffsetRef = useRef(0);
  const hasMoreMessagesRef = useRef(false);
  hasMoreMessagesRef.current = hasMoreMessages;
  const loadingOlderRef = useRef(false);
  const hadConnectedOnceRef = useRef(false);
  const streamingTextRef = useRef('');
  streamingTextRef.current = streamingText;
  const busySessionIdsRef = useRef(busySessionIds);
  busySessionIdsRef.current = busySessionIds;
  const optimisticBusyAtRef = useRef<Map<string, number>>(new Map());
  const pendingSteersRef = useRef<
    Map<string, { sessionId: string; text: string; attachments: ComposerAttachment[] }>
  >(new Map());
  const skipNextHistoryResetRef = useRef<string | null>(null);
  const upsertRefreshTimerRef = useRef<number | null>(null);
  const recentRefreshTimerRef = useRef<number | null>(null);
  const sessionStarSeqRef = useRef<Map<string, number>>(new Map());
  const projectStarSeqRef = useRef<Map<string, number>>(new Map());
  const toastTimerRef = useRef<number | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 3200);
  }, []);

  const isDark = resolveDarkMode(prefs.theme);

  const updatePrefs = useCallback((patch: Partial<DesktopPrefs>) => {
    setPrefs((prev) => {
      const next: DesktopPrefs = {
        ...prev,
        ...patch,
        zoom: patch.zoom !== undefined ? normalizeZoom(patch.zoom) : prev.zoom,
      };
      savePrefs(next);
      return next;
    });
  }, []);

  const permissionMode = prefs.permissionMode || 'bypassPermissions';
  const setPermissionMode = useCallback(
    (mode: string) => updatePrefs({ permissionMode: mode }),
    [updatePrefs],
  );

  // Apply theme, zoom, textSize, conversationWidth on mount and changes.
  useEffect(() => {
    applyPrefsToDocument(prefs);
  }, [prefs]);

  // Listen to OS color-scheme changes when theme === 'system'.
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const onChange = () => {
      if (prefsRef.current.theme === 'system') applyPrefsToDocument(prefsRef.current);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Sync Electron IPC listeners (zoom shortcuts, always-on-top, tray session navigation).
  useEffect(() => {
    const ipc = getDesktopIPC();
    if (!ipc) return;
    void ipc.getAlwaysOnTop?.().then((v) => setAlwaysOnTop(Boolean(v)));
    const unsubZoom = ipc.onZoomChanged?.((factor) => {
      updatePrefs({ zoom: normalizeZoom(factor) });
    });
    const unsubSound = ipc.onSoundModeChanged?.((mode) => {
      updatePrefs({ soundMode: mode });
    });
    const unsubNav = ipc.onNavigateSession?.((sessionId) => {
      const match =
        recent.find((r) => r.sessionId === sessionId) ??
        pinned.find((p) => p.sessionId === sessionId) ??
        starred.find((s) => s.sessionId === sessionId);
      setScreen({
        kind: 'thread',
        sessionId,
        projectId: match?.projectId ?? null,
        provider: match?.provider ?? 'claude',
      });
    });
    return () => {
      unsubZoom?.();
      unsubSound?.();
      unsubNav?.();
    };
  }, [pinned, recent, starred, updatePrefs]);

  const stepZoom = useCallback(
    (delta: number) => {
      const current = prefsRef.current.zoom;
      let idx = 0;
      let minDiff = Infinity;
      ZOOM_OPTIONS.forEach((opt, i) => {
        const diff = Math.abs(opt.value - current);
        if (diff < minDiff) {
          minDiff = diff;
          idx = i;
        }
      });
      const nextIdx = Math.min(ZOOM_OPTIONS.length - 1, Math.max(0, idx + delta));
      updatePrefs({ zoom: ZOOM_OPTIONS[nextIdx].value });
    },
    [updatePrefs],
  );

  // Global keyboard shortcuts (⌘K, ⌘N, ⌘B, ⌘,, ⌘=/⌘-/⌘0)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      } else if (key === 'n') {
        e.preventDefault();
        setScreen({ kind: 'start', projectId: selectedProjectId });
      } else if (key === 'b') {
        e.preventDefault();
        setSidebarCollapsed((c) => !c);
      } else if (key === ',') {
        e.preventDefault();
        setScreen((cur) => {
          if (cur.kind !== 'settings') setPrevNonSettingsScreen(cur);
          return { kind: 'settings', section: 'appearance' };
        });
      } else if (!getDesktopIPC()?.setZoomFactor && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        stepZoom(1);
      } else if (!getDesktopIPC()?.setZoomFactor && e.key === '-') {
        e.preventDefault();
        stepZoom(-1);
      } else if (!getDesktopIPC()?.setZoomFactor && e.key === '0') {
        e.preventDefault();
        updatePrefs({ zoom: 1 });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedProjectId, stepZoom, updatePrefs]);

  const fetchRecentForFilter = useCallback(async (filter: ProviderId[]): Promise<ConversationItem[]> => {
    if (filter.length === 0) {
      const res = await bridgeApi.listRecentConversations(100, 0).catch(() => ({ conversations: [], total: 0, hasMore: false }));
      return res.conversations;
    }
    if (filter.length === 1) {
      const res = await bridgeApi.listRecentConversations(100, 0, filter[0]).catch(() => ({ conversations: [], total: 0, hasMore: false }));
      return res.conversations;
    }
    const pages = await Promise.all(
      filter.map((p) =>
        bridgeApi.listRecentConversations(80, 0, p).catch(() => ({ conversations: [], total: 0, hasMore: false })),
      ),
    );
    const seen = new Set<string>();
    const merged: ConversationItem[] = [];
    for (const page of pages) {
      for (const item of page.conversations) {
        if (seen.has(item.sessionId)) continue;
        seen.add(item.sessionId);
        merged.push(item);
      }
    }
    merged.sort((a, b) => Date.parse(b.lastActivity || '') - Date.parse(a.lastActivity || ''));
    return merged;
  }, []);

  const refreshBots = useCallback(async () => {
    const list = await bridgeApi.listBots().catch(() => null);
    if (list) setBots(list);
  }, []);

  const refreshProjects = useCallback(async () => {
    const projList = await bridgeApi.listProjects().catch(() => [] as ProjectRecord[]);
    if (projList.length > 0) {
      setProjects(projList);
      setSelectedProjectId((cur) => cur ?? projList[0]?.projectId ?? null);
    }
  }, []);

  // Fast workspace refresh: never block recent/pinned/starred/running/capabilities on the
  // heavy /api/projects provider scan. Only trigger /api/projects in the background
  // on initial load or explicit manual refresh.
  const refreshWorkspace = useCallback(async (includeProjects = false) => {
    setIsRefreshing(true);
    try {
      const [recentList, pinnedList, starredList, archivedList, runningList, caps, botList] = await Promise.all([
        fetchRecentForFilter(prefsRef.current.providerFilter),
        bridgeApi.listPinnedSessions().catch(() => [] as ConversationItem[]),
        bridgeApi.listStarredSessions().catch(() => null),
        bridgeApi.listArchivedSessions().catch(() => [] as ArchivedSessionItem[]),
        bridgeApi.listRunningSessions().catch(() => [] as RunningSessionItem[]),
        bridgeApi.getCapabilities().catch(() => [] as ProviderCapability[]),
        bridgeApi.listBots().catch(() => null),
      ]);
      setRecent(recentList);
      setPinned(pinnedList);
      if (starredList) setStarred(starredList);
      setArchived(archivedList);
      setRunning((prev) => (areRunningSessionsEqual(prev, runningList) ? prev : runningList));
      if (caps.length > 0) setCapabilities(caps);
      if (botList) setBots(botList);
      setBusySessionIds((prev) => {
        const next = new Set(runningList.map((r) => r.sessionId));
        const now = Date.now();
        for (const [sid, ts] of optimisticBusyAtRef.current.entries()) {
          if (now - ts < 6000) next.add(sid);
          else optimisticBusyAtRef.current.delete(sid);
        }
        return areStringSetsEqual(prev, next) ? prev : next;
      });
      if (includeProjects) {
        void refreshProjects();
      }
    } finally {
      setIsRefreshing(false);
    }
  }, [fetchRecentForFilter, refreshProjects]);

  // Refetch filtered recent list whenever providerFilter changes.
  useEffect(() => {
    let cancelled = false;
    void fetchRecentForFilter(prefs.providerFilter).then((list) => {
      if (!cancelled) setRecent(list);
    });
    return () => {
      cancelled = true;
    };
  }, [prefs.providerFilter, fetchRecentForFilter]);

  useEffect(() => {
    void refreshWorkspace(true);
    let lastFocusSyncAt = Date.now();
    const handleWakeSync = () => {
      if (document.visibilityState === 'hidden') return;
      // Always kick an immediate WS reconnect on focus/wake without waiting for
      // exponential backoff or the 5s REST refresh cooldown.
      socketRef.current?.reconnectNow();
      const now = Date.now();
      if (now - lastFocusSyncAt < 5000) return;
      lastFocusSyncAt = now;
      // Fast refresh only on window focus — never fire heavy /api/projects rescan here.
      void refreshWorkspace(false);
    };
    window.addEventListener('focus', handleWakeSync);
    window.addEventListener('online', handleWakeSync);
    document.addEventListener('visibilitychange', handleWakeSync);

    const timer = window.setInterval(() => {
      void bridgeApi
        .listRunningSessions()
        .then((list) => {
          setRunning((prev) => (areRunningSessionsEqual(prev, list) ? prev : list));
          setBusySessionIds((prev) => {
            const next = new Set(list.map((r) => r.sessionId));
            const now = Date.now();
            for (const [sid, ts] of optimisticBusyAtRef.current.entries()) {
              if (now - ts < 6000) next.add(sid);
              else optimisticBusyAtRef.current.delete(sid);
            }
            return areStringSetsEqual(prev, next) ? prev : next;
          });
        })
        .catch(() => {});
    }, 5000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', handleWakeSync);
      window.removeEventListener('online', handleWakeSync);
      document.removeEventListener('visibilitychange', handleWakeSync);
    };
  }, [refreshWorkspace]);

  const activeBot = useMemo(
    () => (screen.kind === 'bots' ? bots.find((b) => b.botId === screen.botId) ?? bots[0] ?? null : null),
    [screen, bots],
  );

  const activeBotChatId = screen.kind === 'bots' ? screen.chatId || 'main' : 'main';

  const activeBotChat = useMemo(() => {
    if (!activeBot) return null;
    const list = (activeBot.chats ?? []).filter((c) => !c.archived);
    return (
      list.find((c) => c.chatId === activeBotChatId) ??
      list.find((c) => c.chatId === 'main') ??
      list[0] ??
      null
    );
  }, [activeBot, activeBotChatId]);

  // Load provider models on demand
  const activeProvider: ProviderId =
    screen.kind === 'thread'
      ? screen.provider
      : screen.kind === 'bots' && activeBot
        ? activeBot.provider
        : selectedProvider;

  // Opening the picker while a provider is loading should share that request.
  const loadingModels = useRef(new Set<ProviderId>());
  const loadModels = useCallback(async (
    provider: ProviderId,
    options?: { refresh?: boolean; silent?: boolean },
  ) => {
    if (loadingModels.current.has(provider)) return;
    loadingModels.current.add(provider);
    try {
      const list = await bridgeApi.getProviderModels(provider, { refresh: options?.refresh });
      setModelsByProvider((prev) => ({ ...prev, [provider]: list }));
    } catch {
      if (provider === 'antigravity' && !options?.silent) {
        notify('Antigravity 模型加载失败，请重新打开模型菜单重试');
      }
    } finally {
      loadingModels.current.delete(provider);
    }
  }, [notify]);

  const hasModels = Boolean(modelsByProvider[activeProvider]);
  useEffect(() => {
    if (!hasModels) void loadModels(activeProvider);
  }, [activeProvider, hasModels, loadModels]);

  // Use the backend's 5-minute model cache on menu open instead of forcing a
  // ~6s `agy models` subprocess on every click; stale entries refresh silently.
  const refreshGatewayModels = useCallback(() => {
    if (activeProvider === 'antigravity') {
      void loadModels(activeProvider, { silent: Boolean(modelsByProvider.antigravity?.length) });
    }
  }, [activeProvider, loadModels, modelsByProvider.antigravity?.length]);

  // Connect WebSocket once, and re-subscribe + catch up on every reconnect.
  useEffect(() => {
    const socket = new BridgeSocket();
    socketRef.current = socket;
    socket.connect();

    const scheduleActiveHistoryRefresh = (sid: string, delayMs = 600) => {
      if (upsertRefreshTimerRef.current !== null) {
        window.clearTimeout(upsertRefreshTimerRef.current);
      }
      upsertRefreshTimerRef.current = window.setTimeout(() => {
        upsertRefreshTimerRef.current = null;
        if (activeSessionRef.current !== sid || streamingTextRef.current) return;
        void bridgeApi
          .getSessionMessages(sid, THREAD_HISTORY_PAGE_SIZE, 0)
          .then((res) => {
            if (activeSessionRef.current !== sid || streamingTextRef.current) return;
            if (res.messages.length === 0) return;
            setTotalMessages(res.total);
            if (!res.hasMore) setHasMoreMessages(false);
            setMessages((prev) => {
              const merged = mergeLatestHistoryPage(prev, res.messages, res.hasMore, true);
              const serverCount = merged.filter((m) => !m.id.startsWith('local-')).length;
              loadedServerOffsetRef.current = Math.max(serverCount, res.messages.length);
              return areMessagesShallowEqual(prev, merged) ? prev : merged;
            });
          })
          .catch(() => {});
      }, delayMs);
    };

    const unsubStatus = socket.onStatus((connected) => {
      setWsConnected(connected);
      if (!connected) return;
      const sid = activeSessionRef.current;
      if (sid) {
        const lastSeq = lastSeqBySessionRef.current.get(sid) ?? 0;
        socket.subscribe(sid, lastSeq);
        if (hadConnectedOnceRef.current) {
          scheduleActiveHistoryRefresh(sid, 250);
        }
      }
      if (hadConnectedOnceRef.current) {
        void refreshWorkspace();
      }
      hadConnectedOnceRef.current = true;
    });

    const unsub = socket.onFrame((frame) => {
      const kind = String(frame.kind || '');
      const sid = typeof frame.sessionId === 'string' ? frame.sessionId : null;
      const seq = typeof frame.seq === 'number' && Number.isFinite(frame.seq) ? frame.seq : null;

      if (sid && seq !== null && seq > 0) {
        const prevSeq = lastSeqBySessionRef.current.get(sid) ?? 0;
        if (seq > prevSeq) {
          lastSeqBySessionRef.current.set(sid, seq);
        }
      }

      if (kind === 'bot_updated' || kind === 'bot_access_requested') {
        void refreshBots();
        return;
      }

      if (kind === 'session_upserted') {
        const upsertedSession = (frame.session && typeof frame.session === 'object'
          ? frame.session
          : null) as { id?: string; summary?: string; lastActivity?: string } | null;
        if (sid && upsertedSession) {
          setProjects((prev) =>
            prev.map((proj) => {
              const hasTarget = proj.sessions?.some((s) => s.id === sid);
              if (!hasTarget) return proj;
              return {
                ...proj,
                sessions: proj.sessions.map((s) =>
                  s.id === sid
                    ? {
                        ...s,
                        summary: upsertedSession.summary || s.summary,
                        lastActivity: upsertedSession.lastActivity || s.lastActivity,
                      }
                    : s,
                ),
              };
            }),
          );
        }
        if (recentRefreshTimerRef.current === null) {
          recentRefreshTimerRef.current = window.setTimeout(() => {
            recentRefreshTimerRef.current = null;
            void Promise.all([
              fetchRecentForFilter(prefsRef.current.providerFilter),
              bridgeApi.listPinnedSessions().catch(() => null),
              bridgeApi.listStarredSessions().catch(() => null),
            ]).then(([recentList, pinnedList, starredList]) => {
              setRecent(recentList);
              if (pinnedList) setPinned(pinnedList);
              if (starredList) setStarred(starredList);
            });
          }, 500);
        }
        if (sid && sid === activeSessionRef.current) {
          scheduleActiveHistoryRefresh(sid, 700);
        }
        return;
      }

      if (kind === 'chat_subscribed' && sid) {
        const serverSeq = typeof frame.lastSeq === 'number' && Number.isFinite(frame.lastSeq) ? frame.lastSeq : 0;
        if (serverSeq > (lastSeqBySessionRef.current.get(sid) ?? 0)) {
          lastSeqBySessionRef.current.set(sid, serverSeq);
        }
        const isProc = Boolean(frame.isProcessing);
        const wasBusy = busySessionIdsRef.current.has(sid);
        if (!isProc) {
          optimisticBusyAtRef.current.delete(sid);
        }
        setBusySessionIds((prev) => {
          const next = new Set(prev);
          if (isProc) next.add(sid);
          else next.delete(sid);
          return next;
        });
        if (Array.isArray(frame.pendingPermissions)) {
          const incoming = (frame.pendingPermissions as Array<Record<string, unknown>>).map((p) => {
            const ctx = (p.context && typeof p.context === 'object' ? p.context : null) as
              | Record<string, unknown>
              | null;
            return {
              requestId: String(p.requestId || ''),
              sessionId: sid,
              toolName: String(p.toolName || 'Tool'),
              input: p.input,
              reason:
                typeof p.reason === 'string'
                  ? p.reason
                  : typeof ctx?.title === 'string'
                    ? ctx.title
                    : undefined,
            };
          });
          setApprovals((prev) => [...prev.filter((a) => a.sessionId !== sid), ...incoming]);
        }
        if (sid === activeSessionRef.current && wasBusy && !isProc) {
          setStreamingText('');
          scheduleActiveHistoryRefresh(sid, 150);
        }
        return;
      }

      if (kind === 'chat_steer_accepted') {
        const mid = typeof frame.messageId === 'string' ? frame.messageId : '';
        if (mid) pendingSteersRef.current.delete(mid);
        notify('已将插话注入当前运行中的轮次');
        return;
      }

      if (kind === 'protocol_error') {
        const code = String(frame.code || '');
        const mid = typeof frame.messageId === 'string' ? frame.messageId : '';
        if (code === 'STEER_UNAVAILABLE' && mid) {
          const fallback = pendingSteersRef.current.get(mid);
          if (fallback) {
            pendingSteersRef.current.delete(mid);
            socketRef.current?.sendMessage(fallback.sessionId, fallback.text, {
              permissionMode: prefsRef.current.permissionMode || 'bypassPermissions',
              ...buildSocketAttachmentOptions(fallback.attachments),
            });
            notify('当前轮次已结束，已改为正常发送');
            return;
          }
        }
        const errText = String(frame.error || frame.code || '与 Bridge 通信失败');
        if (sid) {
          optimisticBusyAtRef.current.delete(sid);
          if (code !== 'RUN_IN_PROGRESS') {
            setBusySessionIds((prev) => {
              const next = new Set(prev);
              next.delete(sid);
              return next;
            });
          }
        }
        if (!sid || sid === activeSessionRef.current) {
          setMessages((prev) => [
            ...prev,
            {
              id: `proto-err-${Date.now()}-${Math.random()}`,
              sessionId: sid ?? activeSessionRef.current ?? '',
              timestamp: new Date().toISOString(),
              provider: 'antigravity',
              kind: 'error',
              content: errText,
            },
          ]);
        }
        return;
      }

      if (!sid) return;

      if (kind === 'side_question') {
        if (sid !== activeSessionRef.current) return;
        const sqId = String(frame.sideQuestionId ?? '');
        const phase = String(frame.phase ?? '');
        if (!sqId) return;
        if (phase === 'dismissed') {
          setSideQuestions((prev) => prev.filter((item) => item.id !== sqId));
          return;
        }
        const sqObj = (frame.sideQuestion && typeof frame.sideQuestion === 'object'
          ? frame.sideQuestion
          : null) as Record<string, unknown> | null;
        setSideQuestions((prev) => {
          const exists = prev.some((item) => item.id === sqId);
          if (phase === 'started') {
            const nextItem: SideQuestionItem = {
              id: sqId,
              question: String(sqObj?.question ?? prev.find((i) => i.id === sqId)?.question ?? ''),
              answer: String(sqObj?.answer ?? ''),
              status: 'running',
              createdAt: typeof sqObj?.createdAt === 'string' ? sqObj.createdAt : new Date().toISOString(),
            };
            return exists ? prev.map((i) => (i.id === sqId ? nextItem : i)) : [...prev, nextItem];
          }
          if (phase === 'delta') {
            const delta = String(frame.text ?? '');
            if (!exists) {
              return [...prev, { id: sqId, question: '', answer: delta, status: 'running' }];
            }
            return prev.map((i) => (i.id === sqId ? { ...i, answer: i.answer + delta, status: 'running' } : i));
          }
          if (phase === 'done') {
            const finalAnswer = typeof sqObj?.answer === 'string' ? sqObj.answer : undefined;
            return prev.map((i) =>
              i.id === sqId ? { ...i, answer: finalAnswer ?? i.answer, status: 'done' } : i,
            );
          }
          if (phase === 'error') {
            const errMsg = String(frame.error ?? '旁路提问失败');
            if (!exists) {
              return [
                ...prev,
                {
                  id: sqId,
                  question: String(sqObj?.question ?? ''),
                  answer: String(sqObj?.answer ?? ''),
                  status: 'error',
                  error: errMsg,
                },
              ];
            }
            return prev.map((i) =>
              i.id === sqId ? { ...i, status: 'error', error: errMsg } : i,
            );
          }
          return prev;
        });
        return;
      }

      if (kind === 'permission_request') {
        const ctx = (frame.context && typeof frame.context === 'object' ? frame.context : null) as
          | Record<string, unknown>
          | null;
        const req: PendingApproval = {
          requestId: String(frame.requestId || ''),
          sessionId: sid,
          toolName: String(frame.toolName || 'Tool'),
          input: frame.input,
          reason:
            typeof frame.reason === 'string'
              ? frame.reason
              : typeof ctx?.title === 'string'
                ? ctx.title
                : undefined,
        };
        setApprovals((prev) => (prev.some((a) => a.requestId === req.requestId) ? prev : [...prev, req]));
        playChime('approval', prefsRef.current.soundMode);
        return;
      }

      if (kind === 'permission_resolved' || kind === 'permission_cancelled') {
        const reqId = String(frame.requestId || '');
        setApprovals((prev) => prev.filter((a) => a.requestId !== reqId));
        return;
      }

      if (kind === 'complete') {
        optimisticBusyAtRef.current.delete(sid);
        setBusySessionIds((prev) => {
          const next = new Set(prev);
          next.delete(sid);
          return next;
        });
        setApprovals((prev) => prev.filter((a) => a.sessionId !== sid));
        if (sid === activeSessionRef.current) {
          setStreamingText('');
          streamTokenCounterRef.current = { startedAt: 0, chars: 0 };
          setStreamingMetrics({
            startedAt: null,
            lastChunkAt: null,
            tokensPerSec: null,
            outputTokens: null,
            label: '正在处理中…',
          });
          void bridgeApi
            .getSessionMessages(sid, THREAD_HISTORY_PAGE_SIZE, 0)
            .then((res) => {
              if (activeSessionRef.current === sid) {
                setTotalMessages(res.total);
                if (!res.hasMore) setHasMoreMessages(false);
                setMessages((prev) => {
                  const merged = mergeLatestHistoryPage(prev, res.messages, res.hasMore, false);
                  const serverCount = merged.filter((m) => !m.id.startsWith('local-')).length;
                  loadedServerOffsetRef.current = Math.max(serverCount, res.messages.length);
                  return merged;
                });
                setSideQuestions(res.sideQuestions);
              }
            })
            .catch(() => {});
          void bridgeApi
            .getSessionTokenUsage(sid)
            .then((usage) => {
              if (activeSessionRef.current === sid && usage) setTokenUsage(usage);
            })
            .catch(() => {});
          const pid = activeProjectIdRef.current;
          if (pid) {
            void bridgeApi
              .getGitChangesSummary(pid)
              .then((summary) => {
                if (activeProjectIdRef.current === pid) setWorkingChanges(summary);
              })
              .catch(() => {});
          }
        }
        playChime('done', prefsRef.current.soundMode);
        void refreshWorkspace();
        return;
      }

      if (sid !== activeSessionRef.current) return;

      if (kind === 'status' && frame.text === 'token_budget' && frame.tokenBudget && typeof frame.tokenBudget === 'object') {
        const tb = frame.tokenBudget as { used?: number; total?: number };
        const used = Number(tb.used ?? 0);
        const total = Number(tb.total ?? 0);
        if (used > 0 && total > 0) {
          setTokenUsage({ used, total, percent: Math.min(100, Math.round((used / total) * 100)) });
        }
        return;
      }

      if (kind === 'history_truncated') {
        const anchorId = typeof frame.anchorId === 'string' ? frame.anchorId : '';
        if (anchorId) {
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === anchorId);
            return idx >= 0 ? prev.slice(0, idx) : prev;
          });
        }
        return;
      }

      if (kind === 'stream_delta') {
        const delta = String(frame.text ?? frame.content ?? '');
        if (delta) {
          if (!busySessionIdsRef.current.has(sid)) {
            setBusySessionIds((prev) => new Set(prev).add(sid));
          }
          const now = Date.now();
          if (!streamTokenCounterRef.current.startedAt) {
            streamTokenCounterRef.current = { startedAt: now, chars: delta.length };
          } else {
            streamTokenCounterRef.current.chars += delta.length;
          }
          const elapsedSec = Math.max(0.35, (now - streamTokenCounterRef.current.startedAt) / 1000);
          // Rough CJK/Latin hybrid token estimate (~2.6 chars/token)
          const estTokens = Math.max(1, Math.round(streamTokenCounterRef.current.chars / 2.6));
          setStreamingMetrics((prev) => ({
            startedAt: prev.startedAt ?? now,
            lastChunkAt: now,
            tokensPerSec: estTokens / elapsedSec,
            outputTokens: estTokens,
            label: '正在生成回复…',
          }));
          setStreamingText((prev) => prev + delta);
        }
      } else if (kind === 'stream_end') {
        setStreamingText('');
      } else if (
        kind === 'text' ||
        kind === 'tool_use' ||
        kind === 'tool_result' ||
        kind === 'thinking' ||
        kind === 'error' ||
        Boolean(frame.compact) ||
        Boolean(frame.contextCleared)
      ) {
        if (kind === 'text') setStreamingText('');
        if (kind === 'error') playChime('error', prefsRef.current.soundMode);
        const now = Date.now();
        if (kind === 'thinking') {
          setStreamingMetrics((prev) => ({
            ...prev,
            startedAt: prev.startedAt ?? now,
            lastChunkAt: now,
            label: '正在深度思考…',
          }));
        } else if (kind === 'tool_use') {
          const tName = typeof frame.toolName === 'string' ? frame.toolName : '工具';
          setStreamingMetrics((prev) => ({
            ...prev,
            startedAt: prev.startedAt ?? now,
            lastChunkAt: now,
            label: isPlanToolName(tName) ? '正在更新任务清单…' : `正在执行 ${tName}…`,
          }));
        }
        const msg = frame as unknown as NormalizedMessage;
        setMessages((prev) => {
          if (msg.id) {
            const existingIdx = prev.findIndex((m) => m.id === msg.id);
            if (existingIdx >= 0) {
              if (msg.kind === 'tool_use' && isPlanToolName(msg.toolName)) {
                const next = prev.slice();
                next[existingIdx] = { ...prev[existingIdx], ...msg };
                return next;
              }
              return prev;
            }
          }
          return [...prev, { ...msg, id: msg.id || `${Date.now()}-${Math.random()}` }];
        });
      }
    });

    return () => {
      if (upsertRefreshTimerRef.current !== null) {
        window.clearTimeout(upsertRefreshTimerRef.current);
      }
      if (recentRefreshTimerRef.current !== null) {
        window.clearTimeout(recentRefreshTimerRef.current);
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      unsubStatus();
      unsub();
      socket.dispose();
    };
  }, [refreshWorkspace, refreshBots, fetchRecentForFilter, notify]);

  const activeThreadSessionId =
    screen.kind === 'thread'
      ? screen.sessionId
      : screen.kind === 'bots'
        ? activeBotChatId === 'main'
          ? activeBotChat?.sessionId ?? activeBot?.mainSessionId ?? null
          : activeBotChat?.sessionId ?? null
        : null;

  // Load thread history & subscribe when switching sessions
  useEffect(() => {
    if (!activeThreadSessionId) {
      activeSessionRef.current = null;
      loadedServerOffsetRef.current = 0;
      loadingOlderRef.current = false;
      setMessages([]);
      setHasMoreMessages(false);
      setTotalMessages(0);
      setIsLoadingOlderMessages(false);
      setStreamingText('');
      setIsThreadLoading(false);
      setTokenUsage(null);
      setSideQuestions([]);
      setSideDrawerOpen(false);
      setHeaderRenaming(false);
      return;
    }
    const sid = activeThreadSessionId;
    activeSessionRef.current = sid;
    setHeaderRenaming(false);

    if (skipNextHistoryResetRef.current === sid) {
      skipNextHistoryResetRef.current = null;
      socketRef.current?.subscribe(sid, lastSeqBySessionRef.current.get(sid) ?? 0);
      return;
    }

    lastSeqBySessionRef.current.set(sid, 0);
    loadedServerOffsetRef.current = 0;
    loadingOlderRef.current = false;
    setMessages([]);
    setHasMoreMessages(false);
    setTotalMessages(0);
    setIsLoadingOlderMessages(false);
    setStreamingText('');
    setTokenUsage(null);
    setSideQuestions([]);
    setSideDrawerOpen(false);
    setIsThreadLoading(true);
    socketRef.current?.subscribe(sid, 0);

    let cancelled = false;
    void bridgeApi
      .getSessionMessages(sid, THREAD_HISTORY_PAGE_SIZE, 0)
      .then((res) => {
        if (!cancelled) {
          loadedServerOffsetRef.current = res.messages.length;
          setHasMoreMessages(res.hasMore);
          setTotalMessages(res.total);
          setMessages((prev) => {
            // Preserve any optimistic user messages sent while history was still loading.
            const pendingLocal = prev.filter((m) => m.id.startsWith('local-'));
            if (res.messages.length === 0 && pendingLocal.length > 0) {
              return pendingLocal;
            }
            return res.messages;
          });
          setSideQuestions(res.sideQuestions);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setIsThreadLoading(false);
      });

    void bridgeApi
      .getSessionTokenUsage(sid)
      .then((usage) => {
        if (!cancelled) setTokenUsage(usage);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [activeThreadSessionId]);

  const handleLoadOlderMessages = useCallback(async (): Promise<boolean> => {
    const sid = activeSessionRef.current;
    if (!sid || loadingOlderRef.current || !hasMoreMessagesRef.current) return false;
    loadingOlderRef.current = true;
    setIsLoadingOlderMessages(true);
    try {
      const offset = loadedServerOffsetRef.current;
      const res = await bridgeApi.getSessionMessages(sid, THREAD_HISTORY_PAGE_SIZE, offset);
      if (activeSessionRef.current !== sid) return false;
      loadedServerOffsetRef.current = offset + res.messages.length;
      setTotalMessages(res.total);
      setHasMoreMessages(res.hasMore && res.messages.length > 0);
      if (res.messages.length === 0) return false;

      let prepended = 0;
      setMessages((prev) => {
        const existingIds = new Set(prev.map((m) => m.id));
        const olderUnique = res.messages.filter((m) => !existingIds.has(m.id));
        prepended = olderUnique.length;
        if (olderUnique.length === 0) return prev;
        return [...olderUnique, ...prev];
      });
      return prepended > 0;
    } catch {
      return false;
    } finally {
      loadingOlderRef.current = false;
      setIsLoadingOlderMessages(false);
    }
  }, []);

  // Start new session from StartScreen
  const handleStartWithMessage = async (text: string, attachments: ComposerAttachment[]) => {
    const project = projects.find((p) => p.projectId === selectedProjectId) ?? projects[0];
    if (!project) return;
    const effectiveModel = resolveProviderModel(selectedProvider);
    const effectiveEffort = resolveProviderEffort(selectedProvider);
    setIsCreatingSession(true);
    try {
      const created = await bridgeApi.createSession({
        provider: selectedProvider,
        projectPath: project.fullPath,
        model: effectiveModel,
        effort: effectiveEffort,
        permissionMode,
      });
      const sid = created.sessionId;
      skipNextHistoryResetRef.current = sid;
      lastSeqBySessionRef.current.set(sid, 0);
      optimisticBusyAtRef.current.set(sid, Date.now());
      activeSessionRef.current = sid;
      setStreamingText('');
      setIsThreadLoading(false);
      setScreen({
        kind: 'thread',
        sessionId: sid,
        projectId: created.projectId ?? project.projectId,
        provider: selectedProvider,
      });
      loadedServerOffsetRef.current = 0;
      setHasMoreMessages(false);
      setTotalMessages(0);
      setBusySessionIds((prev) => new Set(prev).add(sid));
      setSendSeq((n) => n + 1);
      const optimisticAttachments = splitAttachmentsForOptimisticMessage(attachments);
      setMessages([
        {
          id: `local-${Date.now()}`,
          sessionId: sid,
          timestamp: new Date().toISOString(),
          provider: selectedProvider,
          kind: 'text',
          role: 'user',
          content: text,
          images: optimisticAttachments.images,
          files: optimisticAttachments.files,
        },
      ]);
      socketRef.current?.subscribe(sid, 0);
      socketRef.current?.sendMessage(sid, text, {
        model: effectiveModel,
        effort: effectiveEffort,
        permissionMode,
        ...buildSocketAttachmentOptions(attachments),
      });
      void refreshWorkspace();
    } finally {
      setIsCreatingSession(false);
    }
  };

  // Send message in an existing thread
  const handleSendInThread = (text: string, attachments: ComposerAttachment[]) => {
    if (screen.kind !== 'thread') return;
    const sid = screen.sessionId;
    optimisticBusyAtRef.current.set(sid, Date.now());
    setBusySessionIds((prev) => new Set(prev).add(sid));
    setSendSeq((n) => n + 1);
    const optimisticAttachments = splitAttachmentsForOptimisticMessage(attachments);
    setMessages((prev) => [
      ...prev,
      {
        id: `local-${Date.now()}`,
        sessionId: sid,
        timestamp: new Date().toISOString(),
        provider: screen.provider,
        kind: 'text',
        role: 'user',
        content: text,
        images: optimisticAttachments.images,
        files: optimisticAttachments.files,
      },
    ]);
    socketRef.current?.sendMessage(sid, text, {
      model: resolveProviderModel(screen.provider),
      effort: resolveProviderEffort(screen.provider),
      permissionMode,
      ...buildSocketAttachmentOptions(attachments),
    });
    const now = Date.now();
    streamTokenCounterRef.current = { startedAt: 0, chars: 0 };
    setStreamingMetrics({
      startedAt: now,
      lastChunkAt: now,
      tokensPerSec: null,
      outputTokens: null,
      label: '正在处理中…',
    });
  };
  sendInThreadRef.current = handleSendInThread;

  const handleQueueInThread = (text: string, attachments: ComposerAttachment[]) => {
    if (screen.kind !== 'thread') return;
    const sid = screen.sessionId;
    const item: QueuedComposerMessage = {
      id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      text,
      attachments: attachments.map(({ file: _file, ...rest }) => rest),
      createdAt: Date.now(),
    };
    setQueuedBySession((prev) => ({
      ...prev,
      [sid]: [...(prev[sid] ?? []), item],
    }));
  };

  const handleRemoveQueuedInThread = (id: string) => {
    if (screen.kind !== 'thread') return;
    const sid = screen.sessionId;
    setQueuedBySession((prev) => ({
      ...prev,
      [sid]: (prev[sid] ?? []).filter((item) => item.id !== id),
    }));
  };

  const handleEditQueuedInThread = (id: string): QueuedComposerMessage | null => {
    if (screen.kind !== 'thread') return null;
    const sid = screen.sessionId;
    const list = queuedBySessionRef.current[sid] ?? [];
    const target = list.find((item) => item.id === id) ?? null;
    if (target) {
      setQueuedBySession((prev) => ({
        ...prev,
        [sid]: (prev[sid] ?? []).filter((item) => item.id !== id),
      }));
    }
    return target;
  };

  const handleSendQueuedNowInThread = (id: string) => {
    if (screen.kind !== 'thread') return;
    const popped = handleEditQueuedInThread(id);
    if (!popped) return;
    const sid = screen.sessionId;
    if (busySessionIdsRef.current.has(sid)) {
      handleSteerInThread(popped.text, popped.attachments);
    } else {
      handleSendInThread(popped.text, popped.attachments);
    }
  };

  const handleSteerInThread = (text: string, attachments: ComposerAttachment[]) => {
    if (screen.kind !== 'thread' || !socketRef.current) return;
    const sid = screen.sessionId;
    const messageId = socketRef.current.steerMessage(sid, text, buildSocketAttachmentOptions(attachments));
    pendingSteersRef.current.set(messageId, { sessionId: sid, text, attachments });
    setSendSeq((n) => n + 1);
    const optimisticAttachments = splitAttachmentsForOptimisticMessage(attachments);
    setMessages((prev) => [
      ...prev,
      {
        id: `local-${Date.now()}`,
        sessionId: sid,
        timestamp: new Date().toISOString(),
        provider: screen.provider,
        kind: 'text',
        role: 'user',
        content: text,
        images: optimisticAttachments.images,
        files: optimisticAttachments.files,
      },
    ]);
  };

  // Send message inside unified Kettu BotWorkbench (lazily creates main/topic sessionId on first message)
  const handleSendToBot = async (
    botId: string,
    text: string,
    attachments: ComposerAttachment[],
    chatId?: string,
  ) => {
    const bot = bots.find((b) => b.botId === botId);
    if (!bot) return;
    const effectiveChatId = chatId || activeBotChatId || 'main';
    const matchedChat = (bot.chats ?? []).find((c) => c.chatId === effectiveChatId && !c.archived);
    try {
      let sid =
        effectiveChatId === 'main'
          ? matchedChat?.sessionId ?? bot.mainSessionId
          : matchedChat?.sessionId ?? null;
      if (!sid) {
        const ensured = await bridgeApi.ensureBotMainSession(botId, effectiveChatId);
        sid = ensured.sessionId;
        skipNextHistoryResetRef.current = sid;
        lastSeqBySessionRef.current.set(sid, 0);
        activeSessionRef.current = sid;
        loadedServerOffsetRef.current = 0;
        setHasMoreMessages(false);
        setTotalMessages(0);
        setStreamingText('');
        setIsThreadLoading(false);
        setBots((prev) =>
          prev.map((b) => {
            if (b.botId !== botId) return b;
            const nextChats = (b.chats ?? []).map((c) =>
              c.chatId === effectiveChatId ? { ...c, sessionId: sid } : c,
            );
            return {
              ...b,
              ...(effectiveChatId === 'main' ? { mainSessionId: sid } : {}),
              chats: nextChats,
            };
          }),
        );
        socketRef.current?.subscribe(sid, 0);
        void refreshBots();
      } else {
        socketRef.current?.subscribe(sid, lastSeqBySessionRef.current.get(sid) ?? 0);
      }
      const effectiveModel = resolveProviderModel(bot.provider, bot.model);
      const effectiveEffort = resolveProviderEffort(bot.provider, bot.effort);
      optimisticBusyAtRef.current.set(sid, Date.now());
      setBusySessionIds((prev) => new Set(prev).add(sid));
      setSendSeq((n) => n + 1);
      const optimisticAttachments = splitAttachmentsForOptimisticMessage(attachments);
      setMessages((prev) => [
        ...prev,
        {
          id: `local-${Date.now()}`,
          sessionId: sid,
          timestamp: new Date().toISOString(),
          provider: bot.provider,
          kind: 'text',
          role: 'user',
          content: text,
          images: optimisticAttachments.images,
          files: optimisticAttachments.files,
        },
      ]);
      socketRef.current?.sendMessage(sid, text, {
        model: effectiveModel,
        effort: effectiveEffort,
        permissionMode,
        ...buildSocketAttachmentOptions(attachments),
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : '发送给数字员工失败');
    }
  };

  const handleSteerBot = (text: string, attachments: ComposerAttachment[]) => {
    const sid = screen.kind === 'bots' ? activeThreadSessionId : activeBot?.mainSessionId;
    if (!sid || !activeBot || !socketRef.current) return;
    const messageId = socketRef.current.steerMessage(sid, text, buildSocketAttachmentOptions(attachments));
    pendingSteersRef.current.set(messageId, { sessionId: sid, text, attachments });
    setSendSeq((n) => n + 1);
    const optimisticAttachments = splitAttachmentsForOptimisticMessage(attachments);
    setMessages((prev) => [
      ...prev,
      {
        id: `local-${Date.now()}`,
        sessionId: sid,
        timestamp: new Date().toISOString(),
        provider: activeBot.provider,
        kind: 'text',
        role: 'user',
        content: text,
        images: optimisticAttachments.images,
        files: optimisticAttachments.files,
      },
    ]);
  };

  const handleAbortBot = () => {
    const sid = screen.kind === 'bots' ? activeThreadSessionId : activeBot?.mainSessionId;
    if (sid) socketRef.current?.abort(sid);
  };

  const handleResetBotSession = async (botId: string) => {
    try {
      const reset = await bridgeApi.resetBotMainSession(botId);
      setBots((prev) =>
        prev.map((b) => (b.botId === botId ? { ...b, mainSessionId: reset.sessionId } : b)),
      );
      setScreen({ kind: 'bots', botId, chatId: 'main' });
      if (activeBot?.botId === botId) {
        activeSessionRef.current = reset.sessionId;
        loadedServerOffsetRef.current = 0;
        setMessages([]);
        setHasMoreMessages(false);
        setTotalMessages(0);
        setStreamingText('');
        setTokenUsage(null);
      }
      notify('已开启新话题（角色大脑、长期记忆与项目授权均完整保留）');
      void refreshBots();
    } catch (err) {
      notify(err instanceof Error ? err.message : '重置数字员工对话失败');
    }
  };

  const handleResolveApproval = (requestId: string, allow: boolean, rememberEntry?: unknown) => {
    socketRef.current?.resolveApproval(requestId, allow, rememberEntry);
    setApprovals((prev) => prev.filter((a) => a.requestId !== requestId));
  };

  const handleEditAndResend = (anchorId: string, nextContent: string) => {
    if (screen.kind !== 'thread' || !socketRef.current) return;
    const sid = screen.sessionId;
    optimisticBusyAtRef.current.set(sid, Date.now());
    setBusySessionIds((prev) => new Set(prev).add(sid));
    setSendSeq((n) => n + 1);
    socketRef.current.editAndResend(sid, anchorId, nextContent, {
      model: resolveProviderModel(screen.provider),
      effort: resolveProviderEffort(screen.provider),
      permissionMode,
    });
    notify('已修改并重新生成该轮回复');
  };

  const handleAskSideQuestion = (question: string) => {
    if (screen.kind !== 'thread' || !socketRef.current) return;
    const sid = screen.sessionId;
    const sqId = `sq-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setSideQuestions((prev) => [
      ...prev,
      { id: sqId, question, answer: '', status: 'running', createdAt: new Date().toISOString() },
    ]);
    socketRef.current.askSideQuestion(sid, sqId, question, {
      model: resolveProviderModel(screen.provider),
    });
  };

  const handleDismissSideQuestion = async (sqId: string) => {
    if (screen.kind !== 'thread') return;
    const sid = screen.sessionId;
    setSideQuestions((prev) => prev.filter((item) => item.id !== sqId));
    await bridgeApi.dismissSideQuestion(sid, sqId).catch(() => {});
  };

  const handleRenameSession = async (sessionId: string, newTitle: string) => {
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    try {
      await bridgeApi.renameSession(sessionId, trimmed);
      notify(`已重命名为「${trimmed}」`);
      void refreshWorkspace();
    } catch (err) {
      notify(err instanceof Error ? err.message : '重命名失败');
    }
  };

  const handleForkSession = async (sessionId: string, upToAnchorId?: string) => {
    try {
      notify('正在分叉会话…');
      const forked = await bridgeApi.forkSession(
        sessionId,
        upToAnchorId ? { upToAnchorId } : undefined,
      );
      const sourceMatch =
        recent.find((r) => r.sessionId === sessionId) ??
        pinned.find((p) => p.sessionId === sessionId) ??
        starred.find((s) => s.sessionId === sessionId);
      const matchedProject = projects.find((p) => p.fullPath === forked.projectPath);
      setScreen({
        kind: 'thread',
        sessionId: forked.sessionId,
        projectId: matchedProject?.projectId ?? sourceMatch?.projectId ?? null,
        provider: forked.provider ?? sourceMatch?.provider ?? 'antigravity',
      });
      notify('已创建分叉会话并自动切换');
      void refreshWorkspace();
    } catch (err) {
      notify(err instanceof Error ? err.message : '当前 Provider 暂不支持分叉');
    }
  };

  const handleClearSessionContext = async (sessionId: string) => {
    try {
      await bridgeApi.clearSessionContext(sessionId);
      if (screen.kind === 'thread' && screen.sessionId === sessionId) {
        setTokenUsage(null);
        void bridgeApi
          .getSessionMessages(sessionId, THREAD_HISTORY_PAGE_SIZE, 0)
          .then((res) => {
            if (activeSessionRef.current === sessionId) {
              loadedServerOffsetRef.current = res.messages.length;
              setHasMoreMessages(res.hasMore);
              setTotalMessages(res.total);
              setMessages(res.messages);
            }
          })
          .catch(() => {});
      }
      notify('已清空会话上下文，可轻装继续对话');
      void refreshWorkspace();
    } catch (err) {
      notify(err instanceof Error ? err.message : '清空上下文失败');
    }
  };

  const handleTogglePin = async (sessionId: string, currentlyPinned: boolean) => {
    await bridgeApi.setSessionPinned(sessionId, !currentlyPinned).catch(() => {});
    notify(currentlyPinned ? '已取消置顶' : '已置顶对话');
    void refreshWorkspace();
  };

  const handleAbortSession = (sessionId: string) => {
    socketRef.current?.abort(sessionId);
    notify('已发送停止指令');
  };

  const handleArchiveSession = async (sessionId: string, title?: string) => {
    try {
      await bridgeApi.archiveSession(sessionId);
      if (screen.kind === 'thread' && screen.sessionId === sessionId) {
        setScreen({ kind: 'start', projectId: selectedProjectId });
      }
      notify(`已归档「${title || '对话'}」（可在侧边栏底部“已归档”恢复）`);
      void refreshWorkspace();
    } catch (err) {
      notify(err instanceof Error ? err.message : '归档会话失败');
    }
  };

  const handleRestoreSession = async (sessionId: string, title?: string) => {
    try {
      await bridgeApi.restoreSession(sessionId);
      notify(`已恢复「${title || '对话'}」到对话列表`);
      void refreshWorkspace();
    } catch (err) {
      notify(err instanceof Error ? err.message : '恢复会话失败');
    }
  };

  const handleDeleteSession = async (sessionId: string, title?: string) => {
    try {
      await bridgeApi.deleteSession(sessionId, { force: true });
      if (screen.kind === 'thread' && screen.sessionId === sessionId) {
        setScreen({ kind: 'start', projectId: selectedProjectId });
      }
      notify(`已永久删除「${title || '对话'}」`);
      void refreshWorkspace();
    } catch (err) {
      notify(err instanceof Error ? err.message : '永久删除失败');
    }
  };

  const handleRenameProject = async (projectId: string, displayName: string) => {
    const trimmed = displayName.trim();
    if (!trimmed) return;
    try {
      await bridgeApi.renameProject(projectId, trimmed);
      notify(`项目已重命名为「${trimmed}」`);
      void refreshWorkspace(true);
    } catch (err) {
      notify(err instanceof Error ? err.message : '重命名项目失败');
    }
  };

  const starredSessionIds = useMemo(
    () => new Set(starred.map((s) => s.sessionId)),
    [starred],
  );

  const handleToggleSessionStar = async (
    sessionId: string,
    snapshot?: Partial<ConversationItem>,
  ) => {
    const existing =
      starred.find((s) => s.sessionId === sessionId) ??
      recent.find((r) => r.sessionId === sessionId) ??
      pinned.find((p) => p.sessionId === sessionId) ??
      null;

    let projectMatch: ProjectRecord | null = null;
    let projectSessionMatch: ProjectRecord['sessions'][number] | null = null;
    if (!existing) {
      for (const proj of projects) {
        const found = proj.sessions?.find((s) => s.id === sessionId);
        if (found) {
          projectMatch = proj;
          projectSessionMatch = found;
          break;
        }
      }
    }

    const wasStarred = starredSessionIds.has(sessionId);
    const nextStarred = !wasStarred;

    const entry: ConversationItem = {
      sessionId,
      provider:
        existing?.provider ??
        snapshot?.provider ??
        projectSessionMatch?.provider ??
        'claude',
      projectId:
        existing?.projectId ??
        snapshot?.projectId ??
        projectMatch?.projectId ??
        null,
      projectDisplayName:
        existing?.projectDisplayName ??
        snapshot?.projectDisplayName ??
        projectMatch?.displayName ??
        '',
      sessionTitle:
        existing?.sessionTitle ??
        snapshot?.sessionTitle ??
        projectSessionMatch?.summary ??
        '未命名对话',
      lastActivity:
        existing?.lastActivity ??
        snapshot?.lastActivity ??
        projectSessionMatch?.lastActivity ??
        new Date().toISOString(),
      isProjectStarred:
        existing?.isProjectStarred ??
        snapshot?.isProjectStarred ??
        projectMatch?.isStarred ??
        false,
      isStarred: nextStarred,
    };

    const applyLocalSessionStar = (targetStarred: boolean) => {
      setStarred((prev) => {
        const rest = prev.filter((item) => item.sessionId !== sessionId);
        if (!targetStarred) return rest;
        const nextList = [{ ...entry, isStarred: true }, ...rest];
        nextList.sort(
          (a, b) => Date.parse(b.lastActivity || '') - Date.parse(a.lastActivity || ''),
        );
        return nextList;
      });
      setRecent((prev) =>
        prev.map((item) =>
          item.sessionId === sessionId ? { ...item, isStarred: targetStarred } : item,
        ),
      );
      setPinned((prev) =>
        prev.map((item) =>
          item.sessionId === sessionId ? { ...item, isStarred: targetStarred } : item,
        ),
      );
    };

    const seq = (sessionStarSeqRef.current.get(sessionId) ?? 0) + 1;
    sessionStarSeqRef.current.set(sessionId, seq);
    applyLocalSessionStar(nextStarred);

    try {
      const res = await bridgeApi.toggleSessionStar(sessionId);
      if (sessionStarSeqRef.current.get(sessionId) !== seq) return;
      applyLocalSessionStar(res.isStarred);
      notify(res.isStarred ? '已为会话加星' : '已取消会话加星');
    } catch (err) {
      if (sessionStarSeqRef.current.get(sessionId) !== seq) return;
      applyLocalSessionStar(wasStarred);
      notify(err instanceof Error ? err.message : '更新会话星标状态失败');
    }
  };

  const handleToggleProjectStar = async (projectId: string) => {
    const targetProject = projects.find((p) => p.projectId === projectId);
    const wasStarred = Boolean(targetProject?.isStarred);
    const nextStarred = !wasStarred;

    const applyLocalProjectStar = (targetStarred: boolean) => {
      setProjects((prev) =>
        prev.map((proj) =>
          proj.projectId === projectId ? { ...proj, isStarred: targetStarred } : proj,
        ),
      );
      const syncConv = (list: ConversationItem[]) =>
        list.map((item) =>
          item.projectId === projectId
            ? { ...item, isProjectStarred: targetStarred }
            : item,
        );
      setRecent(syncConv);
      setPinned(syncConv);
      setStarred(syncConv);
    };

    const seq = (projectStarSeqRef.current.get(projectId) ?? 0) + 1;
    projectStarSeqRef.current.set(projectId, seq);
    applyLocalProjectStar(nextStarred);

    try {
      const res = await bridgeApi.toggleProjectStar(projectId);
      if (projectStarSeqRef.current.get(projectId) !== seq) return;
      const settled = typeof res.isStarred === 'boolean' ? res.isStarred : nextStarred;
      applyLocalProjectStar(settled);
      notify(settled ? '已为项目加星' : '已取消项目加星');
    } catch (err) {
      if (projectStarSeqRef.current.get(projectId) !== seq) return;
      applyLocalProjectStar(wasStarred);
      notify(err instanceof Error ? err.message : '更新项目收藏状态失败');
    }
  };

  const handleCopyActiveSessionId = async () => {
    if (screen.kind !== 'thread') return;
    const providerShort = PROVIDER_META[screen.provider]?.short ?? screen.provider;
    const resolved = await resolveProviderSessionId(screen.sessionId);
    const targetId = resolved || screen.sessionId;
    const ok = await copyTextToClipboard(targetId);
    if (!ok) {
      notify('复制失败，请检查系统剪贴板权限');
      return;
    }
    setHeaderCopiedId(true);
    window.setTimeout(() => setHeaderCopiedId(false), 1600);
    if (resolved) {
      notify(`已复制 ${providerShort} Session ID：${formatShortSessionId(resolved, 28)}`);
    } else {
      notify(`尚未生成 ${providerShort} 外部 ID，已复制 Airhelm 会话 ID：${formatShortSessionId(screen.sessionId, 24)}`);
    }
  };

  // Sidebar drag resize
  const handleResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = prefs.sidebarWidth;
    setIsResizing(true);

    const onMove = (ev: PointerEvent) => {
      const nextW = Math.min(400, Math.max(220, Math.round(startW + (ev.clientX - startX))));
      updatePrefs({ sidebarWidth: nextW });
    };
    const onUp = () => {
      setIsResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Right workbench panel drag resize
  const handlePanelResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = panelWidth;
    setIsResizing(true);

    const onMove = (ev: PointerEvent) => {
      const nextW = Math.min(860, Math.max(340, Math.round(startW - (ev.clientX - startX))));
      setPanelWidth(nextW);
      try {
        window.localStorage.setItem('airhelm-desktop-panel-width', String(nextW));
      } catch {
        // Ignore storage error.
      }
    };
    const onUp = () => {
      setIsResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Bottom terminal dock drag resize
  const handleBottomDockResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = bottomTerminalHeight;
    setIsResizing(true);

    const onMove = (ev: PointerEvent) => {
      const nextH = Math.min(520, Math.max(160, Math.round(startH - (ev.clientY - startY))));
      setBottomTerminalHeight(nextH);
    };
    const onUp = () => {
      setIsResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const collapsedSet = useMemo(() => new Set(prefs.collapsedProjects), [prefs.collapsedProjects]);

  const activeConversation =
    screen.kind === 'thread'
      ? recent.find((r) => r.sessionId === screen.sessionId) ??
        pinned.find((p) => p.sessionId === screen.sessionId) ??
        starred.find((s) => s.sessionId === screen.sessionId) ??
        archived.find((a) => a.sessionId === screen.sessionId) ??
        null
      : null;

  const activeThreadStarred =
    screen.kind === 'thread' && starredSessionIds.has(screen.sessionId);

  const activeProject =
    screen.kind === 'thread'
      ? projects.find((p) => p.projectId === (screen.projectId ?? activeConversation?.projectId)) ?? null
      : projects.find((p) => p.projectId === selectedProjectId) ?? projects[0] ?? null;

  // Fetch Git branch name for the active project so the Kettu composer tray shows `⎇ branch`.
  useEffect(() => {
    const projectId = activeProject?.projectId;
    if (!projectId || branchByProjectId[projectId] !== undefined) return;
    let cancelled = false;
    void bridgeApi
      .getGitStatus(projectId)
      .then((res) => {
        if (!cancelled) {
          setBranchByProjectId((prev) => ({ ...prev, [projectId]: res.branch || '' }));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBranchByProjectId((prev) => ({ ...prev, [projectId]: '' }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeProject?.projectId, branchByProjectId]);

  const activeGitBranch = activeProject?.projectId ? branchByProjectId[activeProject.projectId] || null : null;
  activeProjectIdRef.current = activeProject?.projectId ?? null;

  const refreshWorkingChanges = useCallback(async () => {
    const pid = activeProject?.projectId;
    if (!pid) {
      setWorkingChanges(null);
      return;
    }
    try {
      const summary = await bridgeApi.getGitChangesSummary(pid);
      if (activeProjectIdRef.current === pid) {
        setWorkingChanges(summary);
      }
    } catch {
      if (activeProjectIdRef.current === pid) {
        setWorkingChanges(null);
      }
    }
  }, [activeProject?.projectId]);

  useEffect(() => {
    if (screen.kind !== 'thread' || !activeProject?.projectId) {
      setWorkingChanges(null);
      return;
    }
    void refreshWorkingChanges();
  }, [screen.kind, activeThreadSessionId, activeProject?.projectId, refreshWorkingChanges]);

  // Fetch provider usage summary once for the Kettu composer.foot tightest limit bar.
  useEffect(() => {
    let cancelled = false;
    void bridgeApi
      .getUsageSummary()
      .then((res) => {
        if (cancelled) return;
        const next: Partial<Record<string, UsageWindow>> = {};
        for (const p of res.providers ?? []) {
          const sorted = [...(p.windows ?? [])].sort((a, b) => b.usedPercent - a.usedPercent);
          if (sorted[0]) next[p.provider] = sorted[0];
        }
        setTightestUsageByProvider(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const activeThreadBusy = Boolean(activeThreadSessionId && busySessionIds.has(activeThreadSessionId));
  const activePlan = useMemo(() => extractSessionPlan(messages), [messages]);

  // Auto-drain the head queued message as soon as the active thread finishes its turn.
  useEffect(() => {
    if (screen.kind !== 'thread') return;
    const sid = screen.sessionId;
    if (activeThreadBusy) return;
    const queue = queuedBySession[sid];
    if (!queue || queue.length === 0) return;
    const [head, ...rest] = queue;
    const timer = window.setTimeout(() => {
      setQueuedBySession((prev) => ({ ...prev, [sid]: rest }));
      sendInThreadRef.current(head.text, head.attachments);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [screen, activeThreadBusy, queuedBySession]);

  const activeThreadQueue =
    screen.kind === 'thread' ? queuedBySession[screen.sessionId] ?? [] : [];

  const activeThreadNotices = useMemo<ComposerNotice[]>(() => {
    const list: ComposerNotice[] = [];
    if (!wsConnected) {
      list.push({
        id: 'ws-disconnected',
        place: 'box',
        tone: 'warning',
        title: '与本地 Bridge 的实时连接已断开',
        note: '正在自动重连，消息发送将在恢复后继续。',
        buttons: [
          {
            id: 'reconnect',
            label: '立即重连',
            main: true,
            onClick: () => socketRef.current?.reconnectNow(),
          },
        ],
      });
    }
    return list;
  }, [wsConnected]);
  const threadApprovals = activeThreadSessionId
    ? approvals.filter((a) => a.sessionId === activeThreadSessionId)
    : [];
  const otherApprovals = activeThreadSessionId
    ? approvals.filter((a) => a.sessionId !== activeThreadSessionId)
    : approvals;

  const togglePanelTab = (tab: SidePanelTab) => {
    if (tab === 'terminal' && terminalDockMode === 'bottom') {
      setBottomTerminalOpen((o) => !o);
      return;
    }
    if (panelOpen && panelTab === tab) {
      setPanelOpen(false);
    } else {
      setPanelTab(tab);
      setPanelOpen(true);
    }
  };

  return (
    <div
      className="k-app"
      data-collapsed={sidebarCollapsed ? 'true' : undefined}
      data-panel={panelOpen ? 'open' : 'closed'}
      data-resizing={isResizing ? 'true' : undefined}
      style={
        {
          '--side-col': sidebarCollapsed ? '8px' : `${prefs.sidebarWidth}px`,
          '--panel-col': panelOpen ? `${panelWidth}px` : '0px',
        } as React.CSSProperties
      }
    >
      <Sidebar
        screen={screen}
        sidebarView={prefs.sidebarView}
        providerFilter={prefs.providerFilter}
        projects={projects}
        pinned={pinned}
        starred={starred}
        recent={recent}
        archived={archived}
        running={running}
        bots={bots}
        collapsedProjects={collapsedSet}
        isRefreshing={isRefreshing}
        onChangeView={(sidebarView) => updatePrefs({ sidebarView })}
        onToggleProviderFilter={(providerId) => {
          const cur = prefs.providerFilter;
          const next = cur.includes(providerId)
            ? cur.filter((p) => p !== providerId)
            : [...cur, providerId];
          updatePrefs({ providerFilter: next });
        }}
        onClearProviderFilter={() => updatePrefs({ providerFilter: [] })}
        onToggleProject={(projectId) => {
          const next = new Set(prefs.collapsedProjects);
          if (next.has(projectId)) next.delete(projectId);
          else next.add(projectId);
          updatePrefs({ collapsedProjects: [...next] });
        }}
        onOpenSearch={() => setPaletteOpen(true)}
        onNewChat={(projectId) => {
          if (projectId) setSelectedProjectId(projectId);
          setScreen({ kind: 'start', projectId: projectId ?? selectedProjectId });
        }}
        onOpenBots={(botId) => {
          if (botId === null) {
            setScreen({ kind: 'bots', botId: bots[0]?.botId ?? null });
            setBotCreateSignal((n) => n + 1);
          } else {
            setScreen((cur) => ({
              kind: 'bots',
              botId:
                botId !== undefined
                  ? botId
                  : cur.kind === 'bots'
                    ? cur.botId
                    : bots[0]?.botId ?? null,
            }));
          }
          void refreshBots();
        }}
        onOpenBotChat={(botId) => {
          setScreen({ kind: 'bots', botId });
          void refreshBots();
        }}
        onSelectSession={(item) => {
          setScreen({
            kind: 'thread',
            sessionId: item.sessionId,
            projectId: item.projectId,
            provider: item.provider,
          });
        }}
        onTogglePin={(sid, isPinned) => void handleTogglePin(sid, isPinned)}
        onToggleSessionStar={(sid, item) => void handleToggleSessionStar(sid, item)}
        onRenameSession={(sid, title) => void handleRenameSession(sid, title)}
        onForkSession={(sid) => void handleForkSession(sid)}
        onClearSessionContext={(sid) => void handleClearSessionContext(sid)}
        onAbortSession={handleAbortSession}
        onArchiveSession={(sid, title) => void handleArchiveSession(sid, title)}
        onRestoreSession={(sid, title) => void handleRestoreSession(sid, title)}
        onDeleteSession={(sid, title) => void handleDeleteSession(sid, title)}
        onRenameProject={(pid, name) => void handleRenameProject(pid, name)}
        onToggleProjectStar={(pid) => void handleToggleProjectStar(pid)}
        onNotify={notify}
        onOpenUsage={() => setScreen({ kind: 'usage' })}
        onOpenSettings={(section: SettingsSectionId = 'appearance') => {
          setScreen((cur) => {
            if (cur.kind !== 'settings') setPrevNonSettingsScreen(cur);
            return { kind: 'settings', section };
          });
        }}
        onExitSettings={() => setScreen(prevNonSettingsScreen)}
        onOpenPhonePairing={() => {
          if (getDesktopIPC()?.openTrayPanel) {
            void getDesktopIPC()?.openTrayPanel?.();
          } else {
            setScreen({ kind: 'settings', section: 'pairing' });
          }
        }}
        onRefresh={() => {
          refreshGatewayModels();
          void refreshWorkspace(true);
        }}
        onCollapse={() => setSidebarCollapsed(true)}
      />

      {!sidebarCollapsed && (
        <div
          className="k-resizer"
          style={{ left: prefs.sidebarWidth - 4 }}
          onPointerDown={handleResizeStart}
          onDoubleClick={() => updatePrefs({ sidebarWidth: 272 })}
        />
      )}

      <main className="k-main">
        <header
          className="k-main__head"
          onDoubleClick={(e) => {
            if ((e.target as HTMLElement).closest('button, select, input, a')) return;
            void getDesktopIPC()?.toggleMaximize?.();
          }}
        >
          <div className="k-main__title-group">
            {sidebarCollapsed && (
              <button
                type="button"
                className="k-icon-btn"
                title="展开侧边栏 (⌘B)"
                onClick={() => setSidebarCollapsed(false)}
              >
                <PanelLeftOpen size={15} />
              </button>
            )}

            {screen.kind === 'thread' ? (
              <>
                <ProviderBadge provider={screen.provider} />
                {headerRenaming ? (
                  <input
                    className="k-rename-inline k-rename-inline--header"
                    autoFocus
                    value={headerTitleDraft}
                    onChange={(e) => setHeaderTitleDraft(e.target.value)}
                    onBlur={() => {
                      const next = headerTitleDraft.trim();
                      setHeaderRenaming(false);
                      if (next && next !== (activeConversation?.sessionTitle || '')) {
                        void handleRenameSession(screen.sessionId, next);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const next = headerTitleDraft.trim();
                        setHeaderRenaming(false);
                        if (next && next !== (activeConversation?.sessionTitle || '')) {
                          void handleRenameSession(screen.sessionId, next);
                        }
                      } else if (e.key === 'Escape') {
                        setHeaderRenaming(false);
                      }
                    }}
                  />
                ) : (
                  <span
                    className="k-main__title"
                    style={{ cursor: 'pointer' }}
                    title="双击重命名会话"
                    onDoubleClick={() => {
                      setHeaderTitleDraft(activeConversation?.sessionTitle || '');
                      setHeaderRenaming(true);
                    }}
                  >
                    {activeConversation?.sessionTitle || '对话'}
                  </span>
                )}
                {!headerRenaming && (
                  <>
                    <button
                      type="button"
                      className="k-icon-btn"
                      title="重命名会话"
                      onClick={() => {
                        setHeaderTitleDraft(activeConversation?.sessionTitle || '');
                        setHeaderRenaming(true);
                      }}
                    >
                      <Pencil size={12.5} />
                    </button>
                    <button
                      type="button"
                      className="k-icon-btn"
                      title={`复制当前 ${PROVIDER_META[screen.provider]?.short ?? screen.provider} Session ID`}
                      onClick={() => void handleCopyActiveSessionId()}
                    >
                      {headerCopiedId ? (
                        <Check size={12.5} style={{ color: 'var(--success)' }} />
                      ) : (
                        <Copy size={12.5} />
                      )}
                    </button>
                    <button
                      type="button"
                      className="k-icon-btn k-star-btn"
                      aria-pressed={activeThreadStarred}
                      title={activeThreadStarred ? '取消会话加星' : '为当前会话加星'}
                      onClick={() =>
                        void handleToggleSessionStar(screen.sessionId, {
                          sessionId: screen.sessionId,
                          provider: screen.provider,
                          projectId: activeProject?.projectId ?? screen.projectId,
                          projectDisplayName:
                            activeProject?.displayName ??
                            activeConversation?.projectDisplayName ??
                            '',
                          sessionTitle: activeConversation?.sessionTitle || '对话',
                          lastActivity:
                            activeConversation?.lastActivity ?? new Date().toISOString(),
                        })
                      }
                    >
                      <Star size={13} fill={activeThreadStarred ? 'currentColor' : 'none'} />
                    </button>
                  </>
                )}
                {activeProject && (
                  <span className="k-main__subtitle">· {activeProject.displayName}</span>
                )}
              </>
            ) : screen.kind === 'bots' ? (
              <span className="k-main__title" style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <Bot size={15} style={{ color: 'var(--accent)' }} />
                {activeBot ? `数字员工 · ${activeBot.name}` : '数字员工'}
              </span>
            ) : screen.kind === 'settings' ? (
              <span className="k-main__title">设置</span>
            ) : screen.kind === 'usage' ? (
              <span className="k-main__title">用量概览</span>
            ) : (
              <span className="k-main__title">新对话</span>
            )}
          </div>

          <div className="k-main__actions">
            {!wsConnected && (
              <span
                className="k-pill-btn"
                style={{ color: 'var(--warn)', cursor: 'default' }}
                title="WebSocket 实时连接已断开，正在自动重连…"
              >
                <WifiOff size={12.5} /> 重连中…
              </span>
            )}
            {(screen.kind === 'thread' || screen.kind === 'bots') &&
              shouldDisplayPlan(activePlan, activeThreadBusy) && (
                <PlanChip
                  plan={activePlan}
                  isBusy={activeThreadBusy}
                  hasWaitingApproval={threadApprovals.length > 0}
                />
              )}
            {screen.kind === 'thread' && (
              <>
                <button
                  type="button"
                  className="k-pill-btn"
                  title="从当前会话创建独立分叉副本 (Session Fork)"
                  onClick={() => void handleForkSession(screen.sessionId)}
                >
                  <GitFork size={13} /> 分叉
                </button>
                <button
                  type="button"
                  className="k-pill-btn"
                  data-active={sideDrawerOpen ? 'true' : undefined}
                  title="打开旁路小问（不打断主对话）"
                  onClick={() => setSideDrawerOpen((o) => !o)}
                >
                  <MessageSquarePlus size={13} />
                  旁路问{sideQuestions.length > 0 ? ` (${sideQuestions.length})` : ''}
                </button>
                <button
                  type="button"
                  className="k-icon-btn"
                  title="清空上下文 (Clear Context)"
                  onClick={() => void handleClearSessionContext(screen.sessionId)}
                >
                  <Eraser size={13.5} />
                </button>
              </>
            )}
            {otherApprovals.length > 0 && (
              <button
                type="button"
                className="k-pill-btn"
                style={{ color: 'var(--warn)', background: 'color-mix(in srgb, var(--warn) 12%, transparent)' }}
                title="有其他会话正在等待工具审批，点击跳转"
                onClick={() => {
                  const target = otherApprovals[0];
                  const matchedBot = bots.find(
                    (b) =>
                      b.mainSessionId === target.sessionId ||
                      (b.chats ?? []).some((c) => c.sessionId === target.sessionId),
                  );
                  if (matchedBot) {
                    const matchedChat = (matchedBot.chats ?? []).find(
                      (c) => c.sessionId === target.sessionId,
                    );
                    setScreen({
                      kind: 'bots',
                      botId: matchedBot.botId,
                      chatId: matchedChat?.chatId ?? 'main',
                    });
                    return;
                  }
                  const match =
                    recent.find((r) => r.sessionId === target.sessionId) ??
                    pinned.find((p) => p.sessionId === target.sessionId) ??
                    starred.find((s) => s.sessionId === target.sessionId);
                  setScreen({
                    kind: 'thread',
                    sessionId: target.sessionId,
                    projectId: match?.projectId ?? null,
                    provider: match?.provider ?? 'antigravity',
                  });
                }}
              >
                <ShieldAlert size={13} /> 待审批 ({otherApprovals.length})
              </button>
            )}
            {activeProject && screen.kind !== 'settings' && screen.kind !== 'bots' && (
              <>
                <button
                  type="button"
                  className="k-pill-btn"
                  data-active={panelOpen && panelTab === 'files' ? 'true' : undefined}
                  onClick={() => togglePanelTab('files')}
                >
                  <Folder size={13} /> 文件
                </button>
                <button
                  type="button"
                  className="k-pill-btn"
                  data-active={panelOpen && panelTab === 'git' ? 'true' : undefined}
                  onClick={() => togglePanelTab('git')}
                >
                  <GitBranch size={13} /> Git
                </button>
                <button
                  type="button"
                  className="k-pill-btn"
                  data-active={
                    terminalDockMode === 'bottom'
                      ? bottomTerminalOpen
                        ? 'true'
                        : undefined
                      : panelOpen && panelTab === 'terminal'
                        ? 'true'
                        : undefined
                  }
                  onClick={() => togglePanelTab('terminal')}
                >
                  <Terminal size={13} /> 终端
                </button>
              </>
            )}

            {getDesktopIPC()?.toggleAlwaysOnTop && (
              <button
                type="button"
                className="k-icon-btn"
                aria-pressed={alwaysOnTop}
                title={alwaysOnTop ? '取消窗口置顶' : '窗口置顶'}
                onClick={() => {
                  void getDesktopIPC()?.toggleAlwaysOnTop?.().then((v) => setAlwaysOnTop(Boolean(v)));
                }}
              >
                <Pin size={14} fill={alwaysOnTop ? 'currentColor' : 'none'} />
              </button>
            )}
          </div>
        </header>

        {screen.kind === 'settings' ? (
          <SettingsPage section={screen.section} prefs={prefs} onUpdatePrefs={updatePrefs} />
        ) : screen.kind === 'usage' ? (
          <UsageView />
        ) : screen.kind === 'bots' ? (
          <BotsView
            bots={bots}
            selectedBotId={screen.botId ?? null}
            selectedChatId={activeBotChatId}
            activeChatSessionId={activeThreadSessionId}
            createSignal={botCreateSignal}
            projects={projects}
            capabilities={capabilities}
            modelsByProvider={modelsByProvider}
            selectedModel={activeBot ? resolveProviderModel(activeBot.provider, activeBot.model) ?? '' : ''}
            selectedEffort={activeBot ? resolveProviderEffort(activeBot.provider, activeBot.effort) ?? '' : ''}
            permissionMode={permissionMode}
            messages={messages}
            hasMoreMessages={hasMoreMessages}
            totalMessages={totalMessages}
            isLoadingOlder={isLoadingOlderMessages}
            onLoadOlder={handleLoadOlderMessages}
            streamingText={streamingText}
            isThreadLoading={isThreadLoading}
            isThreadBusy={activeThreadBusy}
            pendingApprovals={threadApprovals}
            sendSeq={sendSeq}
            tokenUsage={tokenUsage}
            onSelectBot={(botId, chatId) => setScreen({ kind: 'bots', botId, chatId: chatId ?? 'main' })}
            onRefreshBots={refreshBots}
            onOpenSession={(sessionId, projectId, provider) => {
              setScreen({ kind: 'thread', sessionId, projectId, provider });
              void refreshWorkspace();
            }}
            onSendToBot={(botId, text, attachments, chatId) =>
              void handleSendToBot(botId, text, attachments, chatId)
            }
            onSteerBot={handleSteerBot}
            onAbortBot={handleAbortBot}
            onResetBotSession={(botId) => void handleResetBotSession(botId)}
            onModelMenuOpen={refreshGatewayModels}
            onModelChange={(m) => {
              if (activeBot) setProviderModel(activeBot.provider, m);
            }}
            onEffortChange={(e) => {
              if (activeBot) setProviderEffort(activeBot.provider, e);
            }}
            onPermissionModeChange={setPermissionMode}
            onResolveApproval={handleResolveApproval}
            onNotify={notify}
          />
        ) : screen.kind === 'start' ? (
          <StartScreen
            provider={selectedProvider}
            projects={projects}
            selectedProjectId={selectedProjectId}
            gitBranch={activeGitBranch}
            recent={recent}
            capabilities={capabilities}
            models={modelsByProvider[selectedProvider] ?? []}
            selectedModel={resolveProviderModel(selectedProvider) ?? ''}
            selectedEffort={resolveProviderEffort(selectedProvider) ?? ''}
            permissionMode={permissionMode}
            isCreating={isCreatingSession}
            onProviderChange={(p) => {
              setSelectedProvider(p);
              updatePrefs({ defaultProvider: p });
            }}
            onProjectChange={(id) => setSelectedProjectId(id)}
            onModelMenuOpen={refreshGatewayModels}
            onModelChange={(m) => setProviderModel(selectedProvider, m)}
            onEffortChange={(e) => setProviderEffort(selectedProvider, e)}
            onPermissionModeChange={setPermissionMode}
            onStartWithMessage={(t, atts) => void handleStartWithMessage(t, atts)}
            onSelectSession={(item) =>
              setScreen({
                kind: 'thread',
                sessionId: item.sessionId,
                projectId: item.projectId,
                provider: item.provider,
              })
            }
          />
        ) : (
          <>
            <ThreadView
              sessionId={screen.sessionId}
              projectId={activeProject?.projectId ?? null}
              projectPath={activeProject?.fullPath ?? null}
              sendSeq={sendSeq}
              messages={messages}
              hasMoreMessages={hasMoreMessages}
              totalMessages={totalMessages}
              isLoadingOlder={isLoadingOlderMessages}
              onLoadOlder={handleLoadOlderMessages}
              streamingText={streamingText}
              streamingMetrics={streamingMetrics}
              pendingApprovals={threadApprovals}
              workingChanges={workingChanges}
              sideQuestions={sideQuestions}
              sideDrawerOpen={sideDrawerOpen}
              isBusy={activeThreadBusy}
              isLoading={isThreadLoading}
              onResolveApproval={(requestId, allow, rememberEntry) => {
                socketRef.current?.resolveApproval(requestId, allow, rememberEntry);
                setApprovals((prev) => prev.filter((a) => a.requestId !== requestId));
              }}
              onForkFromMessage={(anchorId) => void handleForkSession(screen.sessionId, anchorId)}
              onEditMessage={handleEditAndResend}
              onAskSideQuestion={handleAskSideQuestion}
              onDismissSideQuestion={(id) => void handleDismissSideQuestion(id)}
              onCloseSideDrawer={() => setSideDrawerOpen(false)}
              onReviewChanges={() => {
                setPanelTab('git');
                setPanelOpen(true);
              }}
              onRefreshChanges={refreshWorkingChanges}
              onNotify={notify}
            />
            <div className="k-composer-wrap">
              <LivePlanDock
                sessionId={screen.sessionId}
                plan={activePlan}
                isBusy={activeThreadBusy}
                hasWaitingApproval={threadApprovals.length > 0}
              />
              <Composer
                draftKey={`thread:${screen.sessionId}`}
                provider={screen.provider}
                canChangeProvider={false}
                projects={projects}
                recentProjectIds={Array.from(
                  new Set(recent.map((r) => r.projectId).filter((id): id is string => Boolean(id))),
                )}
                selectedProjectId={activeProject?.projectId ?? null}
                canChangeProject
                projectSwitchHint="选择最近项目开启新对话"
                gitBranch={activeGitBranch}
                capabilities={capabilities}
                models={modelsByProvider[screen.provider] ?? []}
                selectedModel={resolveProviderModel(screen.provider) ?? ''}
                selectedEffort={resolveProviderEffort(screen.provider) ?? ''}
                permissionMode={permissionMode}
                isBusy={activeThreadBusy}
                tokenUsage={tokenUsage}
                streamingSpeed={activeThreadBusy ? streamingMetrics.tokensPerSec : null}
                tightestUsage={tightestUsageByProvider[screen.provider] ?? null}
                queuedMessages={activeThreadQueue}
                notices={activeThreadNotices}
                placeholder="继续输入指令..."
                onProviderChange={() => {}}
                onProjectChange={(pid) => {
                  setSelectedProjectId(pid);
                  setScreen({ kind: 'start', projectId: pid });
                }}
                onModelMenuOpen={refreshGatewayModels}
                onModelChange={(m) => setProviderModel(screen.provider, m)}
                onEffortChange={(e) => setProviderEffort(screen.provider, e)}
                onPermissionModeChange={setPermissionMode}
                onSend={handleSendInThread}
                onSteer={handleSteerInThread}
                onQueueMessage={handleQueueInThread}
                onRemoveQueued={handleRemoveQueuedInThread}
                onEditQueued={handleEditQueuedInThread}
                onSendQueuedNow={handleSendQueuedNowInThread}
                onOpenUsage={() => setScreen({ kind: 'usage' })}
                onAbort={() => socketRef.current?.abort(screen.sessionId)}
              />
            </div>
          </>
        )}

        {terminalDockMode === 'bottom' && bottomTerminalOpen && activeProject && screen.kind !== 'settings' && (
          <div className="k-bottom-dock" style={{ height: bottomTerminalHeight }}>
            <div
              className="k-bottom-dock__resizer"
              title="拖拽调整底部终端高度"
              onPointerDown={handleBottomDockResizeStart}
            />
            <SidePanelTerminal
              projectPath={activeProject.fullPath}
              isDark={isDark}
              docked="bottom"
              onToggleDock={() => {
                setTerminalDockMode('side');
                setBottomTerminalOpen(false);
                setPanelTab('terminal');
                setPanelOpen(true);
              }}
              onCloseDock={() => setBottomTerminalOpen(false)}
            />
          </div>
        )}
      </main>

      <SidePanel
        open={panelOpen}
        tab={panelTab}
        project={activeProject}
        isDark={isDark}
        onChangeTab={setPanelTab}
        onClose={() => setPanelOpen(false)}
        onResizeStart={handlePanelResizeStart}
        onToggleTerminalDock={() => {
          setTerminalDockMode('bottom');
          setBottomTerminalOpen(true);
          if (panelTab === 'terminal') setPanelOpen(false);
        }}
        onNotify={notify}
        onBranchChanged={(branch) => {
          if (activeProject?.projectId) {
            setBranchByProjectId((prev) => ({ ...prev, [activeProject.projectId]: branch }));
          }
        }}
      />

      <CommandPalette
        open={paletteOpen}
        recent={recent}
        starred={starred}
        projects={projects}
        isDark={isDark}
        activePaletteId={isDark ? prefs.darkPalette : prefs.lightPalette}
        onClose={() => setPaletteOpen(false)}
        onSelectSession={(item) =>
          setScreen({
            kind: 'thread',
            sessionId: item.sessionId,
            projectId: item.projectId,
            provider: item.provider,
          })
        }
        onNewChat={(projectId) => {
          if (projectId) setSelectedProjectId(projectId);
          setScreen({ kind: 'start', projectId: projectId ?? selectedProjectId });
        }}
        onOpenStarred={() => {
          setSidebarCollapsed(false);
          updatePrefs({ sidebarView: 'starred' });
        }}
        onOpenSettings={() => {
          setScreen((cur) => {
            if (cur.kind !== 'settings') setPrevNonSettingsScreen(cur);
            return { kind: 'settings', section: 'appearance' };
          });
        }}
        onOpenUsage={() => setScreen({ kind: 'usage' })}
        onOpenPairing={() => setScreen({ kind: 'settings', section: 'pairing' })}
        onToggleTheme={() => updatePrefs({ theme: isDark ? 'light' : 'dark' })}
        onSelectPalette={(scheme, id) => {
          if (scheme === 'dark') {
            updatePrefs({ theme: 'dark', darkPalette: id as DesktopPrefs['darkPalette'] });
          } else {
            updatePrefs({ theme: 'light', lightPalette: id as DesktopPrefs['lightPalette'] });
          }
        }}
        onStepZoom={stepZoom}
      />

      {toast && <div className="k-toast">{toast}</div>}
    </div>
  );
}
