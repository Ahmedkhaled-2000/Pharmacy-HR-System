import 'package:flutter/material.dart';
import '../../../core/constants/app_colors.dart';
import '../../../data/models/permission_model.dart';

class ModernBottomBar extends StatelessWidget {
  final int currentIndex;
  final ValueChanged<int> onIndexChanged;
  final PermissionModel permissions;
  final String displayMode;
  final Map<String, String> screenBlockModes;

  const ModernBottomBar({
    super.key,
    required this.currentIndex,
    required this.onIndexChanged,
    this.permissions = const PermissionModel(),
    this.displayMode = 'hidden',
    this.screenBlockModes = const {},
  });

  bool _isAllowed(int index) {
    switch (index) {
      case 0:
        return true;
      case 1:
        return permissions.canViewShifts;
      case 2:
        return permissions.hasAnyRequestAccess;
      case 3:
        return permissions.canViewSalary;
      case 4:
        return permissions.canViewProfile;
      default:
        return true;
    }
  }

  bool _isLockedVisible(String permKey) {
    final m = screenBlockModes[permKey]?.trim().toLowerCase();
    if (m == 'locked') return true;
    if (m == 'stealth' || m == 'hidden') return false;
    return displayMode == 'locked';
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final allTabs = <({int index, String permKey, String label, IconData icon})>[
      (index: 0, permKey: 'canViewDashboard', label: 'الرئيسية', icon: Icons.dashboard_rounded),
      (index: 1, permKey: 'canViewShifts', label: 'سجل البصمات', icon: Icons.fingerprint_rounded),
      (index: 2, permKey: 'canAccessRequestsHub', label: 'الطلبات', icon: Icons.inbox_rounded),
      (index: 3, permKey: 'canViewSalary', label: 'الرواتب', icon: Icons.payments_rounded),
      (index: 4, permKey: 'canViewProfile', label: 'الملف', icon: Icons.person_rounded),
    ];
    final visibleTabs = allTabs
        .where((t) => _isAllowed(t.index) || _isLockedVisible(t.permKey))
        .toList();

    return SafeArea(
      top: false,
      child: Container(
        margin: const EdgeInsets.fromLTRB(12, 0, 12, 8),
        height: 64,
        decoration: BoxDecoration(
          color: Theme.of(context).cardTheme.color ??
              (isDark ? AppColors.darkSurface : Colors.white),
          borderRadius: BorderRadius.circular(24),
          border: Border.all(
            color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
            width: 1.2,
          ),
          boxShadow: [
            BoxShadow(
              color: isDark
                  ? Colors.black.withValues(alpha: 0.35)
                  : const Color(0xFF0F172A).withValues(alpha: 0.08),
              blurRadius: 18,
              offset: const Offset(0, 6),
            ),
          ],
        ),
        child: Row(
          children: visibleTabs
              .map(
                (t) => Expanded(
                  child: _buildNavItem(
                    context,
                    t.index,
                    t.label,
                    _isAllowed(t.index) ? t.icon : Icons.lock_outline_rounded,
                    isLocked: !_isAllowed(t.index),
                  ),
                ),
              )
              .toList(),
        ),
      ),
    );
  }

  Widget _buildNavItem(
    BuildContext context,
    int index,
    String label,
    IconData icon, {
    bool isLocked = false,
  }) {
    final isSelected = currentIndex == index;
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final itemColor = isLocked
        ? const Color(0xFF94A3B8)
        : (isSelected
            ? AppColors.primary
            : (isDark ? Colors.grey.shade400 : const Color(0xFF64748B)));

    return GestureDetector(
      onTap: () => onIndexChanged(index),
      behavior: HitTestBehavior.opaque,
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 200),
        padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 6),
        decoration: BoxDecoration(
          color: isSelected && !isLocked
              ? AppColors.primary.withValues(alpha: isDark ? 0.2 : 0.12)
              : Colors.transparent,
          borderRadius: BorderRadius.circular(16),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 20, color: itemColor),
            const SizedBox(height: 2),
            FittedBox(
              fit: BoxFit.scaleDown,
              child: Text(
                label,
                maxLines: 1,
                style: TextStyle(
                  fontSize: 10.5,
                  fontWeight: isSelected ? FontWeight.bold : FontWeight.w500,
                  color: itemColor,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
