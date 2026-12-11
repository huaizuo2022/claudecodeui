import 'dart:convert';

import '../../core/models/chat_message.dart';
import '../../core/models/provider_model.dart';
import '../../core/models/slash_command.dart';
import '../../core/ws/server_event.dart';

/// Permission prompt awaiting an answer, kept outside the transcript (the
/// server replays them with `chat.subscribe`).
class PendingPermission {
  const PendingPermission({
    required this.requestId,
    required this.toolName,
    required this.input,
  });

  final String requestId;
  final String toolName;
  final dynamic input;
}

/// One attachment waiting to be sent with the next message: either an uploaded
/// asset record or an upload failure to surface.
class PendingAttachment {
  const PendingAttachment({
    required this.localId,
    required this.localPath,
    this.name,
    this.mimeType,
    this.uploadedDescriptor,
    this.error,
  });

  final String localId;
  final String localPath;
  final String? name;
  final String? mimeType;

  /// `{path, name, mimeType}` once the upload succeeded; null while uploading.
  final Map<String, dynamic>? uploadedDescriptor;
  final String? error;

  bool get isUploading => uploadedDescriptor == null && error == null;
  bool get hasFailed => error != null;
}

class ChatState {
  const ChatState({
    this.messages = const [],
    this.streamingText = '',
    this.isStreaming = false,
    this.isProcessing = false,
    this.runStartedAt,
    this.statusText,
    this.pendingPermissions = const [],
    this.pendingAttachments = const [],
    this.unreadCount = 0,
    this.following = true,
    this.hasMoreHistory = true,
    this.loadingHistory = false,
    this.historyError,
    this.lastSeq = 0,
    this.totalMessages = 0,
    this.historyLoaded = false,
    this.provider = 'claude',
    this.currentModel,
    this.currentModelLabel,
    this.currentEffort,
    this.availableEfforts = const [],
    this.availableModels = const [],
    this.loadingModels = false,
    this.tokenUsageText,
    this.permissionMode = 'default',
    this.availablePermissionModes = const [
      'default',
      'auto',
      'acceptEdits',
      'bypassPermissions',
      'plan',
    ],
    this.slashCommands = defaultSlashCommands,
  });

  /// Transcript rows, oldest → newest.
  final List<ChatMessage> messages;
  final String streamingText;
  final bool isStreaming;

  /// A run is active on the server for this session.
  final bool isProcessing;
  final DateTime? runStartedAt;
  final String? statusText;
  final List<PendingPermission> pendingPermissions;

  /// Attachments picked for the next message (uploads in flight).
  final List<PendingAttachment> pendingAttachments;

  /// New transcript content arrived while the user was scrolled up.
  final int unreadCount;

  /// Whether the list should auto-follow new content (user is at the bottom).
  final bool following;

  final bool hasMoreHistory;
  final bool loadingHistory;
  final String? historyError;

  /// Highest live `seq` seen for this session; sent back on `chat.subscribe`
  /// to replay exactly the frames missed across a reconnect.
  final int lastSeq;

  final int totalMessages;

  /// Whether the first history page has loaded at least once.
  final bool historyLoaded;

  /// Provider for this session (e.g. 'claude', 'codex', 'cursor').
  final String provider;

  /// Active model ID (e.g. 'claude-3-7-sonnet-20250219' or 'default').
  final String? currentModel;

  /// Display label for the active model (e.g. 'Claude 3.7 Sonnet').
  final String? currentModelLabel;

  /// Reasoning effort for the next turn; 'default' when unset.
  final String? currentEffort;

  /// Effort choices of the currently selected model.
  final List<String> availableEfforts;

  /// Available models for the provider.
  final List<ProviderModelOption> availableModels;

  /// Whether provider models are currently being fetched.
  final bool loadingModels;

  /// Formatted token usage text (e.g. '359M tokens').
  final String? tokenUsageText;

  /// Active permission mode (e.g. 'default', 'auto', 'acceptEdits', 'bypassPermissions', 'plan').
  final String permissionMode;

  /// Available permission modes supported by the active provider.
  final List<String> availablePermissionModes;

  /// Built-in commands, provider skills, and custom commands for the composer `/` palette.
  final List<SlashCommandItem> slashCommands;

  ChatState copyWith({
    List<ChatMessage>? messages,
    String? streamingText,
    bool? isStreaming,
    bool? isProcessing,
    DateTime? runStartedAt,
    bool clearRunStartedAt = false,
    String? statusText,
    bool clearStatusText = false,
    List<PendingPermission>? pendingPermissions,
    List<PendingAttachment>? pendingAttachments,
    int? unreadCount,
    bool? following,
    bool? hasMoreHistory,
    bool? loadingHistory,
    String? historyError,
    bool clearHistoryError = false,
    int? lastSeq,
    int? totalMessages,
    bool? historyLoaded,
    String? provider,
    String? currentModel,
    bool clearCurrentModel = false,
    String? currentModelLabel,
    bool clearCurrentModelLabel = false,
    String? currentEffort,
    List<String>? availableEfforts,
    List<ProviderModelOption>? availableModels,
    bool? loadingModels,
    String? tokenUsageText,
    bool clearTokenUsageText = false,
    String? permissionMode,
    List<String>? availablePermissionModes,
    List<SlashCommandItem>? slashCommands,
  }) {
    return ChatState(
      messages: messages ?? this.messages,
      streamingText: streamingText ?? this.streamingText,
      isStreaming: isStreaming ?? this.isStreaming,
      isProcessing: isProcessing ?? this.isProcessing,
      runStartedAt: clearRunStartedAt ? null : (runStartedAt ?? this.runStartedAt),
      statusText: clearStatusText ? null : (statusText ?? this.statusText),
      pendingPermissions: pendingPermissions ?? this.pendingPermissions,
      pendingAttachments: pendingAttachments ?? this.pendingAttachments,
      unreadCount: unreadCount ?? this.unreadCount,
      following: following ?? this.following,
      hasMoreHistory: hasMoreHistory ?? this.hasMoreHistory,
      loadingHistory: loadingHistory ?? this.loadingHistory,
      historyError: clearHistoryError ? null : (historyError ?? this.historyError),
      lastSeq: lastSeq ?? this.lastSeq,
      totalMessages: totalMessages ?? this.totalMessages,
      historyLoaded: historyLoaded ?? this.historyLoaded,
      provider: provider ?? this.provider,
      currentModel: clearCurrentModel ? null : (currentModel ?? this.currentModel),
      currentModelLabel: clearCurrentModelLabel ? null : (currentModelLabel ?? this.currentModelLabel),
      currentEffort: currentEffort ?? this.currentEffort,
      availableEfforts: availableEfforts ?? this.availableEfforts,
      availableModels: availableModels ?? this.availableModels,
      loadingModels: loadingModels ?? this.loadingModels,
      tokenUsageText: clearTokenUsageText ? null : (tokenUsageText ?? this.tokenUsageText),
      permissionMode: permissionMode ?? this.permissionMode,
      availablePermissionModes: availablePermissionModes ?? this.availablePermissionModes,
      slashCommands: slashCommands ?? this.slashCommands,
    );
  }
}

/// Kinds that become transcript rows (everything else is lifecycle/UI state).
bool isTranscriptKind(String kind) {
  switch (kind) {
    case ServerEventKind.text:
    case ServerEventKind.toolUse:
    case ServerEventKind.toolResult:
    case ServerEventKind.thinking:
    case ServerEventKind.error:
      return true;
    default:
      return false;
  }
}

/// Pure reducer applying one server frame (or synthetic socket event) to a
/// chat state. Mirrors the web client's semantics: `stream_delta` accumulates,
/// only `complete` ends a run, permissions live outside the transcript.
ChatState reduceChatEvent(ChatState state, ServerEvent event) {
  var next = state;

  if (event.seq != null && event.seq! > state.lastSeq) {
    next = next.copyWith(lastSeq: event.seq);
  }

  final hadNewContent = _applyFrame(event, next, (updated) => next = updated);

  if (hadNewContent && !next.following) {
    next = next.copyWith(unreadCount: next.unreadCount + 1);
  }
  return next;
}

/// Returns true when the event added visible transcript content.
bool _applyFrame(
  ServerEvent event,
  ChatState state,
  void Function(ChatState updated) update,
) {
  switch (event.kind) {
    case ServerEventKind.streamDelta:
      final text = event.content ?? '';
      if (text.isEmpty) return false;
      final wasStreaming = state.isStreaming;
      update(
        state.copyWith(
          streamingText: state.streamingText + text,
          isStreaming: true,
          isProcessing: true,
          runStartedAt: wasStreaming ? null : DateTime.now(),
        ),
      );
      return true;

    case ServerEventKind.streamEnd:
      final streamed = state.streamingText;
      var messages = state.messages;
      if (streamed.isNotEmpty) {
        messages = _appendDeduped(messages, _streamedMessage(streamed));
      }
      update(
        state.copyWith(
          messages: messages,
          streamingText: '',
          isStreaming: false,
        ),
      );
      return streamed.isNotEmpty;

    case ServerEventKind.complete:
      var messages = state.messages;
      if (state.streamingText.isNotEmpty) {
        messages = _appendDeduped(messages, _streamedMessage(state.streamingText));
      }
      update(
        state.copyWith(
          messages: messages,
          streamingText: '',
          isStreaming: false,
          isProcessing: false,
          pendingPermissions: const [],
          clearRunStartedAt: true,
          clearStatusText: true,
        ),
      );
      return state.streamingText.isNotEmpty;

    case ServerEventKind.chatSubscribed:
      final isStaleIdleAck = !event.isProcessing &&
          state.isProcessing &&
          state.runStartedAt != null &&
          DateTime.now().difference(state.runStartedAt!) < const Duration(seconds: 15);

      update(
        state.copyWith(
          isProcessing: isStaleIdleAck ? true : event.isProcessing,
          runStartedAt: isStaleIdleAck
              ? state.runStartedAt
              : (event.isProcessing && !state.isProcessing
                  ? DateTime.now()
                  : (event.isProcessing ? state.runStartedAt : null)),
          clearRunStartedAt: !isStaleIdleAck && !event.isProcessing,
          pendingPermissions: _permissionsFromAck(event),
          lastSeq: event.lastSeq > state.lastSeq ? event.lastSeq : state.lastSeq,
        ),
      );
      return false;

    case ServerEventKind.permissionRequest:
      final requestId = event.requestId;
      if (requestId == null) return false;
      if (state.pendingPermissions.any((p) => p.requestId == requestId)) return false;
      update(
        state.copyWith(
          pendingPermissions: [
            ...state.pendingPermissions,
            PendingPermission(
              requestId: requestId,
              toolName: event.toolName ?? 'UnknownTool',
              input: event.input,
            ),
          ],
          isProcessing: true,
        ),
      );
      return false;

    case ServerEventKind.permissionResolved:
    case ServerEventKind.permissionCancelled:
      final requestId = event.requestId;
      update(
        state.copyWith(
          pendingPermissions: requestId == null
              ? state.pendingPermissions
              : state.pendingPermissions
                  .where((p) => p.requestId != requestId)
                  .toList(growable: false),
        ),
      );
      return false;

    case ServerEventKind.status:
      update(
        state.copyWith(
          statusText: event.statusText,
          isProcessing: true,
          runStartedAt: state.runStartedAt ?? DateTime.now(),
        ),
      );
      return false;

    case ServerEventKind.toolResult:
      final merged = _mergeToolResult(state.messages, event);
      if (identical(merged, state.messages)) return false;
      update(state.copyWith(messages: merged, isProcessing: true));
      return true;

    case ServerEventKind.protocolError:
      update(
        state.copyWith(
          isProcessing: false,
          isStreaming: false,
          streamingText: '',
          clearRunStartedAt: true,
          messages: _appendDeduped(
            state.messages,
            ChatMessage(
              id: 'protocol_error_${DateTime.now().millisecondsSinceEpoch}',
              kind: ServerEventKind.error,
              timestamp: DateTime.now().toIso8601String(),
              content: event.errorMessage ?? '请求失败',
            ),
          ),
        ),
      );
      return true;

    case ServerEventKind.error:
    case ServerEventKind.text:
    case ServerEventKind.thinking:
    case ServerEventKind.toolUse:
      final raw = Map<dynamic, dynamic>.from(event.raw);
      if (raw['id'] == null) {
        raw['id'] = 'msg_${DateTime.now().microsecondsSinceEpoch}';
      }
      final message = ChatMessage.fromJson(raw);
      final messages = _appendDeduped(state.messages, message);
      if (identical(messages, state.messages)) return false;
      update(state.copyWith(messages: messages, isProcessing: true));
      return true;

    case ServerEventKind.historyTruncated:
    case ServerEventKind.sessionCreated:
    case ServerEventKind.sessionUpserted:
    case ServerEventKind.loadingProgress:
    case ServerEventKind.taskNotification:
      return false;

    default:
      return false;
  }
}

ChatMessage _streamedMessage(String text) => ChatMessage(
      id: 'stream_${DateTime.now().microsecondsSinceEpoch}',
      kind: ServerEventKind.text,
      timestamp: DateTime.now().toIso8601String(),
      role: 'assistant',
      content: text,
    );

List<ChatMessage> _appendDeduped(List<ChatMessage> messages, ChatMessage message) {
  if (messages.any((m) => m.id == message.id)) return messages;
  return [...messages, message];
}

/// `tool_result` rows either complete an existing `tool_use` (matched by
/// `toolId`) or stand alone in the transcript.
List<ChatMessage> _mergeToolResult(List<ChatMessage> messages, ServerEvent event) {
  final toolId = event.toolId;
  final resultContent = event.toolResult?['content'] as String?;
  final isError = event.isError;

  for (var i = messages.length - 1; i >= 0; i--) {
    final message = messages[i];
    if (message.kind == ServerEventKind.toolUse &&
        toolId != null &&
        message.toolId == toolId &&
        message.toolResultContent == null) {
      final updated = message.copyWith(toolResultContent: resultContent, isError: isError);
      return [...messages.sublist(0, i), updated, ...messages.sublist(i + 1)];
    }
  }

  return _appendDeduped(
    messages,
    ChatMessage.fromJson(event.raw),
  );
}

List<PendingPermission> _permissionsFromAck(ServerEvent event) {
  return event.pendingPermissions
      .map((raw) => PendingPermission(
            requestId: '${raw['requestId']}',
            toolName: (raw['toolName'] as String?) ?? 'UnknownTool',
            input: raw['input'],
          ))
      .where((permission) => permission.requestId.isNotEmpty)
      .toList(growable: false);
}

/// Mirrors the web's `buildClaudeToolPermissionEntry`: Bash keeps the first
/// command word (git keeps two), everything else is the bare tool name.
String buildPermissionRememberEntry(String? toolName, dynamic input) {
  if (toolName == null) return '';
  if (toolName != 'Bash') return toolName;

  var parsed = input;
  if (input is String) {
    try {
      parsed = jsonDecode(input);
    } catch (_) {
      return toolName;
    }
  }
  final command = parsed is Map && parsed['command'] is String
      ? (parsed['command'] as String).trim()
      : '';
  if (command.isEmpty) return toolName;

  final tokens = command.split(RegExp(r'\s+'));
  if (tokens.isEmpty || tokens.first.isEmpty) return toolName;
  if (tokens.first == 'git' && tokens.length > 1) {
    return 'Bash(${tokens[0]} ${tokens[1]}:*)';
  }
  return 'Bash(${tokens[0]}:*)';
}
