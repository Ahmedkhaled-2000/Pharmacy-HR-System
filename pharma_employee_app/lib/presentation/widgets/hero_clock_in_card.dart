import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../../core/constants/app_colors.dart';
import '../../data/models/branch_model.dart';
import '../../data/models/permission_model.dart';

class HeroClockInCard extends StatelessWidget {
  final bool isShiftActive;
  final bool isOnBreak;
  final bool isOffline;
  final String activeElapsedStr;
  final ValueListenable<String>? activeElapsedNotifier;
  final PermissionModel permissions;
  final String displayMode;
  final Map<String, String> screenBlockModes;
  final bool isMultiBranch;
  final List<BranchModel> activeBranches;
  final String selectedBranchId;
  final ValueChanged<String>? onBranchChanged;
  final VoidCallback? onClockIn;
  final VoidCallback? onClockOut;
  final VoidCallback? onTakeBreak;
  final VoidCallback? onOpenBiometrics;
  final VoidCallback? onLockedClockIn;
  final VoidCallback? onLockedKiosk;
  final bool canAccessKiosk;

  const HeroClockInCard({
    super.key,
    required this.isShiftActive,
    this.isOnBreak = false,
    this.isOffline = false,
    this.activeElapsedStr = '00:00:00',
    this.activeElapsedNotifier,
    required this.permissions,
    this.displayMode = 'hidden',
    this.screenBlockModes = const {},
    required this.isMultiBranch,
    required this.activeBranches,
    required this.selectedBranchId,
    this.onBranchChanged,
    this.onClockIn,
    this.onClockOut,
    this.onTakeBreak,
    this.onOpenBiometrics,
    this.onLockedClockIn,
    this.onLockedKiosk,
    this.canAccessKiosk = true,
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

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color:
            Theme.of(context).cardTheme.color ??
            (isDark ? AppColors.darkSurface : Colors.white),
        borderRadius: BorderRadius.circular(24),
        border: Border.all(
          color: isShiftActive
              ? AppColors.primary.withValues(alpha: 0.5)
              : (isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0)),
          width: 1.3,
        ),
        boxShadow: [
          BoxShadow(
            color: isShiftActive
                ? AppColors.primary.withValues(alpha: 0.12)
                : (isDark
                      ? Colors.black.withValues(alpha: 0.15)
                      : const Color(0xFF0F172A).withValues(alpha: 0.04)),
            blurRadius: 18,
            offset: const Offset(0, 8),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // Header Status
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Row(
                  children: [
                    Icon(
                      Icons.access_time_filled,
                      size: 19,
                      color: isShiftActive
                          ? AppColors.primary
                          : AppColors.warning,
                    ),
                    const SizedBox(width: 8),
                    Flexible(
                      child: Text(
                        'حالة الوردية والدوام',
                        style: TextStyle(
                          fontWeight: FontWeight.bold,
                          fontSize: 13.5,
                          color: isDark
                              ? Colors.white
                              : const Color(0xFF0F172A),
                        ),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ],
                ),
              ),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (isShiftActive && isOffline) ...[
                    Container(
                      margin: const EdgeInsets.only(left: 6),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 7,
                        vertical: 3,
                      ),
                      decoration: BoxDecoration(
                        color: const Color(0xFFFEF3C7),
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: const Color(0xFFFDE68A)),
                      ),
                      child: const Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(
                            Icons.shield_outlined,
                            size: 12,
                            color: Color(0xFFD97706),
                          ),
                          SizedBox(width: 4),
                          Text(
                            'حفظ محلي مؤمن',
                            style: TextStyle(
                              fontSize: 9.5,
                              fontWeight: FontWeight.bold,
                              color: Color(0xFFB45309),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 4,
                    ),
                    decoration: BoxDecoration(
                      color: isShiftActive
                          ? AppColors.primary.withValues(alpha: 0.15)
                          : (isDark
                                ? Colors.grey.withValues(alpha: 0.15)
                                : const Color(0xFFF1F5F9)),
                      borderRadius: BorderRadius.circular(20),
                      border: Border.all(
                        color: isShiftActive
                            ? AppColors.primary.withValues(alpha: 0.3)
                            : (isDark
                                  ? Colors.transparent
                                  : const Color(0xFFE2E8F0)),
                      ),
                    ),
                    child: Text(
                      isShiftActive
                          ? (isOnBreak ? 'استراحة بريك ☕' : 'على رأس العمل 🟢')
                          : 'خارج الوردية ⚪',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.bold,
                        color: isShiftActive
                            ? (isOnBreak
                                  ? AppColors.warning
                                  : AppColors.primary)
                            : (isDark ? Colors.grey : const Color(0xFF64748B)),
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),

          const SizedBox(height: 14),

          // Message / Subtitle
          activeElapsedNotifier != null
              ? ValueListenableBuilder<String>(
                  valueListenable: activeElapsedNotifier!,
                  builder: (context, elapsed, _) {
                    return Text(
                      isShiftActive
                          ? (isOnBreak
                                ? 'أنت الآن في فترة استراحة (بريك) مؤقتة — الوقت المنقضي: $elapsed'
                                : 'مدة الوردية الحالية: $elapsed')
                          : 'لبدء وردية عملك وتوثيق الحضور، يرجى التوجه لمنظومة البصمة الإلكترونية الذكية للوجه.',
                      style: TextStyle(
                        fontSize: 12.5,
                        color: isShiftActive
                            ? (isDark
                                  ? Colors.white70
                                  : const Color(0xFF334155))
                            : (isDark ? Colors.grey : const Color(0xFF64748B)),
                        fontWeight: isShiftActive
                            ? FontWeight.bold
                            : FontWeight.normal,
                        height: 1.4,
                      ),
                    );
                  },
                )
              : Text(
                  isShiftActive
                      ? (isOnBreak
                            ? 'أنت الآن في فترة استراحة (بريك) مؤقتة — الوقت المنقضي: $activeElapsedStr'
                            : 'مدة الوردية الحالية: $activeElapsedStr')
                      : 'لبدء وردية عملك وتوثيق الحضور، يرجى التوجه لمنظومة البصمة الإلكترونية الذكية للوجه.',
                  style: TextStyle(
                    fontSize: 12.5,
                    color: isShiftActive
                        ? (isDark ? Colors.white70 : const Color(0xFF334155))
                        : (isDark ? Colors.grey : const Color(0xFF64748B)),
                    fontWeight: isShiftActive
                        ? FontWeight.bold
                        : FontWeight.normal,
                    height: 1.4,
                  ),
                ),

          const SizedBox(height: 14),

          // If shift is NOT active: Enforce canStartEnd & canAccessKiosk RBAC independently with per-permission block modes
          if (!isShiftActive) ...[
            if (permissions.canStartEnd && onClockIn != null)
              SizedBox(
                width: double.infinity,
                height: 48,
                child: ElevatedButton.icon(
                  onPressed: onClockIn,
                  icon: const Icon(
                    Icons.play_circle_filled_rounded,
                    size: 20,
                    color: Colors.white,
                  ),
                  label: const Text(
                    'بدء الوردية وتوثيق الحضور 🟢',
                    style: TextStyle(
                      fontWeight: FontWeight.bold,
                      fontSize: 13,
                      color: Colors.white,
                    ),
                  ),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppColors.primary,
                    foregroundColor: Colors.white,
                    elevation: 2,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                ),
              )
            else if (!permissions.canStartEnd && _isLockedVisible('canStartEnd'))
              InkWell(
                onTap: onLockedClockIn,
                borderRadius: BorderRadius.circular(14),
                child: Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                  decoration: BoxDecoration(
                    color: isDark ? Colors.white.withValues(alpha: 0.05) : const Color(0xFFF1F5F9),
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(
                      color: isDark ? AppColors.darkBorder : const Color(0xFFCBD5E1),
                    ),
                  ),
                  child: const Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Icon(Icons.lock_outline_rounded, size: 18, color: Color(0xFF64748B)),
                      SizedBox(width: 8),
                      Flexible(
                        child: Text(
                          'تسجيل الحضور عبر الهاتف مقيد من الإدارة العليا 🔒',
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.bold,
                            color: Color(0xFF64748B),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            if (canAccessKiosk && permissions.canAccessKiosk && onOpenBiometrics != null) ...[
              if ((permissions.canStartEnd && onClockIn != null) ||
                  (!permissions.canStartEnd && _isLockedVisible('canStartEnd')))
                const SizedBox(height: 10),
              SizedBox(
                width: double.infinity,
                height: 48,
                child: OutlinedButton.icon(
                  onPressed: onOpenBiometrics,
                  icon: const Icon(
                    Icons.face_retouching_natural_rounded,
                    size: 21,
                    color: Color(0xFF0F766E),
                  ),
                  label: const Text(
                    'تسجيل الحضور ببصمة الوجه (كشك البصمة) 📸',
                    style: TextStyle(
                      fontWeight: FontWeight.w800,
                      fontSize: 13,
                      color: Color(0xFF0F766E),
                    ),
                  ),
                  style: OutlinedButton.styleFrom(
                    backgroundColor: isDark
                        ? const Color(0xFF0F766E).withValues(alpha: 0.16)
                        : const Color(0xFFF0FDFA),
                    side: const BorderSide(color: Color(0xFF14B8A6), width: 1.4),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                ),
              ),
            ] else if (!(canAccessKiosk && permissions.canAccessKiosk) &&
                _isLockedVisible('canAccessKiosk')) ...[
              if ((permissions.canStartEnd && onClockIn != null) ||
                  (!permissions.canStartEnd && _isLockedVisible('canStartEnd')))
                const SizedBox(height: 10),
              InkWell(
                onTap: onLockedKiosk,
                borderRadius: BorderRadius.circular(14),
                child: Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                  decoration: BoxDecoration(
                    color: isDark ? Colors.white.withValues(alpha: 0.05) : const Color(0xFFF8FAFC),
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(
                      color: isDark ? AppColors.darkBorder : const Color(0xFFCBD5E1),
                    ),
                  ),
                  child: const Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Icon(Icons.lock_outline_rounded, size: 17, color: Color(0xFF64748B)),
                      SizedBox(width: 8),
                      Flexible(
                        child: Text(
                          'كشك البصمة ببصمة الوجه مقيد من الإدارة العليا 🔒',
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.bold,
                            color: Color(0xFF64748B),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ],

          // If shift IS active: Show Break and End Shift buttons only when canStartEnd is enabled!
          if (isShiftActive && permissions.canStartEnd) ...[
            Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: onTakeBreak,
                    style: OutlinedButton.styleFrom(
                      padding: const EdgeInsets.symmetric(vertical: 11),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                      side: BorderSide(
                        color: isDark
                            ? AppColors.darkBorder
                            : const Color(0xFFCBD5E1),
                      ),
                    ),
                    icon: Icon(
                      isOnBreak
                          ? Icons.play_arrow_rounded
                          : Icons.coffee_rounded,
                      size: 16,
                      color: isOnBreak ? AppColors.primary : AppColors.warning,
                    ),
                    label: Text(
                      isOnBreak ? 'استئناف العمل' : 'استراحة بريك',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.bold,
                        color: isDark ? Colors.white : const Color(0xFF0F172A),
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: FilledButton.icon(
                    onPressed: isOnBreak ? null : onClockOut,
                    style: FilledButton.styleFrom(
                      backgroundColor: AppColors.danger,
                      disabledBackgroundColor: isDark
                          ? Colors.grey.shade800
                          : const Color(0xFFE2E8F0),
                      foregroundColor: Colors.white,
                      disabledForegroundColor: isDark
                          ? Colors.grey.shade500
                          : const Color(0xFF94A3B8),
                      padding: const EdgeInsets.symmetric(vertical: 11),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                    ),
                    icon: Icon(
                      isOnBreak
                          ? Icons.lock_outline_rounded
                          : Icons.stop_rounded,
                      size: 16,
                    ),
                    label: Text(
                      isOnBreak ? 'إنهاء (مغلق بالبريك)' : 'إنهاء الوردية',
                      style: const TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                  ),
                ),
              ],
            ),
            if (isOnBreak) ...[
              const SizedBox(height: 8),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 6,
                ),
                decoration: BoxDecoration(
                  color: AppColors.warning.withValues(
                    alpha: isDark ? 0.15 : 0.08,
                  ),
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(
                    color: AppColors.warning.withValues(alpha: 0.3),
                    width: 1,
                  ),
                ),
                child: const Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Icon(
                      Icons.info_outline_rounded,
                      size: 14,
                      color: AppColors.warning,
                    ),
                    SizedBox(width: 6),
                    Text(
                      'يرجى استئناف العمل أولاً قبل تسجيل الانصراف ☕🔒',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w600,
                        color: AppColors.warning,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ],
          if (isShiftActive && !permissions.canStartEnd && displayMode == 'locked') ...[
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
              decoration: BoxDecoration(
                color: isDark ? Colors.white.withValues(alpha: 0.05) : const Color(0xFFF1F5F9),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(
                  color: isDark ? AppColors.darkBorder : const Color(0xFFCBD5E1),
                ),
              ),
              child: const Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Icon(Icons.lock_outline_rounded, size: 16, color: Color(0xFF64748B)),
                  SizedBox(width: 8),
                  Flexible(
                    child: Text(
                      'أزرار البريك والانصراف المباشر مقيدة من الإدارة 🔒',
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.bold,
                        color: Color(0xFF64748B),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}
