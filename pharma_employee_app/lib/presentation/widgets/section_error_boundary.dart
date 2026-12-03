import 'package:flutter/material.dart';

import '../../core/constants/app_colors.dart';

/// 🛡️ حاجز وعازل أخطاء الودجات الفرعية والبطاقات (Section-Level Error Boundary)
/// يمنع انتشار أي خطأ فرعي في بناء الواجهة إلى كامل الشاشة ويحافظ على استمرارية التطبيق
class SectionErrorBoundary extends StatefulWidget {
  final Widget child;
  final String sectionName;
  final VoidCallback? onRetry;

  const SectionErrorBoundary({
    super.key,
    required this.child,
    this.sectionName = 'القسم',
    this.onRetry,
  });

  @override
  State<SectionErrorBoundary> createState() => _SectionErrorBoundaryState();
}

class _SectionErrorBoundaryState extends State<SectionErrorBoundary> {
  bool _hasError = false;
  String? _errorMessage;

  void catchError(Object error, [StackTrace? stackTrace]) {
    setState(() {
      _hasError = true;
      _errorMessage = error.toString();
    });
  }

  void _resetError() {
    setState(() {
      _hasError = false;
      _errorMessage = null;
    });
    widget.onRetry?.call();
  }

  @override
  Widget build(BuildContext context) {
    if (_hasError) {
      final isDark = Theme.of(context).brightness == Brightness.dark;
      return Container(
        margin: const EdgeInsets.symmetric(vertical: 8, horizontal: 12),
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: isDark ? const Color(0xFF1E293B) : const Color(0xFFFEF2F2),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(
            color: const Color(0xFFEF4444).withValues(alpha: 0.3),
            width: 1,
          ),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              children: [
                Container(
                  padding: const EdgeInsets.all(6),
                  decoration: BoxDecoration(
                    color: const Color(0xFFEF4444).withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: const Icon(
                    Icons.warning_amber_rounded,
                    color: Color(0xFFEF4444),
                    size: 20,
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'تعذر عرض تفاصيل ${widget.sectionName} حالياً',
                        style: TextStyle(
                          fontSize: 12.5,
                          fontWeight: FontWeight.bold,
                          color: isDark
                              ? Colors.white
                              : const Color(0xFF991B1B),
                        ),
                      ),
                      if (_errorMessage != null) ...[
                        const SizedBox(height: 2),
                        Text(
                          _errorMessage!,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 10,
                            color: isDark
                                ? Colors.white54
                                : const Color(0xFFB91C1C),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                TextButton.icon(
                  onPressed: _resetError,
                  icon: const Icon(Icons.refresh_rounded, size: 15),
                  label: const Text(
                    'إعادة المحاولة',
                    style: TextStyle(fontSize: 12),
                  ),
                  style: TextButton.styleFrom(
                    foregroundColor: AppColors.primary,
                  ),
                ),
              ],
            ),
          ],
        ),
      );
    }

    return widget.child;
  }
}
