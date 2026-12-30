import {
  Bot,
  Check,
  CheckCircle2,
  Eye,
  FileText,
  FolderPlus,
  GitBranch,
  GitMerge,
  Loader2,
  MessageSquarePlus,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  Save,
  Send,
  Settings2,
  Shield,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import {
  BOT_AVATAR_PALETTES,
  BOT_AVATAR_PRESETS,
  BotAvatar,
} from '@desktop/components/BotAvatar';
import { Composer, type ComposerAttachment } from '@desktop/components/Composer';
import { ProviderBadge } from '@desktop/components/ProviderBadge';
import { ThreadView } from '@desktop/components/ThreadView';
import { bridgeApi } from '@desktop/lib/bridgeApi';
import { PROVIDER_META, formatRelativeAge } from '@desktop/lib/prefs';
import type {
  BotGrantLevel,
  BotProjectGrant,
  BotRecord,
  BotWorkRun,
  NormalizedMessage,
  PendingApproval,
  ProjectRecord,
  ProviderCapability,
  ProviderId,
  ProviderModelOption,
  TokenUsageSnapshot,
} from '@desktop/lib/types';

type DrawerTab = 'tasks' | 'memory' | 'brain';

const GRANT_LEVELS: Array<{ value: BotGrantLevel; label: string; desc: string }> = [
  { value: 'read', label: '只读 (read)', desc: '仅阅读与分析，禁止改代码' },
  { value: 'write', label: '读写 (write)', desc: '允许读写文件（隔离分支）' },
  { value: 'commands', label: '命令 (commands)', desc: '读写 + 执行测试/构建命令' },
  { value: 'full', label: '全权 (full)', desc: '无审批障碍自动执行' },
];

const PROVIDERS: ProviderId[] = ['antigravity', 'claude', 'codex', 'opencode', 'cursor'];

function shortProjectName(fullPath: string, projects: ProjectRecord[]): string {
  const matched = projects.find((p) => p.fullPath === fullPath);
  if (matched) return matched.displayName;
  const parts = fullPath.split('/').filter(Boolean);
  return parts[parts.length - 1] || fullPath;
}

function workStatusMeta(status: BotWorkRun['status']): { label: string; tone: string } {
  switch (status) {
    case 'running':
      return { label: '运行中', tone: 'running' };
    case 'delivered':
      return { label: '待验收', tone: 'delivered' };
    case 'merged':
      return { label: '已合并', tone: 'merged' };
    case 'discarded':
      return { label: '已丢弃', tone: 'muted' };
    case 'failed':
      return { label: '失败', tone: 'failed' };
    default:
      return { label: status, tone: 'muted' };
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

export function BotsView({
  bots,
  selectedBotId,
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
  onSelectBot: (botId: string | null) => void;
  onRefreshBots: () => Promise<void> | void;
  onOpenSession: (sessionId: string, projectId: string | null, provider: ProviderId) => void;
  onSendToBot: (botId: string, text: string, attachments: ComposerAttachment[]) => void;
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

  const selectedBot = useMemo(
    () => bots.find((b) => b.botId === selectedBotId) ?? bots[0] ?? null,
    [bots, selectedBotId],
  );

  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('tasks');
  const [createOpen, setCreateOpen] = useState(false);

  // Create Bot modal state
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPreset, setNewPreset] = useState('fox');
  const [newPalette, setNewPalette] = useState('amber');
  const [newProvider, setNewProvider] = useState<ProviderId>('antigravity');
  const [newGrants, setNewGrants] = useState<BotProjectGrant[]>([]);
  const [newGrantSearch, setNewGrantSearch] = useState('');
  const [newRole, setNewRole] = useState('');
  const [creating, setCreating] = useState(false);

  // Brain & Settings editor state
  const [roleDraft, setRoleDraft] = useState('');
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editPreset, setEditPreset] = useState('fox');
  const [editPalette, setEditPalette] = useState('amber');
  const [editProvider, setEditProvider] = useState<ProviderId>('antigravity');
  const [editGrants, setEditGrants] = useState<BotProjectGrant[]>([]);
  const [grantPickPath, setGrantPickPath] = useState('');
  const [customGrantPath, setCustomGrantPath] = useState('');
  const [grantPickLevel, setGrantPickLevel] = useState<BotGrantLevel>('commands');
  const [savingBrain, setSavingBrain] = useState(false);
  const [deletingBot, setDeletingBot] = useState(false);

  // Notes state
  const [selectedNoteName, setSelectedNoteName] = useState<string | null>(null);
  const [noteNameDraft, setNoteNameDraft] = useState('');
  const [noteContentDraft, setNoteContentDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  // Manual work dispatch state (collapsible inside Tasks drawer)
  const [showManualDispatch, setShowManualDispatch] = useState(false);
  const [workProjectPath, setWorkProjectPath] = useState('');
  const [workTitle, setWorkTitle] = useState('');
  const [workPrompt, setWorkPrompt] = useState('');
  const [workUseWorktree, setWorkUseWorktree] = useState(true);
  const [dispatching, setDispatching] = useState(false);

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
  const [handoffBrief, setHandoffBrief] = useState('');
  const [handingOff, setHandingOff] = useState(false);

  // Sync editor fields when selectedBot changes
  useEffect(() => {
    if (!selectedBot) return;
    setRoleDraft(selectedBot.roleMarkdown || '');
    setEditName(selectedBot.name);
    setEditDesc(selectedBot.description || '');
    setEditPreset(selectedBot.avatarPreset || 'fox');
    setEditPalette(selectedBot.avatarPalette || 'amber');
    setEditProvider(selectedBot.provider || 'antigravity');
    setEditGrants(selectedBot.grants ?? []);
    setGrantPickPath('');
    setCustomGrantPath('');
    setWorkProjectPath(selectedBot.grants?.[0]?.projectPath ?? '');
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
    setWorkProjectPath((prev) =>
      prev && (selectedBot.grants ?? []).some((g) => g.projectPath === prev)
        ? prev
        : (selectedBot.grants?.[0]?.projectPath ?? ''),
    );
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

  const handleOpenCreate = () => {
    setNewName('');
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
        description: newDesc.trim(),
        avatarPreset: newPreset,
        avatarPalette: newPalette,
        provider: newProvider,
        grants: newGrants,
        roleMarkdown: newRole.trim() || undefined,
      });
      await onRefreshBots();
      onSelectBot(created.botId);
      setCreateOpen(false);
      onNotify(`已创建数字员工「${created.name}」，现在可以直接在对话框里给它派活`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '创建 Bot 失败');
    } finally {
      setCreating(false);
    }
  };

  const persistGrants = async (nextGrants: BotProjectGrant[], successMessage: string): Promise<boolean> => {
    if (!selectedBot) return false;
    const prevGrants = editGrants;
    setEditGrants(nextGrants);
    setSavingBrain(true);
    try {
      const updated = await bridgeApi.updateBot(selectedBot.botId, { grants: nextGrants });
      setEditGrants(updated.grants ?? []);
      setWorkProjectPath((prev) =>
        prev && updated.grants.some((g) => g.projectPath === prev)
          ? prev
          : (updated.grants[0]?.projectPath ?? ''),
      );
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

    setSavingBrain(true);
    try {
      const updated = await bridgeApi.updateBot(selectedBot.botId, {
        name: editName.trim() || selectedBot.name,
        description: editDesc.trim(),
        avatarPreset: editPreset,
        avatarPalette: editPalette,
        provider: editProvider,
        grants: grantsToSave,
        roleMarkdown: roleDraft,
      });
      setEditGrants(updated.grants ?? []);
      setGrantPickPath('');
      setCustomGrantPath('');
      setWorkProjectPath((prev) =>
        prev && updated.grants.some((g) => g.projectPath === prev)
          ? prev
          : (updated.grants[0]?.projectPath ?? ''),
      );
      await onRefreshBots();
      onNotify('已保存大脑指令与授权配置（下轮对话自动生效）');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存设置失败');
    } finally {
      setSavingBrain(false);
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
      onSelectBot(remaining[0]?.botId ?? null);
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
      onNotify(`已保存笔记 ${saved.name}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存笔记失败');
    } finally {
      setSavingNote(false);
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
    if (!workProjectPath) {
      onNotify('请先选择已授权的项目（或先在「大脑与授权」中添加项目）');
      return;
    }
    if (!workPrompt.trim()) {
      onNotify('请输入任务说明');
      return;
    }
    setDispatching(true);
    try {
      const work = await bridgeApi.dispatchBotWork(selectedBot.botId, {
        projectPath: workProjectPath,
        title: workTitle.trim() || workPrompt.trim().slice(0, 40),
        prompt: workPrompt.trim(),
        useWorktree: workUseWorktree,
      });
      setWorkTitle('');
      setWorkPrompt('');
      setShowManualDispatch(false);
      await onRefreshBots();
      onNotify(
        work.branchName
          ? `已在隔离分支 ${work.branchName} 启动任务，完成后会自动在主对话汇报`
          : '已在后台启动任务，完成后会自动在主对话汇报',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '派发任务失败');
    } finally {
      setDispatching(false);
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

  const handleResolveDelivery = async (work: BotWorkRun, action: 'merge' | 'discard') => {
    if (!selectedBot) return;
    setResolvingWorkId(work.workId);
    try {
      await bridgeApi.resolveBotDelivery(selectedBot.botId, work.workId, action);
      setDiffModal(null);
      await onRefreshBots();
      onNotify(action === 'merge' ? `已合并分支 ${work.branchName ?? ''} 并清理 Worktree` : '已丢弃改动并清理 Worktree');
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
      await bridgeApi.handoffToBot(selectedBot.botId, handoffTargetId, handoffBrief.trim());
      setHandoffBrief('');
      await onRefreshBots();
      onNotify('已向目标 Bot 发送任务交接');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '任务交接失败');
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

  const runningWorks = useMemo(
    () => (selectedBot?.workRuns ?? []).filter((w) => w.status === 'running'),
    [selectedBot],
  );
  const deliveredWorks = useMemo(
    () => (selectedBot?.workRuns ?? []).filter((w) => w.status === 'delivered'),
    [selectedBot],
  );

  const botHasMessages =
    Boolean(selectedBot?.mainSessionId) &&
    (isThreadLoading || isThreadBusy || messages.length > 0 || Boolean(streamingText));

  const starterPrompts = useMemo(() => {
    if (!selectedBot) return [];
    const firstGrant = selectedBot.grants?.[0];
    return [
      {
        label: '确认身份与授权项目',
        text: '你好！请介绍一下你的职责，列出你目前记着的笔记和已经授权给你的项目清单。',
      },
      {
        label: '沉淀一条测试记忆',
        text: '请帮我把一条约定写入你的 notes/ 长期记忆文件（work-rules.md）：所有代码修改必须先跑测试再交付，并把改动摘要汇报给我。',
      },
      ...(firstGrant
        ? [
            {
              label: `派活巡检 ${shortProjectName(firstGrant.projectPath, realProjects)}`,
              text: `请调用后台任务工具，对 ${firstGrant.projectPath} 做一次只读巡检（检查 git 状态和最近改动），完成后向我汇报结论。`,
            },
          ]
        : []),
    ];
  }, [selectedBot, realProjects]);

  return (
    <div className="kbw">
      {!selectedBot ? (
        <div className="kbw-empty-all">
          <div className="k-bot-empty__icon">
            <Bot size={28} />
          </div>
          <h2>创建你的第一位数字员工 (Bot)</h2>
          <p>
            复刻 Kettu 数字员工闭环：拥有独立角色大脑（ROLE.md）、持久 Markdown 记忆（notes/）、
            4 级项目授权矩阵，在主对话里一句话即可自主调用工具在隔离 Git Worktree 中干活并自动回传 Diff 验收。
          </p>
          <button type="button" className="k-btn k-btn--primary" onClick={handleOpenCreate}>
            <Plus size={14} /> 创建第一个 Bot
          </button>
        </div>
      ) : (
        <>
          {/* Kettu-style Bot Top Bar */}
          <header className="kbw-topbar">
            <button
              type="button"
              className="kbw-ident"
              title="点击查看或编辑大脑与授权设置"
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
              {runningWorks.length > 0 && (
                <button
                  type="button"
                  className="kbw-status-pill kbw-status-pill--run"
                  onClick={() => openDrawerTo('tasks')}
                >
                  <Loader2 size={11.5} className="k-spin" />
                  <span>{runningWorks.length} 个任务运行中</span>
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

              <button
                type="button"
                className="k-pill-btn"
                title="开启新话题（保留 ROLE.md、笔记与授权）"
                disabled={isThreadBusy}
                onClick={() => onResetBotSession(selectedBot.botId)}
              >
                <MessageSquarePlus size={13} />
                <span>新话题</span>
              </button>

              <button
                type="button"
                className="k-icon-btn"
                aria-pressed={drawerOpen}
                title={drawerOpen ? '收起右侧工作台抽屉' : '展开右侧工作台抽屉（任务 / 记忆 / 授权）'}
                onClick={() => setDrawerOpen((v) => !v)}
              >
                {drawerOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
              </button>
            </div>
          </header>

          {/* Kettu-style 2-Column Unified Body: Live Chat (Primary) + Right Collapsible Drawer */}
          <div className="kbw-body">
            <div className="kbw-chat">
              {botHasMessages && selectedBot.mainSessionId ? (
                <ThreadView
                  sessionId={selectedBot.mainSessionId}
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
                    <h2 className="kbw-hero__title">{selectedBot.name}</h2>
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
                            ? `已授权 ${selectedBot.grants.length} 个项目`
                            : '暂未授权项目（点此添加）'}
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
                    </div>

                    {!selectedBot.paused && (
                      <div className="kbw-starters">
                        {starterPrompts.map((item) => (
                          <button
                            key={item.label}
                            type="button"
                            className="kbw-starter"
                            onClick={() => onSendToBot(selectedBot.botId, item.text, [])}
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

              {/* Inline Pending Delivery Strip above Composer */}
              {deliveredWorks.length > 0 && (
                <div className="kbw-delivery-strip">
                  <div className="kbw-delivery-strip__info">
                    <CheckCircle2 size={14} style={{ color: 'var(--success)', flex: 'none' }} />
                    <span>
                      <strong>{deliveredWorks[0].title}</strong> 已完成待验收
                      {deliveredWorks.length > 1 ? `（共 ${deliveredWorks.length} 项）` : ''}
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
                      <button
                        type="button"
                        className="k-pill-btn k-pill-btn--primary"
                        disabled={resolvingWorkId === deliveredWorks[0].workId}
                        onClick={() => void handleResolveDelivery(deliveredWorks[0], 'merge')}
                      >
                        <GitMerge size={12} /> 合并
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Live Composer docked at bottom of Bot Chat */}
              <div className="k-composer-wrap">
                {selectedBot.paused ? (
                  <div className="kbw-paused-bar">
                    <span>数字员工「{selectedBot.name}」当前已暂停</span>
                    <button type="button" className="k-pill-btn k-pill-btn--primary" onClick={() => void handleTogglePause()}>
                      <Play size={12} /> 恢复工作
                    </button>
                  </div>
                ) : (
                  <Composer
                    draftKey={`bot:${selectedBot.botId}`}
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
                    placeholder={`给 ${selectedBot.name} 下达指令（可自动调用 MCP 派发隔离分支任务或读写记忆）…`}
                    onProviderChange={() => {}}
                    onProjectChange={() => {}}
                    onModelMenuOpen={onModelMenuOpen}
                    onModelChange={onModelChange}
                    onEffortChange={onEffortChange}
                    onPermissionModeChange={onPermissionModeChange}
                    onSend={(text, attachments) => onSendToBot(selectedBot.botId, text, attachments)}
                    onSteer={onSteerBot}
                    onAbort={onAbortBot}
                  />
                )}
              </div>
            </div>

            {/* Right Collapsible Kettu Drawer: Tasks / Memory / Brain & Grants */}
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
                    <GitBranch size={13} />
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
                    <FileText size={13} />
                    <span>记忆</span>
                    {selectedBot.notes.length > 0 && (
                      <span className="kbw-drawer__badge">{selectedBot.notes.length}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    className="kbw-drawer__tab"
                    aria-selected={drawerTab === 'brain'}
                    onClick={() => setDrawerTab('brain')}
                  >
                    <Settings2 size={13} />
                    <span>大脑与授权</span>
                  </button>
                </div>

                <div className="kbw-drawer__scroll">
                  {drawerTab === 'tasks' && (
                    <div className="kbw-panel">
                      <div className="kbw-panel__head">
                        <span>工作台账与交付</span>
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
                            <span>目标授权项目</span>
                            <select
                              className="k-input"
                              value={workProjectPath}
                              onChange={(e) => setWorkProjectPath(e.target.value)}
                            >
                              {selectedBot.grants.length === 0 ? (
                                <option value="">请先在「大脑与授权」授权项目</option>
                              ) : (
                                selectedBot.grants.map((g) => (
                                  <option key={g.projectPath} value={g.projectPath}>
                                    {shortProjectName(g.projectPath, realProjects)} ({g.level})
                                  </option>
                                ))
                              )}
                            </select>
                          </div>
                          <div className="kbw-field">
                            <span>任务标题</span>
                            <input
                              type="text"
                              className="k-input"
                              value={workTitle}
                              placeholder="例如：排查接口超时并补单测"
                              onChange={(e) => setWorkTitle(e.target.value)}
                            />
                          </div>
                          <div className="kbw-field">
                            <span>任务说明</span>
                            <textarea
                              className="k-textarea"
                              rows={3}
                              value={workPrompt}
                              placeholder="具体要求与验收标准…"
                              onChange={(e) => setWorkPrompt(e.target.value)}
                            />
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <label className="k-checkbox">
                              <input
                                type="checkbox"
                                checked={workUseWorktree}
                                onChange={(e) => setWorkUseWorktree(e.target.checked)}
                              />
                              <span>隔离 Git Worktree</span>
                            </label>
                            <button
                              type="button"
                              className="k-btn k-btn--primary"
                              disabled={dispatching || selectedBot.paused || !workProjectPath || !workPrompt.trim()}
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
                          暂无后台任务。直接在左侧聊天框对「{selectedBot.name}」说要改哪个授权项目，它会自动调用 MCP 工具在隔离分支干活并回报。
                        </div>
                      ) : (
                        <div className="kbw-work-list">
                          {selectedBot.workRuns.map((work) => {
                            const meta = workStatusMeta(work.status);
                            const matchedProject = realProjects.find((p) => p.fullPath === work.projectPath);
                            return (
                              <div key={work.workId} className="kbw-work-card">
                                <div className="kbw-work-card__top">
                                  <span className={`k-work-status k-work-status--${meta.tone}`}>
                                    {work.status === 'running' && <Loader2 size={10.5} className="k-spin" />}
                                    {work.status === 'delivered' && <CheckCircle2 size={10.5} />}
                                    {work.status === 'merged' && <GitMerge size={10.5} />}
                                    {work.status === 'failed' && <XCircle size={10.5} />}
                                    {meta.label}
                                  </span>
                                  <span className="kbw-work-card__time">
                                    {formatRelativeAge(work.updatedAt)}
                                  </span>
                                </div>
                                <div className="kbw-work-card__title">{work.title}</div>
                                <div className="kbw-work-card__meta">
                                  <span>{shortProjectName(work.projectPath, realProjects)}</span>
                                  {work.branchName && <code>{work.branchName}</code>}
                                </div>
                                {work.delivery?.summary && (
                                  <div className="kbw-work-card__summary">{work.delivery.summary}</div>
                                )}
                                <div className="kbw-work-card__actions">
                                  <button
                                    type="button"
                                    className="k-pill-btn"
                                    onClick={() =>
                                      onOpenSession(
                                        work.sessionId,
                                        matchedProject?.projectId ?? null,
                                        selectedBot.provider,
                                      )
                                    }
                                  >
                                    执行日志
                                  </button>
                                  {(work.status === 'delivered' || work.status === 'running') && (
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
                                        className="k-pill-btn k-pill-btn--danger"
                                        disabled={resolvingWorkId === work.workId}
                                        onClick={() => void handleResolveDelivery(work, 'discard')}
                                      >
                                        丢弃
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {drawerTab === 'memory' && (
                    <div className="kbw-panel">
                      <div className="kbw-panel__head">
                        <span>持久记忆 (notes/*.md)</span>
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
                        <div className="kbw-note-pills">
                          {selectedBot.notes.map((n) => (
                            <div
                              key={n.name}
                              className="kbw-note-pill"
                              data-active={selectedNoteName === n.name ? 'true' : undefined}
                            >
                              <button
                                type="button"
                                className="kbw-note-pill__btn"
                                onClick={() => {
                                  setSelectedNoteName(n.name);
                                  setNoteNameDraft(n.name);
                                  setNoteContentDraft(n.content);
                                }}
                              >
                                <FileText size={11.5} />
                                <span>{n.name}</span>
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
                          <span>Markdown 内容（Bot 每次对话自动加载）</span>
                          <textarea
                            className="k-textarea k-textarea--mono"
                            rows={11}
                            value={noteContentDraft}
                            placeholder="记录长期约定、代码规范或排查结论…"
                            onChange={(e) => setNoteContentDraft(e.target.value)}
                          />
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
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

                  {drawerTab === 'brain' && (
                    <div className="kbw-panel">
                      <div className="kbw-card">
                        <div className="kbw-panel__head" style={{ marginBottom: 4 }}>
                          <span>角色大脑 (ROLE.md)</span>
                        </div>
                        <textarea
                          className="k-textarea k-textarea--mono"
                          rows={8}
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
                          <div className="kbw-empty-note" style={{ padding: '8px 0' }}>
                            尚未授权任何项目。添加授权后，Bot 即可自主对这些项目派发隔离分支任务。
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
                            placeholder="或直接输入本地目录路径（如 /Users/... 或 ~/...，回车添加）"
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
                            disabled={savingBrain || !(customGrantPath.trim() || grantPickPath.trim())}
                            onClick={() => void handleAddGrant()}
                          >
                            <FolderPlus size={12.5} /> 添加并保存
                          </button>
                        </div>
                      </div>

                      <div className="kbw-card">
                        <div className="kbw-panel__head" style={{ marginBottom: 4 }}>
                          <span>身份与模型</span>
                        </div>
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
                          <span>简介</span>
                          <input
                            type="text"
                            className="k-input"
                            value={editDesc}
                            onChange={(e) => setEditDesc(e.target.value)}
                          />
                        </div>
                        <div className="kbw-field">
                          <span>执行代理</span>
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
                            <span>交给其他 Bot 协同</span>
                          </div>
                          <select
                            className="k-input"
                            value={handoffTargetId}
                            onChange={(e) => setHandoffTargetId(e.target.value)}
                          >
                            <option value="">选择目标 Bot…</option>
                            {bots
                              .filter((b) => b.botId !== selectedBot.botId)
                              .map((b) => (
                                <option key={b.botId} value={b.botId}>
                                  {b.name}
                                </option>
                              ))}
                          </select>
                          <textarea
                            className="k-textarea"
                            rows={2}
                            value={handoffBrief}
                            placeholder="交接简报…"
                            onChange={(e) => setHandoffBrief(e.target.value)}
                          />
                          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button
                              type="button"
                              className="k-pill-btn"
                              disabled={handingOff || !handoffTargetId || !handoffBrief.trim()}
                              onClick={() => void handleHandoff()}
                            >
                              {handingOff ? <Loader2 size={12} className="k-spin" /> : <Send size={12} />}
                              交接
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="kbw-brain-foot">
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button type="button" className="k-pill-btn" onClick={() => void handleTogglePause()}>
                            {selectedBot.paused ? <Play size={12} /> : <Pause size={12} />}
                            {selectedBot.paused ? '恢复' : '暂停'}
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
                  <input
                    type="text"
                    className="k-input"
                    value={newName}
                    autoFocus
                    placeholder="数字员工名称（如：强哥、架构师、测试专员）"
                    onChange={(e) => setNewName(e.target.value)}
                  />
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
                <span>执行引擎</span>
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
                    <span>初始授权项目（已选 {newGrants.length} 个）</span>
                    {realProjects.length > 5 && (
                      <input
                        type="text"
                        className="k-input"
                        style={{ width: 180, height: 26, fontSize: 12 }}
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
                  placeholder="例如：你是我的移动端负责人，熟悉 Flutter 与 FastAPI，排查问题先看日志，改完代码必须跑测试…"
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
          <div className="k-modal" style={{ width: 'min(820px, 94vw)', maxHeight: '86vh' }}>
            <div className="k-modal__head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <GitBranch size={15} />
                <h3>交付 Diff 审阅：{diffModal.work.title}</h3>
                {diffModal.branchName && (
                  <code style={{ fontSize: 11.5, color: 'var(--accent)' }}>{diffModal.branchName}</code>
                )}
              </div>
              <button type="button" className="k-icon-btn" onClick={() => setDiffModal(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="k-modal__body" style={{ overflow: 'auto', maxHeight: '60vh' }}>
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
                  <button
                    type="button"
                    className="k-btn k-btn--primary"
                    disabled={resolvingWorkId === diffModal.work.workId}
                    onClick={() => void handleResolveDelivery(diffModal.work, 'merge')}
                  >
                    <GitMerge size={13} /> 合并回主分支并清理
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
