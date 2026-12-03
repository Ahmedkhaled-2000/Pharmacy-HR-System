import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../core/constants/app_colors.dart';

enum InAppAlertType {
  info,
  success,
  warning,
  danger,
  roster,
  penalty,
  employee,
  adjustment,
}

class InAppBannerNotification {
  InAppBannerNotification._();

  static OverlayEntry? _currentEntry;

  /// عرض إشعار تفاعلي عائم من أعلى الشاشة داخل التطبيق
  static void show(
    BuildContext context, {
    required String title,
    required String message,
    InAppAlertType type = InAppAlertType.info,
    VoidCallback? onTap,
    String? actionLabel,
    VoidCallback? onAction,
    Duration duration = const Duration(seconds: 4),
  }) {
    _currentEntry?.remove();
    _currentEntry = null;

    final overlay = Overlay.of(context);

    HapticFeedback.mediumImpact();

    final effectiveOnTap = onAction ?? onTap;

    late OverlayEntry entry;
    entry = OverlayEntry(
      builder: (ctx) => _InAppAlertWidget(
        title: title,
        message: message,
        type: type,
        actionLabel: actionLabel,
        onTap: () {
          entry.remove();
          if (_currentEntry == entry) _currentEntry = null;
          effectiveOnTap?.call();
        },
        onDismiss: () {
          entry.remove();
          if (_currentEntry == entry) _currentEntry = null;
        },
        duration: duration,
      ),
    );

    _currentEntry = entry;
    overlay.insert(entry);
  }
}

class _InAppAlertWidget extends StatefulWidget {
  final String title;
  final String message;
  final InAppAlertType type;
  final String? actionLabel;
  final VoidCallback onTap;
  final VoidCallback onDismiss;
  final Duration duration;

  const _InAppAlertWidget({
    required this.title,
    required this.message,
    required this.type,
    this.actionLabel,
    required this.onTap,
    required this.onDismiss,
    required this.duration,
  });

  @override
  State<_InAppAlertWidget> createState() => _InAppAlertWidgetState();
}

class _InAppAlertWidgetState extends State<_InAppAlertWidget>
    with SingleTickerProviderStateMixin {
  late AnimationController _controller;
  late Animation<Offset> _slideAnim;
  late Animation<double> _fadeAnim;

  @override
  void initState() {
    super.initState();
    _controller = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 320),
    );

    _slideAnim = Tween<Offset>(
      begin: const Offset(0, -1.0),
      end: Offset.zero,
    ).animate(CurvedAnimation(parent: _controller, curve: Curves.easeOutBack));

    _fadeAnim = CurvedAnimation(parent: _controller, curve: Curves.easeIn);

    _controller.forward();

    Future.delayed(widget.duration, () {
      if (mounted) {
        _dismiss();
      }
    });
  }

  void _dismiss() async {
    if (!mounted) return;
    await _controller.reverse();
    widget.onDismiss();
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Color _getPrimaryColor() {
    switch (widget.type) {
      case InAppAlertType.roster:
        return const Color(0xFF6366F1); // Indigo
      case InAppAlertType.penalty:
        return AppColors.danger;
      case InAppAlertType.employee:
        return AppColors.primary;
      case InAppAlertType.adjustment:
        return const Color(0xFF10B981); // Emerald
      case InAppAlertType.success:
        return AppColors.success;
      case InAppAlertType.warning:
        return AppColors.warning;
      case InAppAlertType.danger:
        return AppColors.danger;
      case InAppAlertType.info:
      default:
        return AppColors.primary;
    }
  }

  IconData _getIcon() {
    switch (widget.type) {
      case InAppAlertType.roster:
        return Icons.calendar_month_rounded;
      case InAppAlertType.penalty:
        return Icons.warning_amber_rounded;
      case InAppAlertType.employee:
        return Icons.badge_rounded;
      case InAppAlertType.adjustment:
        return Icons.monetization_on_rounded;
      case InAppAlertType.success:
        return Icons.check_circle_rounded;
      case InAppAlertType.warning:
        return Icons.info_outline_rounded;
      case InAppAlertType.danger:
        return Icons.error_outline_rounded;
      case InAppAlertType.info:
      default:
        return Icons.notifications_active_rounded;
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final color = _getPrimaryColor();
    final topPadding = MediaQuery.of(context).padding.top + 8;

    return Positioned(
      top: topPadding,
      left: 14,
      right: 14,
      child: SlideTransition(
        position: _slideAnim,
        child: FadeTransition(
          opacity: _fadeAnim,
          child: Material(
            color: Colors.transparent,
            child: InkWell(
              onTap: widget.onTap,
              borderRadius: BorderRadius.circular(18),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
                decoration: BoxDecoration(
                  color: isDark ? const Color(0xFF1E293B) : Colors.white,
                  borderRadius: BorderRadius.circular(18),
                  border: Border.all(
                    color: color.withValues(alpha: 0.35),
                    width: 1.5,
                  ),
                  boxShadow: [
                    BoxShadow(
                      color: color.withValues(alpha: 0.18),
                      blurRadius: 20,
                      offset: const Offset(0, 8),
                    ),
                    BoxShadow(
                      color: Colors.black.withValues(alpha: 0.12),
                      blurRadius: 10,
                      offset: const Offset(0, 4),
                    ),
                  ],
                ),
                child: Row(
                  children: [
                    Container(
                      width: 44,
                      height: 44,
                      decoration: BoxDecoration(
                        color: color.withValues(alpha: 0.15),
                        shape: BoxShape.circle,
                      ),
                      child: Icon(_getIcon(), color: color, size: 24),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Row(
                            children: [
                              Text(
                                widget.title,
                                style: TextStyle(
                                  fontWeight: FontWeight.bold,
                                  fontSize: 14,
                                  color: isDark ? Colors.white : const Color(0xFF0F172A),
                                ),
                              ),
                              const Spacer(),
                              Text(
                                'الآن',
                                style: TextStyle(
                                  fontSize: 11,
                                  color: isDark ? Colors.grey.shade400 : const Color(0xFF94A3B8),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 3),
                          Text(
                            widget.message,
                            style: TextStyle(
                              fontSize: 12,
                              color: isDark ? Colors.grey.shade300 : const Color(0xFF475569),
                              height: 1.3,
                            ),
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ],
                      ),
                    ),
                    if (widget.actionLabel != null) ...[
                      const SizedBox(width: 6),
                      TextButton(
                        onPressed: widget.onTap,
                        style: TextButton.styleFrom(
                          backgroundColor: color.withValues(alpha: 0.15),
                          foregroundColor: color,
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                          minimumSize: Size.zero,
                          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(8),
                          ),
                        ),
                        child: Text(
                          widget.actionLabel!,
                          style: const TextStyle(
                            fontSize: 11,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                      ),
                    ],
                    const SizedBox(width: 8),
                    IconButton(
                      icon: const Icon(Icons.close_rounded, size: 18),
                      color: isDark ? Colors.grey.shade400 : const Color(0xFF94A3B8),
                      onPressed: _dismiss,
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
