import assert from 'node:assert/strict';
import test from 'node:test';

import type { GitCommandResult } from '@/shared/types.js';

import {
  getWorkingChangesSummary,
  undoWorkingFiles,
} from '../git-working-changes.service.js';

const nul = (...tokens: string[]) => tokens.join('\0') + '\0';

test('getWorkingChangesSummary aggregates modified, added, deleted, and untracked files', async () => {
  const runCommand = async (_cmd: string, args: string[]): Promise<GitCommandResult> => {
    if (args[0] === 'status') {
      return {
        stdout: nul(' M src/app.ts', 'A  src/new.ts', ' D src/old.ts', '?? src/untracked.txt'),
        stderr: '',
      };
    }
    if (args[0] === 'diff' && args.includes('HEAD')) {
      return {
        stdout: nul(
          '12\t4\tsrc/app.ts',
          '25\t0\tsrc/new.ts',
          '0\t18\tsrc/old.ts',
        ),
        stderr: '',
      };
    }
    throw new Error(`Unexpected git args: ${args.join(' ')}`);
  };

  const summary = await getWorkingChangesSummary({
    repositoryRootPath: '/repo',
    hasHeadCommit: true,
    runCommand,
    readFileBuffer: async () => Buffer.from('line1\nline2\nline3\n', 'utf8'),
  });

  assert.equal(summary.totalAdded, 40);
  assert.equal(summary.totalRemoved, 22);
  assert.deepEqual(
    summary.files.map((f) => [f.path, f.status, f.added, f.removed]),
    [
      ['src/app.ts', 'M', 12, 4],
      ['src/new.ts', 'A', 25, 0],
      ['src/old.ts', 'D', 0, 18],
      ['src/untracked.txt', 'U', 3, 0],
    ],
  );
});

test('undoWorkingFiles restores tracked files, deletes untracked files, and rejects traversal', async () => {
  const calls: string[][] = [];
  const unlinked: string[] = [];

  const runCommand = async (_cmd: string, args: string[]): Promise<GitCommandResult> => {
    calls.push(args);
    if (args[0] === 'status') {
      const target = args[args.length - 1];
      if (target === 'src/app.ts') {
        return { stdout: nul(' M src/app.ts'), stderr: '' };
      }
      if (target === 'src/temp.txt') {
        return { stdout: nul('?? src/temp.txt'), stderr: '' };
      }
      return { stdout: '', stderr: '' };
    }
    if (args[0] === 'restore') {
      return { stdout: '', stderr: '' };
    }
    throw new Error(`Unexpected git args: ${args.join(' ')}`);
  };

  const result = await undoWorkingFiles({
    repositoryRootPath: '/repo',
    hasHeadCommit: true,
    files: ['src/app.ts', 'src/temp.txt', '../outside.txt'],
    runCommand,
    statFile: async () => ({ isDirectory: () => false }),
    unlinkFile: async (absPath) => {
      unlinked.push(absPath);
    },
    rmDirectory: async () => {},
  });

  assert.deepEqual(result.restored, ['src/app.ts']);
  assert.deepEqual(result.deleted, ['src/temp.txt']);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].path, '../outside.txt');
  assert.deepEqual(unlinked, ['/repo/src/temp.txt']);
  assert.ok(
    calls.some(
      (c) =>
        c[0] === 'restore' &&
        c.includes('--source=HEAD') &&
        c.includes('--worktree') &&
        c.includes('src/app.ts'),
    ),
  );
});
