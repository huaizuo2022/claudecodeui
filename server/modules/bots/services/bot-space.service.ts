import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { AppError } from '@/shared/utils.js';

const BOT_ID_PATTERN = /^bot-[a-z0-9_-]{4,40}$/;
const NOTE_NAME_PATTERN = /^[a-zA-Z0-9._\u4e00-\u9fff-]{1,120}$/;

function resolveBotsRootDir(): string {
  const customRoot = process.env.AIRHELM_BOTS_DIR?.trim();
  if (customRoot) {
    return path.resolve(customRoot);
  }
  return path.join(os.homedir(), '.cloudcli', 'bots');
}

function assertValidBotId(botId: string): string {
  const trimmed = botId.trim();
  if (!BOT_ID_PATTERN.test(trimmed)) {
    throw new AppError(`Invalid bot id "${botId}".`, {
      code: 'INVALID_BOT_ID',
      statusCode: 400,
    });
  }
  return trimmed;
}

function assertSafeChildPath(parentDir: string, fileName: string): string {
  const cleanName = fileName.trim();
  if (!NOTE_NAME_PATTERN.test(cleanName) || cleanName === '.' || cleanName === '..') {
    throw new AppError(`Invalid note filename "${fileName}".`, {
      code: 'INVALID_NOTE_NAME',
      statusCode: 400,
    });
  }
  const normalized = cleanName.endsWith('.md') ? cleanName : `${cleanName}.md`;
  const resolvedParent = path.resolve(parentDir);
  const target = path.resolve(resolvedParent, normalized);
  if (!target.startsWith(`${resolvedParent}${path.sep}`)) {
    throw new AppError('Note path escapes bot workspace.', {
      code: 'INVALID_NOTE_NAME',
      statusCode: 400,
    });
  }
  return target;
}

export type BotNoteEntry = {
  name: string;
  content: string;
  updatedAt: string;
};

/**
 * Manages each Bot's dedicated filesystem workspace (`~/.cloudcli/bots/<botId>/`):
 * `ROLE.md`, persistent `notes/`, `inbox/`, `tmp/`, and `worktrees/`.
 *
 * Used by `bots.service.ts` within the Bots module.
 */
export const botSpaceService = {
  getBotDir(botId: string): string {
    const safeId = assertValidBotId(botId);
    return path.join(resolveBotsRootDir(), safeId);
  },

  async ensureSpace(botId: string, initialRoleMarkdown?: string): Promise<string> {
    const botDir = this.getBotDir(botId);
    await Promise.all([
      mkdir(path.join(botDir, 'notes'), { recursive: true }),
      mkdir(path.join(botDir, 'inbox'), { recursive: true }),
      mkdir(path.join(botDir, 'tmp'), { recursive: true }),
      mkdir(path.join(botDir, 'worktrees'), { recursive: true }),
    ]);

    const rolePath = path.join(botDir, 'ROLE.md');
    if (initialRoleMarkdown !== undefined) {
      await writeFile(rolePath, initialRoleMarkdown, 'utf8');
    } else {
      try {
        await stat(rolePath);
      } catch {
        await writeFile(rolePath, '# Role\n\nDescribe this Bot\'s mission, boundaries, and delivery rules.\n', 'utf8');
      }
    }

    return botDir;
  },

  async readRole(botId: string): Promise<string> {
    const rolePath = path.join(this.getBotDir(botId), 'ROLE.md');
    try {
      return await readFile(rolePath, 'utf8');
    } catch {
      return '';
    }
  },

  async writeRole(botId: string, content: string): Promise<void> {
    await this.ensureSpace(botId);
    await writeFile(path.join(this.getBotDir(botId), 'ROLE.md'), content, 'utf8');
  },

  async listNotes(botId: string): Promise<BotNoteEntry[]> {
    const notesDir = path.join(this.getBotDir(botId), 'notes');
    let entries;
    try {
      entries = await readdir(notesDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const notes: BotNoteEntry[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) {
        continue;
      }
      const fullPath = path.join(notesDir, entry.name);
      try {
        const [content, info] = await Promise.all([readFile(fullPath, 'utf8'), stat(fullPath)]);
        notes.push({
          name: entry.name,
          content,
          updatedAt: info.mtime.toISOString(),
        });
      } catch {
        // Skip unreadable entries.
      }
    }

    notes.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return notes;
  },

  async writeNote(botId: string, fileName: string, content: string): Promise<BotNoteEntry> {
    await this.ensureSpace(botId);
    const notesDir = path.join(this.getBotDir(botId), 'notes');
    const targetPath = assertSafeChildPath(notesDir, fileName);
    await writeFile(targetPath, content, 'utf8');
    const info = await stat(targetPath);
    return {
      name: path.basename(targetPath),
      content,
      updatedAt: info.mtime.toISOString(),
    };
  },

  async deleteNote(botId: string, fileName: string): Promise<boolean> {
    const notesDir = path.join(this.getBotDir(botId), 'notes');
    const targetPath = assertSafeChildPath(notesDir, fileName);
    try {
      await rm(targetPath, { force: true });
      return true;
    } catch {
      return false;
    }
  },

  async writeInboxMemo(botId: string, slug: string, content: string): Promise<string> {
    await this.ensureSpace(botId);
    const inboxDir = path.join(this.getBotDir(botId), 'inbox');
    const safeSlug = slug.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 64) || 'memo';
    const targetPath = path.join(inboxDir, `${Date.now()}-${safeSlug}.md`);
    await writeFile(targetPath, content, 'utf8');
    return targetPath;
  },

  async removeSpace(botId: string): Promise<void> {
    await rm(this.getBotDir(botId), { recursive: true, force: true });
  },
};
