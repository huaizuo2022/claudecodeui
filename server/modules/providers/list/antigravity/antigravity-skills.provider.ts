import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SkillsProvider } from '@/modules/providers/shared/skills/skills.provider.js';
import type { ProviderSkillSource } from '@/shared/types.js';
import {
  addUniqueProviderSkillSource,
  findTopmostGitRoot,
  getAntigravityConfigDir,
  readJsonConfig,
  readObjectRecord,
  readOptionalString,
} from '@/shared/utils.js';

const PLUGIN_MANIFEST_CANDIDATES = [
  ['plugin.json'],
  ['.antigravity-plugin', 'plugin.json'],
  ['.gemini-plugin', 'plugin.json'],
  ['.claude-plugin', 'plugin.json'],
] as const;

const pathExistsAsDirectory = async (directoryPath: string): Promise<boolean> => {
  try {
    const stats = await stat(directoryPath);
    return stats.isDirectory();
  } catch {
    return false;
  }
};

const readPluginManifest = async (
  pluginDir: string,
): Promise<Record<string, unknown> | null> => {
  for (const relativeSegments of PLUGIN_MANIFEST_CANDIDATES) {
    const manifestPath = path.join(pluginDir, ...relativeSegments);
    try {
      const manifestStats = await stat(manifestPath);
      if (!manifestStats.isFile()) {
        continue;
      }

      return await readJsonConfig(manifestPath);
    } catch {
      // Missing or malformed manifests fall through to the next candidate.
    }
  }

  return null;
};

const readConfiguredPlugins = async (
  configDir: string,
): Promise<Record<string, unknown>> => {
  try {
    const config = await readJsonConfig(path.join(configDir, 'config.json'));
    return readObjectRecord(config.plugins) ?? {};
  } catch {
    return {};
  }
};

const isPluginEnabled = (
  pluginDirName: string,
  manifest: Record<string, unknown> | null,
  configuredPlugins: Record<string, unknown>,
): boolean => {
  // Antigravity's config.json always overrides a plugin's shipped disabled flag.
  const configEntry = readObjectRecord(configuredPlugins[pluginDirName]);
  if (typeof configEntry?.enabled === 'boolean') {
    return configEntry.enabled;
  }

  return manifest?.disabled !== true;
};

const collectWorkspaceDirectories = async (workspacePath: string): Promise<string[]> => {
  const resolvedWorkspace = path.resolve(workspacePath);
  const topmostGitRoot = await findTopmostGitRoot(resolvedWorkspace);
  if (!topmostGitRoot) {
    return [resolvedWorkspace];
  }

  const directories: string[] = [];
  let current = resolvedWorkspace;
  while (true) {
    directories.push(current);
    if (current === topmostGitRoot) {
      break;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return directories;
};

const listPluginSkillSources = async (
  pluginsRoot: string,
  configuredPlugins: Record<string, unknown>,
): Promise<ProviderSkillSource[]> => {
  let entries;
  try {
    entries = await readdir(pluginsRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const sortedEntries = entries
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .sort((left, right) => left.name.localeCompare(right.name));

  const sources: ProviderSkillSource[] = [];
  for (const entry of sortedEntries) {
    const pluginDir = path.join(pluginsRoot, entry.name);
    if (!(await pathExistsAsDirectory(pluginDir))) {
      continue;
    }

    const skillsDir = path.join(pluginDir, 'skills');
    if (!(await pathExistsAsDirectory(skillsDir))) {
      continue;
    }

    const manifest = await readPluginManifest(pluginDir);
    if (!isPluginEnabled(entry.name, manifest, configuredPlugins)) {
      continue;
    }

    const pluginName = readOptionalString(manifest?.name) ?? entry.name;
    sources.push({
      scope: 'plugin',
      rootDir: skillsDir,
      // Plugins such as android-cli-plugin place a top-level skills/SKILL.md
      // alongside nested skills/<name>/SKILL.md folders.
      recursive: true,
      commandPrefix: '/',
      pluginName,
      pluginId: entry.name,
    });
  }

  return sources;
};

/**
 * Skill discovery adapter for Antigravity (`~/.gemini/config/skills`,
 * `~/.gemini/config/plugins/<plugin>/skills`, `~/.agents/skills`, and
 * workspace-to-repo-root `.agents`/`.gemini` skills and plugins).
 *
 * Used by `AntigravityProvider` and `providerSkillsService`.
 */
export class AntigravitySkillsProvider extends SkillsProvider {
  constructor() {
    super('antigravity');
  }

  protected async getSkillSources(workspacePath: string): Promise<ProviderSkillSource[]> {
    const configDir = getAntigravityConfigDir();
    const configuredPlugins = await readConfiguredPlugins(configDir);
    const workspaceDirs = await collectWorkspaceDirectories(workspacePath);
    const sources: ProviderSkillSource[] = [];
    const seenRootDirs = new Set<string>();

    for (const dir of workspaceDirs) {
      addUniqueProviderSkillSource(sources, seenRootDirs, {
        scope: 'project',
        rootDir: path.join(dir, '.agents', 'skills'),
        commandPrefix: '/',
      });
      addUniqueProviderSkillSource(sources, seenRootDirs, {
        scope: 'project',
        rootDir: path.join(dir, '.gemini', 'skills'),
        commandPrefix: '/',
      });

      const workspacePluginSources = [
        ...(await listPluginSkillSources(path.join(dir, '.agents', 'plugins'), configuredPlugins)),
        ...(await listPluginSkillSources(path.join(dir, '.gemini', 'plugins'), configuredPlugins)),
      ];
      for (const pluginSource of workspacePluginSources) {
        addUniqueProviderSkillSource(sources, seenRootDirs, pluginSource);
      }
    }

    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'user',
      rootDir: path.join(configDir, 'skills'),
      commandPrefix: '/',
    });
    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'user',
      rootDir: path.join(os.homedir(), '.agents', 'skills'),
      commandPrefix: '/',
    });

    const globalPluginSources = await listPluginSkillSources(
      path.join(configDir, 'plugins'),
      configuredPlugins,
    );
    for (const pluginSource of globalPluginSources) {
      addUniqueProviderSkillSource(sources, seenRootDirs, pluginSource);
    }

    return sources;
  }

  protected async getGlobalSkillSource(): Promise<ProviderSkillSource> {
    return {
      scope: 'user',
      rootDir: path.join(getAntigravityConfigDir(), 'skills'),
      commandPrefix: '/',
    };
  }
}
