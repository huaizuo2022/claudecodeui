import type {
  ArchivedSessionItem,
  BotAccessRequest,
  BotChannelsConfig,
  BotChatThread,
  BotExportPackage,
  BotGrantLevel,
  BotLimits,
  BotNoteEntry,
  BotProjectGrant,
  BotRecord,
  BotRoutine,
  BotRoutineReportPolicy,
  BotRoutineScheduleKind,
  BotTargetProject,
  BotToolsConfig,
  BotWorkRun,
  BotWorkVisibility,
  ConversationItem,
  DirectoryEntryItem,
  FileTreeNode,
  GitCommitItem,
  GitStatusData,
  NormalizedMessage,
  ProjectRecord,
  ProviderCapability,
  ProviderId,
  ProviderModelOption,
  ProviderUsageSummary,
  RelayPairingSession,
  RelayStatus,
  RunningSessionItem,
  SideQuestionItem,
  SlashCommandItem,
  TokenUsageSnapshot,
  WorkingChangesSummary,
} from '@desktop/lib/types';

export function getAuthToken(): string | null {
  try {
    return window.localStorage.getItem('auth-token');
  } catch {
    return null;
  }
}

export type StoredAssetUploadRecord = {
  name: string;
  path: string;
  size: number;
  mimeType: string;
  url: string;
};

export type LocalMediaMetaResponse = {
  status: 'found';
  contentType: string;
  mediaKind: 'image' | 'video' | 'audio';
  size: number;
  mtimeMs: number;
  fileName: string;
  resolvedPath: string;
};

export type LocalHtmlResponse = {
  status: 'found';
  content: string;
  fileName: string;
  resolvedPath: string;
  size: number;
};

function appendTokenQuery(url: string): string {
  const token = getAuthToken();
  if (!token || /[?&]token=/.test(url)) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}

/**
 * Extracts the direct filename when a path points inside `~/.cloudcli/assets/`.
 */
export function extractGlobalAssetFilename(rawPath: string | undefined): string | null {
  if (!rawPath) return null;
  const normalized = rawPath.replace(/\\/g, '/').trim();
  const match = /(?:^|\/)\.cloudcli\/assets\/([^/]+)$/.exec(normalized);
  return match ? match[1] : null;
}

/**
 * Builds an authenticated URL for an uploaded asset stored in `~/.cloudcli/assets`.
 */
export function buildStoredAssetUrl(
  pathOrFilename: string,
  kind: 'image' | 'file',
  options?: { inline?: boolean },
): string {
  const filename = extractGlobalAssetFilename(pathOrFilename) ?? pathOrFilename.replace(/^.*[/\\]/, '');
  const base = `/api/assets/${kind === 'image' ? 'images' : 'files'}/${encodeURIComponent(filename)}`;
  const withInline = kind === 'file' && options?.inline ? `${base}?inline=1` : base;
  return appendTokenQuery(withInline);
}

/**
 * Builds an authenticated Range-capable URL for any local image, video, or audio
 * path (absolute, `~/`, `file://`, or project-relative).
 */
export function buildLocalMediaUrl(
  rawPath: string,
  options?: { projectPath?: string | null; download?: boolean; cacheBust?: number },
): string {
  const params = new URLSearchParams();
  params.set('path', rawPath);
  if (options?.projectPath) {
    params.set('projectPath', options.projectPath);
  }
  if (options?.download) {
    params.set('download', '1');
  }
  if (options?.cacheBust !== undefined && options.cacheBust > 0) {
    params.set('_v', String(options.cacheBust));
  }
  const token = getAuthToken();
  if (token) {
    params.set('token', token);
  }
  return `/api/assets/local-media?${params.toString()}`;
}

/**
 * Resolves the displayable/playable URL for a message attachment item, handling
 * base64 data URLs, blob URLs, authenticated `/api/assets/...` URLs, stored
 * `~/.cloudcli/assets/` paths, and arbitrary local media paths.
 */
export function resolveAttachmentDisplayUrl(
  attachment: {
    path?: string;
    url?: string;
    data?: string;
    mimeType?: string;
    mediaType?: string;
  },
  projectPath?: string | null,
  options?: { inline?: boolean; download?: boolean },
): string {
  const mime = (attachment.mimeType || attachment.mediaType || '').toLowerCase();
  if (attachment.data && attachment.data.startsWith('data:')) {
    return attachment.data;
  }
  if (attachment.url) {
    if (
      attachment.url.startsWith('data:') ||
      attachment.url.startsWith('blob:') ||
      /^https?:\/\//i.test(attachment.url)
    ) {
      return attachment.url;
    }
    if (attachment.url.startsWith('/api/')) {
      return appendTokenQuery(attachment.url);
    }
  }
  if (attachment.path) {
    const assetFilename = extractGlobalAssetFilename(attachment.path);
    if (assetFilename) {
      const isImg = mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(assetFilename);
      if (isImg && !options?.download) {
        return buildStoredAssetUrl(assetFilename, 'image');
      }
      return buildStoredAssetUrl(assetFilename, 'file', {
        inline: options?.inline && !options?.download,
      });
    }
    return buildLocalMediaUrl(attachment.path, {
      projectPath,
      download: options?.download,
    });
  }
  return attachment.url || '';
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getAuthToken();
  const headers = new Headers(init.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(path, { ...init, headers });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let message = text;
    if (text) {
      try {
        const parsed = JSON.parse(text) as {
          error?: string | { message?: string; code?: string };
          message?: string;
        };
        const errField =
          typeof parsed.error === 'string'
            ? parsed.error
            : parsed.error && typeof parsed.error === 'object'
              ? parsed.error.message || parsed.error.code
              : undefined;
        message = errField || parsed.message || text;
      } catch {
        // Keep plain text response.
      }
    }
    throw new Error(message || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

type ApiEnvelope<T> = { success?: boolean; data?: T };

export const bridgeApi = {
  async listProjects(): Promise<ProjectRecord[]> {
    const res = await apiFetch<ProjectRecord[] | ApiEnvelope<ProjectRecord[]>>('/api/projects');
    if (Array.isArray(res)) return res;
    return res.data ?? [];
  },

  async createProject(pathValue: string): Promise<ProjectRecord> {
    const res = await apiFetch<{ project?: ProjectRecord } & ProjectRecord>('/api/projects/create', {
      method: 'POST',
      body: JSON.stringify({ path: pathValue }),
    });
    return res.project ?? res;
  },

  async renameProject(projectId: string, displayName: string): Promise<void> {
    await apiFetch(`/api/projects/${encodeURIComponent(projectId)}/rename`, {
      method: 'PUT',
      body: JSON.stringify({ displayName }),
    });
  },

  async toggleProjectStar(projectId: string): Promise<{ isStarred?: boolean }> {
    const res = await apiFetch<
      ApiEnvelope<{ isStarred?: boolean }> & { isStarred?: boolean }
    >(
      `/api/projects/${encodeURIComponent(projectId)}/toggle-star`,
      { method: 'POST' },
    );
    const isStarred = res.data?.isStarred ?? res.isStarred;
    return { isStarred };
  },

  async listRecentConversations(
    limit = 100,
    offset = 0,
    provider?: ProviderId,
  ): Promise<{
    conversations: ConversationItem[];
    total: number;
    hasMore: boolean;
  }> {
    const providerQuery = provider ? `&provider=${encodeURIComponent(provider)}` : '';
    const res = await apiFetch<
      ApiEnvelope<{ conversations: ConversationItem[]; total?: number; hasMore?: boolean }>
    >(`/api/providers/sessions/recent?limit=${limit}&offset=${offset}${providerQuery}`);
    const data = res.data ?? { conversations: [] };
    return {
      conversations: data.conversations ?? [],
      total: data.total ?? data.conversations?.length ?? 0,
      hasMore: Boolean(data.hasMore),
    };
  },

  async listPinnedSessions(): Promise<ConversationItem[]> {
    const res = await apiFetch<ApiEnvelope<{ sessions: ConversationItem[] }>>(
      '/api/providers/sessions/pinned',
    );
    return res.data?.sessions ?? [];
  },

  async listStarredSessions(): Promise<ConversationItem[]> {
    const res = await apiFetch<ApiEnvelope<{ sessions: ConversationItem[] }>>(
      '/api/providers/sessions/starred',
    );
    return res.data?.sessions ?? [];
  },

  async setSessionPinned(sessionId: string, isPinned: boolean): Promise<void> {
    await apiFetch(`/api/providers/sessions/${encodeURIComponent(sessionId)}/pin`, {
      method: 'PUT',
      body: JSON.stringify({ isPinned }),
    });
  },

  async renameSession(sessionId: string, summary: string): Promise<void> {
    await apiFetch(`/api/providers/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PUT',
      body: JSON.stringify({ summary }),
    });
  },

  async deleteSession(sessionId: string, options?: { force?: boolean }): Promise<void> {
    const forceQuery = options?.force ? '?force=true' : '';
    await apiFetch(`/api/providers/sessions/${encodeURIComponent(sessionId)}${forceQuery}`, {
      method: 'DELETE',
    });
  },

  async archiveSession(sessionId: string): Promise<void> {
    await apiFetch(`/api/providers/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  },

  async restoreSession(sessionId: string): Promise<void> {
    await apiFetch(`/api/providers/sessions/${encodeURIComponent(sessionId)}/restore`, {
      method: 'POST',
    });
  },

  async listArchivedSessions(): Promise<ArchivedSessionItem[]> {
    const res = await apiFetch<ApiEnvelope<{ sessions: ArchivedSessionItem[] }>>(
      '/api/providers/sessions/archived',
    );
    return res.data?.sessions ?? [];
  },

  async getProviderSessionId(sessionId: string): Promise<string | null> {
    const res = await apiFetch<ApiEnvelope<{ sessionId?: string | null }>>(
      `/api/providers/sessions/${encodeURIComponent(sessionId)}/provider-id`,
    );
    const id = res.data?.sessionId;
    return typeof id === 'string' && id.trim().length > 0 ? id.trim() : null;
  },

  async forkSession(
    sessionId: string,
    payload: { upToAnchorId?: string; title?: string } = {},
  ): Promise<{ sessionId: string; provider: ProviderId; projectPath: string; sessionName: string }> {
    const res = await apiFetch<
      ApiEnvelope<{ sessionId: string; provider: ProviderId; projectPath: string; sessionName: string }>
    >(`/api/providers/sessions/${encodeURIComponent(sessionId)}/fork`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!res.data?.sessionId) throw new Error('分叉失败，未返回新会话 ID');
    return res.data;
  },

  async clearSessionContext(sessionId: string): Promise<void> {
    await apiFetch(`/api/providers/sessions/${encodeURIComponent(sessionId)}/clear-context`, {
      method: 'POST',
    });
  },

  async toggleSessionStar(sessionId: string): Promise<{ isStarred: boolean }> {
    const res = await apiFetch<
      ApiEnvelope<{ isStarred?: boolean }> & { isStarred?: boolean }
    >(`/api/providers/sessions/${encodeURIComponent(sessionId)}/toggle-star`, {
      method: 'POST',
    });
    const isStarred = res.data?.isStarred ?? res.isStarred;
    if (typeof isStarred !== 'boolean') {
      throw new Error('会话加星响应格式异常');
    }
    return { isStarred };
  },

  async getSessionTokenUsage(sessionId: string): Promise<TokenUsageSnapshot | null> {
    const res = await apiFetch<
      ApiEnvelope<{ used?: number; total?: number; contextWindow?: number; tokenBudget?: { used?: number; total?: number } }>
    >(`/api/providers/sessions/${encodeURIComponent(sessionId)}/token-usage`);
    const data = res.data;
    if (!data) return null;
    const used = Number(data.tokenBudget?.used ?? data.used ?? 0);
    const total = Number(data.tokenBudget?.total ?? data.total ?? data.contextWindow ?? 0);
    if (!Number.isFinite(used) || used <= 0 || !Number.isFinite(total) || total <= 0) return null;
    return { used, total, percent: Math.min(100, Math.round((used / total) * 1000) / 10) };
  },

  async dismissSideQuestion(sessionId: string, sideQuestionId: string): Promise<void> {
    await apiFetch(
      `/api/providers/sessions/${encodeURIComponent(sessionId)}/side-questions/${encodeURIComponent(sideQuestionId)}`,
      { method: 'DELETE' },
    );
  },

  // ---- Bots API (Stage 2 + P0/P1/P2 Coordinator & Digital Employee) ----

  async listBots(): Promise<BotRecord[]> {
    const res = await apiFetch<ApiEnvelope<{ bots: BotRecord[] }>>('/api/bots');
    return res.data?.bots ?? [];
  },

  async getBot(botId: string): Promise<BotRecord> {
    const res = await apiFetch<ApiEnvelope<{ bot: BotRecord }>>(`/api/bots/${encodeURIComponent(botId)}`);
    if (!res.data?.bot) throw new Error('Bot not found');
    return res.data.bot;
  },

  async getBotTargets(botId: string): Promise<{
    projects: BotTargetProject[];
    providers: Array<{ provider: string; defaultPermissionMode?: string }>;
    workspaceDir: string;
  }> {
    const res = await apiFetch<
      ApiEnvelope<{
        projects: BotTargetProject[];
        providers: Array<{ provider: string; defaultPermissionMode?: string }>;
        workspaceDir: string;
      }>
    >(`/api/bots/${encodeURIComponent(botId)}/targets`);
    return res.data ?? { projects: [], providers: [], workspaceDir: '' };
  },

  async createBot(payload: {
    name: string;
    handle?: string;
    description?: string;
    avatarPreset?: string;
    avatarPalette?: string;
    provider?: ProviderId;
    model?: string | null;
    effort?: string | null;
    grants?: BotProjectGrant[];
    tools?: BotToolsConfig;
    channels?: BotChannelsConfig;
    limits?: BotLimits;
    roleMarkdown?: string;
  }): Promise<BotRecord> {
    const res = await apiFetch<ApiEnvelope<{ bot: BotRecord }>>('/api/bots', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!res.data?.bot) throw new Error('创建 Bot 失败');
    return res.data.bot;
  },

  async updateBot(
    botId: string,
    patch: Partial<{
      name: string;
      handle: string | null;
      description: string;
      avatarPreset: string;
      avatarPalette: string;
      provider: ProviderId;
      model: string | null;
      effort: string | null;
      grants: BotProjectGrant[];
      tools: BotToolsConfig;
      channels: BotChannelsConfig;
      limits: BotLimits;
      paused: boolean;
      roleMarkdown: string;
    }>,
  ): Promise<BotRecord> {
    const res = await apiFetch<ApiEnvelope<{ bot: BotRecord }>>(`/api/bots/${encodeURIComponent(botId)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    if (!res.data?.bot) throw new Error('更新 Bot 失败');
    return res.data.bot;
  },

  async deleteBot(botId: string): Promise<void> {
    await apiFetch(`/api/bots/${encodeURIComponent(botId)}`, { method: 'DELETE' });
  },

  async exportBotPackage(botId: string): Promise<BotExportPackage> {
    const res = await apiFetch<ApiEnvelope<{ package: BotExportPackage }>>(
      `/api/bots/${encodeURIComponent(botId)}/export`,
    );
    if (!res.data?.package) throw new Error('导出 Bot 配置包失败');
    return res.data.package;
  },

  async importBotPackage(pkg: unknown): Promise<BotRecord> {
    const res = await apiFetch<ApiEnvelope<{ bot: BotRecord }>>('/api/bots/import', {
      method: 'POST',
      body: JSON.stringify(pkg),
    });
    if (!res.data?.bot) throw new Error('导入 Bot 配置包失败');
    return res.data.bot;
  },

  async ensureBotMainSession(
    botId: string,
    chatId = 'main',
  ): Promise<{ sessionId: string; provider: ProviderId; projectPath: string; chatId?: string }> {
    const res = await apiFetch<
      ApiEnvelope<{ sessionId: string; provider: ProviderId; projectPath: string; chatId?: string }>
    >(`/api/bots/${encodeURIComponent(botId)}/main-session`, {
      method: 'POST',
      body: JSON.stringify({ chatId }),
    });
    if (!res.data?.sessionId) throw new Error('无法打开 Bot 主会话');
    return res.data;
  },

  async openBotChat(
    botId: string,
    payload: { title: string; brief?: string | null; startTurn?: boolean },
  ): Promise<BotChatThread> {
    const res = await apiFetch<ApiEnvelope<{ chat: BotChatThread }>>(
      `/api/bots/${encodeURIComponent(botId)}/chats`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
    if (!res.data?.chat) throw new Error('无法新建并行话题');
    return res.data.chat;
  },

  async archiveBotChat(botId: string, chatId: string): Promise<BotRecord> {
    const res = await apiFetch<ApiEnvelope<{ bot: BotRecord }>>(
      `/api/bots/${encodeURIComponent(botId)}/chats/${encodeURIComponent(chatId)}`,
      { method: 'DELETE' },
    );
    if (!res.data?.bot) throw new Error('关闭话题失败');
    return res.data.bot;
  },

  async resetBotMainSession(
    botId: string,
  ): Promise<{ sessionId: string; provider: ProviderId; projectPath: string }> {
    const res = await apiFetch<
      ApiEnvelope<{ sessionId: string; provider: ProviderId; projectPath: string }>
    >(`/api/bots/${encodeURIComponent(botId)}/reset-session`, { method: 'POST' });
    if (!res.data?.sessionId) throw new Error('无法重置 Bot 对话');
    return res.data;
  },

  async saveBotNote(botId: string, fileName: string, content: string): Promise<BotNoteEntry> {
    const res = await apiFetch<ApiEnvelope<{ note: BotNoteEntry }>>(
      `/api/bots/${encodeURIComponent(botId)}/notes/${encodeURIComponent(fileName)}`,
      { method: 'PUT', body: JSON.stringify({ content }) },
    );
    if (!res.data?.note) throw new Error('保存笔记失败');
    return res.data.note;
  },

  async undoBotNote(
    botId: string,
    fileName: string,
  ): Promise<{ restored: boolean; deleted: boolean; note: BotNoteEntry | null }> {
    const res = await apiFetch<
      ApiEnvelope<{ restored: boolean; deleted: boolean; note: BotNoteEntry | null }>
    >(`/api/bots/${encodeURIComponent(botId)}/notes/${encodeURIComponent(fileName)}/undo`, {
      method: 'POST',
    });
    return res.data ?? { restored: false, deleted: false, note: null };
  },

  async deleteBotNote(botId: string, fileName: string): Promise<void> {
    await apiFetch(`/api/bots/${encodeURIComponent(botId)}/notes/${encodeURIComponent(fileName)}`, {
      method: 'DELETE',
    });
  },

  async resolveBotAccessRequest(
    botId: string,
    requestId: string,
    payload: {
      action: 'once' | 'grant' | 'register' | 'answer' | 'deny';
      level?: BotGrantLevel;
      answerText?: string;
    },
  ): Promise<{ request: BotAccessRequest; launchedWork: BotWorkRun | null }> {
    const res = await apiFetch<
      ApiEnvelope<{ request: BotAccessRequest; launchedWork: BotWorkRun | null }>
    >(
      `/api/bots/${encodeURIComponent(botId)}/access-requests/${encodeURIComponent(requestId)}/resolve`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
    if (!res.data?.request) throw new Error('审批卡片处理失败');
    return res.data;
  },

  async dispatchBotWork(
    botId: string,
    payload: {
      projectPath: string | null;
      title: string;
      prompt: string;
      provider?: ProviderId;
      model?: string;
      effort?: string;
      mode?: BotGrantLevel;
      useWorktree?: boolean;
      afterWorkId?: string;
      visibility?: BotWorkVisibility;
      chatSessionId?: string | null;
      askIfUngranted?: boolean;
    },
  ): Promise<{ work: BotWorkRun | null; accessRequested?: boolean; message?: string }> {
    const res = await apiFetch<
      ApiEnvelope<{ work: BotWorkRun | null; accessRequested?: boolean; message?: string }>
    >(
      `/api/bots/${encodeURIComponent(botId)}/work`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
    if (!res.data?.work && !res.data?.accessRequested) throw new Error('派发任务失败');
    return res.data;
  },

  async sendBotWorkMessage(
    botId: string,
    workId: string,
    payload: { text: string; interrupt?: boolean },
  ): Promise<{ started: boolean; error: string | null }> {
    const res = await apiFetch<ApiEnvelope<{ started: boolean; error: string | null }>>(
      `/api/bots/${encodeURIComponent(botId)}/work/${encodeURIComponent(workId)}/message`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
    return res.data ?? { started: false, error: null };
  },

  async stopBotWork(botId: string, workId: string, reason?: string): Promise<BotWorkRun> {
    const res = await apiFetch<ApiEnvelope<{ work: BotWorkRun }>>(
      `/api/bots/${encodeURIComponent(botId)}/work/${encodeURIComponent(workId)}/stop`,
      { method: 'POST', body: JSON.stringify(reason ? { reason } : {}) },
    );
    if (!res.data?.work) throw new Error('终止后台任务失败');
    return res.data.work;
  },

  async setBotWorkVisibility(
    botId: string,
    workId: string,
    visibility: BotWorkVisibility,
  ): Promise<BotWorkRun> {
    const res = await apiFetch<ApiEnvelope<{ work: BotWorkRun }>>(
      `/api/bots/${encodeURIComponent(botId)}/work/${encodeURIComponent(workId)}/visibility`,
      { method: 'PUT', body: JSON.stringify({ visibility }) },
    );
    if (!res.data?.work) throw new Error('切换任务可见性失败');
    return res.data.work;
  },

  async getBotWorkDiff(
    botId: string,
    workId: string,
  ): Promise<{ status: string; diff: string; branchName: string | null }> {
    const res = await apiFetch<ApiEnvelope<{ status: string; diff: string; branchName: string | null }>>(
      `/api/bots/${encodeURIComponent(botId)}/work/${encodeURIComponent(workId)}/diff`,
    );
    return res.data ?? { status: '', diff: '', branchName: null };
  },

  async resolveBotDelivery(
    botId: string,
    workId: string,
    action: 'merge' | 'keep_branch' | 'push_pr' | 'discard',
  ): Promise<BotWorkRun> {
    const res = await apiFetch<ApiEnvelope<{ work: BotWorkRun }>>(
      `/api/bots/${encodeURIComponent(botId)}/work/${encodeURIComponent(workId)}/delivery`,
      { method: 'POST', body: JSON.stringify({ action }) },
    );
    if (!res.data?.work) throw new Error('交付处理失败');
    return res.data.work;
  },

  async handoffToBot(
    sourceBotId: string,
    targetBotId: string,
    brief: string,
    options?: { title?: string; projectPath?: string | null },
  ): Promise<{ targetSessionId: string; memoPath: string; workId?: string }> {
    const res = await apiFetch<
      ApiEnvelope<{ targetSessionId: string; memoPath: string; workId?: string }>
    >(`/api/bots/${encodeURIComponent(sourceBotId)}/handoff`, {
      method: 'POST',
      body: JSON.stringify({ targetBotId, brief, ...options }),
    });
    if (!res.data?.targetSessionId) throw new Error('交接失败');
    return res.data;
  },

  async createBotRoutine(
    botId: string,
    payload: {
      name: string;
      prompt: string;
      projectPath?: string | null;
      scheduleKind: BotRoutineScheduleKind;
      intervalMinutes?: number;
      dailyTime?: string | null;
      runAt?: string | null;
      reportPolicy?: BotRoutineReportPolicy;
      notifyChannel?: string | null;
      enabled?: boolean;
    },
  ): Promise<BotRoutine> {
    const res = await apiFetch<ApiEnvelope<{ routine: BotRoutine }>>(
      `/api/bots/${encodeURIComponent(botId)}/routines`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
    if (!res.data?.routine) throw new Error('创建定时值守失败');
    return res.data.routine;
  },

  async updateBotRoutine(
    botId: string,
    routineId: string,
    patch: Partial<{
      name: string;
      prompt: string;
      projectPath: string | null;
      scheduleKind: BotRoutineScheduleKind;
      intervalMinutes: number;
      dailyTime: string;
      reportPolicy: BotRoutineReportPolicy;
      notifyChannel: string | null;
      enabled: boolean;
    }>,
  ): Promise<BotRoutine> {
    const res = await apiFetch<ApiEnvelope<{ routine: BotRoutine }>>(
      `/api/bots/${encodeURIComponent(botId)}/routines/${encodeURIComponent(routineId)}`,
      { method: 'PUT', body: JSON.stringify(patch) },
    );
    if (!res.data?.routine) throw new Error('更新定时值守失败');
    return res.data.routine;
  },

  async deleteBotRoutine(botId: string, routineId: string): Promise<void> {
    await apiFetch(
      `/api/bots/${encodeURIComponent(botId)}/routines/${encodeURIComponent(routineId)}`,
      { method: 'DELETE' },
    );
  },

  async runBotRoutine(botId: string, routineId: string): Promise<BotRoutine> {
    const res = await apiFetch<ApiEnvelope<{ routine: BotRoutine }>>(
      `/api/bots/${encodeURIComponent(botId)}/routines/${encodeURIComponent(routineId)}/run`,
      { method: 'POST' },
    );
    if (!res.data?.routine) throw new Error('立即触发值守失败');
    return res.data.routine;
  },

  async sendBotChannelTest(
    botId: string,
    payload: {
      channelKey: 'feishu' | 'telegram' | 'webhook';
      targetId?: string | null;
      title?: string;
      body?: string;
    },
  ): Promise<{ ok: boolean; channelKey: string; targetId: string; status: number }> {
    const res = await apiFetch<
      ApiEnvelope<{ ok: boolean; channelKey: string; targetId: string; status: number }>
    >(`/api/bots/${encodeURIComponent(botId)}/channels/send`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.data ?? { ok: false, channelKey: payload.channelKey, targetId: '', status: 0 };
  },

  async listRunningSessions(): Promise<RunningSessionItem[]> {
    const res = await apiFetch<ApiEnvelope<{ sessions: RunningSessionItem[] }>>(
      '/api/providers/sessions/running',
    );
    return res.data?.sessions ?? [];
  },

  async getSessionMessages(
    sessionId: string,
    limit = 120,
    offset = 0,
  ): Promise<{
    messages: NormalizedMessage[];
    hasMore: boolean;
    total: number;
    sideQuestions: SideQuestionItem[];
  }> {
    const res = await apiFetch<
      ApiEnvelope<{
        messages: NormalizedMessage[];
        hasMore?: boolean;
        total?: number;
        sideQuestions?: Array<Record<string, unknown>>;
      }>
    >(
      `/api/providers/sessions/${encodeURIComponent(sessionId)}/messages?limit=${limit}&offset=${offset}`,
    );
    const data = res.data ?? { messages: [] };
    const sideQuestions: SideQuestionItem[] = Array.isArray(data.sideQuestions)
      ? data.sideQuestions.map((sq) => ({
          id: String(sq.id ?? sq.sideQuestionId ?? ''),
          question: String(sq.question ?? ''),
          answer: String(sq.answer ?? ''),
          status:
            sq.status === 'done' || sq.status === 'error' || sq.status === 'running'
              ? sq.status
              : 'done',
          error: typeof sq.error === 'string' ? sq.error : undefined,
          createdAt: typeof sq.createdAt === 'string' ? sq.createdAt : undefined,
        }))
      : [];
    return {
      messages: data.messages ?? [],
      hasMore: Boolean(data.hasMore),
      total: data.total ?? data.messages?.length ?? 0,
      sideQuestions,
    };
  },

  async createSession(payload: {
    provider: ProviderId;
    projectPath: string;
    model?: string;
    effort?: string;
    permissionMode?: string;
  }): Promise<{ sessionId: string; projectId?: string | null }> {
    const res = await apiFetch<
      ApiEnvelope<{ sessionId?: string; id?: string; session?: { id?: string; projectId?: string } }> & {
        sessionId?: string;
        id?: string;
      }
    >('/api/providers/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const sessionId =
      res.data?.sessionId ?? res.data?.id ?? res.data?.session?.id ?? res.sessionId ?? res.id;
    if (!sessionId) throw new Error('Bridge did not return a sessionId');
    return { sessionId, projectId: res.data?.session?.projectId ?? null };
  },

  async getCapabilities(): Promise<ProviderCapability[]> {
    const res = await apiFetch<ApiEnvelope<{ providers: ProviderCapability[] }>>(
      '/api/providers/capabilities',
    );
    return res.data?.providers ?? [];
  },

  async getProviderModels(
    provider: ProviderId,
    options?: { refresh?: boolean },
  ): Promise<ProviderModelOption[]> {
    const path = `/api/providers/${encodeURIComponent(provider)}/models`;
    const refresh = Boolean(options?.refresh);
    const res = await apiFetch<
      ApiEnvelope<{ models?: { OPTIONS?: ProviderModelOption[] } | ProviderModelOption[] }>
    >(refresh ? `${path}/refresh` : path, { method: refresh ? 'POST' : 'GET' });
    const models = res.data?.models;
    if (Array.isArray(models)) return models;
    return models?.OPTIONS ?? [];
  },

  async listSlashCommands(provider: ProviderId, workspacePath?: string): Promise<SlashCommandItem[]> {
    const query = workspacePath ? `?workspacePath=${encodeURIComponent(workspacePath)}` : '';
    const [skillsRes, commandsRes] = await Promise.all([
      apiFetch<
        ApiEnvelope<{
          skills?: Array<{
            name: string;
            description?: string;
            command?: string;
            scope?: string;
            pluginName?: string;
          }>;
        }>
      >(`/api/providers/${encodeURIComponent(provider)}/skills${query}`).catch(() => null),
      workspacePath
        ? apiFetch<{
            builtIn?: Array<{ name: string; description?: string }>;
            custom?: Array<{ name: string; description?: string }>;
          }>('/api/commands/list', {
            method: 'POST',
            body: JSON.stringify({ projectPath: workspacePath }),
          }).catch(() => null)
        : Promise.resolve(null),
    ]);

    const seen = new Set<string>();
    const items: SlashCommandItem[] = [];
    const pushItem = (item: SlashCommandItem) => {
      const key = item.name.trim();
      if (!key || seen.has(key)) return;
      seen.add(key);
      items.push({ ...item, name: key });
    };

    for (const skill of skillsRes?.data?.skills ?? []) {
      const cmd = (skill.command || `/${skill.name}`).trim();
      pushItem({
        name: cmd,
        description: skill.description,
        type: 'skill',
        scope: skill.scope,
        pluginName: skill.pluginName,
      });
    }
    for (const cmd of commandsRes?.builtIn ?? []) {
      pushItem({
        name: cmd.name.startsWith('/') ? cmd.name : `/${cmd.name}`,
        description: cmd.description,
        type: 'built-in',
      });
    }
    for (const cmd of commandsRes?.custom ?? []) {
      pushItem({
        name: cmd.name.startsWith('/') ? cmd.name : `/${cmd.name}`,
        description: cmd.description,
        type: 'custom',
      });
    }

    return items;
  },

  async getUsageSummary(): Promise<{ checkedAt?: string; providers: ProviderUsageSummary[] }> {
    const res = await apiFetch<ApiEnvelope<{ checkedAt?: string; providers: ProviderUsageSummary[] }>>(
      '/api/usage/summary',
    );
    return res.data ?? { providers: [] };
  },

  async getRelayStatus(): Promise<RelayStatus> {
    const res = await apiFetch<ApiEnvelope<RelayStatus> & RelayStatus>('/api/relay/status');
    return res.data ?? res;
  },

  async startRelayPairing(mode: 'lan' | 'relay'): Promise<RelayPairingSession> {
    const res = await apiFetch<ApiEnvelope<RelayPairingSession> & RelayPairingSession>('/api/relay/pairing', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    });
    return res.data ?? res;
  },

  async stopRelay(): Promise<RelayStatus> {
    const res = await apiFetch<
      ApiEnvelope<RelayStatus> & RelayStatus & { status?: RelayStatus }
    >('/api/relay/stop', {
      method: 'POST',
    });
    return res.status ?? res.data ?? res;
  },

  async getProjectFiles(projectId: string): Promise<FileTreeNode[]> {
    const res = await apiFetch<FileTreeNode[] | { files?: FileTreeNode[] }>(
      `/api/file-tree/projects/${encodeURIComponent(projectId)}/files?respectGitignore=true`,
    );
    if (Array.isArray(res)) return res;
    return res.files ?? [];
  },

  async listProjectDir(
    projectId: string,
    relativePath = '',
    includeHidden = false,
  ): Promise<{ path: string; truncated: boolean; entries: DirectoryEntryItem[] }> {
    const params = new URLSearchParams();
    if (relativePath) params.set('path', relativePath);
    if (includeHidden) params.set('includeHidden', 'true');
    const qs = params.toString();
    return apiFetch(
      `/api/file-tree/projects/${encodeURIComponent(projectId)}/dir${qs ? `?${qs}` : ''}`,
    );
  },

  async readProjectFile(projectId: string, filePath: string): Promise<string> {
    const res = await apiFetch<{ content?: string }>(
      `/api/file-tree/projects/${encodeURIComponent(projectId)}/file?filePath=${encodeURIComponent(filePath)}`,
    );
    return res.content ?? '';
  },

  async saveProjectFile(projectId: string, filePath: string, content: string): Promise<void> {
    await apiFetch(`/api/file-tree/projects/${encodeURIComponent(projectId)}/file`, {
      method: 'PUT',
      body: JSON.stringify({ filePath, content }),
    });
  },

  async createProjectEntry(
    projectId: string,
    parentPath: string,
    type: 'file' | 'directory',
    name: string,
  ): Promise<{ path: string; name: string; type: 'file' | 'directory' }> {
    return apiFetch(`/api/file-tree/projects/${encodeURIComponent(projectId)}/files/create`, {
      method: 'POST',
      body: JSON.stringify({ path: parentPath, type, name }),
    });
  },

  async renameProjectEntry(projectId: string, oldPath: string, newName: string): Promise<void> {
    await apiFetch(`/api/file-tree/projects/${encodeURIComponent(projectId)}/files/rename`, {
      method: 'PUT',
      body: JSON.stringify({ oldPath, newName }),
    });
  },

  async deleteProjectEntry(projectId: string, targetPath: string): Promise<void> {
    await apiFetch(`/api/file-tree/projects/${encodeURIComponent(projectId)}/files`, {
      method: 'DELETE',
      body: JSON.stringify({ path: targetPath }),
    });
  },

  async getGitStatus(projectId: string): Promise<GitStatusData> {
    return apiFetch<GitStatusData>(
      `/api/git/status?project=${encodeURIComponent(projectId)}`,
    );
  },

  async initGitRepo(projectId: string): Promise<void> {
    await apiFetch('/api/git/init', {
      method: 'POST',
      body: JSON.stringify({ project: projectId }),
    });
  },

  async stageGitFiles(projectId: string, files: string[]): Promise<void> {
    await apiFetch('/api/git/stage', {
      method: 'POST',
      body: JSON.stringify({ project: projectId, files }),
    });
  },

  async unstageGitFiles(projectId: string, files: string[]): Promise<void> {
    await apiFetch('/api/git/unstage', {
      method: 'POST',
      body: JSON.stringify({ project: projectId, files }),
    });
  },

  async discardGitFile(projectId: string, file: string): Promise<void> {
    await apiFetch('/api/git/discard', {
      method: 'POST',
      body: JSON.stringify({ project: projectId, file }),
    });
  },

  async getGitBranches(projectId: string): Promise<{
    branches: string[];
    localBranches: string[];
    remoteBranches: string[];
    error?: string;
  }> {
    return apiFetch(`/api/git/branches?project=${encodeURIComponent(projectId)}`);
  },

  async checkoutGitBranch(projectId: string, branch: string): Promise<void> {
    await apiFetch('/api/git/checkout', {
      method: 'POST',
      body: JSON.stringify({ project: projectId, branch }),
    });
  },

  async createGitBranch(projectId: string, branch: string): Promise<void> {
    await apiFetch('/api/git/create-branch', {
      method: 'POST',
      body: JSON.stringify({ project: projectId, branch }),
    });
  },

  async getGitCommits(projectId: string, limit = 30): Promise<GitCommitItem[]> {
    const res = await apiFetch<{ commits?: GitCommitItem[]; error?: string }>(
      `/api/git/commits?project=${encodeURIComponent(projectId)}&limit=${limit}`,
    );
    if (res.error) throw new Error(res.error);
    return res.commits ?? [];
  },

  async getGitCommitDiff(projectId: string, commit: string): Promise<string> {
    const res = await apiFetch<{ diff?: string; error?: string }>(
      `/api/git/commit-diff?project=${encodeURIComponent(projectId)}&commit=${encodeURIComponent(commit)}`,
    );
    if (res.error) throw new Error(res.error);
    return res.diff ?? '';
  },

  async fetchGit(projectId: string): Promise<void> {
    await apiFetch('/api/git/fetch', {
      method: 'POST',
      body: JSON.stringify({ project: projectId }),
    });
  },

  async pullGit(projectId: string): Promise<void> {
    await apiFetch('/api/git/pull', {
      method: 'POST',
      body: JSON.stringify({ project: projectId }),
    });
  },

  async pushGit(projectId: string): Promise<void> {
    await apiFetch('/api/git/push', {
      method: 'POST',
      body: JSON.stringify({ project: projectId }),
    });
  },

  async getGitDiff(projectId: string, file: string): Promise<string> {
    const res = await apiFetch<{ diff?: string }>(
      `/api/git/diff?project=${encodeURIComponent(projectId)}&file=${encodeURIComponent(file)}`,
    );
    return res.diff ?? '';
  },

  async getGitChangesSummary(projectId: string): Promise<WorkingChangesSummary> {
    return apiFetch<WorkingChangesSummary>(
      `/api/git/changes-summary?project=${encodeURIComponent(projectId)}`,
    );
  },

  async undoGitFiles(
    projectId: string,
    files: string[],
  ): Promise<{
    success: boolean;
    restored: string[];
    deleted: string[];
    errors: Array<{ path: string; error: string }>;
  }> {
    return apiFetch('/api/git/undo-files', {
      method: 'POST',
      body: JSON.stringify({ project: projectId, files }),
    });
  },

  async commitGitFiles(
    projectId: string,
    message: string,
    files: string[],
  ): Promise<{ success: boolean; output?: string }> {
    return apiFetch('/api/git/commit', {
      method: 'POST',
      body: JSON.stringify({ project: projectId, message, files }),
    });
  },

  async generateGitCommitMessage(projectId: string, files: string[]): Promise<string> {
    const res = await apiFetch<{ message?: string }>('/api/git/generate-commit-message', {
      method: 'POST',
      body: JSON.stringify({ project: projectId, files }),
    });
    return res.message ?? '';
  },

  async searchSessions(queryText: string): Promise<ConversationItem[]> {
    const res = await apiFetch<
      ApiEnvelope<{ titleResults?: ConversationItem[]; conversations?: ConversationItem[] }> & {
        titleResults?: ConversationItem[];
      }
    >(`/api/providers/search/sessions?q=${encodeURIComponent(queryText)}&limit=30`);
    return res.data?.titleResults ?? res.data?.conversations ?? res.titleResults ?? [];
  },

  async uploadImage(file: File): Promise<StoredAssetUploadRecord> {
    const form = new FormData();
    form.append('images', file);
    const res = await apiFetch<{ images?: Array<{ name: string; path: string; size: number; mimeType: string }> }>(
      '/api/assets/images',
      { method: 'POST', body: form },
    );
    const first = res.images?.[0];
    if (!first?.path) {
      throw new Error('图片上传成功但未返回文件路径');
    }
    return {
      ...first,
      url: buildStoredAssetUrl(first.path, 'image'),
    };
  },

  async uploadFiles(files: File[]): Promise<StoredAssetUploadRecord[]> {
    const form = new FormData();
    for (const file of files) {
      form.append('files', file);
    }
    const res = await apiFetch<{ attachments?: Array<{ name: string; path: string; size: number; mimeType: string }> }>(
      '/api/assets/files',
      { method: 'POST', body: form },
    );
    const records = res.attachments ?? [];
    if (records.length === 0) {
      throw new Error('文件上传成功但未返回文件路径');
    }
    return records.map((record) => {
      const isImg = (record.mimeType || '').startsWith('image/');
      const isMedia =
        (record.mimeType || '').startsWith('video/') ||
        (record.mimeType || '').startsWith('audio/');
      return {
        ...record,
        url: isImg
          ? buildStoredAssetUrl(record.path, 'image')
          : buildStoredAssetUrl(record.path, 'file', { inline: isMedia }),
      };
    });
  },

  async getLocalMediaMeta(
    rawPath: string,
    projectPath?: string | null,
  ): Promise<LocalMediaMetaResponse> {
    const params = new URLSearchParams();
    params.set('path', rawPath);
    if (projectPath) params.set('projectPath', projectPath);
    return apiFetch<LocalMediaMetaResponse>(`/api/assets/local-media/meta?${params.toString()}`);
  },

  async readLocalHtml(
    rawPath: string,
    projectPath?: string | null,
  ): Promise<LocalHtmlResponse> {
    const params = new URLSearchParams();
    params.set('path', rawPath);
    if (projectPath) params.set('projectPath', projectPath);
    return apiFetch<LocalHtmlResponse>(`/api/assets/local-html?${params.toString()}`);
  },
};

export type BridgeWsListener = (frame: Record<string, unknown>) => void;

export class BridgeSocket {
  private ws: WebSocket | null = null;
  private listeners = new Set<BridgeWsListener>();
  private statusListeners = new Set<(connected: boolean) => void>();
  private reconnectTimer: number | null = null;
  private disposed = false;
  private connected = false;
  private pendingQueue: string[] = [];

  private reconnectAttempts = 0;
  private connectingSince = 0;

  connect(): void {
    if (this.disposed) return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const token = getAuthToken();
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws${token ? `?token=${encodeURIComponent(token)}` : ''}`;

    const socket = new WebSocket(url);
    this.ws = socket;
    this.connectingSince = Date.now();

    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.reconnectAttempts = 0;
      this.connectingSince = 0;
      const queued = this.pendingQueue.splice(0, this.pendingQueue.length);
      for (const frame of queued) {
        socket.send(frame);
      }
      this.setConnected(true);
    };

    socket.onmessage = (event) => {
      if (this.ws !== socket) return;
      try {
        const parsed = JSON.parse(String(event.data)) as Record<string, unknown>;
        for (const listener of this.listeners) {
          listener(parsed);
        }
      } catch {
        // Ignore malformed frame.
      }
    };

    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.setConnected(false);
      this.ws = null;
      this.connectingSince = 0;
      if (!this.disposed) {
        const delay = Math.min(5000, 800 * Math.pow(1.4, this.reconnectAttempts));
        this.reconnectAttempts += 1;
        this.reconnectTimer = window.setTimeout(() => {
          this.reconnectTimer = null;
          this.connect();
        }, Math.round(delay));
      }
    };

    socket.onerror = () => {
      if (this.ws !== socket) return;
      socket.close();
    };
  }

  /**
   * Immediately cancels any backoff timer and reconnects when the window wakes,
   * regains focus, or network connectivity returns.
   */
  reconnectNow(): void {
    if (this.disposed) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
      if (Date.now() - this.connectingSince < 3_000) {
        return;
      }
      const stale = this.ws;
      this.ws = null;
      this.connectingSince = 0;
      try {
        stale.close();
      } catch {
        // Ignore close errors on stale socket.
      }
    }
    this.reconnectAttempts = 0;
    this.connect();
  }

  private setConnected(next: boolean): void {
    if (this.connected === next) return;
    this.connected = next;
    for (const fn of this.statusListeners) fn(next);
  }

  isConnected(): boolean {
    return this.connected;
  }

  send(payload: Record<string, unknown>): void {
    const raw = JSON.stringify(payload);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(raw);
    } else {
      this.pendingQueue.push(raw);
      this.connect();
    }
  }

  subscribe(sessionId: string, lastSeq = 0): void {
    // Drop any older queued subscribe frame for the same session so reconnects
    // always send the freshest lastSeq.
    this.pendingQueue = this.pendingQueue.filter((raw) => {
      try {
        const parsed = JSON.parse(raw) as { type?: string; sessions?: Array<{ sessionId?: string }> };
        return !(
          parsed.type === 'chat.subscribe' &&
          parsed.sessions?.some((s) => s.sessionId === sessionId)
        );
      } catch {
        return true;
      }
    });
    this.send({ type: 'chat.subscribe', sessions: [{ sessionId, lastSeq }] });
  }

  sendMessage(
    sessionId: string,
    content: string,
    options?: {
      model?: string;
      effort?: string;
      permissionMode?: string;
      images?: Array<{ path: string; name?: string; mimeType?: string; size?: number }>;
      files?: Array<{ path: string; name?: string; mimeType?: string; size?: number }>;
      attachments?: Array<{ path: string; name?: string; mimeType?: string; size?: number }>;
    },
  ): void {
    this.send({ type: 'chat.send', sessionId, content, options });
  }

  steerMessage(
    sessionId: string,
    content: string,
    options?: {
      images?: Array<{ path: string; name?: string; mimeType?: string; size?: number }>;
      files?: Array<{ path: string; name?: string; mimeType?: string; size?: number }>;
      attachments?: Array<{ path: string; name?: string; mimeType?: string; size?: number }>;
    },
  ): string {
    const messageId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.send({ type: 'chat.steer', sessionId, messageId, content, options });
    return messageId;
  }

  editAndResend(
    sessionId: string,
    anchorId: string,
    content: string,
    options?: {
      model?: string;
      effort?: string;
      permissionMode?: string;
    },
  ): void {
    this.send({ type: 'chat.edit-send', sessionId, anchorId, content, options });
  }

  askSideQuestion(
    sessionId: string,
    sideQuestionId: string,
    question: string,
    options?: { model?: string },
  ): void {
    this.send({ type: 'chat.side_question', sessionId, sideQuestionId, question, options });
  }

  abort(sessionId: string): void {
    this.send({ type: 'chat.abort', sessionId });
  }

  resolveApproval(requestId: string, allow: boolean, rememberEntry?: unknown): void {
    this.send({
      type: 'chat.permission-response',
      requestId,
      allow,
      ...(rememberEntry !== undefined ? { rememberEntry } : {}),
    });
  }

  onFrame(fn: BridgeWsListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onStatus(fn: (connected: boolean) => void): () => void {
    this.statusListeners.add(fn);
    fn(this.connected);
    return () => this.statusListeners.delete(fn);
  }

  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }
}
