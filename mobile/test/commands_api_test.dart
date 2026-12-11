import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcli_mobile/core/api/api_client.dart';
import 'package:cloudcli_mobile/core/api/commands_api.dart';
import 'package:cloudcli_mobile/core/models/slash_command.dart';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';

class _StubAdapter implements HttpClientAdapter {
  _StubAdapter(this.handler);

  final ResponseBody Function(RequestOptions options) handler;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    return handler(options);
  }

  @override
  void close({bool force = false}) {}
}

ResponseBody _jsonResponse(Object payload, {int statusCode = 200}) {
  return ResponseBody.fromString(
    jsonEncode(payload),
    statusCode,
    headers: {
      Headers.contentTypeHeader: ['application/json'],
    },
  );
}

void main() {
  group('extractActiveSlashQuery', () {
    test('detects slash token at start of input and after whitespace', () {
      final atStart = extractActiveSlashQuery('/code', 5);
      expect(atStart, isNotNull);
      expect(atStart!.slashIndex, 0);
      expect(atStart.endIndex, 5);
      expect(atStart.query, 'code');

      final afterSpace = extractActiveSlashQuery('请帮我 /rev', 8);
      expect(afterSpace, isNotNull);
      expect(afterSpace!.slashIndex, 4);
      expect(afterSpace.endIndex, 8);
      expect(afterSpace.query, 'rev');
    });

    test('returns null after trailing space or inside code fence', () {
      expect(extractActiveSlashQuery('/code-review ', 13), isNull);
      expect(extractActiveSlashQuery('```\n/code', 9), isNull);
    });
  });

  group('filterSlashCommands', () {
    const commands = [
      SlashCommandItem(
        name: '/cost',
        description: 'Show token usage',
        namespace: 'builtin',
        type: 'built-in',
      ),
      SlashCommandItem(
        name: '/code-review',
        description: 'Review branch changes',
        namespace: 'skill',
        type: 'skill',
      ),
      SlashCommandItem(
        name: '/plugin:deploy',
        description: 'Deploy to staging',
        namespace: 'skill',
        type: 'skill',
      ),
    ];

    test('matches by prefix, substring, description, and strict namespace', () {
      expect(filterSlashCommands(commands, '').length, 3);
      expect(
        filterSlashCommands(commands, 'co').map((c) => c.name).toList(),
        ['/cost', '/code-review'],
      );
      expect(
        filterSlashCommands(commands, 'review').map((c) => c.name).toList(),
        ['/code-review'],
      );
      expect(
        filterSlashCommands(commands, 'staging').map((c) => c.name).toList(),
        ['/plugin:deploy'],
      );
      expect(
        filterSlashCommands(commands, 'plugin:').map((c) => c.name).toList(),
        ['/plugin:deploy'],
      );
      expect(filterSlashCommands(commands, 'other:'), isEmpty);
    });
  });

  group('CommandsApi', () {
    test('merges built-in, deduplicated skills, and custom commands in order', () async {
      final requests = <RequestOptions>[];
      final dio = Dio(BaseOptions(baseUrl: 'https://example.test/api/'));
      dio.httpClientAdapter = _StubAdapter((options) {
        requests.add(options);
        if (options.path == 'commands/list') {
          return _jsonResponse({
            'builtIn': [
              {'name': '/cost', 'description': 'Token cost', 'namespace': 'builtin'},
            ],
            'custom': [
              {
                'name': '/release',
                'description': 'Cut a release',
                'namespace': 'project',
                'path': '/repo/.claude/commands/release.md',
              },
            ],
          });
        }
        if (options.path == 'providers/antigravity/skills') {
          return _jsonResponse({
            'success': true,
            'data': {
              'provider': 'antigravity',
              'skills': [
                {
                  'name': 'code-review',
                  'command': '/code-review',
                  'description': 'Project code review skill',
                  'scope': 'project',
                  'sourcePath': '/repo/.agents/skills/code-review/SKILL.md',
                },
                {
                  'name': 'code-review',
                  'command': '/code-review',
                  'description': 'Duplicate user skill should be deduped',
                  'scope': 'user',
                },
                {
                  'name': 'tdd',
                  'command': '/tdd',
                  'description': 'Test-driven development',
                  'scope': 'user',
                },
              ],
            },
          });
        }
        throw StateError('Unexpected path: ${options.path}');
      });

      final api = CommandsApi(ApiClient(dio: dio));
      final items = await api.fetchSlashCommands(
        provider: 'antigravity',
        workspacePath: '/repo',
      );

      expect(items.map((e) => e.name).toList(), [
        '/cost',
        '/code-review',
        '/tdd',
        '/release',
      ]);
      expect(items[1].isSkill, isTrue);
      expect(items[1].description, 'Project code review skill');
      expect(items[3].isCustom, isTrue);

      final skillsReq = requests.firstWhere(
        (r) => r.path == 'providers/antigravity/skills',
      );
      expect(skillsReq.queryParameters['workspacePath'], '/repo');
    });

    test('falls back to default built-ins when commands/list fails while keeping skills', () async {
      final dio = Dio(BaseOptions(baseUrl: 'https://example.test/api/'));
      dio.httpClientAdapter = _StubAdapter((options) {
        if (options.path == 'commands/list') {
          return _jsonResponse({'error': 'boom'}, statusCode: 500);
        }
        return _jsonResponse({
          'success': true,
          'data': {
            'provider': 'antigravity',
            'skills': [
              {
                'name': 'diagnosing-bugs',
                'command': '/diagnosing-bugs',
                'description': 'Debug regressions',
                'scope': 'user',
              },
            ],
          },
        });
      });

      final api = CommandsApi(ApiClient(dio: dio));
      final items = await api.fetchSlashCommands(provider: 'antigravity');

      expect(items.length, defaultSlashCommands.length + 1);
      expect(items.any((e) => e.name == '/diagnosing-bugs' && e.isSkill), isTrue);
    });
  });
}
