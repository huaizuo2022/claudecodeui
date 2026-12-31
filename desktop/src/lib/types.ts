export type ProviderId = 'claude' | 'codex' | 'cursor' | 'opencode' | 'antigravity';

export type ThemeMode = 'system' | 'light' | 'dark';
export type DarkPaletteId =
  | 'obsidian'
  | 'midnight'
  | 'catppuccin'
  | 'nord'
  | 'rose-pine'
  | 'gruvbox'
  | 'slate'
  | 'oled';
export type LightPaletteId = 'porcelain' | 'paper' | 'latte' | 'sage';
export type ThemePaletteId = DarkPaletteId | LightPaletteId;
export type TextSizePreset = 'small' | 'default' | 'large' | 'xlarge';
export type ConversationWidth = 'standard' | 'wide';
export type SoundMode = 'background' | 'always' | 'off';
export type SidebarViewMode = 'projects' | 'recent' | 'starred' | 'running';
export type MainScreen =
  | { kind: 'start'; projectId?: string | null }
  | { kind: 'thread'; sessionId: string; projectId: string | null; provider: ProviderId }
  | { kind: 'bots'; botId?: string | null; chatId?: string | null }
  | { kind: 'usage' }
  | { kind: 'settings'; section: SettingsSectionId };

export type SettingsSectionId = 'appearance' | 'usage' | 'pairing' | 'shortcuts';
export type SidePanelTab = 'files' | 'git' | 'terminal';

export type DesktopPrefs = {
  theme: ThemeMode;
  darkPalette: DarkPaletteId;
  lightPalette: LightPaletteId;
  zoom: number;
  textSize: TextSizePreset;
  conversationWidth: ConversationWidth;
  soundMode: SoundMode;
  sidebarWidth: number;
  sidebarView: SidebarViewMode;
  collapsedProjects: string[];
  defaultProvider: ProviderId;
  permissionMode: string;
  providerFilter: ProviderId[];
};

export type ProjectSessionSummary = {
  id: string;
  provider: ProviderId;
  summary: string;
  messageCount?: number;
  lastActivity?: string | null;
};

export type ProjectRecord = {
  projectId: string;
  path: string;
  fullPath: string;
  displayName: string;
  isStarred?: boolean;
  sessions: ProjectSessionSummary[];
  sessionMeta?: { total?: number; hasMore?: boolean };
};

export type ConversationItem = {
  sessionId: string;
  provider: ProviderId;
  projectId: string | null;
  projectDisplayName: string;
  sessionTitle: string;
  lastActivity: string | null;
  isProjectStarred?: boolean;
  isStarred?: boolean;
};

export type ArchivedSessionItem = {
  sessionId: string;
  provider: ProviderId;
  projectId: string | null;
  projectPath: string | null;
  projectDisplayName: string;
  sessionTitle: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  lastActivity: string | null;
  isProjectArchived?: boolean;
};

export type RunningSessionItem = {
  sessionId: string;
  provider: ProviderId;
  startedAt?: number;
  statusText?: string;
  sessionTitle?: string;
  projectId?: string | null;
  projectDisplayName?: string;
};

export type MessageAttachmentItem = {
  path?: string;
  url?: string;
  data?: string;
  mediaType?: string;
  mimeType?: string;
  name?: string;
  size?: number;
};

export type CompactionInfo = {
  phase: 'running' | 'done' | 'failed';
  trigger?: 'manual' | 'auto';
  preTokens?: number;
  postTokens?: number;
  durationMs?: number;
  error?: string | null;
};

export type SubagentActivity = {
  kind: 'tool' | 'text' | 'thinking';
  timestamp?: string;
  toolId?: string;
  toolName?: string;
  toolInput?: unknown;
  toolResult?: { content?: string; isError?: boolean } | null;
  content?: string;
};

export type SubagentInfo = {
  id: string;
  name?: string;
  type?: string;
  description?: string;
  status: 'running' | 'completed' | 'failed' | 'stopped';
  model?: string;
  activityCount?: number;
};

export type TaskUsage = {
  totalTokens: number;
  toolUses: number;
  durationMs: number;
};

export type WorkingChangeStatus = 'M' | 'A' | 'D' | 'R' | 'U';

export type WorkingChangeFile = {
  path: string;
  oldPath?: string;
  status: WorkingChangeStatus;
  added: number;
  removed: number;
  binary: boolean;
};

export type WorkingChangesSummary = {
  isRepo: boolean;
  branch: string;
  totalAdded: number;
  totalRemoved: number;
  files: WorkingChangeFile[];
};

export type QueuedComposerMessage = {
  id: string;
  text: string;
  attachments: Array<{
    id: string;
    kind: 'image' | 'video' | 'audio' | 'file' | 'pasted-text';
    name: string;
    url: string;
    path?: string;
    data?: string;
    mediaType?: string;
    mimeType?: string;
    size?: number;
    status: 'uploading' | 'ready' | 'error';
    error?: string;
    pastedText?: string;
  }>;
  createdAt: number;
};

export type ComposerNotice = {
  id: string;
  place: 'tray' | 'box' | 'above';
  tone?: 'info' | 'warning' | 'danger';
  title: string;
  note?: string;
  error?: string;
  closable?: boolean;
  buttons?: Array<{
    id: string;
    label: string;
    main?: boolean;
    onClick: () => void;
  }>;
};

export type StreamingMetrics = {
  startedAt: number | null;
  lastChunkAt: number | null;
  tokensPerSec: number | null;
  outputTokens: number | null;
  label: string;
};

export type NormalizedMessage = {
  id: string;
  transcriptAnchorId?: string;
  sessionId: string;
  timestamp: string;
  provider: ProviderId;
  kind:
    | 'text'
    | 'tool_use'
    | 'tool_result'
    | 'thinking'
    | 'stream_delta'
    | 'stream_end'
    | 'error'
    | 'complete'
    | 'status'
    | 'permission_request'
    | 'permission_resolved'
    | 'permission_cancelled'
    | 'session_created'
    | 'history_truncated'
    | 'task_notification'
    | 'task_status'
    | string;
  seq?: number;
  role?: 'user' | 'assistant';
  content?: string;
  text?: string;
  model?: string;
  displayText?: string;
  isCompactSummary?: boolean;
  compact?: CompactionInfo;
  contextCleared?: boolean;
  toolName?: string;
  toolInput?: Record<string, unknown> | unknown;
  toolId?: string;
  toolResult?: {
    content?: string;
    isError?: boolean;
    toolUseResult?: unknown;
  };
  subagent?: SubagentInfo;
  subagentTools?: SubagentActivity[];
  usage?: TaskUsage;
  tokens?: number;
  durationMs?: number;
  costUsd?: number;
  isError?: boolean;
  requestId?: string;
  input?: unknown;
  reason?: string;
  images?: MessageAttachmentItem[];
  files?: MessageAttachmentItem[];
  attachments?: MessageAttachmentItem[];
};

export type PendingApproval = {
  requestId: string;
  sessionId: string;
  toolName: string;
  input: unknown;
  reason?: string;
};

export type ProviderModelOption = {
  value: string;
  label: string;
  description?: string;
  effort?: {
    default?: string;
    values: Array<{ value: string; label?: string }>;
  };
};

export type SlashCommandItem = {
  name: string;
  description?: string;
  type: 'skill' | 'built-in' | 'custom';
  scope?: string;
  pluginName?: string;
};

export type TokenUsageSnapshot = {
  used: number;
  total: number;
  percent: number;
};

export type SideQuestionItem = {
  id: string;
  question: string;
  answer: string;
  status: 'running' | 'done' | 'error';
  error?: string;
  createdAt?: string;
};

export type BotGrantLevel = 'read' | 'write' | 'commands' | 'full';

export type BotProjectGrant = {
  projectPath: string;
  level: BotGrantLevel;
  kind?: 'project' | 'folder';
};

export type BotLimits = {
  maxConcurrent?: number | null;
  maxDaily?: number | null;
  timeLimitMinutes?: number | null;
  maxUnattendedRounds?: number | null;
};

export type BotChatThread = {
  chatId: string;
  kind: 'main' | 'topic' | 'channel';
  sessionId: string | null;
  title: string;
  brief?: string | null;
  archived: boolean;
  channelKey?: 'feishu' | 'telegram' | 'webhook' | null;
  externalChatId?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type BotCustomMcpServer = {
  name: string;
  transport: 'http' | 'stdio';
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  enabled?: boolean;
};

export type BotToolsConfig = {
  ownSkills?: string[];
  ownMcpServers?: BotCustomMcpServer[];
  useInstalledTools?: boolean;
};

export type BotChannelsConfig = {
  feishu?: {
    enabled: boolean;
    webhookUrl?: string;
    signSecret?: string;
    verificationToken?: string;
    defaultProjectPath?: string | null;
  };
  telegram?: {
    enabled: boolean;
    botToken?: string;
    defaultChatId?: string;
    allowedChatIds?: string[];
    pollInbound?: boolean;
    lastUpdateId?: number;
    defaultProjectPath?: string | null;
  };
  webhook?: {
    enabled: boolean;
    secretToken?: string;
    outboundUrl?: string;
    defaultProjectPath?: string | null;
    grantCeiling?: BotGrantLevel;
  };
};

export type BotChannelTarget = {
  channelKey: 'feishu' | 'telegram' | 'webhook';
  label: string;
  targetId: string;
  enabled: boolean;
};

export type BotNoteEntry = {
  name: string;
  description?: string;
  content: string;
  canUndo?: boolean;
  updatedAt: string;
};

export type BotDeliveryCheck = {
  name: string;
  ok: boolean;
  detail?: string | null;
};

export type BotDeliveryStep = {
  kind: 'push' | 'pr' | 'ci' | 'merge' | 'cleanup';
  state: 'todo' | 'running' | 'done' | 'failed';
  url?: string | null;
  detail?: string | null;
};

export type BotDeliveryReport = {
  summary: string;
  filesChanged: string[];
  diffStat: string;
  commitCount: number;
  checks?: BotDeliveryCheck[];
  checksDurationSec?: number | null;
  steps?: BotDeliveryStep[];
  rule?: string | null;
  prUrl?: string | null;
  verifiedByTool?: boolean;
  error?: string | null;
  reportedAt: string;
};

export type BotWorkStatus =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'delivered'
  | 'merged'
  | 'discarded'
  | 'failed'
  | 'cancelled';

export type BotWorkVisibility = 'bot_private' | 'project';

export type BotWorkSourceKind = 'main' | 'handoff' | 'routine' | 'webhook' | 'channel';

export type BotWorkRun = {
  workId: string;
  botId: string;
  chatSessionId?: string | null;
  sessionId: string;
  provider?: ProviderId;
  model?: string | null;
  effort?: string | null;
  projectPath: string;
  worktreePath: string | null;
  branchName: string | null;
  grantLevel: BotGrantLevel;
  visibility?: BotWorkVisibility;
  waitsForWorkId?: string | null;
  sourceKind?: BotWorkSourceKind;
  title: string;
  prompt: string;
  status: BotWorkStatus;
  delivery: BotDeliveryReport | null;
  startedAt?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type BotAccessRequest = {
  requestId: string;
  botId: string;
  chatSessionId: string | null;
  workId: string | null;
  kind: 'target_access' | 'work_escalation';
  targetPath: string | null;
  isRegisteredProject: boolean;
  requestedLevel: BotGrantLevel;
  title: string;
  reason: string;
  hasPendingWork: boolean;
  status:
    | 'pending'
    | 'approved_once'
    | 'approved_grant'
    | 'approved_register'
    | 'answered'
    | 'denied';
  resolutionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
};

export type BotRoutineScheduleKind = 'interval' | 'daily' | 'once';
export type BotRoutineReportPolicy = 'always' | 'on_error' | 'never';

export type BotRoutine = {
  routineId: string;
  botId: string;
  name: string;
  prompt: string;
  projectPath: string | null;
  scheduleKind: BotRoutineScheduleKind;
  intervalMinutes: number | null;
  dailyTime: string | null;
  nextRunAt: string;
  reportPolicy: BotRoutineReportPolicy;
  notifyChannel: string | null;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastSummary: string | null;
  lastWorkId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type BotTargetProject = {
  projectId: string | null;
  displayName: string;
  projectPath: string;
  isGitRepo: boolean;
  granted: boolean;
  grantLevel: BotGrantLevel | null;
  onceGrantLevel: BotGrantLevel | null;
};

export type BotExportPackage = {
  format: 'airhelm-bot-package';
  version: 1;
  exportedAt: string;
  bot: Record<string, unknown>;
};

export type BotRecord = {
  botId: string;
  handle?: string;
  name: string;
  description: string;
  avatarPreset: string;
  avatarPalette: string;
  provider: ProviderId;
  model: string | null;
  effort: string | null;
  mainSessionId: string | null;
  chats?: BotChatThread[];
  workspaceDir: string;
  grants: BotProjectGrant[];
  tools?: BotToolsConfig;
  channels?: BotChannelsConfig;
  channelTargets?: BotChannelTarget[];
  webhookPath?: string | null;
  limits: BotLimits;
  paused: boolean;
  roleMarkdown: string;
  notes: BotNoteEntry[];
  workRuns: BotWorkRun[];
  accessRequests?: BotAccessRequest[];
  routines?: BotRoutine[];
  createdAt: string;
  updatedAt: string;
};

export type ProviderCapability = {
  provider: ProviderId;
  permissionModes?: string[];
  defaultPermissionMode?: string;
  supportsAbort?: boolean;
  supportsImages?: boolean;
  supportsEffort?: boolean;
  effortLevels?: string[];
};

export type UsageWindow = {
  id: string;
  label: string;
  usedPercent: number;
  remainingPercent: number;
  usedTokens?: number;
  tokenBudget?: number;
  resetAt?: string | null;
};

export type ProviderUsageSummary = {
  provider: string;
  displayName: string;
  planLabel?: string;
  windows: UsageWindow[];
};

export type RelayStatus = {
  active: boolean;
  connecting?: boolean;
  mode?: 'relay' | 'idle';
  publicUrl?: string | null;
  tunnelId?: string | null;
  lanUrl?: string | null;
  relayUrl?: string | null;
  lastError?: string | null;
};

export type RelayPairingSession = {
  mode: 'lan' | 'relay';
  serverUrl: string;
  pairUri: string;
  qrDataUrl?: string | null;
  expiresAt: string;
  hostName?: string;
  e2eeEnabled?: boolean;
  relayActive?: boolean;
};

export type FileTreeNode = {
  name: string;
  path: string;
  type: 'file' | 'directory';
  children?: FileTreeNode[];
};

export type DirectoryEntryItem = {
  name: string;
  path: string;
  relativePath: string;
  type: 'file' | 'directory';
  size: number;
  modified: string | null;
};

export type GitStatusData = {
  branch?: string;
  hasCommits?: boolean;
  modified?: string[];
  added?: string[];
  deleted?: string[];
  untracked?: string[];
  staged?: string[];
  error?: string;
  details?: string;
  notGitRepository?: boolean;
};

export type GitCommitItem = {
  hash: string;
  parents?: string[];
  refs?: string[];
  author: string;
  email?: string;
  date: string;
  message: string;
  stats?: string;
};

export type AirhelmDesktopIPC = {
  platform?: string;
  openTrayPanel?: () => Promise<boolean>;
  toggleMaximize?: () => Promise<boolean>;
  toggleAlwaysOnTop?: () => Promise<boolean>;
  getAlwaysOnTop?: () => Promise<boolean>;
  getSoundMode?: () => Promise<SoundMode>;
  getZoomFactor?: () => Promise<number>;
  setZoomFactor?: (factor: number) => Promise<number>;
  openExternal?: (url: string) => Promise<{ ok: boolean; error?: string }>;
  openFile?: (target: string) => Promise<{ ok: boolean; revealed?: boolean; error?: string }>;
  showInFolder?: (target: string) => Promise<{ ok: boolean; revealed?: boolean; error?: string }>;
  syncTheme?: (mode: 'dark' | 'light') => void;
  onNavigateSession?: (cb: (sessionId: string) => void) => () => void;
  onSoundModeChanged?: (cb: (mode: SoundMode) => void) => () => void;
  onZoomChanged?: (cb: (factor: number) => void) => () => void;
};
