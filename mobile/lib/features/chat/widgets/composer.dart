import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';

import '../../../app/theme/tokens.dart';
import '../../../core/models/provider_capability.dart';
import '../../../core/models/slash_command.dart';
import '../chat_reducer.dart';

export '../../../core/models/slash_command.dart';

/// Web-parity composer: textarea on top, tool row below, matching the layout
/// of https://claude.huaizuo2029.cn's prompt-input (form > body + footer) and
/// ActivityIndicator atop the card when processing.
class Composer extends StatefulWidget {
  const Composer({
    super.key,
    this.controller,
    required this.isProcessing,
    required this.onSend,
    required this.onAbort,
    this.provider = 'Claude',
    this.modelName,
    this.modelEffort,
    this.tokenCount,
    this.pendingAttachments = const [],
    this.onRemoveAttachment,
    this.runStartedAt,
    this.statusText,
    this.onAttach,
    this.onModelTap,
    this.onPermissionTap,
    this.onTokenUsageTap,
    this.permissionMode = 'default',
    this.slashCommands = defaultSlashCommands,
  });

  final TextEditingController? controller;
  final bool isProcessing;
  final ValueChanged<String> onSend;
  final VoidCallback onAbort;

  /// Provider display name, used in the placeholder.
  final String provider;

  /// Current model name, shown in the footer.
  final String? modelName;

  /// Current reasoning effort, shown in the footer next to the model.
  final String? modelEffort;

  /// Token usage for the session, when the server reports it.
  final String? tokenCount;

  /// Attachments picked for the next message.
  final List<PendingAttachment> pendingAttachments;
  final ValueChanged<String>? onRemoveAttachment;

  final DateTime? runStartedAt;
  final String? statusText;

  final VoidCallback? onAttach;
  final VoidCallback? onModelTap;
  final VoidCallback? onPermissionTap;

  /// Token-pill tap, mirroring the web composer's `/cost` shortcut.
  final VoidCallback? onTokenUsageTap;
  final String permissionMode;

  /// Available slash commands (built-ins, provider skills, and custom commands).
  final List<SlashCommandItem> slashCommands;

  @override
  State<Composer> createState() => _ComposerState();
}

class _ComposerState extends State<Composer> {
  TextEditingController? _internalController;
  TextEditingController get _controller => widget.controller ?? (_internalController ??= TextEditingController());
  final _focusNode = FocusNode();
  bool _hasText = false;
  bool _slashMenuDismissed = false;

  /// The controller also notifies on selection-only changes (e.g. when the
  /// field gains focus), so text-gated resets compare against the last seen
  /// text instead of firing on every notification.
  String _lastText = '';

  /// Set by the footer's command button: the web composer toggles its slash
  /// menu without touching the draft, so this flag shows the menu even when
  /// the input does not start with '/'.
  bool _slashMenuForcedOpen = false;

  @override
  void initState() {
    super.initState();
    _controller.addListener(_onTextChanged);
    _focusNode.addListener(() {
      if (mounted) setState(() {});
    });
  }

  int get _cursorOffset {
    final sel = _controller.selection;
    if (sel.isValid && sel.baseOffset >= 0 && sel.baseOffset <= _controller.text.length) {
      return sel.baseOffset;
    }
    return _controller.text.length;
  }

  ActiveSlashQuery? get _activeSlashQuery =>
      extractActiveSlashQuery(_controller.text, _cursorOffset);

  void _onTextChanged() {
    final text = _controller.text;
    // Selection-only notifications (focus gain, cursor moves) must not reset
    // the forced-open slash menu; only an actual text edit does.
    if (text == _lastText) return;
    _lastText = text;
    final hasText = text.trim().isNotEmpty;
    if (hasText != _hasText) {
      _hasText = hasText;
    }
    final activeSlash = _activeSlashQuery;
    if (activeSlash == null) {
      _slashMenuDismissed = false;
      // Typing a normal message abandons command picking, like the web menu
      // resetting when the input is no longer a slash query.
      _slashMenuForcedOpen = false;
    } else {
      _slashMenuDismissed = false;
    }
    if (mounted) setState(() {});
  }

  @override
  void didUpdateWidget(Composer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.controller != widget.controller) {
      oldWidget.controller?.removeListener(_onTextChanged);
      _controller.addListener(_onTextChanged);
    }
  }

  @override
  void dispose() {
    _controller.removeListener(_onTextChanged);
    _internalController?.dispose();
    _focusNode.dispose();
    super.dispose();
  }

  void _submit() {
    final text = _controller.text.trim();
    if (text.isEmpty || widget.isProcessing) return;
    widget.onSend(text);
    _controller.clear();
    _focusNode.requestFocus();
  }

  List<SlashCommandItem> get _filteredCommands {
    final activeSlash = _activeSlashQuery;
    if (activeSlash == null) return const [];
    return filterSlashCommands(widget.slashCommands, activeSlash.query);
  }

  void _selectSlashCommand(SlashCommandItem cmd) {
    final text = _controller.text;
    final activeSlash = _activeSlashQuery;
    late final String nextText;
    late final int nextCursor;

    if (activeSlash != null) {
      final before = text.substring(0, activeSlash.slashIndex);
      final after = text.substring(activeSlash.endIndex);
      final needsSpaceAfter = after.isEmpty || !after.startsWith(RegExp(r'\s'));
      final inserted = needsSpaceAfter ? '${cmd.name} ' : cmd.name;
      nextText = '$before$inserted$after';
      nextCursor = before.length + cmd.name.length + 1;
    } else {
      final sel = _controller.selection;
      final start = sel.isValid && sel.start >= 0 ? sel.start : text.length;
      final end = sel.isValid && sel.end >= 0 ? sel.end : text.length;
      final before = text.substring(0, start);
      final after = text.substring(end);
      final separator = before.isNotEmpty && !RegExp(r'\s$').hasMatch(before) ? ' ' : '';
      final needsSpaceAfter = after.isEmpty || !after.startsWith(RegExp(r'\s'));
      final inserted = '$separator${cmd.name}${needsSpaceAfter ? ' ' : ''}';
      nextText = '$before$inserted$after';
      nextCursor = before.length + separator.length + cmd.name.length + 1;
    }

    _lastText = nextText;
    _hasText = nextText.trim().isNotEmpty;
    _controller.value = TextEditingValue(
      text: nextText,
      selection: TextSelection.collapsed(
        offset: nextCursor.clamp(0, nextText.length),
      ),
    );
    _focusNode.requestFocus();
    setState(() {
      _slashMenuDismissed = true;
      _slashMenuForcedOpen = false;
    });
  }

  /// The command button in the footer: toggles the slash menu without
  /// touching the draft, mirroring the web composer's MessageSquare button.
  void _toggleSlashMenu() {
    if (widget.isProcessing) return;
    setState(() {
      if (_slashMenuForcedOpen) {
        _slashMenuForcedOpen = false;
      } else {
        _slashMenuForcedOpen = true;
        _slashMenuDismissed = false;
      }
    });
    if (_slashMenuForcedOpen) {
      _focusNode.requestFocus();
    }
  }

  void _closeSlashMenu() {
    setState(() {
      _slashMenuDismissed = true;
      _slashMenuForcedOpen = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    final palette = AppPalette.of(context);
    final activeSlash = _activeSlashQuery;
    // A forced-open menu lists every command (no slash query to filter by);
    // once the draft is a slash query it filters as usual.
    final slashCommands = _slashMenuForcedOpen && activeSlash == null
        ? widget.slashCommands
        : _filteredCommands;
    final showSlash = !widget.isProcessing &&
        slashCommands.isNotEmpty &&
        (_slashMenuForcedOpen ||
            (!_slashMenuDismissed &&
                _focusNode.hasFocus &&
                activeSlash != null));

    return Container(
      width: double.infinity,
      color: palette.composerBg,
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(10, 6, 10, 10),
          child: Center(
            heightFactor: 1.0,
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 868),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (showSlash)
                    _SlashMenu(
                      palette: palette,
                      commands: slashCommands,
                      onSelect: _selectSlashCommand,
                      onClose: _closeSlashMenu,
                    ),
                  Stack(
                    children: [
                      Padding(
                        padding: EdgeInsets.only(top: widget.isProcessing ? 28 : 0),
                        child: _InputCard(
                          palette: palette,
                          focusNode: _focusNode,
                          controller: _controller,
                          isProcessing: widget.isProcessing,
                          hasText: _hasText,
                          provider: widget.provider,
                          modelName: widget.modelName,
                          tokenCount: widget.tokenCount,
                          modelEffort: widget.modelEffort,
                          pendingAttachments: widget.pendingAttachments,
                          onRemoveAttachment: widget.onRemoveAttachment,
                          onSubmit: _submit,
                          onAbort: widget.onAbort,
                          onAttach: widget.onAttach,
                          onModelTap: widget.onModelTap,
                          onPermissionTap: widget.onPermissionTap,
                          onTokenUsageTap: widget.onTokenUsageTap,
                          onSlashMenuTap: _toggleSlashMenu,
                          slashCommandCount: widget.slashCommands.length,
                          permissionMode: widget.permissionMode,
                        ),
                      ),
                      if (widget.isProcessing)
                        Positioned(
                          top: 0,
                          left: 0,
                          right: 0,
                          height: 29,
                          child: _ActivityHeader(
                            palette: palette,
                            isFocused: _focusNode.hasFocus,
                            runStartedAt: widget.runStartedAt,
                            statusText: widget.statusText,
                            onAbort: widget.onAbort,
                          ),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _SlashMenu extends StatelessWidget {
  const _SlashMenu({
    required this.palette,
    required this.commands,
    required this.onSelect,
    required this.onClose,
  });

  final AppPalette palette;
  final List<SlashCommandItem> commands;
  final ValueChanged<SlashCommandItem> onSelect;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      constraints: const BoxConstraints(maxHeight: 260),
      decoration: BoxDecoration(
        color: palette.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: palette.accent.withValues(alpha: 0.35)),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.18),
            blurRadius: 12,
            offset: const Offset(0, 3),
          ),
        ],
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(12),
        child: ListView.separated(
          shrinkWrap: true,
          padding: const EdgeInsets.symmetric(vertical: 4),
          itemCount: commands.length,
          separatorBuilder: (_, _) => Divider(height: 1, color: palette.line.withValues(alpha: 0.4)),
          itemBuilder: (context, index) {
            final cmd = commands[index];
            final accentColor = cmd.isSkill ? palette.antigravity : palette.accent;
            return InkWell(
              onTap: () => onSelect(cmd),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                child: Row(
                  children: [
                    Container(
                      width: 26,
                      height: 26,
                      decoration: BoxDecoration(
                        color: cmd.isSkill
                            ? palette.antigravity.withValues(alpha: 0.14)
                            : palette.surface3,
                        borderRadius: BorderRadius.circular(6),
                      ),
                      child: Icon(cmd.icon, size: 14, color: accentColor),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Row(
                            children: [
                              Flexible(
                                child: Text(
                                  cmd.name,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    fontFamily: 'monospace',
                                    fontSize: 13,
                                    fontWeight: FontWeight.w600,
                                    color: palette.text,
                                  ),
                                ),
                              ),
                              const SizedBox(width: 6),
                              Container(
                                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                                decoration: BoxDecoration(
                                  color: accentColor.withValues(alpha: 0.12),
                                  borderRadius: BorderRadius.circular(4),
                                ),
                                child: Text(
                                  cmd.badgeLabel,
                                  style: TextStyle(
                                    fontSize: 10,
                                    fontWeight: FontWeight.w500,
                                    color: accentColor,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          if (cmd.description.isNotEmpty) ...[
                            const SizedBox(height: 2),
                            Text(
                              cmd.description,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontSize: 11.5, color: palette.text3),
                            ),
                          ],
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            );
          },
        ),
      ),
    );
  }
}

/// The rounded card containing textarea + footer, mirroring the web's
/// `form[data-slot="prompt-input"]` structure.
class _InputCard extends StatelessWidget {
  const _InputCard({
    required this.palette,
    required this.focusNode,
    required this.controller,
    required this.isProcessing,
    required this.hasText,
    required this.provider,
    required this.onSubmit,
    required this.onAbort,
    this.modelName,
    this.modelEffort,
    this.tokenCount,
    this.pendingAttachments = const [],
    this.onRemoveAttachment,
    this.onAttach,
    this.onModelTap,
    this.onPermissionTap,
    this.onTokenUsageTap,
    this.onSlashMenuTap,
    this.slashCommandCount = 0,
    this.permissionMode = 'default',
  });

  final AppPalette palette;
  final FocusNode focusNode;
  final TextEditingController controller;
  final bool isProcessing;
  final bool hasText;
  final String provider;
  final String? modelName;

  /// Reasoning effort for the next turn; shown next to the model when set.
  final String? modelEffort;

  final String? tokenCount;
  final List<PendingAttachment> pendingAttachments;
  final ValueChanged<String>? onRemoveAttachment;
  final VoidCallback onSubmit;
  final VoidCallback onAbort;
  final VoidCallback? onAttach;
  final VoidCallback? onModelTap;
  final VoidCallback? onPermissionTap;
  final VoidCallback? onTokenUsageTap;
  final VoidCallback? onSlashMenuTap;
  final int slashCommandCount;
  final String permissionMode;

  @override
  Widget build(BuildContext context) {
    return AnimatedContainer(
      duration: const Duration(milliseconds: 200),
      decoration: BoxDecoration(
        color: palette.surface,
        borderRadius: isProcessing
            ? const BorderRadius.only(
                bottomLeft: Radius.circular(16),
                bottomRight: Radius.circular(16),
              )
            : BorderRadius.circular(16),
        border: Border.all(
          color: focusNode.hasFocus
              ? palette.accent.withValues(alpha: 0.3)
              : palette.line.withValues(alpha: 0.5),
        ),
        boxShadow: focusNode.hasFocus
            ? [
                BoxShadow(
                  color: palette.accent.withValues(alpha: 0.08),
                  blurRadius: 12,
                  offset: const Offset(0, 2),
                ),
              ]
            : [
                BoxShadow(
                  color: palette.brightness == Brightness.light
                      ? Colors.black.withValues(alpha: 0.06)
                      : Colors.black.withValues(alpha: 0.3),
                  blurRadius: 4,
                  offset: const Offset(0, 1),
                ),
              ],
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _buildBody(),
          if (pendingAttachments.isNotEmpty) _buildAttachmentStrip(),
          Divider(height: 1, color: palette.line.withValues(alpha: 0.3)),
          _buildFooter(),
        ],
      ),
    );
  }

  Widget _buildBody() {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 4),
      child: TextField(
        controller: controller,
        focusNode: focusNode,
        minLines: 1,
        maxLines: 6,
        textInputAction: TextInputAction.newline,
        keyboardType: TextInputType.multiline,
        style: TextStyle(
          fontSize: 14,
          height: 1.5,
          color: palette.text,
        ),
        decoration: InputDecoration(
          filled: false,
          border: InputBorder.none,
          enabledBorder: InputBorder.none,
          focusedBorder: InputBorder.none,
          contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          hintText: '输入 / 调用命令或技能，@ 选择文件，或向 ${formatProviderDisplayName(provider)} 提问...',
          hintStyle: TextStyle(
            fontSize: 14,
            color: palette.text3,
          ),
        ),
        onSubmitted: (_) => onSubmit(),
      ),
    );
  }

  Widget _buildAttachmentStrip() {
    return SizedBox(
      height: 68,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.fromLTRB(10, 8, 10, 6),
        itemCount: pendingAttachments.length,
        separatorBuilder: (_, _) => const SizedBox(width: 8),
        itemBuilder: (context, index) {
          final pending = pendingAttachments[index];
          return _AttachmentThumb(
            palette: palette,
            pending: pending,
            onRemove: () => onRemoveAttachment?.call(pending.localId),
          );
        },
      ),
    );
  }

  Widget _buildFooter() {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
      child: Row(
        children: [
          // Left tools: attach, token usage, slash commands.
          // While a run is active the web composer disables these affordances
          // (model picker, permission menu, attach) — taps are no-ops until the
          // turn finishes. Mirror that: render them dimmed and block the tap.
          _ToolButton(
            icon: Icons.attach_file_outlined,
            palette: palette,
            onTap: isProcessing ? null : onAttach,
            dimmed: isProcessing,
          ),
          if (tokenCount != null && tokenCount!.isNotEmpty) ...[
            const SizedBox(width: 4),
            _PillButton(
              icon: Icons.show_chart_rounded,
              label: tokenCount!,
              palette: palette,
              onTap: isProcessing ? null : onTokenUsageTap,
            ),
          ],
          const SizedBox(width: 4),
          _SlashCommandButton(
            palette: palette,
            count: slashCommandCount,
            onTap: isProcessing ? null : onSlashMenuTap,
            dimmed: isProcessing,
          ),

          // Right controls: model, permission, send/stop.
          const Spacer(),
          _ModelButton(
            modelName: (modelName != null && modelName!.isNotEmpty)
                ? modelName!
                : '选择模型',
            palette: palette,
            onTap: isProcessing ? null : onModelTap,
            dimmed: isProcessing,
          ),
          const SizedBox(width: 4),
          _PermissionButton(
            permissionMode: permissionMode,
            palette: palette,
            onTap: isProcessing ? null : onPermissionTap,
            dimmed: isProcessing,
          ),
          const SizedBox(width: 6),
          _SendButton(
            palette: palette,
            enabled: hasText && !isProcessing,
            isProcessing: isProcessing,
            onSubmit: onSubmit,
            onAbort: onAbort,
          ),
        ],
      ),
    );
  }
}

/// Web-parity ActivityIndicator atop the input card:
/// Left tab: pulsing dot, cycling action word, elapsed timer.
/// Right tab: stop button (■ 停止).
class _ActivityHeader extends StatefulWidget {
  const _ActivityHeader({
    required this.palette,
    required this.isFocused,
    required this.runStartedAt,
    required this.statusText,
    required this.onAbort,
  });

  final AppPalette palette;
  final bool isFocused;
  final DateTime? runStartedAt;
  final String? statusText;
  final VoidCallback onAbort;

  @override
  State<_ActivityHeader> createState() => _ActivityHeaderState();
}

class _ActivityHeaderState extends State<_ActivityHeader> {
  Timer? _timer;
  late int _elapsedSeconds;

  static const _actionWords = [
    'Thinking',
    'Processing',
    'Analyzing',
    'Working',
    'Computing',
    'Reasoning',
  ];

  @override
  void initState() {
    super.initState();
    _calcElapsed();
    _timer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) {
        setState(() {
          _calcElapsed();
        });
      }
    });
  }

  void _calcElapsed() {
    final started = widget.runStartedAt;
    if (started != null) {
      _elapsedSeconds = DateTime.now().difference(started).inSeconds;
      if (_elapsedSeconds < 0) _elapsedSeconds = 0;
    } else {
      _elapsedSeconds = 0;
    }
  }

  @override
  void didUpdateWidget(_ActivityHeader oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.runStartedAt != oldWidget.runStartedAt) {
      _calcElapsed();
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final palette = widget.palette;
    final borderColor = widget.isFocused
        ? palette.accent.withValues(alpha: 0.3)
        : palette.line.withValues(alpha: 0.5);

    // Action word calculation matching Web ActivityIndicator:
    final cycleIndex = (_elapsedSeconds ~/ 4) % _actionWords.length;
    final defaultWord = _actionWords[cycleIndex];
    final rawLabel = (widget.statusText != null && widget.statusText!.trim().isNotEmpty)
        ? widget.statusText!.trim()
        : defaultWord;
    final label = rawLabel.replaceAll(RegExp(r'\.+$'), '');

    final minutes = _elapsedSeconds ~/ 60;
    final seconds = _elapsedSeconds % 60;
    final elapsedText = minutes < 1 ? '${seconds}s' : '${minutes}m ${seconds}s';

    return Row(
      crossAxisAlignment: CrossAxisAlignment.end,
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        // Left tab: • Working... 37s
        Container(
          height: 29,
          padding: const EdgeInsets.symmetric(horizontal: 10),
          decoration: BoxDecoration(
            color: palette.surface,
            borderRadius: const BorderRadius.only(
              topLeft: Radius.circular(12),
              topRight: Radius.circular(8),
            ),
            border: Border(
              top: BorderSide(color: borderColor),
              left: BorderSide(color: borderColor),
              right: BorderSide(color: borderColor),
            ),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              _PulsingDot(color: palette.accent),
              const SizedBox(width: 6),
              Text(
                '$label...',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: palette.text,
                ),
              ),
              const SizedBox(width: 6),
              Text(
                elapsedText,
                style: TextStyle(
                  fontSize: 11.5,
                  fontWeight: FontWeight.normal,
                  color: palette.text3,
                ),
              ),
            ],
          ),
        ),

        // Right tab: ■ 停止
        Material(
          color: palette.surface,
          borderRadius: const BorderRadius.only(
            topLeft: Radius.circular(8),
            topRight: Radius.circular(12),
          ),
          child: InkWell(
            onTap: widget.onAbort,
            borderRadius: const BorderRadius.only(
              topLeft: Radius.circular(8),
              topRight: Radius.circular(12),
            ),
            child: Container(
              height: 29,
              padding: const EdgeInsets.symmetric(horizontal: 10),
              decoration: BoxDecoration(
                borderRadius: const BorderRadius.only(
                  topLeft: Radius.circular(8),
                  topRight: Radius.circular(12),
                ),
                border: Border(
                  top: BorderSide(color: borderColor),
                  left: BorderSide(color: borderColor),
                  right: BorderSide(color: borderColor),
                ),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    width: 8,
                    height: 8,
                    decoration: BoxDecoration(
                      color: palette.text2,
                      borderRadius: BorderRadius.circular(1.5),
                    ),
                  ),
                  const SizedBox(width: 5),
                  Text(
                    '停止',
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w500,
                      color: palette.text2,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ],
    );
  }
}

/// Gently pulsing accent dot for the activity indicator tab.
class _PulsingDot extends StatefulWidget {
  const _PulsingDot({required this.color});
  final Color color;

  @override
  State<_PulsingDot> createState() => _PulsingDotState();
}

class _PulsingDotState extends State<_PulsingDot>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller;
  late final Animation<double> _animation;

  @override
  void initState() {
    super.initState();
    _controller = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 900),
    )..repeat(reverse: true);
    _animation = Tween<double>(begin: 0.35, end: 1.0).animate(
      CurvedAnimation(parent: _controller, curve: Curves.easeInOut),
    );
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _animation,
      builder: (context, child) {
        return Opacity(
          opacity: _animation.value,
          child: child,
        );
      },
      child: Container(
        width: 6.5,
        height: 6.5,
        decoration: BoxDecoration(
          color: widget.color,
          shape: BoxShape.circle,
        ),
      ),
    );
  }
}

class _ToolButton extends StatelessWidget {
  const _ToolButton({
    required this.icon,
    required this.palette,
    this.onTap,
    this.dimmed = false,
  });

  final IconData icon;
  final AppPalette palette;
  final VoidCallback? onTap;

  /// Renders the icon at half opacity to signal the action is unavailable.
  final bool dimmed;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(8),
        child: SizedBox(
          width: 32,
          height: 32,
          child: Icon(
            icon,
            size: 16,
            color: dimmed ? palette.text3.withValues(alpha: 0.5) : palette.text2,
          ),
        ),
      ),
    );
  }
}

class _PillButton extends StatelessWidget {
  const _PillButton({
    required this.icon,
    required this.label,
    required this.palette,
    this.onTap,
  });

  final IconData icon;
  final String label;
  final AppPalette palette;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: palette.surface2,
      borderRadius: BorderRadius.circular(8),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(8),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 4),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 12, color: palette.accent),
              const SizedBox(width: 4),
              Text(
                label,
                style: TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w500,
                  color: palette.text,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// The web composer's command button: a chat-bubble icon badged with the
/// number of available slash commands, toggling the slash menu on tap.
class _SlashCommandButton extends StatelessWidget {
  const _SlashCommandButton({
    required this.palette,
    required this.count,
    this.onTap,
    this.dimmed = false,
  });

  final AppPalette palette;
  final int count;
  final VoidCallback? onTap;
  final bool dimmed;

  @override
  Widget build(BuildContext context) {
    return Stack(
      clipBehavior: Clip.none,
      children: [
        _ToolButton(
          icon: Icons.chat_bubble_outline,
          palette: palette,
          onTap: onTap,
          dimmed: dimmed,
        ),
        Positioned(
          right: 0,
          top: 2,
          child: IgnorePointer(
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
              decoration: BoxDecoration(
                color: palette.accent,
                borderRadius: BorderRadius.circular(10),
              ),
              constraints: const BoxConstraints(minWidth: 15, minHeight: 15),
              alignment: Alignment.center,
              child: Text(
                '$count',
                style: const TextStyle(
                  fontSize: 9.5,
                  fontWeight: FontWeight.bold,
                  color: Colors.white,
                  height: 1.0,
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

class _ModelButton extends StatelessWidget {
  const _ModelButton({
    required this.modelName,
    required this.palette,
    this.onTap,
    this.dimmed = false,
  });

  final String modelName;
  final AppPalette palette;
  final VoidCallback? onTap;
  final bool dimmed;

  @override
  Widget build(BuildContext context) {
    final textColor = dimmed ? palette.text3.withValues(alpha: 0.6) : palette.text;
    final chevronColor = dimmed ? palette.text3.withValues(alpha: 0.4) : palette.text3;
    return Container(
      height: 32,
      decoration: BoxDecoration(
        color: palette.surface2.withValues(alpha: dimmed ? 0.3 : 0.6),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: palette.line.withValues(alpha: 0.5)),
      ),
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(8),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 6),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 82),
                  child: Text(
                    modelName,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 11.5,
                      fontWeight: FontWeight.w500,
                      color: textColor,
                    ),
                  ),
                ),
                const SizedBox(width: 2),
                Icon(Icons.expand_more, size: 14, color: chevronColor),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _PermissionButton extends StatelessWidget {
  const _PermissionButton({
    required this.palette,
    this.permissionMode = 'default',
    this.onTap,
    this.dimmed = false,
  });

  final AppPalette palette;
  final String permissionMode;
  final VoidCallback? onTap;
  final bool dimmed;

  @override
  Widget build(BuildContext context) {
    final info = getPermissionModeInfo(permissionMode);
    final isDark = palette.brightness == Brightness.dark;

    Color bg;
    Color border;
    Color iconColor;

    switch (permissionMode) {
      case 'bypassPermissions':
        bg = isDark ? const Color(0x28C2410C) : const Color(0xFFFFF7ED);
        border = isDark ? const Color(0x66EA580C) : const Color(0xFFFDBA74);
        iconColor = isDark ? const Color(0xFFFB923C) : const Color(0xFFEA580C);
        break;
      case 'auto':
        bg = isDark ? const Color(0x282563EB) : const Color(0xFFEFF6FF);
        border = isDark ? const Color(0x663B82F6) : const Color(0xFFBFDBFE);
        iconColor = isDark ? const Color(0xFF60A5FA) : const Color(0xFF2563EB);
        break;
      case 'acceptEdits':
        bg = isDark ? const Color(0x2816A34A) : const Color(0xFFF0FDF4);
        border = isDark ? const Color(0x6622C55E) : const Color(0xFFBBF7D0);
        iconColor = isDark ? const Color(0xFF4ADE80) : const Color(0xFF16A34A);
        break;
      case 'plan':
        bg = isDark ? const Color(0x287C3AED) : const Color(0xFFF5F3FF);
        border = isDark ? const Color(0x668B5CF6) : const Color(0xFFDDD6FE);
        iconColor = isDark ? const Color(0xFFA78BFA) : const Color(0xFF7C3AED);
        break;
      case 'default':
      default:
        bg = palette.surface2;
        border = palette.line.withValues(alpha: 0.5);
        iconColor = palette.text2;
        break;
    }

    if (dimmed) {
      bg = bg.withValues(alpha: bg.a * 0.5);
      border = border.withValues(alpha: border.a * 0.5);
      iconColor = iconColor.withValues(alpha: 0.5);
    }

    return Material(
      color: bg,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(8),
        side: BorderSide(color: border, width: 1),
      ),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(8),
        child: SizedBox(
          width: 32,
          height: 32,
          child: Icon(info.icon, size: 16, color: iconColor),
        ),
      ),
    );
  }
}

class _SendButton extends StatelessWidget {
  const _SendButton({
    required this.palette,
    required this.enabled,
    required this.isProcessing,
    required this.onSubmit,
    required this.onAbort,
  });

  final AppPalette palette;
  final bool enabled;
  final bool isProcessing;
  final VoidCallback onSubmit;
  final VoidCallback onAbort;

  @override
  Widget build(BuildContext context) {
    if (isProcessing) {
      // Replicating Web PromptInputSubmit when active:
      // Solid primary button (palette.accent) with a crisp white solid square icon.
      return Material(
        color: palette.accent,
        borderRadius: BorderRadius.circular(10),
        child: InkWell(
          onTap: onAbort,
          borderRadius: BorderRadius.circular(10),
          child: SizedBox(
            width: 36,
            height: 36,
            child: Center(
              child: Container(
                width: 13,
                height: 13,
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(2.5),
                ),
              ),
            ),
          ),
        ),
      );
    }

    return Material(
      color: enabled ? null : palette.surface2,
      borderRadius: BorderRadius.circular(10),
      child: Ink(
        decoration: BoxDecoration(
          gradient: enabled ? palette.primaryButtonGradient : null,
          borderRadius: BorderRadius.circular(10),
        ),
        child: InkWell(
          onTap: enabled ? onSubmit : null,
          borderRadius: BorderRadius.circular(10),
          child: SizedBox(
            width: 36,
            height: 36,
            child: Icon(
              Icons.arrow_upward,
              size: 17,
              color: enabled ? palette.onPrimary : palette.text3,
            ),
          ),
        ),
      ),
    );
  }
}
/// One selected-attachment thumbnail: image preview, upload spinner, error
/// badge, and a remove button.
class _AttachmentThumb extends StatelessWidget {
  const _AttachmentThumb({
    required this.palette,
    required this.pending,
    required this.onRemove,
  });

  final AppPalette palette;
  final PendingAttachment pending;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final failed = pending.hasFailed;
    return ClipRRect(
      borderRadius: BorderRadius.circular(10),
      child: Stack(
        children: [
          Container(
            width: 64,
            height: 64,
            color: palette.surface2,
            child: Image.file(
              File(pending.localPath),
              fit: BoxFit.cover,
              errorBuilder: (_, _, _) => Icon(
                Icons.broken_image_outlined,
                size: 20,
                color: palette.text3,
              ),
            ),
          ),
          if (failed)
            Container(
              width: 64,
              height: 64,
              color: palette.danger.withValues(alpha: 0.55),
              child: const Icon(Icons.error_outline, size: 18, color: Colors.white),
            )
          else if (pending.isUploading)
            Positioned.fill(
              child: ColoredBox(
                color: const Color(0x66000000),
                child: Center(
                  child: SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                  ),
                ),
              ),
            ),
          Positioned(
            top: 2,
            right: 2,
            child: GestureDetector(
              onTap: onRemove,
              child: Container(
                width: 18,
                height: 18,
                decoration: BoxDecoration(
                  color: Colors.black.withValues(alpha: 0.6),
                  shape: BoxShape.circle,
                ),
                child: const Icon(Icons.close, size: 12, color: Colors.white),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
