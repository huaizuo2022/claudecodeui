import { Composer, type ComposerAttachment } from '@desktop/components/Composer';
import { ProviderBadge } from '@desktop/components/ProviderBadge';
import { formatRelativeAge, PROVIDER_META } from '@desktop/lib/prefs';
import type {
  ConversationItem,
  ProjectRecord,
  ProviderCapability,
  ProviderId,
  ProviderModelOption,
} from '@desktop/lib/types';

const START_PROVIDERS: ProviderId[] = ['claude', 'codex', 'antigravity', 'cursor', 'opencode'];

function startProviderLabel(provider: ProviderId): string {
  return provider === 'claude' ? 'Claude' : PROVIDER_META[provider].name;
}

function greetingByHour(): string {
  const h = new Date().getHours();
  if (h < 6) return '夜深了，适合啃块硬骨头';
  if (h < 12) return '早上好，准备推进什么？';
  if (h < 18) return '适合啃块硬骨头';
  return '晚上好，接下来处理什么？';
}

export function StartScreen({
  provider,
  projects,
  selectedProjectId,
  gitBranch,
  recent,
  capabilities,
  models,
  selectedModel,
  selectedEffort,
  permissionMode,
  isCreating,
  onProviderChange,
  onProjectChange,
  onModelMenuOpen,
  onModelChange,
  onEffortChange,
  onPermissionModeChange,
  onStartWithMessage,
  onSelectSession,
}: {
  provider: ProviderId;
  projects: ProjectRecord[];
  selectedProjectId: string | null;
  gitBranch?: string | null;
  recent: ConversationItem[];
  capabilities: ProviderCapability[];
  models: ProviderModelOption[];
  selectedModel: string;
  selectedEffort: string;
  permissionMode: string;
  isCreating: boolean;
  onProviderChange: (p: ProviderId) => void;
  onProjectChange: (id: string) => void;
  onModelMenuOpen: () => void;
  onModelChange: (model: string) => void;
  onEffortChange: (effort: string) => void;
  onPermissionModeChange: (mode: string) => void;
  onStartWithMessage: (text: string, attachments: ComposerAttachment[]) => void;
  onSelectSession: (item: {
    sessionId: string;
    projectId: string | null;
    provider: ConversationItem['provider'];
  }) => void;
}) {
  const selectableProjects = projects.filter(
    (p) => !p.fullPath.includes('/.cloudcli/bots/') && !p.fullPath.endsWith('/.cloudcli/bots'),
  );
  const recentProjectIds = Array.from(
    new Set(recent.map((r) => r.projectId).filter((id): id is string => Boolean(id))),
  );
  const activeProject =
    selectableProjects.find((p) => p.projectId === selectedProjectId) ??
    selectableProjects.find((p) => p.projectId === recentProjectIds[0]) ??
    selectableProjects[0] ??
    projects[0];
  const resumeList = recent.slice(0, 5);

  return (
    <div className="k-start">
      <div className="k-start__inner">
        <div className="k-start__hero">
          <h1 className="k-start__title">{greetingByHour()}</h1>
          <div className="k-start-providers" role="radiogroup" aria-label="选择智能体引擎">
            {START_PROVIDERS.map((p) => {
              const active = p === provider;
              return (
                <button
                  key={p}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className="k-start-providers__btn"
                  data-active={active ? 'true' : undefined}
                  title={`使用 ${PROVIDER_META[p].name} 开始新对话`}
                  onClick={() => onProviderChange(p)}
                >
                  <ProviderBadge provider={p} size={15} />
                  <span>{startProviderLabel(p)}</span>
                </button>
              );
            })}
          </div>
        </div>

        <Composer
          draftKey={`start:${activeProject?.projectId ?? 'default'}`}
          provider={provider}
          canChangeProvider
          projects={projects}
          recentProjectIds={recentProjectIds}
          selectedProjectId={activeProject?.projectId ?? null}
          canChangeProject
          gitBranch={gitBranch}
          capabilities={capabilities}
          models={models}
          selectedModel={selectedModel}
          selectedEffort={selectedEffort}
          permissionMode={permissionMode}
          isBusy={isCreating}
          autoFocus
          placeholder="描述一个任务..."
          onProviderChange={onProviderChange}
          onProjectChange={onProjectChange}
          onModelMenuOpen={onModelMenuOpen}
          onModelChange={onModelChange}
          onEffortChange={onEffortChange}
          onPermissionModeChange={onPermissionModeChange}
          onSend={onStartWithMessage}
          onAbort={() => {}}
        />

        {resumeList.length > 0 && (
          <div className="k-resume">
            <div className="k-resume__label">接着上次继续</div>
            {resumeList.map((item) => (
              <button
                key={item.sessionId}
                type="button"
                className="k-resume__row"
                onClick={() =>
                  onSelectSession({
                    sessionId: item.sessionId,
                    projectId: item.projectId,
                    provider: item.provider,
                  })
                }
              >
                <ProviderBadge provider={item.provider} size={16} />
                <span className="k-resume__title">{item.sessionTitle || '未命名对话'}</span>
                {item.lastActivity && (
                  <span className="k-resume__meta">{formatRelativeAge(item.lastActivity)}</span>
                )}
                <span className="k-resume__meta" style={{ minWidth: 72, textAlign: 'right' }}>
                  {item.projectDisplayName}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
