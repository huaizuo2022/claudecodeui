import {
  Bot,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  FolderPlus,
  GitBranch,
  GitMerge,
  GitPullRequest,
  HelpCircle,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Save,
  Send,
  Settings2,
  Shield,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import {
  BOT_AVATAR_PALETTES,
  BOT_AVATAR_PRESETS,
  BotAvatar,
} from '@desktop/components/BotAvatar';
import { Composer, type ComposerAttachment } from '@desktop/components/Composer';
import { LivePlanDock } from '@desktop/components/PlanChip';
import { ProviderBadge } from '@desktop/components/ProviderBadge';
import { ThreadView } from '@desktop/components/ThreadView';
import { bridgeApi } from '@desktop/lib/bridgeApi';
import { extractSessionPlan } from '@desktop/lib/planState';
import { PROVIDER_META, formatRelativeAge } from '@desktop/lib/prefs';
import type {
  BotAccessRequest,
  BotChannelsConfig,
  BotCustomMcpServer,
  BotGrantLevel,
  BotLimits,
  BotProjectGrant,
  BotRecord,
  BotRoutine,
  BotRoutineReportPolicy,
  BotRoutineScheduleKind,
  BotTargetProject,
  BotWorkRun,
  BotWorkVisibility,
  NormalizedMessage,
  PendingApproval,
  ProjectRecord,
  ProviderCapability,
  ProviderId,
  ProviderModelOption,
  TokenUsageSnapshot,
} from '@desktop/lib/types';

type DrawerTab = 'tasks' | 'memory' | 'routines' | 'channels' | 'brain';

const WORKSPACE_ONLY_SENTINEL = '__BOT_WORKSPACE__';

const GRANT_LEVELS: Array<{ value: BotGrantLevel; label: string; desc: string }> = [
  { value: 'read', label: '只读 (read)', desc: '仅阅读与分析，禁止改代码' },
  { value: 'write', label: '读写 (write)', desc: '允许读写文件（隔离分支）' },
  { value: 'commands', label: '命令 (commands)', desc: '读写 + 执行测试/构建命令' },
  { value: 'full', label: '全权 (full)', desc: '无审批障碍自动执行' },
];

const PROVIDERS: ProviderId[] = ['antigravity', 'claude', 'codex', 'opencode', 'cursor'];

function shortProjectName(fullPath: string | null | undefined, projects: ProjectRecord[]): string {
  if (!fullPath) return 'Bot 独立空间';
  const matched = projects.find((p) => p.fullPath === fullPath);
  if (matched) return matched.displayName;
  const parts = fullPath.split('/').filter(Boolean);
  return parts[parts.length - 1] || fullPath;
}

function workStatusMeta(status: BotWorkRun['status']): { label: string; tone: string } {
  switch (status) {
    case 'queued':
      return { label: '排队中', tone: 'muted' };
    case 'running':
      return { label: '运行中', tone: 'running' };
    case 'awaiting_approval':
      return { label: '待批复', tone: 'delivered' };
    case 'delivered':
      return { label: '待验收', tone: 'delivered' };
    case 'merged':
      return { label: '已合并', tone: 'merged' };
    case 'discarded':
      return { label: '已丢弃', tone: 'muted' };
    case 'cancelled':
      return { label: '已终止', tone: 'muted' };
    case 'failed':
      return { label: '失败', tone: 'failed' };
    default:
      return { label: status, tone: 'muted' };
  }
}

function sourceKindLabel(kind: BotWorkRun['sourceKind']): string | null {
  switch (kind) {
    case 'handoff':
      return '工单协同';
    case 'routine':
      return '定时值守';
    case 'webhook':
      return 'Webhook';
    case 'channel':
      return '外部渠道';
    default:
      return null;
  }
}

function isRealProject(p: ProjectRecord): boolean {
  return !p.fullPath.includes('/.cloudcli/bots/') && !p.fullPath.endsWith('/.cloudcli/bots');
}

function cleanGrantPathInput(raw: string): string {
  let cleaned = raw.trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

function isValidGrantPathInput(p: string): boolean {
  return p.startsWith('/') || p === '~' || p.startsWith('~/');
}

function parseOptionalInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function BotsView({
  bots,
  selectedBotId,
  selectedChatId = 'main',
  activeChatSessionId = null,
  createSignal = 0,
  projects,
  capabilities,
  modelsByProvider,
  selectedModel,
  selectedEffort,
  permissionMode,
  messages,
  hasMoreMessages = false,
  totalMessages = 0,
  isLoadingOlder = false,
  onLoadOlder,
  streamingText,
  isThreadLoading,
  isThreadBusy,
  pendingApprovals,
  sendSeq,
  tokenUsage,
  onSelectBot,
  onRefreshBots,
  onOpenSession,
  onSendToBot,
  onSteerBot,
  onAbortBot,
  onResetBotSession,
  onModelMenuOpen,
  onModelChange,
  onEffortChange,
  onPermissionModeChange,
  onResolveApproval,
  onNotify,
}: {
  bots: BotRecord[];
  selectedBotId: string | null;
  selectedChatId?: string;
  activeChatSessionId?: string | null;
  createSignal?: number;
  projects: ProjectRecord[];
  capabilities: ProviderCapability[];
  modelsByProvider: Partial<Record<ProviderId, ProviderModelOption[]>>;
  selectedModel: string;
  selectedEffort: string;
  permissionMode: string;
  messages: NormalizedMessage[];
  hasMoreMessages?: boolean;
  totalMessages?: number;
  isLoadingOlder?: boolean;
  onLoadOlder?: () => Promise<boolean> | void;
  streamingText: string;
  isThreadLoading: boolean;
  isThreadBusy: boolean;
  pendingApprovals: PendingApproval[];
  sendSeq: number;
  tokenUsage: TokenUsageSnapshot | null;
  onSelectBot: (botId: string | null, chatId?: string) => void;
  onRefreshBots: () => Promise<void> | void;
  onOpenSession: (sessionId: string, projectId: string | null, provider: ProviderId) => void;
  onSendToBot: (botId: string, text: string, attachments: ComposerAttachment[], chatId?: string) => void;
  onSteerBot: (text: string, attachments: ComposerAttachment[]) => void;
  onAbortBot: () => void;
  onResetBotSession: (botId: string) => void;
  onModelMenuOpen: () => void;
  onModelChange: (model: string) => void;
  onEffortChange: (effort: string) => void;
  onPermissionModeChange: (mode: string) => void;
  onResolveApproval: (requestId: string, allow: boolean, rememberEntry?: unknown) => void;
  onNotify: (message: string) => void;
}) {
  const realProjects = useMemo(() => projects.filter(isRealProject), [projects]);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const selectedBot = useMemo(
    () => bots.find((b) => b.botId === selectedBotId) ?? bots[0] ?? null,
    [bots, selectedBotId],
  );

  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('tasks');
  const [createOpen, setCreateOpen] = useState(false);

  // Discovered local targets from GET /api/bots/:botId/targets
  const [discoveredTargets, setDiscoveredTargets] = useState<BotTargetProject[]>([]);

  // Multi-chat topic state
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [newChatTitle, setNewChatTitle] = useState('');
  const [openingChat, setOpeningChat] = useState(false);

  // Inline Access & Escalation Card UI state
  const [cardLevelById, setCardLevelById] = useState<Record<string, BotGrantLevel>>({});
  const [cardAnswerById, setCardAnswerById] = useState<Record<string, string>>({});
  const [resolvingCardId, setResolvingCardId] = useState<string | null>(null);

  // Create Bot modal state
  const [newName, setNewName] = useState('');
  const [newHandle, setNewHandle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPreset, setNewPreset] = useState('fox');
  const [newPalette, setNewPalette] = useState('amber');
  const [newProvider, setNewProvider] = useState<ProviderId>('antigravity');
  const [newGrants, setNewGrants] = useState<BotProjectGrant[]>([]);
  const [newGrantSearch, setNewGrantSearch] = useState('');
  const [newRole, setNewRole] = useState('');
  const [creating, setCreating] = useState(false);

  // Brain, Tools, Limits & Settings editor state
  const [roleDraft, setRoleDraft] = useState('');
  const [editName, setEditName] = useState('');
  const [editHandle, setEditHandle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editPreset, setEditPreset] = useState('fox');
  const [editPalette, setEditPalette] = useState('amber');
  const [editProvider, setEditProvider] = useState<ProviderId>('antigravity');
  const [editGrants, setEditGrants] = useState<BotProjectGrant[]>([]);
  const [grantPickPath, setGrantPickPath] = useState('');
  const [customGrantPath, setCustomGrantPath] = useState('');
  const [grantPickLevel, setGrantPickLevel] = useState<BotGrantLevel>('commands');
  const [ownSkillsText, setOwnSkillsText] = useState('');
  const [useInstalledTools, setUseInstalledTools] = useState(true);
  const [ownMcpServers, setOwnMcpServers] = useState<BotCustomMcpServer[]>([]);
  const [mcpDraftName, setMcpDraftName] = useState('');
  const [mcpDraftTransport, setMcpDraftTransport] = useState<'http' | 'stdio'>('http');
  const [mcpDraftTarget, setMcpDraftTarget] = useState('');
  const [mcpDraftArgs, setMcpDraftArgs] = useState('');
  const [limitMaxConcurrent, setLimitMaxConcurrent] = useState('');
  const [limitMaxDaily, setLimitMaxDaily] = useState('');
  const [limitTimeMinutes, setLimitTimeMinutes] = useState('');
  const [limitMaxUnattended, setLimitMaxUnattended] = useState('');
  const [savingBrain, setSavingBrain] = useState(false);
  const [deletingBot, setDeletingBot] = useState(false);

  // Channels editor state (P2)
  const [feishuEnabled, setFeishuEnabled] = useState(false);
  const [feishuWebhookUrl, setFeishuWebhookUrl] = useState('');
  const [feishuSignSecret, setFeishuSignSecret] = useState('');
  const [feishuVerifyToken, setFeishuVerifyToken] = useState('');
  const [tgEnabled, setTgEnabled] = useState(false);
  const [tgBotToken, setTgBotToken] = useState('');
  const [tgDefaultChatId, setTgDefaultChatId] = useState('');
  const [tgAllowedChats, setTgAllowedChats] = useState('');
  const [tgPollInbound, setTgPollInbound] = useState(false);
  const [whEnabled, setWhEnabled] = useState(false);
  const [whSecretToken, setWhSecretToken] = useState('');
  const [whOutboundUrl, setWhOutboundUrl] = useState('');
  const [whGrantCeiling, setWhGrantCeiling] = useState<BotGrantLevel>('commands');
  const [savingChannels, setSavingChannels] = useState(false);
  const [testingChannel, setTestingChannel] = useState<string | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  // Routines editor state (P2)
  const [showCreateRoutine, setShowCreateRoutine] = useState(false);
  const [routineName, setRoutineName] = useState('');
  const [routinePrompt, setRoutinePrompt] = useState('');
  const [routineProjectPath, setRoutineProjectPath] = useState(WORKSPACE_ONLY_SENTINEL);
  const [routineScheduleKind, setRoutineScheduleKind] = useState<BotRoutineScheduleKind>('interval');
  const [routineIntervalMin, setRoutineIntervalMin] = useState('60');
  const [routineDailyTime, setRoutineDailyTime] = useState('09:00');
  const [routineReportPolicy, setRoutineReportPolicy] = useState<BotRoutineReportPolicy>('always');
  const [routineNotifyChannel, setRoutineNotifyChannel] = useState('');
  const [creatingRoutine, setCreatingRoutine] = useState(false);
  const [runningRoutineId, setRunningRoutineId] = useState<string | null>(null);

  // Notes state
  const [selectedNoteName, setSelectedNoteName] = useState<string | null>(null);
  const [noteNameDraft, setNoteNameDraft] = useState('');
  const [noteContentDraft, setNoteContentDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [undoingNote, setUndoingNote] = useState(false);

  // Manual work dispatch & supervision state
  const [showManualDispatch, setShowManualDispatch] = useState(false);
  const [workProjectPath, setWorkProjectPath] = useState(WORKSPACE_ONLY_SENTINEL);
  const [workProvider, setWorkProvider] = useState<string>('');
  const [workAfterId, setWorkAfterId] = useState<string>('');
  const [workVisibility, setWorkVisibility] = useState<BotWorkVisibility>('bot_private');
  const [workTitle, setWorkTitle] = useState('');
  const [workPrompt, setWorkPrompt] = useState('');
  const [workUseWorktree, setWorkUseWorktree] = useState(true);
  const [dispatching, setDispatching] = useState(false);
  const [followUpWorkId, setFollowUpWorkId] = useState<string | null>(null);
  const [followUpText, setFollowUpText] = useState('');
  const [followUpInterrupt, setFollowUpInterrupt] = useState(false);
  const [sendingFollowUp, setSendingFollowUp] = useState(false);

  // Diff viewer & delivery state
  const [diffModal, setDiffModal] = useState<{
    work: BotWorkRun;
    status: string;
    diff: string;
    branchName: string | null;
  } | null>(null);
  const [resolvingWorkId, setResolvingWorkId] = useState<string | null>(null);

  // Handoff state
  const [handoffTargetId, setHandoffTargetId] = useState('');
  const [handoffTitle, setHandoffTitle] = useState('');
  const [handoffBrief, setHandoffBrief] = useState('');
  const [handingOff, setHandingOff] = useState(false);

  // Load live targets for selectedBot
  useEffect(() => {
    if (!selectedBot) {
      setDiscoveredTargets([]);
      return;
    }
    let cancelled = false;
    void bridgeApi
      .getBotTargets(selectedBot.botId)
      .then((res) => {
        if (!cancelled) setDiscoveredTargets(res.projects ?? []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedBot?.botId, selectedBot?.grants]);

  // Sync editor fields when selectedBot changes
  useEffect(() => {
    if (!selectedBot) return;
    setRoleDraft(selectedBot.roleMarkdown || '');
    setEditName(selectedBot.name);
    setEditHandle(selectedBot.handle || '');
    setEditDesc(selectedBot.description || '');
    setEditPreset(selectedBot.avatarPreset || 'fox');
    setEditPalette(selectedBot.avatarPalette || 'amber');
    setEditProvider(selectedBot.provider || 'antigravity');
    setEditGrants(selectedBot.grants ?? []);
    setGrantPickPath('');
    setCustomGrantPath('');

    const tools = selectedBot.tools ?? {};
    setOwnSkillsText((tools.ownSkills ?? []).join(', '));
    setUseInstalledTools(tools.useInstalledTools !== false);
    setOwnMcpServers(tools.ownMcpServers ?? []);

    const limits = selectedBot.limits ?? {};
    setLimitMaxConcurrent(limits.maxConcurrent ? String(limits.maxConcurrent) : '');
    setLimitMaxDaily(limits.maxDaily ? String(limits.maxDaily) : '');
    setLimitTimeMinutes(limits.timeLimitMinutes ? String(limits.timeLimitMinutes) : '');
    setLimitMaxUnattended(limits.maxUnattendedRounds ? String(limits.maxUnattendedRounds) : '');

    const channels = selectedBot.channels ?? {};
    setFeishuEnabled(Boolean(channels.feishu?.enabled));
    setFeishuWebhookUrl(channels.feishu?.webhookUrl ?? '');
    setFeishuSignSecret(channels.feishu?.signSecret ?? '');
    setFeishuVerifyToken(channels.feishu?.verificationToken ?? '');
    setTgEnabled(Boolean(channels.telegram?.enabled));
    setTgBotToken(channels.telegram?.botToken ?? '');
    setTgDefaultChatId(channels.telegram?.defaultChatId ?? '');
    setTgAllowedChats((channels.telegram?.allowedChatIds ?? []).join(', '));
    setTgPollInbound(Boolean(channels.telegram?.pollInbound));
    setWhEnabled(Boolean(channels.webhook?.enabled));
    setWhSecretToken(channels.webhook?.secretToken ?? '');
    setWhOutboundUrl(channels.webhook?.outboundUrl ?? '');
    setWhGrantCeiling(channels.webhook?.grantCeiling ?? 'commands');

    const defaultTarget = selectedBot.grants?.[0]?.projectPath ?? WORKSPACE_ONLY_SENTINEL;
    setWorkProjectPath(defaultTarget);
    setRoutineProjectPath(defaultTarget);

    const firstNote = selectedBot.notes?.[0];
    if (firstNote) {
      setSelectedNoteName(firstNote.name);
      setNoteNameDraft(firstNote.name);
      setNoteContentDraft(firstNote.content);
    } else {
      setSelectedNoteName(null);
      setNoteNameDraft('');
      setNoteContentDraft('');
    }
  }, [selectedBot?.botId]);

  const selectedBotGrantsKey = useMemo(
    () => JSON.stringify(selectedBot?.grants ?? []),
    [selectedBot?.grants],
  );

  // Keep grant list aligned with server truth after refreshes when not mid-save
  useEffect(() => {
    if (!selectedBot || savingBrain) return;
    setEditGrants(selectedBot.grants ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBot?.botId, selectedBotGrantsKey]);

  // Keep note preview fresh when Bot writes a note via MCP while drawer is open
  useEffect(() => {
    if (!selectedBot) return;
    if (selectedNoteName) {
      const updated = selectedBot.notes.find((n) => n.name === selectedNoteName);
      if (updated && !savingNote && updated.content !== noteContentDraft) {
        setNoteContentDraft(updated.content);
      }
    } else if (selectedBot.notes.length > 0 && !noteNameDraft) {
      setSelectedNoteName(selectedBot.notes[0].name);
      setNoteNameDraft(selectedBot.notes[0].name);
      setNoteContentDraft(selectedBot.notes[0].content);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBot?.notes]);

  const selectedNoteEntry = useMemo(
    () => selectedBot?.notes.find((n) => n.name === selectedNoteName) ?? null,
    [selectedBot?.notes, selectedNoteName],
  );

  const activeChats = useMemo(() => {
    if (!selectedBot) return [];
    const list = (selectedBot.chats ?? []).filter((c) => !c.archived);
    if (list.length > 0) return list;
    return [
      {
        chatId: 'main',
        kind: 'main' as const,
        sessionId: selectedBot.mainSessionId,
        title: '主对话',
        archived: false,
        createdAt: selectedBot.createdAt,
        updatedAt: selectedBot.updatedAt,
      },
    ];
  }, [selectedBot]);

  const currentChat = useMemo(
    () =>
      activeChats.find((c) => c.chatId === selectedChatId) ??
      activeChats.find((c) => c.chatId === 'main') ??
      activeChats[0] ??
      null,
    [activeChats, selectedChatId],
  );

  const effectiveChatSessionId =
    activeChatSessionId ??
    (currentChat?.chatId === 'main'
      ? currentChat?.sessionId ?? selectedBot?.mainSessionId ?? null
      : currentChat?.sessionId ?? null);

  const pendingAccessRequests = useMemo(
    () => (selectedBot?.accessRequests ?? []).filter((r) => r.status === 'pending'),
    [selectedBot?.accessRequests],
  );

  const runningWorks = useMemo(
    () =>
      (selectedBot?.workRuns ?? []).filter(
        (w) => w.status === 'running' || w.status === 'queued' || w.status === 'awaiting_approval',
      ),
    [selectedBot],
  );

  const deliveredWorks = useMemo(
    () => (selectedBot?.workRuns ?? []).filter((w) => w.status === 'delivered'),
    [selectedBot],
  );

  const activeRoutines = useMemo(
    () => (selectedBot?.routines ?? []).filter((r) => r.enabled),
    [selectedBot?.routines],
  );

  const allTargetOptions = useMemo(() => {
    const map = new Map<string, { path: string; label: string; granted: boolean; level: string | null }>();
    for (const g of selectedBot?.grants ?? []) {
      map.set(g.projectPath, {
        path: g.projectPath,
        label: shortProjectName(g.projectPath, realProjects),
        granted: true,
        level: g.level,
      });
    }
    for (const t of discoveredTargets) {
      if (!map.has(t.projectPath)) {
        map.set(t.projectPath, {
          path: t.projectPath,
          label: t.displayName || shortProjectName(t.projectPath, realProjects),
          granted: t.granted,
          level: t.grantLevel ?? t.onceGrantLevel,
        });
      }
    }
    for (const p of realProjects) {
      if (!map.has(p.fullPath)) {
        map.set(p.fullPath, {
          path: p.fullPath,
          label: p.displayName,
          granted: false,
          level: null,
        });
      }
    }
    return [...map.values()];
  }, [selectedBot?.grants, discoveredTargets, realProjects]);

  const handleOpenCreate = () => {
    setNewName('');
    setNewHandle('');
    setNewDesc('');
    setNewPreset(BOT_AVATAR_PRESETS[bots.length % BOT_AVATAR_PRESETS.length].id);
    setNewPalette(BOT_AVATAR_PALETTES[bots.length % BOT_AVATAR_PALETTES.length].id);
    setNewProvider('antigravity');
    setNewGrants(
      realProjects[0] ? [{ projectPath: realProjects[0].fullPath, level: 'commands' }] : [],
    );
    setNewGrantSearch('');
    setNewRole('');
    setCreateOpen(true);
  };

  useEffect(() => {
    if (createSignal > 0) {
      handleOpenCreate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createSignal]);

  const handleCreateBot = async () => {
    const name = newName.trim();
    if (!name) {
      onNotify('请先输入 Bot 名称');
      return;
    }
    setCreating(true);
    try {
      const created = await bridgeApi.createBot({
        name,
        handle: newHandle.trim() || undefined,
        description: newDesc.trim(),
        avatarPreset: newPreset,
        avatarPalette: newPalette,
        provider: newProvider,
        grants: newGrants,
        roleMarkdown: newRole.trim() || undefined,
      });
      await onRefreshBots();
      onSelectBot(created.botId, 'main');
      setCreateOpen(false);
      onNotify(`已创建数字员工「${created.name}」，现在可以直接在对话框里给它派活`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '创建 Bot 失败');
    } finally {
      setCreating(false);
    }
  };

  const handleExportBot = async () => {
    if (!selectedBot) return;
    try {
      const pkg = await bridgeApi.exportBotPackage(selectedBot.botId);
      const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${selectedBot.handle || selectedBot.name || 'airhelm-bot'}.bot.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      onNotify(`已导出「${selectedBot.name}」配置包（密钥字段已自动脱敏）`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '导出 Bot 失败');
    }
  };

  const handleImportBotFile = async (file: File) => {
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as unknown;
      const imported = await bridgeApi.importBotPackage(parsed);
      await onRefreshBots();
      onSelectBot(imported.botId, 'main');
      onNotify(`已导入数字员工「${imported.name}」(@${imported.handle ?? imported.botId})`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '导入 Bot 配置包失败');
    }
  };

  const handleOpenNewChat = async () => {
    if (!selectedBot) return;
    const title = newChatTitle.trim() || `并行话题 ${(selectedBot.chats?.length ?? 1)}`;
    setOpeningChat(true);
    try {
      const chat = await bridgeApi.openBotChat(selectedBot.botId, { title });
      setNewChatTitle('');
      setNewChatOpen(false);
      await onRefreshBots();
      onSelectBot(selectedBot.botId, chat.chatId);
      onNotify(`已开启并行话题「${chat.title}」（共享记忆与授权，独立上下文不串台）`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '开启并行话题失败');
    } finally {
      setOpeningChat(false);
    }
  };

  const handleCloseTopicChat = async (chatId: string, title: string) => {
    if (!selectedBot || chatId === 'main') return;
    try {
      await bridgeApi.archiveBotChat(selectedBot.botId, chatId);
      if (selectedChatId === chatId) {
        onSelectBot(selectedBot.botId, 'main');
      }
      await onRefreshBots();
      onNotify(`已关闭话题「${title}」`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '关闭话题失败');
    }
  };

  const handleResolveCard = async (
    req: BotAccessRequest,
    action: 'once' | 'grant' | 'register' | 'answer' | 'deny',
  ) => {
    if (!selectedBot) return;
    const answerText = (cardAnswerById[req.requestId] ?? '').trim();
    if (action === 'answer' && !answerText) {
      onNotify('请先输入批复回复内容');
      return;
    }
    setResolvingCardId(req.requestId);
    try {
      const level = cardLevelById[req.requestId] ?? req.requestedLevel;
      const res = await bridgeApi.resolveBotAccessRequest(selectedBot.botId, req.requestId, {
        action,
        level,
        answerText: answerText || undefined,
      });
      setCardAnswerById((prev) => {
        const next = { ...prev };
        delete next[req.requestId];
        return next;
      });
      await onRefreshBots();
      if (res.launchedWork) {
        onNotify(`已授权并自动启动挂起任务「${res.launchedWork.title}」`);
      } else if (action === 'once') {
        onNotify('已授予单次访问权限（执行完自动失效）');
      } else if (action === 'grant' || action === 'register') {
        onNotify('已加入长期项目授权矩阵');
      } else if (action === 'answer') {
        onNotify('已向后台子任务发送批复并恢复执行');
      } else {
        onNotify('已拒绝该请求');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '处理卡片失败');
    } finally {
      setResolvingCardId(null);
    }
  };

  const persistGrants = async (
    nextGrants: BotProjectGrant[],
    successMessage: string,
  ): Promise<boolean> => {
    if (!selectedBot) return false;
    const prevGrants = editGrants;
    setEditGrants(nextGrants);
    setSavingBrain(true);
    try {
      const updated = await bridgeApi.updateBot(selectedBot.botId, { grants: nextGrants });
      setEditGrants(updated.grants ?? []);
      await onRefreshBots();
      onNotify(successMessage);
      return true;
    } catch (err) {
      setEditGrants(prevGrants);
      onNotify(err instanceof Error ? err.message : '保存项目授权失败');
      return false;
    } finally {
      setSavingBrain(false);
    }
  };

  const handleAddCustomMcp = () => {
    const name = mcpDraftName.trim();
    const target = mcpDraftTarget.trim();
    if (!name || !target) {
      onNotify('请填写 MCP 名称及 URL 或启动命令');
      return;
    }
    const entry: BotCustomMcpServer =
      mcpDraftTransport === 'http'
        ? { name, transport: 'http', url: target, enabled: true }
        : {
            name,
            transport: 'stdio',
            command: target,
            args: mcpDraftArgs
              .split(/\s+/)
              .map((s) => s.trim())
              .filter(Boolean),
            enabled: true,
          };
    setOwnMcpServers((prev) => [...prev.filter((s) => s.name !== name), entry]);
    setMcpDraftName('');
    setMcpDraftTarget('');
    setMcpDraftArgs('');
  };

  const handleSaveBrainAndSettings = async () => {
    if (!selectedBot) return;
    let grantsToSave = editGrants;
    const pendingRaw = customGrantPath.trim() || grantPickPath.trim();
    if (pendingRaw) {
      const pendingPath = cleanGrantPathInput(pendingRaw);
      if (!isValidGrantPathInput(pendingPath)) {
        onNotify('项目目录必须是以 / 或 ~/ 开头的绝对路径（如 /Users/...）');
        return;
      }
      grantsToSave = [
        ...editGrants.filter((g) => g.projectPath !== pendingPath),
        { projectPath: pendingPath, level: grantPickLevel },
      ];
    }

    const ownSkills = ownSkillsText
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const limitsPayload: BotLimits = {
      maxConcurrent: parseOptionalInt(limitMaxConcurrent),
      maxDaily: parseOptionalInt(limitMaxDaily),
      timeLimitMinutes: parseOptionalInt(limitTimeMinutes),
      maxUnattendedRounds: parseOptionalInt(limitMaxUnattended),
    };

    setSavingBrain(true);
    try {
      const updated = await bridgeApi.updateBot(selectedBot.botId, {
        name: editName.trim() || selectedBot.name,
        handle: editHandle.trim() || null,
        description: editDesc.trim(),
        avatarPreset: editPreset,
        avatarPalette: editPalette,
        provider: editProvider,
        grants: grantsToSave,
        tools: {
          ownSkills,
          ownMcpServers,
          useInstalledTools,
        },
        limits: limitsPayload,
        roleMarkdown: roleDraft,
      });
      setEditGrants(updated.grants ?? []);
      setEditHandle(updated.handle || '');
      setGrantPickPath('');
      setCustomGrantPath('');
      await onRefreshBots();
      onNotify('已保存角色大脑、专属工具、安全限额与项目授权（下轮对话自动生效）');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存设置失败');
    } finally {
      setSavingBrain(false);
    }
  };

  const handleSaveChannels = async () => {
    if (!selectedBot) return;
    const channelsPayload: BotChannelsConfig = {
      feishu: {
        enabled: feishuEnabled,
        webhookUrl: feishuWebhookUrl.trim() || undefined,
        signSecret: feishuSignSecret.trim() || undefined,
        verificationToken: feishuVerifyToken.trim() || undefined,
      },
      telegram: {
        enabled: tgEnabled,
        botToken: tgBotToken.trim() || undefined,
        defaultChatId: tgDefaultChatId.trim() || undefined,
        allowedChatIds: tgAllowedChats
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean),
        pollInbound: tgPollInbound,
      },
      webhook: {
        enabled: whEnabled,
        secretToken: whSecretToken.trim() || undefined,
        outboundUrl: whOutboundUrl.trim() || undefined,
        grantCeiling: whGrantCeiling,
      },
    };
    setSavingChannels(true);
    try {
      await bridgeApi.updateBot(selectedBot.botId, { channels: channelsPayload });
      await onRefreshBots();
      onNotify('已保存外部渠道与 Webhook 网关配置');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存渠道配置失败');
    } finally {
      setSavingChannels(false);
    }
  };

  const handleTestChannel = async (channelKey: 'feishu' | 'telegram' | 'webhook') => {
    if (!selectedBot) return;
    setTestingChannel(channelKey);
    try {
      const res = await bridgeApi.sendBotChannelTest(selectedBot.botId, {
        channelKey,
        title: `Airhelm 数字员工「${selectedBot.name}」连通性测试`,
        body: `你好！我是 @${selectedBot.handle || selectedBot.name}，外部渠道消息推送已打通。`,
      });
      onNotify(
        res.ok
          ? `测试消息发送成功 (${res.channelKey} → ${res.targetId || '默认目标'})`
          : `发送未成功 (HTTP ${res.status})`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '测试发送失败，请先点击保存渠道配置');
    } finally {
      setTestingChannel(null);
    }
  };

  const handleCreateRoutine = async () => {
    if (!selectedBot) return;
    if (!routineName.trim() || !routinePrompt.trim()) {
      onNotify('请填写值守名称与定时指令');
      return;
    }
    setCreatingRoutine(true);
    try {
      await bridgeApi.createBotRoutine(selectedBot.botId, {
        name: routineName.trim(),
        prompt: routinePrompt.trim(),
        projectPath:
          routineProjectPath === WORKSPACE_ONLY_SENTINEL ? null : routineProjectPath || null,
        scheduleKind: routineScheduleKind,
        intervalMinutes: Number.parseInt(routineIntervalMin, 10) || 60,
        dailyTime: routineScheduleKind === 'daily' ? routineDailyTime : null,
        reportPolicy: routineReportPolicy,
        notifyChannel: routineNotifyChannel || null,
        enabled: true,
      });
      setRoutineName('');
      setRoutinePrompt('');
      setShowCreateRoutine(false);
      await onRefreshBots();
      onNotify('已创建定时值守任务');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '创建定时值守失败');
    } finally {
      setCreatingRoutine(false);
    }
  };

  const handleToggleRoutine = async (routine: BotRoutine) => {
    if (!selectedBot) return;
    try {
      await bridgeApi.updateBotRoutine(selectedBot.botId, routine.routineId, {
        enabled: !routine.enabled,
      });
      await onRefreshBots();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '切换值守开关失败');
    }
  };

  const handleRunRoutineNow = async (routine: BotRoutine) => {
    if (!selectedBot) return;
    setRunningRoutineId(routine.routineId);
    try {
      await bridgeApi.runBotRoutine(selectedBot.botId, routine.routineId);
      await onRefreshBots();
      onNotify(`已立即触发值守「${routine.name}」`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '触发值守失败');
    } finally {
      setRunningRoutineId(null);
    }
  };

  const handleDeleteRoutine = async (routine: BotRoutine) => {
    if (!selectedBot) return;
    try {
      await bridgeApi.deleteBotRoutine(selectedBot.botId, routine.routineId);
      await onRefreshBots();
      onNotify(`已删除值守「${routine.name}」`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '删除值守失败');
    }
  };

  const handleTogglePause = async () => {
    if (!selectedBot) return;
    try {
      await bridgeApi.updateBot(selectedBot.botId, { paused: !selectedBot.paused });
      await onRefreshBots();
      onNotify(selectedBot.paused ? `已恢复「${selectedBot.name}」` : `已暂停「${selectedBot.name}」`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '切换暂停状态失败');
    }
  };

  const handleDeleteBot = async () => {
    if (!selectedBot) return;
    setDeletingBot(true);
    try {
      await bridgeApi.deleteBot(selectedBot.botId);
      const remaining = bots.filter((b) => b.botId !== selectedBot.botId);
      onSelectBot(remaining[0]?.botId ?? null, 'main');
      await onRefreshBots();
      onNotify(`已删除数字员工「${selectedBot.name}」`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '删除 Bot 失败');
    } finally {
      setDeletingBot(false);
    }
  };

  const handleSaveNote = async () => {
    if (!selectedBot) return;
    const rawName = (noteNameDraft || selectedNoteName || '').trim();
    if (!rawName) {
      onNotify('请输入笔记文件名（如 architecture.md）');
      return;
    }
    setSavingNote(true);
    try {
      const saved = await bridgeApi.saveBotNote(selectedBot.botId, rawName, noteContentDraft);
      setSelectedNoteName(saved.name);
      setNoteNameDraft(saved.name);
      await onRefreshBots();
      onNotify(`已保存笔记 ${saved.name}（已自动生成历史快照，可随时撤销）`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存笔记失败');
    } finally {
      setSavingNote(false);
    }
  };

  const handleUndoNote = async () => {
    if (!selectedBot || !selectedNoteName) return;
    setUndoingNote(true);
    try {
      const res = await bridgeApi.undoBotNote(selectedBot.botId, selectedNoteName);
      if (res.note) {
        setNoteContentDraft(res.note.content);
      } else if (res.deleted) {
        setSelectedNoteName(null);
        setNoteNameDraft('');
        setNoteContentDraft('');
      }
      await onRefreshBots();
      onNotify(res.deleted ? '已撤销新建操作并移除笔记' : `已回滚 ${selectedNoteName} 到上一版本`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '撤销笔记修改失败');
    } finally {
      setUndoingNote(false);
    }
  };

  const handleDeleteNote = async (fileName: string) => {
    if (!selectedBot) return;
    try {
      await bridgeApi.deleteBotNote(selectedBot.botId, fileName);
      if (selectedNoteName === fileName) {
        setSelectedNoteName(null);
        setNoteNameDraft('');
        setNoteContentDraft('');
      }
      await onRefreshBots();
      onNotify(`已删除笔记 ${fileName}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '删除笔记失败');
    }
  };

  const handleDispatchWork = async () => {
    if (!selectedBot) return;
    if (!workPrompt.trim()) {
      onNotify('请输入任务说明');
      return;
    }
    const targetPath =
      workProjectPath === WORKSPACE_ONLY_SENTINEL ? null : workProjectPath.trim() || null;
    setDispatching(true);
    try {
      const res = await bridgeApi.dispatchBotWork(selectedBot.botId, {
        projectPath: targetPath,
        title: workTitle.trim() || workPrompt.trim().slice(0, 40),
        prompt: workPrompt.trim(),
        provider: (workProvider as ProviderId) || undefined,
        useWorktree: Boolean(targetPath) && workUseWorktree,
        afterWorkId: workAfterId || undefined,
        visibility: workVisibility,
        chatSessionId: effectiveChatSessionId,
        askIfUngranted: true,
      });
      setWorkTitle('');
      setWorkPrompt('');
      setWorkAfterId('');
      setShowManualDispatch(false);
      await onRefreshBots();
      if (res.accessRequested || !res.work) {
        onNotify('该目录尚未授权，已在对话上方生成内联授权卡，点击批准即可自动启动');
      } else if (res.work.status === 'queued') {
        onNotify('任务已进入队列（等待前置依赖或并发槽位释放后自动启动）');
      } else {
        onNotify(
          res.work.branchName
            ? `已在隔离分支 ${res.work.branchName} 启动任务，完成后自动唤醒主脑汇报`
            : '已在 Bot 独立工作空间启动后台任务，完成后自动汇报',
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '派发任务失败');
    } finally {
      setDispatching(false);
    }
  };

  const handleSendWorkFollowUp = async (work: BotWorkRun) => {
    if (!selectedBot || !followUpText.trim()) return;
    setSendingFollowUp(true);
    try {
      await bridgeApi.sendBotWorkMessage(selectedBot.botId, work.workId, {
        text: followUpText.trim(),
        interrupt: followUpInterrupt,
      });
      setFollowUpText('');
      setFollowUpWorkId(null);
      setFollowUpInterrupt(false);
      await onRefreshBots();
      onNotify(followUpInterrupt ? '已打断子任务并注入新指令' : '已向子任务追发指令');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '追发指令失败');
    } finally {
      setSendingFollowUp(false);
    }
  };

  const handleStopWork = async (work: BotWorkRun) => {
    if (!selectedBot) return;
    setResolvingWorkId(work.workId);
    try {
      await bridgeApi.stopBotWork(selectedBot.botId, work.workId, '用户从工作台手动终止');
      await onRefreshBots();
      onNotify(`已终止任务「${work.title}」`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '终止任务失败');
    } finally {
      setResolvingWorkId(null);
    }
  };

  const handleToggleVisibility = async (work: BotWorkRun) => {
    if (!selectedBot) return;
    const nextVis: BotWorkVisibility = work.visibility === 'project' ? 'bot_private' : 'project';
    try {
      await bridgeApi.setBotWorkVisibility(selectedBot.botId, work.workId, nextVis);
      await onRefreshBots();
      onNotify(
        nextVis === 'project'
          ? '已公开到左侧项目会话列表，可直接协同接管'
          : '已设为 Bot 内部私有会话（不再出现在项目侧栏）',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '切换可见性失败');
    }
  };

  const handleInspectDiff = async (work: BotWorkRun) => {
    if (!selectedBot) return;
    try {
      const res = await bridgeApi.getBotWorkDiff(selectedBot.botId, work.workId);
      setDiffModal({ work, ...res });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '获取 Diff 失败');
    }
  };

  const handleResolveDelivery = async (
    work: BotWorkRun,
    action: 'merge' | 'keep_branch' | 'push_pr' | 'discard',
  ) => {
    if (!selectedBot) return;
    setResolvingWorkId(work.workId);
    try {
      const updated = await bridgeApi.resolveBotDelivery(selectedBot.botId, work.workId, action);
      setDiffModal(null);
      await onRefreshBots();
      if (action === 'merge') {
        onNotify(`已安全合并分支 ${work.branchName ?? ''}（含脏工作区自动保护）并清理 Worktree`);
      } else if (action === 'keep_branch') {
        onNotify(`已保留本地分支 ${work.branchName ?? ''} 并释放 Worktree 目录`);
      } else if (action === 'push_pr') {
        onNotify(
          updated.delivery?.prUrl
            ? `已推送并创建 PR：${updated.delivery.prUrl}`
            : `已推送远端分支 ${work.branchName ?? ''}`,
        );
      } else {
        onNotify('已丢弃改动并清理 Worktree');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '交付处理失败');
    } finally {
      setResolvingWorkId(null);
    }
  };

  const handleHandoff = async () => {
    if (!selectedBot || !handoffTargetId || !handoffBrief.trim()) return;
    setHandingOff(true);
    try {
      await bridgeApi.handoffToBot(selectedBot.botId, handoffTargetId, handoffBrief.trim(), {
        title: handoffTitle.trim() || undefined,
      });
      setHandoffTitle('');
      setHandoffBrief('');
      await onRefreshBots();
      onNotify('已向目标 Bot 派发独立工单子会话（不污染对方主对话，完成后自动回传工单结论）');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '工单交接失败');
    } finally {
      setHandingOff(false);
    }
  };

  const handleAddGrant = async (explicitPath?: string) => {
    const rawTarget = explicitPath ?? (customGrantPath.trim() || grantPickPath);
    const targetPath = cleanGrantPathInput(rawTarget);
    if (!targetPath) return;
    if (!isValidGrantPathInput(targetPath)) {
      onNotify('请输入以 / 或 ~/ 开头的绝对路径（如 /Users/...）');
      return;
    }
    const nextGrants = [
      ...editGrants.filter((g) => g.projectPath !== targetPath),
      { projectPath: targetPath, level: grantPickLevel },
    ];
    const ok = await persistGrants(
      nextGrants,
      `已授权项目「${shortProjectName(targetPath, realProjects)}」（已自动保存）`,
    );
    if (ok) {
      setGrantPickPath('');
      setCustomGrantPath('');
    }
  };

  const openDrawerTo = (tab: DrawerTab) => {
    setDrawerTab(tab);
    setDrawerOpen(true);
  };

  const filteredCreateProjects = useMemo(() => {
    const q = newGrantSearch.trim().toLowerCase();
    if (!q) return realProjects;
    return realProjects.filter(
      (p) => p.displayName.toLowerCase().includes(q) || p.fullPath.toLowerCase().includes(q),
    );
  }, [realProjects, newGrantSearch]);

  const botHasMessages =
    Boolean(effectiveChatSessionId) &&
    (isThreadLoading || isThreadBusy || messages.length > 0 || Boolean(streamingText));
  const botPlan = useMemo(() => extractSessionPlan(messages), [messages]);

  const starterPrompts = useMemo(() => {
    if (!selectedBot) return [];
    const firstGrant = selectedBot.grants?.[0];
    const ungrantedProject = realProjects.find(
      (p) => !(selectedBot.grants ?? []).some((g) => g.projectPath === p.fullPath),
    );
    return [
      {
        label: '扫描本机全部项目与当前权限',
        text: '请调用 list_targets 工具查看我电脑上的全部本地项目，告诉我哪些已授权、哪些未授权，以及你目前的职责与记忆索引。',
      },
      {
        label: '零仓库独立空间调研任务',
        text: '请在你的独立工作空间（不绑定任何项目仓库）派发一个后台调研任务：整理一份 TypeScript Monorepo 最佳实践清单写入你的 notes/ 长期记忆，完成后向我汇报。',
      },
      ...(firstGrant
        ? [
            {
              label: `派活巡检 ${shortProjectName(firstGrant.projectPath, realProjects)}`,
              text: `请调用 dispatch_work 工具，对 ${firstGrant.projectPath} 做一次只读代码健康度巡检（必须通过 report_delivery 提交校验项），完成后向我汇报结论。`,
            },
          ]
        : []),
      ...(ungrantedProject
        ? [
            {
              label: `申请访问未授权项目 ${ungrantedProject.displayName}`,
              text: `我想让你帮我检查一下 ${ungrantedProject.fullPath}，如果还没有权限，请发起内联授权卡片让我一键批准。`,
            },
          ]
        : []),
    ];
  }, [selectedBot, realProjects]);

  const fullWebhookUrl =
    selectedBot?.webhookPath && typeof window !== 'undefined'
      ? `${window.location.origin}${selectedBot.webhookPath}`
      : selectedBot?.webhookPath ?? '';

  return (
    <div className="kbw">
      <input
        ref={importInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.currentTarget.value = '';
          if (file) void handleImportBotFile(file);
        }}
      />

      {!selectedBot ? (
        <div className="kbw-empty-all">
          <div className="k-bot-empty__icon">
            <Bot size={28} />
          </div>
          <h2>创建你的第一位全能数字员工 (Bot)</h2>
          <p>
            完整对标 Kettu Coordinator 架构：动态发现本机项目与一键内联授权卡、五大模型全量 MCP 协同、
            强制质量门禁（report_delivery）、多话题并行、跨 Bot 工单协同、定时值守与飞书 / Telegram / Webhook 双向网关。
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
            <button type="button" className="k-btn k-btn--primary" onClick={handleOpenCreate}>
              <Plus size={14} /> 创建第一个 Bot
            </button>
            <button
              type="button"
              className="k-btn k-btn--outline"
              onClick={() => importInputRef.current?.click()}
            >
              <Upload size={14} /> 导入 Bot 配置包 (.json)
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Kettu-style Bot Top Bar */}
          <header className="kbw-topbar">
            <button
              type="button"
              className="kbw-ident"
              title="点击查看或编辑大脑、专属工具与授权设置"
              onClick={() => openDrawerTo('brain')}
            >
              <BotAvatar
                preset={selectedBot.avatarPreset}
                palette={selectedBot.avatarPalette}
                size={26}
              />
              <div className="kbw-ident__meta">
                <div className="kbw-ident__name-row">
                  <span className="kbw-ident__name">{selectedBot.name}</span>
                  {selectedBot.handle && (
                    <span className="kbw-ident__handle">@{selectedBot.handle}</span>
                  )}
                  <span className="kbw-ident__provider">
                    <ProviderBadge provider={selectedBot.provider} size={12} />
                    {PROVIDER_META[selectedBot.provider]?.short ?? selectedBot.provider}
                  </span>
                  {selectedBot.paused && <span className="k-bot-pill k-bot-pill--paused">已暂停</span>}
                </div>
                {selectedBot.description && (
                  <span className="kbw-ident__desc">{selectedBot.description}</span>
                )}
              </div>
            </button>

            <div className="kbw-topbar__actions">
              {pendingAccessRequests.length > 0 && (
                <span className="kbw-status-pill kbw-status-pill--warn">
                  <ShieldAlert size={11.5} />
                  <span>{pendingAccessRequests.length} 项待批复</span>
                </span>
              )}
              {runningWorks.length > 0 && (
                <button
                  type="button"
                  className="kbw-status-pill kbw-status-pill--run"
                  onClick={() => openDrawerTo('tasks')}
                >
                  <Loader2 size={11.5} className="k-spin" />
                  <span>{runningWorks.length} 个任务执行中</span>
                </button>
              )}
              {deliveredWorks.length > 0 && (
                <button
                  type="button"
                  className="kbw-status-pill kbw-status-pill--deliver"
                  onClick={() => openDrawerTo('tasks')}
                >
                  <GitMerge size={11.5} />
                  <span>{deliveredWorks.length} 个待验收</span>
                </button>
              )}
              {activeRoutines.length > 0 && (
                <button
                  type="button"
                  className="kbw-status-pill kbw-status-pill--muted"
                  onClick={() => openDrawerTo('routines')}
                >
                  <CalendarClock size={11.5} />
                  <span>{activeRoutines.length} 个值守中</span>
                </button>
              )}

              <button
                type="button"
                className="k-pill-btn"
                title="在同一 Bot 下开启独立并行话题（共享记忆与授权，上下文互不干扰）"
                onClick={() => setNewChatOpen((v) => !v)}
              >
                <Plus size={13} />
                <span>并行话题</span>
              </button>

              <button
                type="button"
                className="k-pill-btn"
                title="清空并重置主话题上下文（保留 ROLE.md、笔记与授权）"
                disabled={isThreadBusy}
                onClick={() => onResetBotSession(selectedBot.botId)}
              >
                <MessageSquarePlus size={13} />
                <span>重置主对话</span>
              </button>

              <button
                type="button"
                className="k-icon-btn"
                title="导入 Bot 配置包 (.json)"
                onClick={() => importInputRef.current?.click()}
              >
                <Upload size={14} />
              </button>

              <button
                type="button"
                className="k-icon-btn"
                title="导出当前 Bot 配置包 (.json)"
                onClick={() => void handleExportBot()}
              >
                <Download size={14} />
              </button>

              <button
                type="button"
                className="k-icon-btn"
                aria-pressed={drawerOpen}
                title={drawerOpen ? '收起右侧工作台抽屉' : '展开右侧工作台抽屉'}
                onClick={() => setDrawerOpen((v) => !v)}
              >
                {drawerOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
              </button>
            </div>
          </header>

          {/* Multi-Chat Sibling Topic Switcher Bar */}
          {(activeChats.length > 1 || newChatOpen) && (
            <div className="kbw-chatbar">
              <div className="kbw-chatbar__list">
                {activeChats.map((chat) => {
                  const isSelected = (currentChat?.chatId ?? 'main') === chat.chatId;
                  return (
                    <div
                      key={chat.chatId}
                      className="kbw-chat-pill"
                      data-active={isSelected ? 'true' : undefined}
                    >
                      <button
                        type="button"
                        className="kbw-chat-pill__btn"
                        onClick={() => onSelectBot(selectedBot.botId, chat.chatId)}
                      >
                        {chat.kind === 'channel' ? <Radio size={11} /> : <MessageSquare size={11} />}
                        <span>{chat.title}</span>
                        {chat.channelKey && (
                          <span className="kbw-chat-pill__tag">{chat.channelKey}</span>
                        )}
                      </button>
                      {chat.chatId !== 'main' && (
                        <button
                          type="button"
                          className="kbw-chat-pill__close"
                          title="归档关闭该并行话题"
                          onClick={() => void handleCloseTopicChat(chat.chatId, chat.title)}
                        >
                          <X size={10.5} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              {newChatOpen && (
                <form
                  className="kbw-chatbar__create"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleOpenNewChat();
                  }}
                >
                  <input
                    type="text"
                    className="k-input"
                    style={{ height: 26, width: 170, fontSize: 12 }}
                    autoFocus
                    value={newChatTitle}
                    placeholder="新并行话题名称…"
                    onChange={(e) => setNewChatTitle(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="k-pill-btn k-pill-btn--primary"
                    disabled={openingChat}
                  >
                    {openingChat ? <Loader2 size={11.5} className="k-spin" /> : <Check size={11.5} />}
                    创建
                  </button>
                  <button
                    type="button"
                    className="k-icon-btn"
                    onClick={() => setNewChatOpen(false)}
                  >
                    <X size={13} />
                  </button>
                </form>
              )}
            </div>
          )}

          {/* Kettu-style 2-Column Unified Body: Live Chat (Primary) + Right Collapsible Drawer */}
          <div className="kbw-body">
            <div className="kbw-chat">
              {botHasMessages && effectiveChatSessionId ? (
                <ThreadView
                  sessionId={effectiveChatSessionId}
                  projectPath={selectedBot.workspaceDir}
                  sendSeq={sendSeq}
                  messages={messages}
                  hasMoreMessages={hasMoreMessages}
                  totalMessages={totalMessages}
                  isLoadingOlder={isLoadingOlder}
                  onLoadOlder={onLoadOlder}
                  streamingText={streamingText}
                  pendingApprovals={pendingApprovals}
                  isBusy={isThreadBusy}
                  isLoading={isThreadLoading}
                  onResolveApproval={onResolveApproval}
                />
              ) : (
                <div className="kbw-hero-scroll">
                  <div className="kbw-hero">
                    <BotAvatar
                      preset={selectedBot.avatarPreset}
                      palette={selectedBot.avatarPalette}
                      size={56}
                    />
                    <h2 className="kbw-hero__title">
                      {selectedBot.name}
                      {currentChat && currentChat.chatId !== 'main' ? ` · ${currentChat.title}` : ''}
                    </h2>
                    {selectedBot.description && (
                      <p className="kbw-hero__desc">{selectedBot.description}</p>
                    )}
                    <div className="kbw-hero__meta">
                      <button
                        type="button"
                        className="kbw-hero__meta-btn"
                        onClick={() => openDrawerTo('brain')}
                      >
                        <Shield size={12.5} />
                        <span>
                          {selectedBot.grants.length > 0
                            ? `已授权 ${selectedBot.grants.length} 个项目（支持动态申请新项目）`
                            : `本机发现 ${realProjects.length} 个项目（支持对话中一键授权）`}
                        </span>
                      </button>
                      <span className="kbw-hero__dot">·</span>
                      <button
                        type="button"
                        className="kbw-hero__meta-btn"
                        onClick={() => openDrawerTo('memory')}
                      >
                        <FileText size={12.5} />
                        <span>{selectedBot.notes.length} 条长期记忆</span>
                      </button>
                      <span className="kbw-hero__dot">·</span>
                      <button
                        type="button"
                        className="kbw-hero__meta-btn"
                        onClick={() => openDrawerTo('routines')}
                      >
                        <CalendarClock size={12.5} />
                        <span>{(selectedBot.routines ?? []).length} 个定时值守</span>
                      </button>
                    </div>

                    {!selectedBot.paused && (
                      <div className="kbw-starters">
                        {starterPrompts.map((item) => (
                          <button
                            key={item.label}
                            type="button"
                            className="kbw-starter"
                            onClick={() =>
                              onSendToBot(
                                selectedBot.botId,
                                item.text,
                                [],
                                currentChat?.chatId ?? 'main',
                              )
                            }
                          >
                            <Sparkles size={13} style={{ color: 'var(--accent)', flex: 'none' }} />
                            <span>{item.label}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Inline Target Authorization Cards & Work Escalation Cards above Composer */}
              {pendingAccessRequests.length > 0 && (
                <div className="kbw-access-stack">
                  {pendingAccessRequests.map((req) => {
                    const busy = resolvingCardId === req.requestId;
                    const chosenLevel = cardLevelById[req.requestId] ?? req.requestedLevel;
                    if (req.kind === 'work_escalation') {
                      return (
                        <div
                          key={req.requestId}
                          className="kbw-access-card kbw-access-card--escalation"
                        >
                          <div className="kbw-access-card__head">
                            <div className="kbw-access-card__title">
                              <HelpCircle size={14} style={{ color: 'var(--accent)', flex: 'none' }} />
                              <strong>后台任务请示：{req.title}</strong>
                            </div>
                            <span className="kbw-access-card__badge">等待人工决策</span>
                          </div>
                          <div className="kbw-access-card__reason">{req.reason}</div>
                          <div className="kbw-access-card__reply">
                            <input
                              type="text"
                              className="k-input"
                              style={{ flex: 1, height: 30, fontSize: 12.5 }}
                              value={cardAnswerById[req.requestId] ?? ''}
                              placeholder="输入批复意见（子任务将原位恢复执行）…"
                              onChange={(e) =>
                                setCardAnswerById((prev) => ({
                                  ...prev,
                                  [req.requestId]: e.target.value,
                                }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleResolveCard(req, 'answer');
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="k-pill-btn k-pill-btn--primary"
                              disabled={busy || !(cardAnswerById[req.requestId] ?? '').trim()}
                              onClick={() => void handleResolveCard(req, 'answer')}
                            >
                              {busy ? <Loader2 size={12} className="k-spin" /> : <Send size={12} />}
                              批复继续
                            </button>
                            <button
                              type="button"
                              className="k-pill-btn k-pill-btn--danger"
                              disabled={busy}
                              onClick={() => void handleResolveCard(req, 'deny')}
                            >
                              拒绝
                            </button>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={req.requestId} className="kbw-access-card">
                        <div className="kbw-access-card__head">
                          <div className="kbw-access-card__title">
                            <ShieldAlert size={14} style={{ color: 'var(--warn)', flex: 'none' }} />
                            <strong>{req.title || '申请访问本地项目目录'}</strong>
                          </div>
                          {req.hasPendingWork && (
                            <span className="kbw-access-card__badge">批准后自动启动挂起任务</span>
                          )}
                        </div>
                        {req.targetPath && (
                          <code className="kbw-access-card__path">{req.targetPath}</code>
                        )}
                        {req.reason && <div className="kbw-access-card__reason">{req.reason}</div>}
                        <div className="kbw-access-card__actions">
                          <select
                            className="k-input"
                            style={{ width: 138, height: 28, fontSize: 12 }}
                            value={chosenLevel}
                            disabled={busy}
                            onChange={(e) =>
                              setCardLevelById((prev) => ({
                                ...prev,
                                [req.requestId]: e.target.value as BotGrantLevel,
                              }))
                            }
                          >
                            {GRANT_LEVELS.map((lvl) => (
                              <option key={lvl.value} value={lvl.value}>
                                {lvl.label}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            className="k-pill-btn"
                            disabled={busy}
                            title="仅对当前挂起或下一次任务生效，执行后自动回收权限"
                            onClick={() => void handleResolveCard(req, 'once')}
                          >
                            仅允许本次
                          </button>

                          <button
                            type="button"
                            className="k-pill-btn k-pill-btn--primary"
                            disabled={busy}
                            onClick={() => void handleResolveCard(req, 'grant')}
                          >
                            <Check size={12} /> 加入长期授权
                          </button>

                          {!req.isRegisteredProject && req.targetPath && (
                            <button
                              type="button"
                              className="k-pill-btn"
                              disabled={busy}
                              onClick={() => void handleResolveCard(req, 'register')}
                            >
                              <FolderPlus size={12} /> 注册为项目并允许
                            </button>
                          )}

                          <button
                            type="button"
                            className="k-pill-btn k-pill-btn--danger"
                            disabled={busy}
                            onClick={() => void handleResolveCard(req, 'deny')}
                          >
                            拒绝
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Inline Pending Delivery Strip above Composer */}
              {deliveredWorks.length > 0 && (
                <div className="kbw-delivery-strip">
                  <div className="kbw-delivery-strip__info">
                    <CheckCircle2 size={14} style={{ color: 'var(--success)', flex: 'none' }} />
                    <span>
                      <strong>{deliveredWorks[0].title}</strong> 已完成待验收
                      {deliveredWorks[0].delivery?.checks &&
                        deliveredWorks[0].delivery.checks.length > 0 && (
                          <span className="kbw-inline-checks">
                            （✓ {deliveredWorks[0].delivery.checks.filter((c) => c.ok).length}/
                            {deliveredWorks[0].delivery.checks.length} 项门禁通过）
                          </span>
                        )}
                      {deliveredWorks.length > 1 ? ` · 共 ${deliveredWorks.length} 项` : ''}
                    </span>
                  </div>
                  <div className="kbw-delivery-strip__actions">
                    <button
                      type="button"
                      className="k-pill-btn"
                      onClick={() => void handleInspectDiff(deliveredWorks[0])}
                    >
                      <Eye size={12} /> 查看 Diff
                    </button>
                    {deliveredWorks[0].branchName && (
                      <>
                        <button
                          type="button"
                          className="k-pill-btn"
                          disabled={resolvingWorkId === deliveredWorks[0].workId}
                          onClick={() => void handleResolveDelivery(deliveredWorks[0], 'keep_branch')}
                        >
                          <GitBranch size={12} /> 保留分支
                        </button>
                        <button
                          type="button"
                          className="k-pill-btn"
                          disabled={resolvingWorkId === deliveredWorks[0].workId}
                          onClick={() => void handleResolveDelivery(deliveredWorks[0], 'push_pr')}
                        >
                          <GitPullRequest size={12} /> 推送 PR
                        </button>
                        <button
                          type="button"
                          className="k-pill-btn k-pill-btn--primary"
                          disabled={resolvingWorkId === deliveredWorks[0].workId}
                          onClick={() => void handleResolveDelivery(deliveredWorks[0], 'merge')}
                        >
                          <GitMerge size={12} /> 合并
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* Live Composer docked at bottom of Bot Chat */}
              <div className="k-composer-wrap">
                {effectiveChatSessionId && (
                  <LivePlanDock
                    sessionId={effectiveChatSessionId}
                    plan={botPlan}
                    isBusy={isThreadBusy}
                    hasWaitingApproval={pendingApprovals.length > 0}
                  />
                )}
                {selectedBot.paused ? (
                  <div className="kbw-paused-bar">
                    <span>数字员工「{selectedBot.name}」当前已暂停</span>
                    <button
                      type="button"
                      className="k-pill-btn k-pill-btn--primary"
                      onClick={() => void handleTogglePause()}
                    >
                      <Play size={12} /> 恢复工作
                    </button>
                  </div>
                ) : (
                  <Composer
                    draftKey={`bot:${selectedBot.botId}:${currentChat?.chatId ?? 'main'}`}
                    provider={selectedBot.provider}
                    canChangeProvider={false}
                    projects={realProjects}
                    selectedProjectId={null}
                    canChangeProject={false}
                    capabilities={capabilities}
                    models={modelsByProvider[selectedBot.provider] ?? []}
                    selectedModel={selectedModel || selectedBot.model || ''}
                    selectedEffort={selectedEffort || selectedBot.effort || ''}
                    permissionMode={permissionMode}
                    isBusy={isThreadBusy}
                    tokenUsage={tokenUsage}
                    placeholder={`给 ${selectedBot.name}${currentChat && currentChat.chatId !== 'main' ? ` (${currentChat.title})` : ''} 下达指令（支持自动扫描项目、内联申请权限、跨模型派单与长期记忆）…`}
                    onProviderChange={() => {}}
                    onProjectChange={() => {}}
                    onModelMenuOpen={onModelMenuOpen}
                    onModelChange={onModelChange}
                    onEffortChange={onEffortChange}
                    onPermissionModeChange={onPermissionModeChange}
                    onSend={(text, attachments) =>
                      onSendToBot(selectedBot.botId, text, attachments, currentChat?.chatId ?? 'main')
                    }
                    onSteer={onSteerBot}
                    onAbort={onAbortBot}
                  />
                )}
              </div>
            </div>

            {/* Right Collapsible Kettu Drawer: Tasks / Memory / Routines / Channels / Brain */}
            {drawerOpen && (
              <aside className="kbw-drawer" aria-label="数字员工工作台抽屉">
                <div className="kbw-drawer__tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    className="kbw-drawer__tab"
                    aria-selected={drawerTab === 'tasks'}
                    onClick={() => setDrawerTab('tasks')}
                  >
                    <GitBranch size={12.5} />
                    <span>任务</span>
                    {selectedBot.workRuns.length > 0 && (
                      <span className="kbw-drawer__badge">{selectedBot.workRuns.length}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    className="kbw-drawer__tab"
                    aria-selected={drawerTab === 'memory'}
                    onClick={() => setDrawerTab('memory')}
                  >
                    <FileText size={12.5} />
                    <span>记忆</span>
                    {selectedBot.notes.length > 0 && (
                      <span className="kbw-drawer__badge">{selectedBot.notes.length}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    className="kbw-drawer__tab"
                    aria-selected={drawerTab === 'routines'}
                    onClick={() => setDrawerTab('routines')}
                  >
                    <CalendarClock size={12.5} />
                    <span>值守</span>
                    {(selectedBot.routines ?? []).length > 0 && (
                      <span className="kbw-drawer__badge">{(selectedBot.routines ?? []).length}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    className="kbw-drawer__tab"
                    aria-selected={drawerTab === 'channels'}
                    onClick={() => setDrawerTab('channels')}
                  >
                    <Radio size={12.5} />
                    <span>渠道</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    className="kbw-drawer__tab"
                    aria-selected={drawerTab === 'brain'}
                    onClick={() => setDrawerTab('brain')}
                  >
                    <Settings2 size={12.5} />
                    <span>大脑</span>
                  </button>
                </div>

                <div className="kbw-drawer__scroll">
                  {/* TAB 1: TASKS & DELIVERY */}
                  {drawerTab === 'tasks' && (
                    <div className="kbw-panel">
                      <div className="kbw-panel__head">
                        <span>工作台账与质量门禁</span>
                        <button
                          type="button"
                          className="k-pill-btn"
                          onClick={() => setShowManualDispatch((v) => !v)}
                        >
                          <Plus size={12} /> {showManualDispatch ? '收起表单' : '手动派单'}
                        </button>
                      </div>

                      {showManualDispatch && (
                        <div className="kbw-card">
                          <div className="kbw-field">
                            <span>执行位置（支持零仓库独立空间或任意本地项目）</span>
                            <select
                              className="k-input"
                              value={workProjectPath}
                              onChange={(e) => setWorkProjectPath(e.target.value)}
                            >
                              <option value={WORKSPACE_ONLY_SENTINEL}>
                                Bot 独立空间（无仓库 · 调研/写作/脚本）
                              </option>
                              {allTargetOptions.map((opt) => (
                                <option key={opt.path} value={opt.path}>
                                  {opt.label}{' '}
                                  {opt.granted
                                    ? `(已授权: ${opt.level})`
                                    : '(未授权 · 将弹授权卡)'}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                            <div className="kbw-field">
                              <span>子任务执行引擎</span>
                              <select
                                className="k-input"
                                value={workProvider}
                                onChange={(e) => setWorkProvider(e.target.value)}
                              >
                                <option value="">
                                  跟随主脑 ({PROVIDER_META[selectedBot.provider]?.short ?? selectedBot.provider})
                                </option>
                                {PROVIDERS.map((p) => (
                                  <option key={p} value={p}>
                                    {PROVIDER_META[p]?.name ?? p}
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div className="kbw-field">
                              <span>前置依赖任务 (DAG)</span>
                              <select
                                className="k-input"
                                value={workAfterId}
                                onChange={(e) => setWorkAfterId(e.target.value)}
                              >
                                <option value="">无（立即启动）</option>
                                {runningWorks.map((rw) => (
                                  <option key={rw.workId} value={rw.workId}>
                                    等待：{rw.title.slice(0, 22)}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>

                          <div className="kbw-field">
                            <span>任务标题</span>
                            <input
                              type="text"
                              className="k-input"
                              value={workTitle}
                              placeholder="例如：排查接口超时并补齐单测"
                              onChange={(e) => setWorkTitle(e.target.value)}
                            />
                          </div>

                          <div className="kbw-field">
                            <span>任务说明与验收要求</span>
                            <textarea
                              className="k-textarea"
                              rows={3}
                              value={workPrompt}
                              placeholder="具体要求与测试门禁标准…"
                              onChange={(e) => setWorkPrompt(e.target.value)}
                            />
                          </div>

                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              flexWrap: 'wrap',
                            }}
                          >
                            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                              {workProjectPath !== WORKSPACE_ONLY_SENTINEL && (
                                <label className="k-checkbox">
                                  <input
                                    type="checkbox"
                                    checked={workUseWorktree}
                                    onChange={(e) => setWorkUseWorktree(e.target.checked)}
                                  />
                                  <span>隔离 Worktree</span>
                                </label>
                              )}
                              <label className="k-checkbox">
                                <input
                                  type="checkbox"
                                  checked={workVisibility === 'project'}
                                  onChange={(e) =>
                                    setWorkVisibility(e.target.checked ? 'project' : 'bot_private')
                                  }
                                />
                                <span>公开到项目侧栏</span>
                              </label>
                            </div>
                            <button
                              type="button"
                              className="k-btn k-btn--primary"
                              disabled={dispatching || selectedBot.paused || !workPrompt.trim()}
                              onClick={() => void handleDispatchWork()}
                            >
                              {dispatching ? <Loader2 size={12} className="k-spin" /> : <Send size={12} />}
                              派发
                            </button>
                          </div>
                        </div>
                      )}

                      {selectedBot.workRuns.length === 0 ? (
                        <div className="kbw-empty-note">
                          暂无后台任务。直接在左侧聊天框对「{selectedBot.name}」下达开发、巡检或调研指令，它会自动发现项目、按需弹出授权卡并在后台执行。
                        </div>
                      ) : (
                        <div className="kbw-work-list">
                          {selectedBot.workRuns.map((work) => {
                            const meta = workStatusMeta(work.status);
                            const matchedProject = realProjects.find(
                              (p) => p.fullPath === work.projectPath,
                            );
                            const effectiveProvider = work.provider ?? selectedBot.provider;
                            const srcBadge = sourceKindLabel(work.sourceKind);
                            const isFollowUpOpen = followUpWorkId === work.workId;
                            const isActiveWork =
                              work.status === 'running' ||
                              work.status === 'queued' ||
                              work.status === 'awaiting_approval';

                            return (
                              <div key={work.workId} className="kbw-work-card">
                                <div className="kbw-work-card__top">
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                                    <span className={`k-work-status k-work-status--${meta.tone}`}>
                                      {work.status === 'running' && (
                                        <Loader2 size={10.5} className="k-spin" />
                                      )}
                                      {work.status === 'queued' && <Clock size={10.5} />}
                                      {work.status === 'delivered' && <CheckCircle2 size={10.5} />}
                                      {work.status === 'merged' && <GitMerge size={10.5} />}
                                      {work.status === 'failed' && <XCircle size={10.5} />}
                                      {meta.label}
                                    </span>
                                    <span className="kbw-mini-chip">
                                      <ProviderBadge provider={effectiveProvider} size={10} />
                                      {PROVIDER_META[effectiveProvider]?.short ?? effectiveProvider}
                                    </span>
                                    {srcBadge && <span className="kbw-mini-chip">{srcBadge}</span>}
                                  </div>
                                  <span className="kbw-work-card__time">
                                    {formatRelativeAge(work.updatedAt)}
                                  </span>
                                </div>

                                <div className="kbw-work-card__title">{work.title}</div>

                                <div className="kbw-work-card__meta">
                                  <span>{shortProjectName(work.projectPath, realProjects)}</span>
                                  {work.branchName && <code>{work.branchName}</code>}
                                  {work.waitsForWorkId && (
                                    <span className="kbw-mini-chip">
                                      依赖 #{work.waitsForWorkId.slice(0, 8)}
                                    </span>
                                  )}
                                </div>

                                {work.delivery?.summary && (
                                  <div className="kbw-work-card__summary">{work.delivery.summary}</div>
                                )}

                                {work.delivery?.checks && work.delivery.checks.length > 0 && (
                                  <div className="kbw-check-list">
                                    {work.delivery.checks.map((chk, idx) => (
                                      <span
                                        key={`${chk.name}-${idx}`}
                                        className="kbw-check-chip"
                                        data-ok={chk.ok ? 'true' : 'false'}
                                        title={chk.detail ?? undefined}
                                      >
                                        {chk.ok ? <Check size={10} /> : <X size={10} />}
                                        {chk.name}
                                      </span>
                                    ))}
                                  </div>
                                )}

                                {work.delivery?.prUrl && (
                                  <a
                                    href={work.delivery.prUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="kbw-pr-link"
                                  >
                                    <ExternalLink size={11} /> 查看 Pull Request
                                  </a>
                                )}

                                <div className="kbw-work-card__actions">
                                  {work.sessionId && (
                                    <button
                                      type="button"
                                      className="k-pill-btn"
                                      onClick={() =>
                                        onOpenSession(
                                          work.sessionId,
                                          matchedProject?.projectId ?? null,
                                          effectiveProvider,
                                        )
                                      }
                                    >
                                      日志
                                    </button>
                                  )}

                                  {work.sessionId && (
                                    <button
                                      type="button"
                                      className="k-pill-btn"
                                      title="向该子会话追发补充要求或纠偏指令"
                                      onClick={() => {
                                        setFollowUpWorkId(isFollowUpOpen ? null : work.workId);
                                        setFollowUpText('');
                                      }}
                                    >
                                      <MessageSquare size={11} /> 追发
                                    </button>
                                  )}

                                  {work.sessionId && (
                                    <button
                                      type="button"
                                      className="k-pill-btn"
                                      title={
                                        work.visibility === 'project'
                                          ? '当前已公开到项目侧栏，点击收归 Bot 内部私有'
                                          : '当前为 Bot 私有会话，点击公开到项目侧栏协同接管'
                                      }
                                      onClick={() => void handleToggleVisibility(work)}
                                    >
                                      {work.visibility === 'project' ? (
                                        <>
                                          <Eye size={11} /> 已公开
                                        </>
                                      ) : (
                                        <>
                                          <EyeOff size={11} /> 私有
                                        </>
                                      )}
                                    </button>
                                  )}

                                  {isActiveWork && (
                                    <button
                                      type="button"
                                      className="k-pill-btn k-pill-btn--danger"
                                      disabled={resolvingWorkId === work.workId}
                                      onClick={() => void handleStopWork(work)}
                                    >
                                      <Square size={10} /> 停止
                                    </button>
                                  )}

                                  {work.worktreePath &&
                                    (work.status === 'delivered' || work.status === 'running') && (
                                      <button
                                        type="button"
                                        className="k-pill-btn"
                                        onClick={() => void handleInspectDiff(work)}
                                      >
                                        <Eye size={11.5} /> Diff
                                      </button>
                                    )}

                                  {work.status === 'delivered' && (
                                    <>
                                      {work.branchName && (
                                        <>
                                          <button
                                            type="button"
                                            className="k-pill-btn k-pill-btn--primary"
                                            disabled={resolvingWorkId === work.workId}
                                            onClick={() => void handleResolveDelivery(work, 'merge')}
                                          >
                                            <GitMerge size={11.5} /> 合并
                                          </button>
                                          <button
                                            type="button"
                                            className="k-pill-btn"
                                            disabled={resolvingWorkId === work.workId}
                                            onClick={() =>
                                              void handleResolveDelivery(work, 'keep_branch')
                                            }
                                          >
                                            保留分支
                                          </button>
                                          <button
                                            type="button"
                                            className="k-pill-btn"
                                            disabled={resolvingWorkId === work.workId}
                                            onClick={() => void handleResolveDelivery(work, 'push_pr')}
                                          >
                                            <GitPullRequest size={11.5} /> PR
                                          </button>
                                        </>
                                      )}
                                      <button
                                        type="button"
                                        className="k-pill-btn k-pill-btn--danger"
                                        disabled={resolvingWorkId === work.workId}
                                        onClick={() => void handleResolveDelivery(work, 'discard')}
                                      >
                                        丢弃
                                      </button>
                                    </>
                                  )}
                                </div>

                                {isFollowUpOpen && (
                                  <div className="kbw-followup-box">
                                    <input
                                      type="text"
                                      className="k-input"
                                      style={{ height: 28, fontSize: 12 }}
                                      autoFocus
                                      value={followUpText}
                                      placeholder="输入追发给子会话的指令…"
                                      onChange={(e) => setFollowUpText(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          void handleSendWorkFollowUp(work);
                                        }
                                      }}
                                    />
                                    <div
                                      style={{
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                      }}
                                    >
                                      <label className="k-checkbox" style={{ fontSize: 11.5 }}>
                                        <input
                                          type="checkbox"
                                          checked={followUpInterrupt}
                                          onChange={(e) => setFollowUpInterrupt(e.target.checked)}
                                        />
                                        <span>立即打断当前执行轮次</span>
                                      </label>
                                      <button
                                        type="button"
                                        className="k-pill-btn k-pill-btn--primary"
                                        disabled={sendingFollowUp || !followUpText.trim()}
                                        onClick={() => void handleSendWorkFollowUp(work)}
                                      >
                                        {sendingFollowUp ? (
                                          <Loader2 size={11} className="k-spin" />
                                        ) : (
                                          <Send size={11} />
                                        )}
                                        发送
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* TAB 2: INDEXED MEMORY & UNDO */}
                  {drawerTab === 'memory' && (
                    <div className="kbw-panel">
                      <div className="kbw-panel__head">
                        <span>索引记忆库 (notes/*.md)</span>
                        <button
                          type="button"
                          className="k-pill-btn"
                          onClick={() => {
                            setSelectedNoteName(null);
                            setNoteNameDraft('');
                            setNoteContentDraft('');
                          }}
                        >
                          <Plus size={12} /> 新笔记
                        </button>
                      </div>

                      {selectedBot.notes.length > 0 && (
                        <div className="kbw-note-index">
                          {selectedBot.notes.map((n) => (
                            <div
                              key={n.name}
                              className="kbw-note-row"
                              data-active={selectedNoteName === n.name ? 'true' : undefined}
                            >
                              <button
                                type="button"
                                className="kbw-note-row__main"
                                onClick={() => {
                                  setSelectedNoteName(n.name);
                                  setNoteNameDraft(n.name);
                                  setNoteContentDraft(n.content);
                                }}
                              >
                                <div className="kbw-note-row__top">
                                  <FileText size={11.5} style={{ flex: 'none' }} />
                                  <strong>{n.name}</strong>
                                  {n.canUndo && <span className="kbw-mini-chip">可撤销</span>}
                                </div>
                                {n.description && (
                                  <span className="kbw-note-row__desc">{n.description}</span>
                                )}
                              </button>
                              <button
                                type="button"
                                className="k-row-tool"
                                title="删除笔记"
                                onClick={() => void handleDeleteNote(n.name)}
                              >
                                <X size={11} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="kbw-card">
                        <div className="kbw-field">
                          <span>文件名</span>
                          <input
                            type="text"
                            className="k-input"
                            value={noteNameDraft}
                            placeholder="例如：project-rules.md"
                            onChange={(e) => setNoteNameDraft(e.target.value)}
                          />
                        </div>
                        <div className="kbw-field">
                          <span>Markdown 内容（首行摘要自动注入每轮系统索引，支持一键回滚）</span>
                          <textarea
                            className="k-textarea k-textarea--mono"
                            rows={11}
                            value={noteContentDraft}
                            placeholder="记录长期约定、代码规范或排查结论…"
                            onChange={(e) => setNoteContentDraft(e.target.value)}
                          />
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                          {selectedNoteEntry?.canUndo ? (
                            <button
                              type="button"
                              className="k-pill-btn"
                              disabled={undoingNote}
                              onClick={() => void handleUndoNote()}
                            >
                              {undoingNote ? (
                                <Loader2 size={12} className="k-spin" />
                              ) : (
                                <RotateCcw size={12} />
                              )}
                              撤销上次修改
                            </button>
                          ) : (
                            <span />
                          )}
                          <button
                            type="button"
                            className="k-btn k-btn--primary"
                            disabled={savingNote}
                            onClick={() => void handleSaveNote()}
                          >
                            {savingNote ? <Loader2 size={12} className="k-spin" /> : <Save size={12} />}
                            保存笔记
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* TAB 3: SCHEDULED ROUTINES (P2) */}
                  {drawerTab === 'routines' && (
                    <div className="kbw-panel">
                      <div className="kbw-panel__head">
                        <span>7×24 定时值守与巡检</span>
                        <button
                          type="button"
                          className="k-pill-btn"
                          onClick={() => setShowCreateRoutine((v) => !v)}
                        >
                          <Plus size={12} /> {showCreateRoutine ? '收起' : '新增值守'}
                        </button>
                      </div>

                      {showCreateRoutine && (
                        <div className="kbw-card">
                          <div className="kbw-field">
                            <span>值守名称</span>
                            <input
                              type="text"
                              className="k-input"
                              value={routineName}
                              placeholder="例如：每日构建与依赖漏洞巡检"
                              onChange={(e) => setRoutineName(e.target.value)}
                            />
                          </div>

                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                            <div className="kbw-field">
                              <span>调度周期</span>
                              <select
                                className="k-input"
                                value={routineScheduleKind}
                                onChange={(e) =>
                                  setRoutineScheduleKind(e.target.value as BotRoutineScheduleKind)
                                }
                              >
                                <option value="interval">每隔 N 分钟</option>
                                <option value="daily">每日固定时刻</option>
                                <option value="once">单次延时执行</option>
                              </select>
                            </div>

                            {routineScheduleKind === 'daily' ? (
                              <div className="kbw-field">
                                <span>每日执行时间 (HH:MM)</span>
                                <input
                                  type="time"
                                  className="k-input"
                                  value={routineDailyTime}
                                  onChange={(e) => setRoutineDailyTime(e.target.value)}
                                />
                              </div>
                            ) : (
                              <div className="kbw-field">
                                <span>间隔分钟数</span>
                                <input
                                  type="number"
                                  min={1}
                                  className="k-input"
                                  value={routineIntervalMin}
                                  onChange={(e) => setRoutineIntervalMin(e.target.value)}
                                />
                              </div>
                            )}
                          </div>

                          <div className="kbw-field">
                            <span>目标项目</span>
                            <select
                              className="k-input"
                              value={routineProjectPath}
                              onChange={(e) => setRoutineProjectPath(e.target.value)}
                            >
                              <option value={WORKSPACE_ONLY_SENTINEL}>Bot 独立空间（无仓库）</option>
                              {selectedBot.grants.map((g) => (
                                <option key={g.projectPath} value={g.projectPath}>
                                  {shortProjectName(g.projectPath, realProjects)} ({g.level})
                                </option>
                              ))}
                            </select>
                          </div>

                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                            <div className="kbw-field">
                              <span>汇报策略</span>
                              <select
                                className="k-input"
                                value={routineReportPolicy}
                                onChange={(e) =>
                                  setRoutineReportPolicy(e.target.value as BotRoutineReportPolicy)
                                }
                              >
                                <option value="always">每次执行后汇报</option>
                                <option value="on_error">仅异常/失败时告警</option>
                                <option value="never">静默后台记录</option>
                              </select>
                            </div>

                            <div className="kbw-field">
                              <span>同步推送外部渠道</span>
                              <select
                                className="k-input"
                                value={routineNotifyChannel}
                                onChange={(e) => setRoutineNotifyChannel(e.target.value)}
                              >
                                <option value="">仅应用内主对话</option>
                                <option value="feishu">飞书机器人</option>
                                <option value="telegram">Telegram</option>
                                <option value="webhook">Outbound Webhook</option>
                              </select>
                            </div>
                          </div>

                          <div className="kbw-field">
                            <span>值守执行指令</span>
                            <textarea
                              className="k-textarea"
                              rows={3}
                              value={routinePrompt}
                              placeholder="例如：检查最新 git log 与测试运行状况，生成日报写入 notes/daily-check.md…"
                              onChange={(e) => setRoutinePrompt(e.target.value)}
                            />
                          </div>

                          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button
                              type="button"
                              className="k-btn k-btn--primary"
                              disabled={creatingRoutine}
                              onClick={() => void handleCreateRoutine()}
                            >
                              {creatingRoutine ? (
                                <Loader2 size={12} className="k-spin" />
                              ) : (
                                <CalendarClock size={12} />
                              )}
                              保存值守
                            </button>
                          </div>
                        </div>
                      )}

                      {(selectedBot.routines ?? []).length === 0 ? (
                        <div className="kbw-empty-note">
                          暂无定时值守。你可以点击右上角「新增值守」，也可以直接在对话里对 Bot 说“每天早上 9 点帮我巡检项目并推飞书”，Bot 会自己调用 create_bot_routine 创建。
                        </div>
                      ) : (
                        <div className="kbw-work-list">
                          {(selectedBot.routines ?? []).map((rt) => (
                            <div key={rt.routineId} className="kbw-work-card">
                              <div className="kbw-work-card__top">
                                <strong>{rt.name}</strong>
                                <label className="k-checkbox" style={{ fontSize: 11.5 }}>
                                  <input
                                    type="checkbox"
                                    checked={rt.enabled}
                                    onChange={() => void handleToggleRoutine(rt)}
                                  />
                                  <span>{rt.enabled ? '启用中' : '已停用'}</span>
                                </label>
                              </div>
                              <div className="kbw-work-card__meta">
                                <span>{shortProjectName(rt.projectPath, realProjects)}</span>
                                <span className="kbw-mini-chip">
                                  {rt.scheduleKind === 'daily'
                                    ? `每日 ${rt.dailyTime}`
                                    : rt.scheduleKind === 'once'
                                      ? '单次'
                                      : `每 ${rt.intervalMinutes} 分钟`}
                                </span>
                                {rt.notifyChannel && (
                                  <span className="kbw-mini-chip">推 {rt.notifyChannel}</span>
                                )}
                              </div>
                              <div className="kbw-work-card__summary">{rt.prompt}</div>
                              {rt.lastSummary && (
                                <div className="kbw-routine-last">
                                  上次结果 ({rt.lastStatus ?? 'done'}): {rt.lastSummary}
                                </div>
                              )}
                              <div className="kbw-work-card__actions">
                                <button
                                  type="button"
                                  className="k-pill-btn"
                                  disabled={runningRoutineId === rt.routineId}
                                  onClick={() => void handleRunRoutineNow(rt)}
                                >
                                  {runningRoutineId === rt.routineId ? (
                                    <Loader2 size={11} className="k-spin" />
                                  ) : (
                                    <Play size={11} />
                                  )}
                                  立即执行
                                </button>
                                <button
                                  type="button"
                                  className="k-pill-btn k-pill-btn--danger"
                                  onClick={() => void handleDeleteRoutine(rt)}
                                >
                                  <Trash2 size={11} /> 删除
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* TAB 4: EXTERNAL IM CHANNELS & WEBHOOK GATEWAY (P2) */}
                  {drawerTab === 'channels' && (
                    <div className="kbw-panel">
                      <div className="kbw-card">
                        <div className="kbw-panel__head">
                          <span>入站 Webhook 网关地址</span>
                        </div>
                        <div className="kbw-webhook-box">
                          <code>{fullWebhookUrl || '保存密钥后自动启用入站回调地址'}</code>
                          {fullWebhookUrl && (
                            <button
                              type="button"
                              className="k-icon-btn"
                              title="复制入站 Webhook URL"
                              onClick={() => {
                                void navigator.clipboard?.writeText(fullWebhookUrl);
                                setCopiedWebhook(true);
                                window.setTimeout(() => setCopiedWebhook(false), 1500);
                                onNotify('已复制入站 Webhook 地址');
                              }}
                            >
                              {copiedWebhook ? <Check size={13} /> : <Copy size={13} />}
                            </button>
                          )}
                        </div>
                        <span style={{ fontSize: 11, color: 'var(--faint)', lineHeight: 1.45 }}>
                          支持飞书事件回调 (url_verification)、GitHub/CI 告警触发、X-Airhelm-Key 会话亲和与 X-Delivery-Id 幂等去重。
                        </span>
                      </div>

                      {/* Feishu */}
                      <div className="kbw-card">
                        <div className="kbw-panel__head">
                          <label className="k-checkbox" style={{ fontWeight: 600, color: 'var(--ink)' }}>
                            <input
                              type="checkbox"
                              checked={feishuEnabled}
                              onChange={(e) => setFeishuEnabled(e.target.checked)}
                            />
                            <span>飞书机器人 (Feishu / Lark)</span>
                          </label>
                          <button
                            type="button"
                            className="k-pill-btn"
                            disabled={!feishuEnabled || testingChannel === 'feishu'}
                            onClick={() => void handleTestChannel('feishu')}
                          >
                            {testingChannel === 'feishu' ? (
                              <Loader2 size={11} className="k-spin" />
                            ) : (
                              <Send size={11} />
                            )}
                            测试推送
                          </button>
                        </div>
                        <div className="kbw-field">
                          <span>群自定义机器人 Webhook URL</span>
                          <input
                            type="text"
                            className="k-input"
                            value={feishuWebhookUrl}
                            placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                            onChange={(e) => setFeishuWebhookUrl(e.target.value)}
                          />
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                          <div className="kbw-field">
                            <span>签名密钥 (Sign Secret，可选)</span>
                            <input
                              type="password"
                              className="k-input"
                              value={feishuSignSecret}
                              placeholder="HMAC-SHA256 签名校验"
                              onChange={(e) => setFeishuSignSecret(e.target.value)}
                            />
                          </div>
                          <div className="kbw-field">
                            <span>事件 Verification Token (可选)</span>
                            <input
                              type="password"
                              className="k-input"
                              value={feishuVerifyToken}
                              placeholder="用于入站事件订阅校验"
                              onChange={(e) => setFeishuVerifyToken(e.target.value)}
                            />
                          </div>
                        </div>
                      </div>

                      {/* Telegram */}
                      <div className="kbw-card">
                        <div className="kbw-panel__head">
                          <label className="k-checkbox" style={{ fontWeight: 600, color: 'var(--ink)' }}>
                            <input
                              type="checkbox"
                              checked={tgEnabled}
                              onChange={(e) => setTgEnabled(e.target.checked)}
                            />
                            <span>Telegram Bot 双向通道</span>
                          </label>
                          <button
                            type="button"
                            className="k-pill-btn"
                            disabled={!tgEnabled || testingChannel === 'telegram'}
                            onClick={() => void handleTestChannel('telegram')}
                          >
                            {testingChannel === 'telegram' ? (
                              <Loader2 size={11} className="k-spin" />
                            ) : (
                              <Send size={11} />
                            )}
                            测试推送
                          </button>
                        </div>
                        <div className="kbw-field">
                          <span>Bot Token (@BotFather)</span>
                          <input
                            type="password"
                            className="k-input"
                            value={tgBotToken}
                            placeholder="123456789:AAF..."
                            onChange={(e) => setTgBotToken(e.target.value)}
                          />
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                          <div className="kbw-field">
                            <span>默认推送 Chat ID</span>
                            <input
                              type="text"
                              className="k-input"
                              value={tgDefaultChatId}
                              placeholder="例如：-100123456789"
                              onChange={(e) => setTgDefaultChatId(e.target.value)}
                            />
                          </div>
                          <div className="kbw-field">
                            <span>允许入站 Chat ID 白名单</span>
                            <input
                              type="text"
                              className="k-input"
                              value={tgAllowedChats}
                              placeholder="逗号分隔，留空不限制"
                              onChange={(e) => setTgAllowedChats(e.target.value)}
                            />
                          </div>
                        </div>
                        <label className="k-checkbox">
                          <input
                            type="checkbox"
                            checked={tgPollInbound}
                            onChange={(e) => setTgPollInbound(e.target.checked)}
                          />
                          <span>开启后台 getUpdates 轮询（无需公网 IP 即可在 Telegram 直接对话派活）</span>
                        </label>
                      </div>

                      {/* Generic Webhook */}
                      <div className="kbw-card">
                        <div className="kbw-panel__head">
                          <label className="k-checkbox" style={{ fontWeight: 600, color: 'var(--ink)' }}>
                            <input
                              type="checkbox"
                              checked={whEnabled}
                              onChange={(e) => setWhEnabled(e.target.checked)}
                            />
                            <span>通用 Inbound / Outbound Webhook</span>
                          </label>
                          <button
                            type="button"
                            className="k-pill-btn"
                            disabled={!whEnabled || testingChannel === 'webhook'}
                            onClick={() => void handleTestChannel('webhook')}
                          >
                            {testingChannel === 'webhook' ? (
                              <Loader2 size={11} className="k-spin" />
                            ) : (
                              <Send size={11} />
                            )}
                            测试推送
                          </button>
                        </div>
                        <div className="kbw-field">
                          <span>入站鉴权 Token (路径末尾 :token 或 X-Webhook-Signature)</span>
                          <input
                            type="text"
                            className="k-input"
                            value={whSecretToken}
                            placeholder="自定义高强度随机 Token"
                            onChange={(e) => setWhSecretToken(e.target.value)}
                          />
                        </div>
                        <div className="kbw-field">
                          <span>出站回调 Outbound URL（接收任务交付与主动通知）</span>
                          <input
                            type="text"
                            className="k-input"
                            value={whOutboundUrl}
                            placeholder="https://example.com/airhelm-callback"
                            onChange={(e) => setWhOutboundUrl(e.target.value)}
                          />
                        </div>
                        <div className="kbw-field">
                          <span>外部触发最高权限上限 (Grant Ceiling)</span>
                          <select
                            className="k-input"
                            value={whGrantCeiling}
                            onChange={(e) => setWhGrantCeiling(e.target.value as BotGrantLevel)}
                          >
                            {GRANT_LEVELS.map((lvl) => (
                              <option key={lvl.value} value={lvl.value}>
                                {lvl.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="k-btn k-btn--primary"
                          disabled={savingChannels}
                          onClick={() => void handleSaveChannels()}
                        >
                          {savingChannels ? (
                            <Loader2 size={12} className="k-spin" />
                          ) : (
                            <Save size={12} />
                          )}
                          保存渠道配置
                        </button>
                      </div>
                    </div>
                  )}

                  {/* TAB 5: BRAIN, GRANTS, TOOLS, LIMITS & HANDOFF */}
                  {drawerTab === 'brain' && (
                    <div className="kbw-panel">
                      <div className="kbw-card">
                        <div className="kbw-panel__head" style={{ marginBottom: 4 }}>
                          <span>角色大脑 (ROLE.md)</span>
                        </div>
                        <textarea
                          className="k-textarea k-textarea--mono"
                          rows={7}
                          value={roleDraft}
                          onChange={(e) => setRoleDraft(e.target.value)}
                          placeholder="定义 Bot 的职责边界、代码风格和汇报方式…"
                        />
                      </div>

                      <div className="kbw-card">
                        <div className="kbw-panel__head" style={{ marginBottom: 4 }}>
                          <span>项目授权矩阵（4 级权限）</span>
                        </div>
                        {editGrants.length === 0 ? (
                          <div className="kbw-empty-note" style={{ padding: '8px 10px' }}>
                            当前无长期授权项目。Bot 仍可在自身独立空间工作，或在对话中按需弹出一次性/长期授权卡片。
                          </div>
                        ) : (
                          <div className="kbw-grant-list">
                            {editGrants.map((g) => (
                              <div key={g.projectPath} className="kbw-grant-row">
                                <div className="kbw-grant-row__info">
                                  <strong>{shortProjectName(g.projectPath, realProjects)}</strong>
                                  <span title={g.projectPath}>{g.projectPath}</span>
                                </div>
                                <select
                                  className="k-input"
                                  style={{ width: 118, height: 28, fontSize: 11.5, flex: 'none' }}
                                  value={g.level}
                                  disabled={savingBrain}
                                  onChange={(e) => {
                                    const level = e.target.value as BotGrantLevel;
                                    const nextGrants = editGrants.map((item) =>
                                      item.projectPath === g.projectPath ? { ...item, level } : item,
                                    );
                                    void persistGrants(
                                      nextGrants,
                                      `已更新「${shortProjectName(g.projectPath, realProjects)}」权限为 ${level}`,
                                    );
                                  }}
                                >
                                  {GRANT_LEVELS.map((lvl) => (
                                    <option key={lvl.value} value={lvl.value}>
                                      {lvl.label}
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  className="k-icon-btn"
                                  title="移除授权"
                                  disabled={savingBrain}
                                  onClick={() => {
                                    const nextGrants = editGrants.filter(
                                      (item) => item.projectPath !== g.projectPath,
                                    );
                                    void persistGrants(
                                      nextGrants,
                                      `已移除项目授权「${shortProjectName(g.projectPath, realProjects)}」`,
                                    );
                                  }}
                                >
                                  <X size={13} />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="kbw-field" style={{ marginTop: 6 }}>
                          <select
                            className="k-input"
                            value={grantPickPath}
                            disabled={savingBrain}
                            onChange={(e) => {
                              const picked = e.target.value;
                              if (!picked) {
                                setGrantPickPath('');
                                return;
                              }
                              setCustomGrantPath('');
                              void handleAddGrant(picked);
                            }}
                          >
                            <option value="">从已有项目选择（选中即自动授权保存）…</option>
                            {realProjects
                              .filter((p) => !editGrants.some((g) => g.projectPath === p.fullPath))
                              .map((p) => (
                                <option key={p.projectId} value={p.fullPath}>
                                  {p.displayName} ({p.fullPath})
                                </option>
                              ))}
                          </select>
                        </div>
                        <div className="kbw-field">
                          <input
                            type="text"
                            className="k-input"
                            value={customGrantPath}
                            disabled={savingBrain}
                            placeholder="或输入任意本地目录路径（如 /Users/... 或 ~/...，回车添加）"
                            onChange={(e) => {
                              setCustomGrantPath(e.target.value);
                              if (e.target.value) setGrantPickPath('');
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && customGrantPath.trim()) {
                                e.preventDefault();
                                void handleAddGrant();
                              }
                            }}
                          />
                        </div>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <select
                            className="k-input"
                            style={{ flex: 1, height: 30, fontSize: 12 }}
                            value={grantPickLevel}
                            disabled={savingBrain}
                            onChange={(e) => setGrantPickLevel(e.target.value as BotGrantLevel)}
                          >
                            {GRANT_LEVELS.map((lvl) => (
                              <option key={lvl.value} value={lvl.value}>
                                {lvl.label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="k-pill-btn"
                            disabled={
                              savingBrain || !(customGrantPath.trim() || grantPickPath.trim())
                            }
                            onClick={() => void handleAddGrant()}
                          >
                            <FolderPlus size={12.5} /> 添加并保存
                          </button>
                        </div>
                      </div>

                      {/* Bot-scoped Custom Skills & MCP Servers (P2) */}
                      <div className="kbw-card">
                        <div className="kbw-panel__head" style={{ marginBottom: 4 }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <Wrench size={12.5} /> 专属技能与外部 MCP 工具
                          </span>
                        </div>
                        <div className="kbw-field">
                          <span>重点激活技能名（逗号分隔，自动注入角色能力提示）</span>
                          <input
                            type="text"
                            className="k-input"
                            value={ownSkillsText}
                            placeholder="例如：backend-module-standards, diagnosing-bugs"
                            onChange={(e) => setOwnSkillsText(e.target.value)}
                          />
                        </div>
                        <label className="k-checkbox">
                          <input
                            type="checkbox"
                            checked={useInstalledTools}
                            onChange={(e) => setUseInstalledTools(e.target.checked)}
                          />
                          <span>允许继承本机已安装全局 Skills / 插件</span>
                        </label>

                        {ownMcpServers.length > 0 && (
                          <div className="kbw-grant-list" style={{ marginTop: 4 }}>
                            {ownMcpServers.map((srv) => (
                              <div key={srv.name} className="kbw-grant-row">
                                <div className="kbw-grant-row__info">
                                  <strong>
                                    {srv.name} ({srv.transport})
                                  </strong>
                                  <span>
                                    {srv.transport === 'http'
                                      ? srv.url
                                      : `${srv.command} ${(srv.args ?? []).join(' ')}`}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  className="k-icon-btn"
                                  title="移除专属 MCP"
                                  onClick={() =>
                                    setOwnMcpServers((prev) =>
                                      prev.filter((item) => item.name !== srv.name),
                                    )
                                  }
                                >
                                  <X size={13} />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        <div
                          style={{
                            display: 'grid',
                            gridTemplateColumns: '1fr 90px',
                            gap: 6,
                            marginTop: 4,
                          }}
                        >
                          <input
                            type="text"
                            className="k-input"
                            style={{ height: 28, fontSize: 12 }}
                            value={mcpDraftName}
                            placeholder="专属 MCP 名称（如 sentry）"
                            onChange={(e) => setMcpDraftName(e.target.value)}
                          />
                          <select
                            className="k-input"
                            style={{ height: 28, fontSize: 12 }}
                            value={mcpDraftTransport}
                            onChange={(e) =>
                              setMcpDraftTransport(e.target.value as 'http' | 'stdio')
                            }
                          >
                            <option value="http">HTTP</option>
                            <option value="stdio">stdio</option>
                          </select>
                        </div>
                        <input
                          type="text"
                          className="k-input"
                          style={{ height: 28, fontSize: 12 }}
                          value={mcpDraftTarget}
                          placeholder={
                            mcpDraftTransport === 'http'
                              ? 'https://mcp.example.com/mcp'
                              : '启动命令（如 npx）'
                          }
                          onChange={(e) => setMcpDraftTarget(e.target.value)}
                        />
                        {mcpDraftTransport === 'stdio' && (
                          <input
                            type="text"
                            className="k-input"
                            style={{ height: 28, fontSize: 12 }}
                            value={mcpDraftArgs}
                            placeholder="启动参数（空格分隔，如 -y @sentry/mcp-server）"
                            onChange={(e) => setMcpDraftArgs(e.target.value)}
                          />
                        )}
                        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="k-pill-btn"
                            onClick={handleAddCustomMcp}
                          >
                            <Plus size={12} /> 添加专属 MCP（保存后生效）
                          </button>
                        </div>
                      </div>

                      {/* Safety Limits (P0/P1) */}
                      <div className="kbw-card">
                        <div className="kbw-panel__head" style={{ marginBottom: 4 }}>
                          <span>安全护栏与预算限额</span>
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                          <div className="kbw-field">
                            <span>最大并发子任务</span>
                            <input
                              type="number"
                              min={1}
                              className="k-input"
                              value={limitMaxConcurrent}
                              placeholder="默认不限"
                              onChange={(e) => setLimitMaxConcurrent(e.target.value)}
                            />
                          </div>
                          <div className="kbw-field">
                            <span>单日派单上限</span>
                            <input
                              type="number"
                              min={1}
                              className="k-input"
                              value={limitMaxDaily}
                              placeholder="默认不限"
                              onChange={(e) => setLimitMaxDaily(e.target.value)}
                            />
                          </div>
                          <div className="kbw-field">
                            <span>单任务超时 (分钟)</span>
                            <input
                              type="number"
                              min={1}
                              className="k-input"
                              value={limitTimeMinutes}
                              placeholder="超时自动熔断终止"
                              onChange={(e) => setLimitTimeMinutes(e.target.value)}
                            />
                          </div>
                          <div className="kbw-field">
                            <span>无人值守连续唤醒上限</span>
                            <input
                              type="number"
                              min={1}
                              className="k-input"
                              value={limitMaxUnattended}
                              placeholder="默认 6 轮防死循环"
                              onChange={(e) => setLimitMaxUnattended(e.target.value)}
                            />
                          </div>
                        </div>
                      </div>

                      {/* Identity & Model */}
                      <div className="kbw-card">
                        <div className="kbw-panel__head" style={{ marginBottom: 4 }}>
                          <span>身份、@Handle 与主脑引擎</span>
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 130px', gap: 8 }}>
                          <div className="kbw-field">
                            <span>名称</span>
                            <input
                              type="text"
                              className="k-input"
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                            />
                          </div>
                          <div className="kbw-field">
                            <span>@handle 标识</span>
                            <input
                              type="text"
                              className="k-input"
                              value={editHandle}
                              placeholder="reviewer"
                              onChange={(e) => setEditHandle(e.target.value)}
                            />
                          </div>
                        </div>
                        <div className="kbw-field">
                          <span>简介</span>
                          <input
                            type="text"
                            className="k-input"
                            value={editDesc}
                            onChange={(e) => setEditDesc(e.target.value)}
                          />
                        </div>
                        <div className="kbw-field">
                          <span>主脑默认代理（支持五大引擎全量 MCP 注入）</span>
                          <select
                            className="k-input"
                            value={editProvider}
                            onChange={(e) => setEditProvider(e.target.value as ProviderId)}
                          >
                            {PROVIDERS.map((p) => (
                              <option key={p} value={p}>
                                {PROVIDER_META[p]?.name ?? p}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="k-avatar-picker" style={{ marginTop: 4 }}>
                          {BOT_AVATAR_PRESETS.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              className="k-avatar-choice"
                              data-active={editPreset === p.id ? 'true' : undefined}
                              title={p.label}
                              onClick={() => setEditPreset(p.id)}
                            >
                              <BotAvatar preset={p.id} palette={editPalette} size={24} />
                            </button>
                          ))}
                        </div>
                        <div className="k-palette-picker">
                          {BOT_AVATAR_PALETTES.map((pal) => (
                            <button
                              key={pal.id}
                              type="button"
                              className="k-palette-dot"
                              data-active={editPalette === pal.id ? 'true' : undefined}
                              style={{ background: pal.accent }}
                              title={pal.label}
                              onClick={() => setEditPalette(pal.id)}
                            >
                              {editPalette === pal.id && <Check size={10} color="#fff" />}
                            </button>
                          ))}
                        </div>
                      </div>

                      {bots.length > 1 && (
                        <div className="kbw-card">
                          <div className="kbw-panel__head" style={{ marginBottom: 4 }}>
                            <span>工单制跨 Bot 协同 (Ticket Handoff)</span>
                          </div>
                          <select
                            className="k-input"
                            value={handoffTargetId}
                            onChange={(e) => setHandoffTargetId(e.target.value)}
                          >
                            <option value="">选择接收工单的 Bot…</option>
                            {bots
                              .filter((b) => b.botId !== selectedBot.botId)
                              .map((b) => (
                                <option key={b.botId} value={b.botId}>
                                  {b.name} {b.handle ? `(@${b.handle})` : ''}
                                </option>
                              ))}
                          </select>
                          <input
                            type="text"
                            className="k-input"
                            value={handoffTitle}
                            placeholder="工单标题（可选）"
                            onChange={(e) => setHandoffTitle(e.target.value)}
                          />
                          <textarea
                            className="k-textarea"
                            rows={2}
                            value={handoffBrief}
                            placeholder="交接工单说明（将在目标 Bot 下创建独立工单子会话，完成后自动回传结论）…"
                            onChange={(e) => setHandoffBrief(e.target.value)}
                          />
                          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button
                              type="button"
                              className="k-pill-btn"
                              disabled={handingOff || !handoffTargetId || !handoffBrief.trim()}
                              onClick={() => void handleHandoff()}
                            >
                              {handingOff ? (
                                <Loader2 size={12} className="k-spin" />
                              ) : (
                                <Send size={12} />
                              )}
                              派发协同工单
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="kbw-brain-foot">
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="k-pill-btn"
                            onClick={() => void handleTogglePause()}
                          >
                            {selectedBot.paused ? <Play size={12} /> : <Pause size={12} />}
                            {selectedBot.paused ? '恢复' : '暂停'}
                          </button>
                          <button
                            type="button"
                            className="k-pill-btn"
                            onClick={() => void handleExportBot()}
                          >
                            <Download size={12} /> 导出
                          </button>
                          <button
                            type="button"
                            className="k-pill-btn k-pill-btn--danger"
                            disabled={deletingBot}
                            onClick={() => void handleDeleteBot()}
                          >
                            <Trash2 size={12} /> 删除
                          </button>
                        </div>
                        <button
                          type="button"
                          className="k-btn k-btn--primary"
                          disabled={savingBrain}
                          onClick={() => void handleSaveBrainAndSettings()}
                        >
                          {savingBrain ? <Loader2 size={12} className="k-spin" /> : <Save size={12} />}
                          保存全部更改
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </aside>
            )}
          </div>
        </>
      )}

      {/* Create Bot Modal */}
      {createOpen && (
        <div
          className="k-modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setCreateOpen(false);
          }}
        >
          <div className="k-modal" style={{ width: 'min(560px, 94vw)' }}>
            <div className="k-modal__head">
              <h3>新建数字员工 (Bot)</h3>
              <button type="button" className="k-icon-btn" onClick={() => setCreateOpen(false)}>
                <X size={16} />
              </button>
            </div>

            <div className="k-modal__body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <BotAvatar preset={newPreset} palette={newPalette} size={48} />
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 6 }}>
                    <input
                      type="text"
                      className="k-input"
                      value={newName}
                      autoFocus
                      placeholder="数字员工名称（如：强哥、架构师、QA）"
                      onChange={(e) => setNewName(e.target.value)}
                    />
                    <input
                      type="text"
                      className="k-input"
                      value={newHandle}
                      placeholder="@handle（可选）"
                      onChange={(e) => setNewHandle(e.target.value)}
                    />
                  </div>
                  <input
                    type="text"
                    className="k-input"
                    value={newDesc}
                    placeholder="一句话职责简介（可选）"
                    onChange={(e) => setNewDesc(e.target.value)}
                  />
                </div>
              </div>

              <div className="k-bot-field">
                <span>主脑执行引擎（五大引擎均支持完整 Coordinator MCP 工具链）</span>
                <select
                  className="k-input"
                  value={newProvider}
                  onChange={(e) => setNewProvider(e.target.value as ProviderId)}
                >
                  {PROVIDERS.map((p) => (
                    <option key={p} value={p}>
                      {PROVIDER_META[p]?.name ?? p}
                    </option>
                  ))}
                </select>
              </div>

              <div className="k-bot-field">
                <span>折纸头像与主题色</span>
                <div className="k-avatar-picker">
                  {BOT_AVATAR_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="k-avatar-choice"
                      data-active={newPreset === p.id ? 'true' : undefined}
                      title={p.label}
                      onClick={() => setNewPreset(p.id)}
                    >
                      <BotAvatar preset={p.id} palette={newPalette} size={26} />
                    </button>
                  ))}
                </div>
                <div className="k-palette-picker">
                  {BOT_AVATAR_PALETTES.map((pal) => (
                    <button
                      key={pal.id}
                      type="button"
                      className="k-palette-dot"
                      data-active={newPalette === pal.id ? 'true' : undefined}
                      style={{ background: pal.accent }}
                      title={pal.label}
                      onClick={() => setNewPalette(pal.id)}
                    >
                      {newPalette === pal.id && <Check size={11} color="#fff" />}
                    </button>
                  ))}
                </div>
              </div>

              {realProjects.length > 0 && (
                <div className="k-bot-field">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span>初始授权项目（已选 {newGrants.length} 个 · 未选项目后续也可在对话中一键授权）</span>
                    {realProjects.length > 5 && (
                      <input
                        type="text"
                        className="k-input"
                        style={{ width: 160, height: 26, fontSize: 12 }}
                        value={newGrantSearch}
                        placeholder="筛选项目…"
                        onChange={(e) => setNewGrantSearch(e.target.value)}
                      />
                    )}
                  </div>
                  <div className="k-grant-checklist" style={{ maxHeight: 160, overflowY: 'auto' }}>
                    {filteredCreateProjects.map((p) => {
                      const existing = newGrants.find((g) => g.projectPath === p.fullPath);
                      return (
                        <div key={p.projectId} className="k-grant-check-row">
                          <label className="k-checkbox" style={{ flex: 1 }}>
                            <input
                              type="checkbox"
                              checked={Boolean(existing)}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setNewGrants((prev) => [
                                    ...prev,
                                    { projectPath: p.fullPath, level: 'commands' },
                                  ]);
                                } else {
                                  setNewGrants((prev) =>
                                    prev.filter((g) => g.projectPath !== p.fullPath),
                                  );
                                }
                              }}
                            />
                            <span title={p.fullPath}>{p.displayName}</span>
                          </label>
                          {existing && (
                            <select
                              className="k-input"
                              style={{ width: 136, height: 26, fontSize: 12 }}
                              value={existing.level}
                              onChange={(e) => {
                                const level = e.target.value as BotGrantLevel;
                                setNewGrants((prev) =>
                                  prev.map((g) =>
                                    g.projectPath === p.fullPath ? { ...g, level } : g,
                                  ),
                                );
                              }}
                            >
                              {GRANT_LEVELS.map((lvl) => (
                                <option key={lvl.value} value={lvl.value}>
                                  {lvl.label}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="k-bot-field">
                <span>ROLE.md 初始角色设定（可选，留空自动生成）</span>
                <textarea
                  className="k-textarea k-textarea--mono"
                  rows={4}
                  value={newRole}
                  placeholder="例如：你是我的全栈技术负责人，熟悉 TypeScript 与 FastAPI，排查问题先看日志，改完代码必须跑通单测并提交 report_delivery…"
                  onChange={(e) => setNewRole(e.target.value)}
                />
              </div>
            </div>

            <div className="k-modal__foot">
              <button type="button" className="k-btn k-btn--outline" onClick={() => setCreateOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="k-btn k-btn--primary"
                disabled={creating || !newName.trim()}
                onClick={() => void handleCreateBot()}
              >
                {creating ? <Loader2 size={13} className="k-spin" /> : <Plus size={13} />}
                创建数字员工
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Diff Review & Delivery Modal */}
      {diffModal && (
        <div
          className="k-modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDiffModal(null);
          }}
        >
          <div className="k-modal" style={{ width: 'min(840px, 94vw)', maxHeight: '86vh' }}>
            <div className="k-modal__head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <GitBranch size={15} />
                <h3>交付审阅：{diffModal.work.title}</h3>
                {diffModal.branchName && (
                  <code style={{ fontSize: 11.5, color: 'var(--accent)' }}>{diffModal.branchName}</code>
                )}
              </div>
              <button type="button" className="k-icon-btn" onClick={() => setDiffModal(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="k-modal__body" style={{ overflow: 'auto', maxHeight: '60vh' }}>
              {diffModal.work.delivery?.checks && diffModal.work.delivery.checks.length > 0 && (
                <div className="kbw-check-list" style={{ marginBottom: 8 }}>
                  {diffModal.work.delivery.checks.map((chk, idx) => (
                    <span
                      key={`${chk.name}-${idx}`}
                      className="kbw-check-chip"
                      data-ok={chk.ok ? 'true' : 'false'}
                    >
                      {chk.ok ? <Check size={10} /> : <X size={10} />}
                      {chk.name}
                      {chk.detail ? ` · ${chk.detail}` : ''}
                    </span>
                  ))}
                </div>
              )}
              {diffModal.status && (
                <pre className="k-code-card__pre" style={{ marginBottom: 10 }}>
                  <code>{diffModal.status}</code>
                </pre>
              )}
              <pre className="k-code-card__pre">
                <code>{diffModal.diff || '（当前隔离工作树暂无代码 Diff）'}</code>
              </pre>
            </div>
            <div className="k-modal__foot">
              <button type="button" className="k-btn k-btn--outline" onClick={() => setDiffModal(null)}>
                关闭
              </button>
              {diffModal.work.status === 'delivered' && (
                <>
                  <button
                    type="button"
                    className="k-btn k-btn--danger"
                    disabled={resolvingWorkId === diffModal.work.workId}
                    onClick={() => void handleResolveDelivery(diffModal.work, 'discard')}
                  >
                    丢弃改动
                  </button>
                  {diffModal.work.branchName && (
                    <>
                      <button
                        type="button"
                        className="k-btn k-btn--outline"
                        disabled={resolvingWorkId === diffModal.work.workId}
                        onClick={() => void handleResolveDelivery(diffModal.work, 'keep_branch')}
                      >
                        <GitBranch size={13} /> 保留本地分支
                      </button>
                      <button
                        type="button"
                        className="k-btn k-btn--outline"
                        disabled={resolvingWorkId === diffModal.work.workId}
                        onClick={() => void handleResolveDelivery(diffModal.work, 'push_pr')}
                      >
                        <GitPullRequest size={13} /> 推送并提 PR
                      </button>
                      <button
                        type="button"
                        className="k-btn k-btn--primary"
                        disabled={resolvingWorkId === diffModal.work.workId}
                        onClick={() => void handleResolveDelivery(diffModal.work, 'merge')}
                      >
                        <GitMerge size={13} /> 安全合并回主分支
                      </button>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
