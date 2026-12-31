export type PlanStepStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | 'skipped';

export type PlanStepItem = {
  id: string;
  content: string;
  status: PlanStepStatus;
  activeForm?: string;
};

export type SessionPlanState = {
  items: PlanStepItem[];
  ownTurn: boolean;
  updatedAt?: string;
  completedCount: number;
  totalCount: number;
  activeIndex: number;
  activeStepText: string | null;
  allCompleted: boolean;
  hasFailed: boolean;
};

export type PlanMessageLike = {
  kind: string;
  role?: string;
  timestamp?: string;
  content?: string;
  text?: string;
  toolId?: string;
  toolName?: string;
  toolInput?: unknown;
  toolResult?: {
    content?: string;
    isError?: boolean;
    toolUseResult?: unknown;
  };
};

const WHOLE_LIST_PLAN_TOOLS = new Set([
  'todowrite',
  'todo_write',
  'update_steps',
  'run update_steps',
  'update_plan',
  'set_plan',
  'todo_list',
]);

const INCREMENTAL_TASK_TOOLS = new Set([
  'taskcreate',
  'taskupdate',
  'tasklist',
  'taskget',
]);

function readRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function readPayloadRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed.startsWith('{')) {
      return null;
    }
    try {
      return readRecord(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }
  return readRecord(value);
}

function readNonEmptyString(value: unknown): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function normalizePlanStatus(value: unknown, completedFlag?: unknown): PlanStepStatus {
  if (typeof completedFlag === 'boolean' && value === undefined) {
    return completedFlag ? 'completed' : 'pending';
  }
  const normalized = readNonEmptyString(value).toLowerCase();
  switch (normalized) {
    case 'done':
    case 'completed':
      return 'completed';
    case 'skipped':
      return 'skipped';
    case 'in_progress':
    case 'inprogress':
      return 'in_progress';
    case 'failed':
    case 'error':
      return 'failed';
    default:
      return 'pending';
  }
}

export function isPlanToolName(name?: string | null): boolean {
  const normalized = name?.trim().toLowerCase() ?? '';
  return WHOLE_LIST_PLAN_TOOLS.has(normalized) || INCREMENTAL_TASK_TOOLS.has(normalized);
}

function extractWholeListItems(toolInput: unknown): PlanStepItem[] | null {
  const payload = readPayloadRecord(toolInput);
  if (!payload) {
    return null;
  }
  const rawList = payload.todos ?? payload.steps ?? payload.entries ?? payload.plan ?? payload.items;
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return null;
  }

  const items: PlanStepItem[] = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const entry = readRecord(rawList[i]);
    if (!entry) {
      continue;
    }
    const rawContent = readNonEmptyString(entry.content)
      || readNonEmptyString(entry.title)
      || readNonEmptyString(entry.step)
      || readNonEmptyString(entry.text);
    const content = collapseWhitespace(rawContent);
    if (!content) {
      continue;
    }
    const id = readNonEmptyString(entry.id) || String(i);
    const activeForm = readNonEmptyString(entry.activeForm);
    items.push({
      id,
      content,
      status: normalizePlanStatus(entry.status, entry.completed),
      ...(activeForm ? { activeForm } : {}),
    });
  }
  return items.length > 0 ? items : null;
}

function buildPlanState(
  items: PlanStepItem[],
  ownTurn: boolean,
  updatedAt?: string,
): SessionPlanState {
  const completedCount = items.filter(
    (item) => item.status === 'completed' || item.status === 'skipped',
  ).length;
  const totalCount = items.length;
  const allCompleted = totalCount > 0 && completedCount === totalCount;
  const hasFailed = items.some((item) => item.status === 'failed');

  const inProgressIndex = items.findIndex((item) => item.status === 'in_progress');
  const pendingIndex = items.findIndex((item) => item.status === 'pending');
  const failedIndex = items.findIndex((item) => item.status === 'failed');
  const activeIndex = inProgressIndex >= 0
    ? inProgressIndex
    : pendingIndex >= 0
      ? pendingIndex
      : failedIndex >= 0
        ? failedIndex
        : Math.max(0, totalCount - 1);

  const activeItem = items[activeIndex];
  const activeStepText = allCompleted || !activeItem
    ? null
    : (activeItem.status === 'in_progress' && activeItem.activeForm
      ? activeItem.activeForm
      : activeItem.content);

  return {
    items,
    ownTurn,
    ...(updatedAt ? { updatedAt } : {}),
    completedCount,
    totalCount,
    activeIndex,
    activeStepText,
    allCompleted,
    hasFailed,
  };
}

export function shouldDisplayPlan(plan: SessionPlanState | null, isBusy: boolean): boolean {
  if (!plan || plan.items.length === 0) {
    return false;
  }
  if (plan.allCompleted) {
    return plan.ownTurn || isBusy;
  }
  return true;
}

function extractTaskIdFromResultText(content?: string): string {
  if (!content) {
    return '';
  }
  const match = /#(\d+)/.exec(content);
  return match?.[1] ?? '';
}

export function extractSessionPlan(
  messages: ReadonlyArray<PlanMessageLike>,
): SessionPlanState | null {
  const resultsByToolId = new Map<string, { content?: string; isError?: boolean; toolUseResult?: unknown }>();
  for (const msg of messages) {
    if (msg.kind === 'tool_result' && msg.toolId) {
      resultsByToolId.set(msg.toolId, {
        content: msg.toolResult?.content ?? msg.content ?? msg.text,
        isError: msg.toolResult?.isError,
        toolUseResult: msg.toolResult?.toolUseResult,
      });
    }
  }

  const tasks = new Map<string, PlanStepItem>();
  let latestItems: PlanStepItem[] | null = null;
  let latestUpdatedAt: string | undefined;
  let seenUserAfterPlan = false;

  const commitItems = (items: PlanStepItem[], timestamp?: string) => {
    latestItems = items.map((item) => ({ ...item }));
    if (timestamp) {
      latestUpdatedAt = timestamp;
    }
    seenUserAfterPlan = false;
  };

  for (const msg of messages) {
    if (msg.role === 'user' && (msg.kind === 'text' || msg.kind === 'stream_delta')) {
      if (latestItems !== null) {
        seenUserAfterPlan = true;
      }
      continue;
    }

    if (msg.kind !== 'tool_use' || !msg.toolName) {
      continue;
    }

    const lowerName = msg.toolName.trim().toLowerCase();
    if (WHOLE_LIST_PLAN_TOOLS.has(lowerName)) {
      const items = extractWholeListItems(msg.toolInput);
      if (items) {
        tasks.clear();
        commitItems(items, msg.timestamp);
      }
      continue;
    }

    if (!INCREMENTAL_TASK_TOOLS.has(lowerName)) {
      continue;
    }

    const input = readPayloadRecord(msg.toolInput) ?? {};
    const mergedResult = msg.toolResult ?? (msg.toolId ? resultsByToolId.get(msg.toolId) : undefined);
    if (mergedResult?.isError) {
      continue;
    }
    const structured = readRecord(mergedResult?.toolUseResult);

    if (lowerName === 'tasklist') {
      const listed = structured?.tasks;
      if (!Array.isArray(listed)) {
        continue;
      }
      const previous = new Map(tasks);
      tasks.clear();
      for (const entry of listed) {
        const task = readRecord(entry);
        const id = readNonEmptyString(task?.id);
        if (!id) {
          continue;
        }
        const prev = previous.get(id);
        const content = collapseWhitespace(readNonEmptyString(task?.subject) || prev?.content || id);
        const activeForm = readNonEmptyString(task?.activeForm) || prev?.activeForm;
        tasks.set(id, {
          id,
          content,
          status: task?.status === undefined ? prev?.status ?? 'pending' : normalizePlanStatus(task.status),
          ...(activeForm ? { activeForm } : {}),
        });
      }
      if (tasks.size > 0) {
        commitItems([...tasks.values()], msg.timestamp);
      } else {
        latestItems = [];
      }
      continue;
    }

    if (lowerName === 'taskcreate') {
      const task = readRecord(structured?.task);
      const id = readNonEmptyString(task?.id)
        || extractTaskIdFromResultText(mergedResult?.content)
        || readNonEmptyString(msg.toolId);
      const content = collapseWhitespace(
        readNonEmptyString(task?.subject)
        || readNonEmptyString(input.subject)
        || readNonEmptyString(input.content)
        || readNonEmptyString(input.title),
      );
      if (!id || !content) {
        continue;
      }
      const activeForm = readNonEmptyString(input.activeForm);
      tasks.set(id, {
        id,
        content,
        status: task?.status === undefined ? 'pending' : normalizePlanStatus(task.status),
        ...(activeForm ? { activeForm } : {}),
      });
      commitItems([...tasks.values()], msg.timestamp);
      continue;
    }

    if (lowerName === 'taskupdate') {
      const id = readNonEmptyString(input.taskId) || readNonEmptyString(input.id);
      if (!id) {
        continue;
      }
      const rawStatus = readNonEmptyString(input.status).toLowerCase();
      if (rawStatus === 'deleted') {
        if (tasks.delete(id)) {
          if (tasks.size > 0) {
            commitItems([...tasks.values()], msg.timestamp);
          } else {
            latestItems = [];
          }
        }
        continue;
      }
      const existing = tasks.get(id);
      const nextContent = collapseWhitespace(
        readNonEmptyString(input.subject)
        || readNonEmptyString(input.content)
        || existing?.content
        || '',
      );
      if (!existing && !nextContent) {
        continue;
      }
      const activeForm = readNonEmptyString(input.activeForm) || existing?.activeForm;
      tasks.set(id, {
        id,
        content: nextContent || id,
        status: input.status === undefined
          ? existing?.status ?? 'pending'
          : normalizePlanStatus(input.status),
        ...(activeForm ? { activeForm } : {}),
      });
      commitItems([...tasks.values()], msg.timestamp);
    }
  }

  if (!latestItems || (latestItems as PlanStepItem[]).length === 0) {
    return null;
  }

  return buildPlanState(latestItems, !seenUserAfterPlan, latestUpdatedAt);
}
