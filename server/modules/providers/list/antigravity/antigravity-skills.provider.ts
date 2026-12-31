import { readFile, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SkillsProvider } from '@/modules/providers/shared/skills/skills.provider.js';
import { parseFrontMatter } from '@/shared/frontmatter.js';
import type {
  ProviderSkill,
  ProviderSkillListOptions,
  ProviderSkillSource,
} from '@/shared/types.js';
import {
  addUniqueProviderSkillSource,
  findProviderSkillMarkdownFiles,
  findTopmostGitRoot,
  getAntigravityCliHomeDir,
  getAntigravityConfigDir,
  readJsonConfig,
  readObjectRecord,
  readOptionalString,
  readProviderSkillMarkdownDefinitionFromContent,
} from '@/shared/utils.js';

/**
 * Antigravity CLI native slash commands shipped inside the `agy` binary and
 * advertised via ACP `available_commands_update`. They have no on-disk
 * `SKILL.md` file, so the skills provider surfaces them as `system` commands
 * for every client (web, desktop, and mobile) to display and autocomplete.
 */
const ANTIGRAVITY_BUILTIN_SLASH_COMMANDS: ReadonlyArray<{
  name: string;
  description: string;
}> = [
  {
    name: 'goal',
    description: 'Run until the specified goal is completely finished.',
  },
  {
    name: 'compact',
    description: 'Compact the conversation now (summarize history to free up the context window).',
  },
  {
    name: 'schedule',
    description: 'Run an instruction on a recurring schedule or as a one-time timer.',
  },
  {
    name: 'browser',
    description: 'Invoke a browser agent for web tasks.',
  },
  {
    name: 'plan',
    description: 'Plan carefully before executing a task.',
  },
  {
    name: 'grill-me',
    description: 'Interview me to align on a plan.',
  },
  {
    name: 'teamwork',
    description: 'Invoke a team of agents to autonomously tackle large projects.',
  },
  {
    name: 'learn',
    description: 'Reflect on recent successes or corrections to capture reusable skills or rules.',
  },
  {
    name: 'boost',
    description: 'Invoke the Boost multi-agent orchestrator for complex tasks.',
  },
  {
    name: 'usage',
    description: 'Show session token usage and account quota.',
  },
];

const isSlashCommandDisabled = (frontMatterData: Record<string, unknown>): boolean => {
  const flag = frontMatterData['disable-slash-command'];
  if (typeof flag === 'boolean') {
    return flag;
  }
  return typeof flag === 'string' && flag.trim().toLowerCase() === 'true';
};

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
 * Skill discovery adapter for Antigravity native slash commands,
 * `~/.gemini/antigravity-cli/builtin/skills`, `~/.gemini/config/skills`,
 * `~/.gemini/config/plugins/<plugin>/skills`, `~/.agents/skills`, and
 * workspace-to-repo-root `.agents`/`.gemini` skills and plugins.
 *
 * Used by `AntigravityProvider` and `providerSkillsService`.
 */
export class AntigravitySkillsProvider extends SkillsProvider {
  constructor() {
    super('antigravity');
  }

  async listSkills(options?: ProviderSkillListOptions): Promise<ProviderSkill[]> {
    const nativeCommands: ProviderSkill[] = ANTIGRAVITY_BUILTIN_SLASH_COMMANDS.map((entry) => ({
      provider: this.provider,
      name: entry.name,
      description: entry.description,
      command: `/${entry.name}`,
      scope: 'system',
      sourcePath: `antigravity:builtin/${entry.name}`,
    }));

    const [filesystemSkills, builtinSkills] = await Promise.all([
      super.listSkills(options),
      this.listCliBuiltinSkills(),
    ]);

    const seenCommands = new Set<string>();
    const combined: ProviderSkill[] = [];
    for (const skill of [...nativeCommands, ...filesystemSkills, ...builtinSkills]) {
      const key = skill.command.toLowerCase();
      if (seenCommands.has(key)) {
        continue;
      }
      seenCommands.add(key);
      combined.push(skill);
    }

    return combined;
  }

  private async listCliBuiltinSkills(): Promise<ProviderSkill[]> {
    const builtinSkillsDir = path.join(getAntigravityCliHomeDir(), 'builtin', 'skills');
    const skillFiles = await findProviderSkillMarkdownFiles(builtinSkillsDir);
    const skills: ProviderSkill[] = [];

    for (const skillPath of skillFiles) {
      try {
        const content = await readFile(skillPath, 'utf8');
        const parsed = parseFrontMatter(content);
        const frontMatterData = readObjectRecord(parsed.data) ?? {};
        if (isSlashCommandDisabled(frontMatterData)) {
          continue;
        }

        const definition = readProviderSkillMarkdownDefinitionFromContent(
          content,
          path.basename(path.dirname(skillPath)),
        );
        skills.push({
          provider: this.provider,
          name: definition.name,
          description: definition.description,
          command: `/${definition.name}`,
          scope: 'system',
          sourcePath: skillPath,
        });
      } catch {
        // Ignore unreadable builtin skill markdown files so valid entries remain available.
      }
    }

    return skills;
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
