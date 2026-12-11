import os from 'node:os';
import path from 'node:path';

import { SkillsProvider } from '@/modules/providers/shared/skills/skills.provider.js';
import type { ProviderSkillSource } from '@/shared/types.js';
import { getAntigravityConfigDir } from '@/shared/utils.js';

/**
 * Skill discovery adapter for Antigravity (`~/.gemini/config/skills`,
 * `~/.agents/skills`, and workspace `.agents/skills` / `.gemini/skills`).
 *
 * Used by `AntigravityProvider` and `providerSkillsService`.
 */
export class AntigravitySkillsProvider extends SkillsProvider {
  constructor() {
    super('antigravity');
  }

  protected async getSkillSources(workspacePath: string): Promise<ProviderSkillSource[]> {
    const candidates: ProviderSkillSource[] = [
      {
        scope: 'project',
        rootDir: path.join(workspacePath, '.agents', 'skills'),
        commandPrefix: '/',
      },
      {
        scope: 'project',
        rootDir: path.join(workspacePath, '.gemini', 'skills'),
        commandPrefix: '/',
      },
      {
        scope: 'user',
        rootDir: path.join(getAntigravityConfigDir(), 'skills'),
        commandPrefix: '/',
      },
      {
        scope: 'user',
        rootDir: path.join(os.homedir(), '.agents', 'skills'),
        commandPrefix: '/',
      },
    ];

    const seen = new Set<string>();
    return candidates.filter((source) => {
      const resolved = path.resolve(source.rootDir);
      if (seen.has(resolved)) {
        return false;
      }
      seen.add(resolved);
      return true;
    });
  }

  protected async getGlobalSkillSource(): Promise<ProviderSkillSource> {
    return {
      scope: 'user',
      rootDir: path.join(getAntigravityConfigDir(), 'skills'),
      commandPrefix: '/',
    };
  }
}
