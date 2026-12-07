import 'package:flutter/material.dart';
import '../../core/constants/app_colors.dart';

/// شعار وعلامة التطبيق الموحدة عبر كافة واجهات Flutter لتطابق أيقونة الأندرويد الرسمية
class PharmaBrandMark extends StatelessWidget {
  final double size;
  final bool isCircle;
  final double borderRadius;
  final double padding;
  final Color? shadowColor;
  final bool showBorder;

  const PharmaBrandMark({
    super.key,
    this.size = 80,
    this.isCircle = false,
    this.borderRadius = 22,
    this.padding = 8,
    this.shadowColor,
    this.showBorder = true,
  });

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final effectiveShadow =
        shadowColor ?? AppColors.primary.withValues(alpha: 0.18);

    final imageWidget = Image.asset(
      'assets/images/app_logo.png',
      fit: BoxFit.contain,
      errorBuilder: (_, _, _) => Icon(
        Icons.local_pharmacy_rounded,
        size: size * 0.5,
        color: AppColors.primary,
      ),
    );

    return Container(
      width: size,
      height: size,
      padding: EdgeInsets.all(padding),
      decoration: BoxDecoration(
        color: Colors.white,
        shape: isCircle ? BoxShape.circle : BoxShape.rectangle,
        borderRadius: isCircle ? null : BorderRadius.circular(borderRadius),
        border: showBorder
            ? Border.all(
                color: isDark
                    ? AppColors.darkBorder
                    : const Color(0xFFE2E8F0),
                width: 1.5,
              )
            : null,
        boxShadow: [
          BoxShadow(
            color: effectiveShadow,
            blurRadius: 20,
            offset: const Offset(0, 6),
          ),
        ],
      ),
      child: isCircle
          ? ClipOval(child: imageWidget)
          : ClipRRect(
              borderRadius: BorderRadius.circular(
                (borderRadius - 4).clamp(6.0, borderRadius),
              ),
              child: imageWidget,
            ),
    );
  }
}
