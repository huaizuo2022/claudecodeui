import type { ConversationTitleFilter, ProjectSortOrder } from '@/shared/types';
import { readUserPreference, writeUserPreference } from '@/shared/userSettings';

export const readProjectSortOrder = (): ProjectSortOrder => (
  readUserPreference<ProjectSortOrder>('projectSortOrder', 'name') === 'date' ? 'date' : 'name'
);

const MAX_TITLE_FILTER_PATTERNS = 50;
const MAX_TITLE_FILTER_PATTERN_LENGTH = 200;

/** Trims, caps, and deduplicates title-exclusion keywords while preserving user order. */
export const normalizeTitleFilterPatterns = (patterns: readonly string[]): string[] => {
  const normalized: string[] = [];
  const seen = new Set<string>();

  for (const rawPattern of patterns) {
    if (typeof rawPattern !== 'string') {
      continue;
    }
    const trimmed = rawPattern.trim().slice(0, MAX_TITLE_FILTER_PATTERN_LENGTH);
    if (!trimmed) {
      continue;
    }
    const dedupeKey = trimmed.toLowerCase();
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    normalized.push(trimmed);
    if (normalized.length >= MAX_TITLE_FILTER_PATTERNS) {
      break;
    }
  }

  return normalized;
};

/** Reads the persisted conversation-title exclusion filter, filling safe defaults when unset or malformed. */
export const readConversationTitleFilter = (): ConversationTitleFilter => {
  const raw = readUserPreference<unknown>('conversationTitleFilter', null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: true, patterns: [] };
  }

  const record = raw as { enabled?: unknown; patterns?: unknown };
  const patterns = Array.isArray(record.patterns)
    ? normalizeTitleFilterPatterns(record.patterns.filter((entry): entry is string => typeof entry === 'string'))
    : [];

  return {
    enabled: typeof record.enabled === 'boolean' ? record.enabled : true,
    patterns,
  };
};

/** Persists the conversation-title exclusion filter through the shared user preference store. */
export const writeConversationTitleFilter = (filter: ConversationTitleFilter): ConversationTitleFilter => {
  const normalized: ConversationTitleFilter = {
    enabled: Boolean(filter.enabled),
    patterns: normalizeTitleFilterPatterns(filter.patterns),
  };
  writeUserPreference('conversationTitleFilter', normalized);
  return normalized;
};

/** Returns true when `title` matches any configured case-insensitive substring pattern. */
export const matchesTitleFilterPatterns = (title: string, patterns: readonly string[]): boolean => {
  if (patterns.length === 0) {
    return false;
  }

  const normalizedTitle = title.trim().toLowerCase();
  return patterns.some((pattern) => normalizedTitle.includes(pattern.toLowerCase()));
};

const LEGACY_STARRED_PROJECTS_STORAGE_KEY = 'starredProjects';

/**
 * Reads legacy project stars from localStorage (used only for one-time migration to backend).
 */
export const readLegacyStarredProjectIds = (): string[] => {
  try {
    const saved = localStorage.getItem(LEGACY_STARRED_PROJECTS_STORAGE_KEY);
    if (!saved) {
      return [];
    }

    const parsed = JSON.parse(saved) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .map((value) => String(value).trim())
      .filter((value) => value.length > 0);
  } catch {
    return [];
  }
};

/**
 * Clears the legacy localStorage stars key after migration to backend completes.
 */
export const clearLegacyStarredProjectIds = () => {
  try {
    localStorage.removeItem(LEGACY_STARRED_PROJECTS_STORAGE_KEY);
  } catch {
    // Keep UI responsive even if storage is unavailable.
  }
};
