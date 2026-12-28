import path from 'node:path';

import type { GitProcessRunner } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

type WorkingChangeStatus = 'M' | 'A' | 'D' | 'R' | 'U';

export type WorkingChangeFile = {
  path: string;
  oldPath?: string;
  status: WorkingChangeStatus;
  added: number;
  removed: number;
  binary: boolean;
};

export type WorkingChangesSummary = {
  totalAdded: number;
  totalRemoved: number;
  files: WorkingChangeFile[];
};

type WorkingChangesInput = {
  /** Repository root — every reported path is relative to it. */
  repositoryRootPath: string;
  /** Whether HEAD resolves to an existing commit. */
  hasHeadCommit: boolean;
  runCommand: GitProcessRunner;
  /** Reads raw bytes of an untracked file to count added lines. */
  readFileBuffer: (absolutePath: string) => Promise<Buffer>;
};

type UndoWorkingFilesInput = {
  repositoryRootPath: string;
  hasHeadCommit: boolean;
  files: string[];
  runCommand: GitProcessRunner;
  statFile: (absolutePath: string) => Promise<{ isDirectory(): boolean }>;
  unlinkFile: (absolutePath: string) => Promise<void>;
  rmDirectory: (absolutePath: string) => Promise<void>;
};

export type UndoWorkingFilesResult = {
  restored: string[];
  deleted: string[];
  errors: Array<{ path: string; error: string }>;
};

const MAX_UNTRACKED_COUNT_BYTES = 512 * 1024;
const MAX_UNTRACKED_FILES_TO_COUNT = 80;

function normalizeRepoPath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '').trim();
}

function assertSafeRepoRelativePath(repositoryRootPath: string, rawFilePath: string): string {
  const normalized = normalizeRepoPath(rawFilePath);
  if (!normalized || normalized.includes('\0')) {
    throw new AppError('Invalid file path', { code: 'INVALID_FILE_PATH', statusCode: 400 });
  }
  const rootResolved = path.resolve(repositoryRootPath);
  const resolved = path.resolve(rootResolved, normalized);
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
    throw new AppError(`Path escapes repository root: ${rawFilePath}`, {
      code: 'PATH_TRAVERSAL',
      statusCode: 400,
    });
  }
  return normalized;
}

function classifyPorcelainStatus(xy: string): WorkingChangeStatus {
  if (xy === '??') return 'U';
  if (xy.includes('R') || xy.includes('C')) return 'R';
  if (xy.includes('D')) return 'D';
  if (xy.includes('A')) return 'A';
  return 'M';
}

type ParsedPorcelainEntry = {
  path: string;
  oldPath?: string;
  status: WorkingChangeStatus;
  rawStatus: string;
};

function parsePorcelainZ(output: string): ParsedPorcelainEntry[] {
  const tokens = output.split('\0');
  const entries: ParsedPorcelainEntry[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const xy = token.slice(0, 2);
    const filePath = token.slice(3);
    if (!filePath) continue;

    // With `-z`, rename/copy entries emit `<XY> <newPath>\0<oldPath>\0`.
    let oldPath: string | undefined;
    if (xy.includes('R') || xy.includes('C')) {
      const next = tokens[i + 1];
      if (next) {
        oldPath = normalizeRepoPath(next);
        i += 1;
      }
    }

    entries.push({
      path: normalizeRepoPath(filePath),
      ...(oldPath ? { oldPath } : {}),
      status: classifyPorcelainStatus(xy),
      rawStatus: xy,
    });
  }

  return entries;
}

type NumstatEntry = {
  added: number;
  removed: number;
  binary: boolean;
};

function parseNumstatZ(output: string): Map<string, NumstatEntry> {
  const map = new Map<string, NumstatEntry>();
  const tokens = output.split('\0');

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;

    // Standard entry: `<added>\t<removed>\t<path>`
    // Rename entry:   `<added>\t<removed>\t` followed by `\0<oldPath>\0<newPath>`
    const firstTab = token.indexOf('\t');
    if (firstTab < 0) continue;
    const secondTab = token.indexOf('\t', firstTab + 1);
    if (secondTab < 0) continue;

    const addedStr = token.slice(0, firstTab);
    const removedStr = token.slice(firstTab + 1, secondTab);
    let filePath = token.slice(secondTab + 1);

    if (!filePath) {
      // Rename/copy format under `-z`: next two NUL tokens are oldPath, newPath.
      const newPath = tokens[i + 2];
      i += 2;
      if (!newPath) continue;
      filePath = newPath;
    }

    const binary = addedStr === '-' || removedStr === '-';
    const added = binary ? 0 : Math.max(0, Number.parseInt(addedStr, 10) || 0);
    const removed = binary ? 0 : Math.max(0, Number.parseInt(removedStr, 10) || 0);
    const normalized = normalizeRepoPath(filePath);
    const existing = map.get(normalized);
    if (existing) {
      map.set(normalized, {
        added: existing.added + added,
        removed: existing.removed + removed,
        binary: existing.binary || binary,
      });
    } else {
      map.set(normalized, { added, removed, binary });
    }
  }

  return map;
}

function countBufferLines(buffer: Buffer): { lines: number; binary: boolean } {
  if (buffer.length === 0) return { lines: 0, binary: false };
  const sampleLen = Math.min(buffer.length, 4096);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buffer[i] === 0) {
      return { lines: 0, binary: true };
    }
  }
  let lines = 1;
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] === 10) lines += 1;
  }
  if (buffer[buffer.length - 1] === 10) {
    lines -= 1;
  }
  return { lines: Math.max(1, lines), binary: false };
}

/**
 * Used by `git.routes.ts` (`GET /api/git/changes-summary`) to power the desktop
 * chat thread's file-changes summary card with exact per-file `+N / -M` counts.
 */
export async function getWorkingChangesSummary(
  input: WorkingChangesInput,
): Promise<WorkingChangesSummary> {
  const { repositoryRootPath, hasHeadCommit, runCommand, readFileBuffer } = input;
  const cwd = { cwd: repositoryRootPath };

  const { stdout: statusOut } = await runCommand(
    'git',
    ['status', '--porcelain', '-z', '-uall'],
    cwd,
  );
  const entries = parsePorcelainZ(statusOut);
  if (entries.length === 0) {
    return { totalAdded: 0, totalRemoved: 0, files: [] };
  }

  let numstats = new Map<string, NumstatEntry>();
  if (hasHeadCommit) {
    const { stdout: diffOut } = await runCommand(
      'git',
      ['diff', '--numstat', '-z', 'HEAD'],
      cwd,
    );
    numstats = parseNumstatZ(diffOut);
  } else {
    const [{ stdout: cachedOut }, { stdout: unstagedOut }] = await Promise.all([
      runCommand('git', ['diff', '--cached', '--numstat', '-z'], cwd),
      runCommand('git', ['diff', '--numstat', '-z'], cwd),
    ]);
    numstats = parseNumstatZ(cachedOut);
    for (const [k, v] of parseNumstatZ(unstagedOut)) {
      const prev = numstats.get(k);
      numstats.set(k, prev
        ? { added: prev.added + v.added, removed: prev.removed + v.removed, binary: prev.binary || v.binary }
        : v);
    }
  }

  let untrackedCounted = 0;
  const files: WorkingChangeFile[] = [];
  let totalAdded = 0;
  let totalRemoved = 0;

  for (const entry of entries) {
    let added = 0;
    let removed = 0;
    let binary = false;

    if (entry.status === 'U') {
      if (untrackedCounted < MAX_UNTRACKED_FILES_TO_COUNT) {
        untrackedCounted += 1;
        try {
          const abs = path.join(repositoryRootPath, entry.path);
          const buf = await readFileBuffer(abs);
          if (buf.length <= MAX_UNTRACKED_COUNT_BYTES) {
            const counted = countBufferLines(buf);
            added = counted.lines;
            binary = counted.binary;
          } else {
            binary = true;
          }
        } catch {
          // Ignore unreadable / directory entries.
        }
      }
    } else {
      const stat = numstats.get(entry.path);
      if (stat) {
        added = stat.added;
        removed = stat.removed;
        binary = stat.binary;
      }
    }

    totalAdded += added;
    totalRemoved += removed;
    files.push({
      path: entry.path,
      ...(entry.oldPath ? { oldPath: entry.oldPath } : {}),
      status: entry.status,
      added,
      removed,
      binary,
    });
  }

  return { totalAdded, totalRemoved, files };
}

/**
 * Used by `git.routes.ts` (`POST /api/git/undo-files`) to restore or remove
 * a batch of working-tree files selected in the chat turn-undo dialog.
 */
export async function undoWorkingFiles(
  input: UndoWorkingFilesInput,
): Promise<UndoWorkingFilesResult> {
  const {
    repositoryRootPath,
    hasHeadCommit,
    files,
    runCommand,
    statFile,
    unlinkFile,
    rmDirectory,
  } = input;
  const cwd = { cwd: repositoryRootPath };

  const restored: string[] = [];
  const deleted: string[] = [];
  const errors: Array<{ path: string; error: string }> = [];

  for (const rawFile of files) {
    let relPath: string;
    try {
      relPath = assertSafeRepoRelativePath(repositoryRootPath, rawFile);
    } catch (error) {
      errors.push({
        path: String(rawFile),
        error: error instanceof Error ? error.message : 'Invalid file path',
      });
      continue;
    }

    try {
      const { stdout: statusOut } = await runCommand(
        'git',
        ['status', '--porcelain', '-z', '--', relPath],
        cwd,
      );
      const parsed = parsePorcelainZ(statusOut);
      if (parsed.length === 0) {
        continue;
      }

      const entry = parsed[0];
      const absPath = path.join(repositoryRootPath, relPath);

      if (entry.status === 'U') {
        const stats = await statFile(absPath);
        if (stats.isDirectory()) {
          await rmDirectory(absPath);
        } else {
          await unlinkFile(absPath);
        }
        deleted.push(relPath);
      } else if (entry.rawStatus.startsWith('A') && !hasHeadCommit) {
        await runCommand('git', ['rm', '--cached', '-f', '--', relPath], cwd);
        const stats = await statFile(absPath).catch(() => null);
        if (stats) {
          if (stats.isDirectory()) await rmDirectory(absPath);
          else await unlinkFile(absPath);
        }
        deleted.push(relPath);
      } else if (entry.rawStatus === 'A ' || entry.rawStatus === 'AM') {
        // Newly added (not in HEAD): unstage and remove working copy.
        if (hasHeadCommit) {
          await runCommand('git', ['reset', 'HEAD', '--', relPath], cwd);
        } else {
          await runCommand('git', ['rm', '--cached', '-f', '--', relPath], cwd);
        }
        const stats = await statFile(absPath).catch(() => null);
        if (stats) {
          if (stats.isDirectory()) await rmDirectory(absPath);
          else await unlinkFile(absPath);
        }
        deleted.push(relPath);
      } else {
        await runCommand(
          'git',
          ['restore', '--source=HEAD', '--staged', '--worktree', '--', relPath],
          cwd,
        );
        restored.push(relPath);
      }
    } catch (error) {
      errors.push({
        path: relPath,
        error: error instanceof Error ? error.message : 'Failed to undo file',
      });
    }
  }

  return { restored, deleted, errors };
}
