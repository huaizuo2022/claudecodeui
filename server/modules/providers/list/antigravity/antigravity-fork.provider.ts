import fsSync from 'node:fs';
import path from 'node:path';

import {
  AntigravityAcpClient,
  type AntigravityAcpClientOptions,
} from '@/modules/providers/list/antigravity/antigravity-acp.client.js';
import type { IProviderFork } from '@/shared/interfaces.js';
import {
  AppError,
  getAntigravityAppHomeDir,
  getAntigravityCliHomeDir,
} from '@/shared/utils.js';

type AntigravityForkDependencies = {
  createClient: (options: AntigravityAcpClientOptions) => AntigravityAcpClient;
};

const defaultForkDependencies: AntigravityForkDependencies = {
  createClient: (options) => new AntigravityAcpClient(options),
};

function resolveHomeAndAppDataDir(sourceJsonlPath: string): {
  homeDir: string;
  appDataDirArg: string | null;
} {
  const resolvedSource = path.resolve(sourceJsonlPath);
  const appHomeDir = path.resolve(getAntigravityAppHomeDir());
  const cliHomeDir = path.resolve(getAntigravityCliHomeDir());

  if (resolvedSource.startsWith(`${appHomeDir}${path.sep}`)) {
    return { homeDir: appHomeDir, appDataDirArg: path.basename(appHomeDir) };
  }
  return { homeDir: cliHomeDir, appDataDirArg: null };
}

function resolveForkedTranscriptPath(homeDir: string, forkedSessionId: string): string {
  const logsDir = path.join(homeDir, 'brain', forkedSessionId, '.system_generated', 'logs');
  const fullPath = path.join(logsDir, 'transcript_full.jsonl');
  if (fsSync.existsSync(fullPath)) {
    return fullPath;
  }
  const compactPath = path.join(logsDir, 'transcript.jsonl');
  if (fsSync.existsSync(compactPath)) {
    return compactPath;
  }
  return fullPath;
}

/**
 * Branches an Antigravity session natively via ACP `session/fork` (`agy >= 1.5.23`).
 *
 * Used by `AntigravityProvider` to enable `POST /api/providers/sessions/:id/fork`.
 */
export class AntigravityForkProvider implements IProviderFork {
  private readonly dependencies: AntigravityForkDependencies;

  constructor(dependencyOverrides: Partial<AntigravityForkDependencies> = {}) {
    this.dependencies = { ...defaultForkDependencies, ...dependencyOverrides };
  }

  async forkSession(input: {
    providerSessionId: string;
    jsonlPath: string;
    projectPath: string;
    upToAnchorId?: string;
    title?: string;
  }): Promise<{ providerSessionId: string; jsonlPath: string }> {
    const { homeDir, appDataDirArg } = resolveHomeAndAppDataDir(input.jsonlPath);
    const extraArgs = appDataDirArg ? ['--app-data-dir', appDataDirArg] : [];
    const client = this.dependencies.createClient({
      cwd: input.projectPath || process.cwd(),
      extraArgs,
    });

    try {
      await client.initialize();
      const forked = await client.forkSession(input.providerSessionId, input.projectPath || process.cwd(), {
        upToAnchorId: input.upToAnchorId,
      });

      return {
        providerSessionId: forked.sessionId,
        jsonlPath: resolveForkedTranscriptPath(homeDir, forked.sessionId),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new AppError(`Antigravity session fork failed: ${message}`, {
        code: 'FORK_FAILED',
        statusCode: 502,
      });
    } finally {
      await client.close();
    }
  }
}
