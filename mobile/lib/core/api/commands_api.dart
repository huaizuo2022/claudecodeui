import '../models/slash_command.dart';
import 'api_client.dart';

/// Fetches slash commands (`/api/commands/list`) and provider skills
/// (`/api/providers/:provider/skills`), matching the web composer's
/// `useProjectSlashCommands` merge order: built-in → skills → custom.
class CommandsApi {
  CommandsApi(this._client);

  final ApiClient _client;

  Future<List<SlashCommandItem>> fetchSlashCommands({
    required String provider,
    String? workspacePath,
  }) async {
    final normalizedProvider = provider.trim().toLowerCase();
    final trimmedWorkspace = workspacePath?.trim();

    final commandsFuture = _fetchCommandsList(trimmedWorkspace);
    final skillsFuture = normalizedProvider.isNotEmpty
        ? _fetchProviderSkills(normalizedProvider, trimmedWorkspace)
        : Future.value(const <SlashCommandItem>[]);

    final results = await Future.wait([commandsFuture, skillsFuture]);
    final commandResult = results[0] as ({List<SlashCommandItem> builtIn, List<SlashCommandItem> custom});
    final skillCommands = results[1] as List<SlashCommandItem>;

    return [
      ...commandResult.builtIn,
      ...skillCommands,
      ...commandResult.custom,
    ];
  }

  Future<({List<SlashCommandItem> builtIn, List<SlashCommandItem> custom})>
      _fetchCommandsList(String? projectPath) async {
    try {
      final raw = await _client.postJson(
        'commands/list',
        data: {
          if (projectPath != null && projectPath.isNotEmpty)
            'projectPath': projectPath,
        },
      );
      if (raw is! Map) {
        return (builtIn: defaultSlashCommands, custom: const <SlashCommandItem>[]);
      }

      final builtIn = _parseCommandEntries(
        raw['builtIn'],
        defaultNamespace: 'builtin',
        type: 'built-in',
      );
      final custom = _parseCommandEntries(
        raw['custom'],
        defaultNamespace: 'user',
        type: 'custom',
      );

      return (
        builtIn: builtIn.isNotEmpty ? builtIn : defaultSlashCommands,
        custom: custom,
      );
    } catch (_) {
      return (builtIn: defaultSlashCommands, custom: const <SlashCommandItem>[]);
    }
  }

  Future<List<SlashCommandItem>> _fetchProviderSkills(
    String provider,
    String? workspacePath,
  ) async {
    try {
      final raw = await _client.getJson(
        'providers/${Uri.encodeComponent(provider)}/skills',
        query: workspacePath != null && workspacePath.isNotEmpty
            ? {'workspacePath': workspacePath}
            : null,
      );
      if (raw is! Map) return const [];
      final skillsRaw = raw['skills'];
      if (skillsRaw is! List) return const [];

      final seenCommands = <String>{};
      final items = <SlashCommandItem>[];
      for (final entry in skillsRaw.whereType<Map>()) {
        final rawCommand = (entry['command'] as String?)?.trim() ?? '';
        final rawName = (entry['name'] as String?)?.trim() ?? '';
        final command = rawCommand.isNotEmpty
            ? rawCommand
            : (rawName.isNotEmpty ? '/$rawName' : '');
        if (command.isEmpty || !seenCommands.add(command)) continue;

        final description = (entry['description'] as String?)?.trim() ?? '';
        final scope = (entry['scope'] as String?)?.trim();
        final sourcePath = (entry['sourcePath'] as String?)?.trim();
        final pluginName = (entry['pluginName'] as String?)?.trim();

        items.add(
          SlashCommandItem(
            name: command,
            description: description.isNotEmpty
                ? description
                : (pluginName != null && pluginName.isNotEmpty
                    ? '$pluginName skill'
                    : rawName),
            namespace: 'skill',
            type: 'skill',
            path: sourcePath,
            scope: scope,
            pluginName: pluginName,
            icon: iconForSlashCommand(name: command, namespace: 'skill'),
          ),
        );
      }
      return items;
    } catch (_) {
      return const [];
    }
  }

  /// Calls `/api/commands/execute` to expand a custom command's markdown body.
  Future<String?> executeCustomCommand({
    required SlashCommandItem command,
    required String rawArgs,
    required String provider,
    String? sessionId,
    String? projectId,
    String? projectPath,
    String? model,
  }) async {
    final trimmedArgs = rawArgs.trim();
    final args = trimmedArgs.isEmpty
        ? const <String>[]
        : trimmedArgs.split(RegExp(r'\s+'));
    final raw = await _client.postJson(
      'commands/execute',
      data: {
        'commandName': command.name,
        if (command.path != null) 'commandPath': command.path,
        'args': args,
        'rawArgs': trimmedArgs,
        'context': {
          if (projectPath != null && projectPath.isNotEmpty)
            'projectPath': projectPath,
          if (projectId != null && projectId.isNotEmpty) 'projectId': projectId,
          if (sessionId != null && sessionId.isNotEmpty) 'sessionId': sessionId,
          'provider': provider,
          if (model != null && model.isNotEmpty) 'model': model,
        },
      },
    );
    if (raw is Map && raw['type'] == 'custom') {
      final content = raw['content'];
      if (content is String) return content;
    }
    return null;
  }

  List<SlashCommandItem> _parseCommandEntries(
    dynamic list, {
    required String defaultNamespace,
    required String type,
  }) {
    if (list is! List) return const [];
    final items = <SlashCommandItem>[];
    for (final entry in list.whereType<Map>()) {
      final name = (entry['name'] as String?)?.trim() ?? '';
      if (name.isEmpty) continue;
      final namespace =
          (entry['namespace'] as String?)?.trim().isNotEmpty == true
              ? (entry['namespace'] as String).trim()
              : defaultNamespace;
      final description = (entry['description'] as String?)?.trim() ?? '';
      final path = (entry['path'] as String?)?.trim();
      items.add(
        SlashCommandItem(
          name: name,
          description: description,
          namespace: namespace,
          type: type,
          path: path,
          icon: iconForSlashCommand(name: name, namespace: namespace),
        ),
      );
    }
    return items;
  }
}
