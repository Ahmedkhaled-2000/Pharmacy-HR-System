import 'package:flutter/material.dart';
import '../../core/constants/app_colors.dart';
import '../../data/models/permission_model.dart';

class BentoActionGrid extends StatelessWidget {
  final PermissionModel permissions;
  final String displayMode;
  final Map<String, String> screenBlockModes;
  final VoidCallback? onApplyLeave;
  final VoidCallback? onApplySwap;
  final VoidCallback? onApplyLoan;
  final VoidCallback? onMissedPunch;
  final VoidCallback? onViewSalary;
  final VoidCallback? onViewBylaws;

  const BentoActionGrid({
    super.key,
    required this.permissions,
    this.displayMode = 'hidden',
    this.screenBlockModes = const {},
    this.onApplyLeave,
    this.onApplySwap,
    this.onApplyLoan,
    this.onMissedPunch,
    this.onViewSalary,
    this.onViewBylaws,
  });

  bool _isLockedVisible(String permKey) {
    final m = screenBlockModes[permKey]?.trim().toLowerCase();
    if (m == 'locked') return true;
    if (m == 'stealth' || m == 'hidden') return false;
    return displayMode == 'locked';
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final visibleCards = <Widget>[];

    void addCard({
      required bool allowed,
      required String permKey,
      required String title,
      required String subtitle,
      required IconData icon,
      required Color color,
      required VoidCallback? onTap,
    }) {
      if (!allowed && !_isLockedVisible(permKey)) return;
      visibleCards.add(
        _buildBentoCard(
          context,
          title: title,
          subtitle: allowed ? subtitle : 'مقيد من الإدارة 🔒',
          icon: icon,
          color: color,
          isLocked: !allowed,
          onTap: onTap,
        ),
      );
    }

    addCard(
      allowed: permissions.canApplyLeave,
      permKey: 'canApplyLeave',
      title: 'طلب إجازة',
      subtitle: 'سنوية / مرضية',
      icon: Icons.beach_access,
      color: AppColors.primary,
      onTap: onApplyLeave,
    );
    addCard(
      allowed: permissions.canApplySwap,
      permKey: 'canApplySwap',
      title: 'تبديل شيفت',
      subtitle: 'مع زملاء الفرع',
      icon: Icons.swap_horiz,
      color: AppColors.accentCyan,
      onTap: onApplySwap,
    );
    addCard(
      allowed: permissions.canApplyLoan,
      permKey: 'canApplyLoan',
      title: 'سلفة / علاج',
      subtitle: 'نقدية أو علاج آجل',
      icon: Icons.account_balance_wallet,
      color: AppColors.eveningShift,
      onTap: onApplyLoan,
    );
    addCard(
      allowed: permissions.canViewSalary,
      permKey: 'canViewSalary',
      title: 'مفردات الراتب',
      subtitle: 'كشف المستحقات',
      icon: Icons.receipt_long,
      color: AppColors.morningShift,
      onTap: onViewSalary,
    );
    addCard(
      allowed: permissions.canManualShift,
      permKey: 'canManualShift',
      title: 'بصمة منسية',
      subtitle: 'توثيق يدوي',
      icon: Icons.history_toggle_off,
      color: AppColors.warning,
      onTap: onMissedPunch,
    );
    addCard(
      allowed: permissions.canViewBylaws,
      permKey: 'canViewBylaws',
      title: 'لائحة العمل',
      subtitle: 'الجزاءات والسياسات',
      icon: Icons.gavel,
      color: AppColors.dayOff,
      onTap: onViewBylaws,
    );

    if (visibleCards.isEmpty) return const SizedBox.shrink();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'الخدمات والطلبات السريعة',
          style: TextStyle(
            fontWeight: FontWeight.bold,
            fontSize: 13,
            color: isDark ? Colors.white : const Color(0xFF0F172A),
          ),
        ),
        const SizedBox(height: 12),
        GridView(
          gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: 2,
            crossAxisSpacing: 12,
            mainAxisSpacing: 12,
            mainAxisExtent: 124,
          ),
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          children: visibleCards,
        ),
      ],
    );
  }

  Widget _buildBentoCard(
    BuildContext context, {
    required String title,
    required String subtitle,
    required IconData icon,
    required Color color,
    bool isLocked = false,
    VoidCallback? onTap,
  }) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final effectiveColor = isLocked ? const Color(0xFF94A3B8) : color;

    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(18),
        child: Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            color: isDark ? effectiveColor.withValues(alpha: 0.1) : Colors.white,
            borderRadius: BorderRadius.circular(18),
            border: Border.all(
              color: isDark
                  ? effectiveColor.withValues(alpha: 0.28)
                  : const Color(0xFFE2E8F0),
              width: 1.2,
            ),
            boxShadow: isDark
                ? null
                : [
                    BoxShadow(
                      color: const Color(0xFF0F172A).withValues(alpha: 0.03),
                      blurRadius: 10,
                      offset: const Offset(0, 4),
                    ),
                  ],
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Container(
                    padding: const EdgeInsets.all(6),
                    decoration: BoxDecoration(
                      color: effectiveColor.withValues(alpha: isDark ? 0.2 : 0.12),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Icon(icon, color: effectiveColor, size: 18),
                  ),
                  Icon(
                    isLocked ? Icons.lock_rounded : Icons.arrow_forward_ios,
                    size: isLocked ? 14 : 11,
                    color: isLocked
                        ? const Color(0xFFEF4444)
                        : (isDark
                            ? effectiveColor.withValues(alpha: 0.6)
                            : const Color(0xFF94A3B8)),
                  ),
                ],
              ),
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontWeight: FontWeight.bold,
                      fontSize: 13,
                      color: isDark ? Colors.white : const Color(0xFF0F172A),
                    ),
                  ),
                  Text(
                    subtitle,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 10,
                      color: isDark
                          ? Colors.grey.shade400
                          : const Color(0xFF64748B),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
