import 'package:flutter/material.dart';

/// A slash command or provider skill offered by the composer `/` palette.
class SlashCommandItem {
  const SlashCommandItem({
    required this.name,
    required this.description,
    this.namespace = 'builtin',
    this.type = 'built-in',
    this.path,
    this.scope,
    this.pluginName,
    this.icon = Icons.terminal_rounded,
  });

  final String name;
  final String description;

  /// Category shown in the slash palette: `builtin`, `skill`, `project`, `user`, or `other`.
  final String namespace;

  /// Command kind matching web: `built-in`, `skill`, or `custom`.
  final String type;

  /// Optional file path (for custom `.md` commands or skill `SKILL.md`).
  final String? path;

  /// Skill scope (`project` / `user`), when [isSkill] is true.
  final String? scope;

  /// Owning plugin name for plugin-provided skills.
  final String? pluginName;

  final IconData icon;

  bool get isSkill => type == 'skill' || namespace == 'skill';
  bool get isBuiltIn => type == 'built-in' || namespace == 'builtin';
  bool get isCustom => !isSkill && !isBuiltIn;

  /// Short category label for the mobile slash palette badge.
  String get badgeLabel {
    if (isSkill) return 'Skill';
    if (isBuiltIn) return '内置';
    if (namespace == 'project') return '项目';
    if (namespace == 'user') return '用户';
    return '命令';
  }
}

/// Offline / initial built-in fallback commands shown before the server responds.
const defaultSlashCommands = [
  SlashCommandItem(
    name: '/cost',
    description: '查看当前会话的 Token 消耗与用量',
    icon: Icons.monetization_on_outlined,
  ),
  SlashCommandItem(
    name: '/models',
    description: '查看或切换当前模型及推理深度',
    icon: Icons.psychology_outlined,
  ),
  SlashCommandItem(
    name: '/status',
    description: '查看系统运行状态与服务信息',
    icon: Icons.info_outline_rounded,
  ),
  SlashCommandItem(
    name: '/help',
    description: '查看可用命令与使用说明',
    icon: Icons.help_outline_rounded,
  ),
  SlashCommandItem(
    name: '/memory',
    description: '查看项目 CLAUDE.md 记忆配置',
    icon: Icons.description_outlined,
  ),
  SlashCommandItem(
    name: '/config',
    description: '打开系统配置与设置',
    icon: Icons.settings_outlined,
  ),
];

/// Active `/query` token found immediately before the composer cursor.
class ActiveSlashQuery {
  const ActiveSlashQuery({
    required this.slashIndex,
    required this.endIndex,
    required this.query,
  });

  final int slashIndex;
  final int endIndex;

  /// Text typed after the leading `/`.
  final String query;
}

final _slashQueryPattern = RegExp(r'(?:^|\s)(/\S*)$');
final _tripleBacktickPattern = RegExp(r'```');

/// Extracts the active `/...` token at [cursorOffset], mirroring the web
/// composer's slash trigger (start of input or after whitespace, outside code
/// fences).
ActiveSlashQuery? extractActiveSlashQuery(String text, int cursorOffset) {
  if (text.trim().isEmpty) return null;
  final safeCursor = cursorOffset < 0 || cursorOffset > text.length
      ? text.length
      : cursorOffset;
  final beforeCursor = text.substring(0, safeCursor);
  if (_tripleBacktickPattern.allMatches(beforeCursor).length.isOdd) {
    return null;
  }

  final match = _slashQueryPattern.firstMatch(beforeCursor);
  if (match == null) return null;

  final full = match.group(0)!;
  final token = match.group(1)!;
  final slashIndex = match.start + (full.length - token.length);
  return ActiveSlashQuery(
    slashIndex: slashIndex,
    endIndex: safeCursor,
    query: token.substring(1),
  );
}

/// Filters [commands] by [query] with web parity: command-name prefix match
/// first (strict for namespaced `:` queries), then command-name substring, then
/// description substring.
List<SlashCommandItem> filterSlashCommands(
  List<SlashCommandItem> commands,
  String query,
) {
  final normalized = query.trim().toLowerCase();
  if (normalized.isEmpty) return commands;

  final commandPrefix = normalized.startsWith('/') ? normalized : '/$normalized';
  final namePrefixMatches = commands
      .where((cmd) => cmd.name.toLowerCase().startsWith(commandPrefix))
      .toList(growable: false);
  if (normalized.contains(':') || namePrefixMatches.isNotEmpty) {
    return namePrefixMatches;
  }

  final bareQuery = normalized.startsWith('/') ? normalized.substring(1) : normalized;
  final nameSubstringMatches = commands
      .where((cmd) => cmd.name.toLowerCase().contains(bareQuery))
      .toList(growable: false);
  if (nameSubstringMatches.isNotEmpty) {
    return nameSubstringMatches;
  }

  return commands
      .where((cmd) => cmd.description.toLowerCase().contains(bareQuery))
      .toList(growable: false);
}

/// Icon appropriate for a slash command's name or namespace.
IconData iconForSlashCommand({required String name, required String namespace}) {
  if (namespace == 'skill') return Icons.auto_awesome_rounded;
  if (namespace == 'project') return Icons.folder_outlined;
  if (namespace == 'user') return Icons.person_outline_rounded;
  return switch (name.toLowerCase()) {
    '/cost' => Icons.monetization_on_outlined,
    '/models' => Icons.psychology_outlined,
    '/status' => Icons.info_outline_rounded,
    '/help' => Icons.help_outline_rounded,
    '/memory' => Icons.description_outlined,
    '/config' => Icons.settings_outlined,
    '/clear' => Icons.cleaning_services_outlined,
    _ => Icons.terminal_rounded,
  };
}
