import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { AppError } from '@/shared/utils.js';

const BOT_ID_PATTERN = /^bot-[a-z0-9_-]{4,40}$/;
const NOTE_NAME_PATTERN = /^[a-zA-Z0-9._\u4e00-\u9fff-]{1,120}$/;

/**
 * Self-contained Node.js ESM stdio-to-HTTP MCP JSON-RPC bridge written into each
 * Bot workspace (`.airhelm-mcp-bridge.mjs`) so CLI harnesses that only support
 * stdio MCP (or local `.cursor/mcp.json`) can reliably call Airhelm Bot tools.
 */
const STDIO_MCP_BRIDGE_SCRIPT = `#!/usr/bin/env node
import readline from 'node:readline';

const url = process.env.AIRHELM_MCP_URL;
const token = process.env.AIRHELM_MCP_TOKEN;
if (!url || !token) {
  process.stderr.write('airhelm-mcp-bridge: AIRHELM_MCP_URL and AIRHELM_MCP_TOKEN are required\\n');
  process.exit(1);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of rl) {
  const trimmed = line.trim();
  if (!trimmed) continue;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    continue;
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token,
      },
      body: JSON.stringify(parsed),
    });
    if (res.status === 202) continue;
    const text = await res.text();
    if (text && text.trim()) {
      process.stdout.write(text.trim() + '\\n');
    }
  } catch (err) {
    if (parsed && parsed.id !== undefined) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: parsed.id,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
      }) + '\\n');
    }
  }
}
`;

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
  if (!NOTE_NAME_PATTERN.test(cleanName) || cleanName === '.' || cleanName === '..' || cleanName.startsWith('.')) {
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

/** Used by `bots.service.ts` to represent a persistent Markdown memory note with a one-line summary index. */
export type BotNoteEntry = {
  name: string;
  description: string;
  content: string;
  updatedAt: string;
  canUndo?: boolean;
};

function extractNoteSummaryLine(content: string): string {
  const lines = content
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('---'));
  for (const line of lines) {
    const cleaned = line.replace(/^#+\s*/, '').replace(/^>\s*/, '').trim();
    if (cleaned) {
      return cleaned.slice(0, 140);
    }
  }
  return '（空笔记）';
}

/**
 * Manages each Bot's dedicated filesystem workspace (`~/.cloudcli/bots/<botId>/`):
 * `ROLE.md`, persistent `notes/` (with `.undo/` snapshots), `inbox/`, `tmp/`, `worktrees/`,
 * and the local stdio MCP bridge script (`.airhelm-mcp-bridge.mjs`).
 *
 * Used by `bots.service.ts` within the Bots module.
 */
export const botSpaceService = {
  getBotDir(botId: string): string {
    const safeId = assertValidBotId(botId);
    return path.join(resolveBotsRootDir(), safeId);
  },

  getStdioBridgePath(botId: string): string {
    return path.join(this.getBotDir(botId), '.airhelm-mcp-bridge.mjs');
  },

  async ensureSpace(botId: string, initialRoleMarkdown?: string): Promise<string> {
    const botDir = this.getBotDir(botId);
    await Promise.all([
      mkdir(path.join(botDir, 'notes', '.undo'), { recursive: true }),
      mkdir(path.join(botDir, 'inbox'), { recursive: true }),
      mkdir(path.join(botDir, 'tmp'), { recursive: true }),
      mkdir(path.join(botDir, 'worktrees'), { recursive: true }),
    ]);

    const bridgePath = path.join(botDir, '.airhelm-mcp-bridge.mjs');
    await writeFile(bridgePath, STDIO_MCP_BRIDGE_SCRIPT, { encoding: 'utf8', mode: 0o755 }).catch(() => {});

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

  /** Writes `.cursor/mcp.json` inside a Bot-controlled directory so Cursor CLI loads Bot MCP tools. */
  async syncCursorMcpConfig(
    targetDir: string,
    mcpEntries: Array<{
      type?: string;
      name: string;
      url?: string;
      headers?: Array<{ name: string; value: string }> | Record<string, string>;
      command?: string;
      args?: string[];
      env?: Record<string, string>;
    }>,
  ): Promise<void> {
    const cursorDir = path.join(targetDir, '.cursor');
    await mkdir(cursorDir, { recursive: true });
    const mcpServers: Record<string, unknown> = {};
    for (const entry of mcpEntries) {
      if (entry.type === 'stdio' && entry.command) {
        mcpServers[entry.name] = {
          command: entry.command,
          args: entry.args ?? [],
          env: entry.env ?? {},
        };
      } else if (entry.url) {
        const headers: Record<string, string> = {};
        if (Array.isArray(entry.headers)) {
          for (const h of entry.headers) {
            if (h?.name && typeof h.value === 'string') headers[h.name] = h.value;
          }
        } else if (entry.headers) {
          Object.assign(headers, entry.headers);
        }
        mcpServers[entry.name] = { url: entry.url, headers };
      }
    }
    await writeFile(path.join(cursorDir, 'mcp.json'), `${JSON.stringify({ mcpServers }, null, 2)}\n`, 'utf8');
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
    const undoDir = path.join(notesDir, '.undo');
    let entries;
    try {
      entries = await readdir(notesDir, { withFileTypes: true });
    } catch {
      return [];
    }

    let undoFiles = new Set<string>();
    try {
      const undoEntries = await readdir(undoDir);
      undoFiles = new Set(undoEntries);
    } catch {
      // No undo history yet.
    }

    const notes: BotNoteEntry[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md') || entry.name.startsWith('.')) {
        continue;
      }
      const fullPath = path.join(notesDir, entry.name);
      try {
        const [content, info] = await Promise.all([readFile(fullPath, 'utf8'), stat(fullPath)]);
        notes.push({
          name: entry.name,
          description: extractNoteSummaryLine(content),
          content,
          updatedAt: info.mtime.toISOString(),
          canUndo: undoFiles.has(`${entry.name}.bak.json`),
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
    const baseName = path.basename(targetPath);
    const undoMetaPath = path.join(notesDir, '.undo', `${baseName}.bak.json`);

    let previousContent: string | null = null;
    try {
      previousContent = await readFile(targetPath, 'utf8');
    } catch {
      previousContent = null;
    }

    await writeFile(
      undoMetaPath,
      JSON.stringify({ existed: previousContent !== null, content: previousContent, savedAt: new Date().toISOString() }),
      'utf8',
    ).catch(() => {});

    await writeFile(targetPath, content, 'utf8');
    const info = await stat(targetPath);
    return {
      name: baseName,
      description: extractNoteSummaryLine(content),
      content,
      updatedAt: info.mtime.toISOString(),
      canUndo: true,
    };
  },

  /** Reverts the last write to a note (deleting it if it was newly created, or restoring previous text). */
  async undoNote(botId: string, fileName: string): Promise<{ restored: boolean; deleted: boolean; note: BotNoteEntry | null }> {
    const notesDir = path.join(this.getBotDir(botId), 'notes');
    const targetPath = assertSafeChildPath(notesDir, fileName);
    const baseName = path.basename(targetPath);
    const undoMetaPath = path.join(notesDir, '.undo', `${baseName}.bak.json`);
    let backup: { existed: boolean; content: string | null } | null = null;
    try {
      backup = JSON.parse(await readFile(undoMetaPath, 'utf8')) as { existed: boolean; content: string | null };
    } catch {
      throw new AppError(`No undo snapshot available for "${baseName}".`, {
        code: 'NOTE_UNDO_UNAVAILABLE',
        statusCode: 404,
      });
    }

    await rm(undoMetaPath, { force: true }).catch(() => {});
    if (!backup.existed || backup.content === null) {
      await rm(targetPath, { force: true }).catch(() => {});
      return { restored: false, deleted: true, note: null };
    }
    await writeFile(targetPath, backup.content, 'utf8');
    const info = await stat(targetPath);
    return {
      restored: true,
      deleted: false,
      note: {
        name: baseName,
        description: extractNoteSummaryLine(backup.content),
        content: backup.content,
        updatedAt: info.mtime.toISOString(),
        canUndo: false,
      },
    };
  },

  async deleteNote(botId: string, fileName: string): Promise<boolean> {
    const notesDir = path.join(this.getBotDir(botId), 'notes');
    const targetPath = assertSafeChildPath(notesDir, fileName);
    const baseName = path.basename(targetPath);
    await rm(path.join(notesDir, '.undo', `${baseName}.bak.json`), { force: true }).catch(() => {});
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

  /** Sweeps stale files older than 7 days from `tmp/` while no active work run is open, mirroring Kettu's temp sweep. */
  async sweepStaleTmp(botId: string, maxAgeMs = 7 * 24 * 60 * 60 * 1000): Promise<number> {
    const tmpDir = path.join(this.getBotDir(botId), 'tmp');
    let entries;
    try {
      entries = await readdir(tmpDir, { withFileTypes: true });
    } catch {
      return 0;
    }
    let swept = 0;
    const cutoff = Date.now() - maxAgeMs;
    for (const entry of entries) {
      const fullPath = path.join(tmpDir, entry.name);
      try {
        const info = await stat(fullPath);
        if (info.mtimeMs < cutoff) {
          await rm(fullPath, { recursive: true, force: true });
          swept += 1;
        }
      } catch {
        // Ignore transient entries.
      }
    }
    return swept;
  },

  async removeSpace(botId: string): Promise<void> {
    await rm(this.getBotDir(botId), { recursive: true, force: true });
  },
};
