import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:cached_network_image/cached_network_image.dart';

import '../../../core/constants/app_colors.dart';
import '../../../core/services/mobile_permission_service.dart';
import '../../../data/models/user_model.dart';
import '../../providers/outstock/outstock_workspace_provider.dart';
import '../../screens/workspace/workspace_selection_screen.dart';
import '../permission_gate.dart';

class EnterpriseDrawer extends ConsumerWidget {
  final UserModel user;
  final String activeTab;
  final ValueChanged<String> onTabSelected;
  final VoidCallback onLogout;
  final Map<String, dynamic>? orgSettings;

  const EnterpriseDrawer({
    super.key,
    required this.user,
    required this.activeTab,
    required this.onTabSelected,
    required this.onLogout,
    this.orgSettings,
  });

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final workspaceState = ref.watch(outstockWorkspaceProvider);
    final u = user.unifiedAccess;
    final bool isCustomUnifiedEnabled =
        u != null &&
        (u['isEnabled'] == true || u['isEnabled']?.toString() == 'true');
    final bool canShowWorkspaceSwitcher =
        isCustomUnifiedEnabled && workspaceState.availableWorkspaces.length > 1;

    return Drawer(
      backgroundColor:
          Theme.of(context).cardTheme.color ??
          (isDark ? AppColors.darkSurface : Colors.white),
      child: Column(
        children: [
          // رأس القائمة الفخم مع هوية الموظف
          Container(
            padding: const EdgeInsets.only(
              top: 50,
              bottom: 20,
              left: 16,
              right: 16,
            ),
            decoration: BoxDecoration(
              gradient: LinearGradient(
                colors: [
                  AppColors.primary.withValues(alpha: isDark ? 0.25 : 0.15),
                  AppColors.accentCyan.withValues(alpha: isDark ? 0.08 : 0.05),
                ],
                begin: Alignment.topRight,
                end: Alignment.bottomLeft,
              ),
              border: Border(
                bottom: BorderSide(
                  color: isDark
                      ? AppColors.darkBorder
                      : const Color(0xFFE2E8F0),
                ),
              ),
            ),
            child: Row(
              children: [
                Container(
                  width: 52,
                  height: 52,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    border: Border.all(color: AppColors.primary, width: 2),
                  ),
                  child: ClipOval(
                    child:
                        (user.fullPhotoUrl != null &&
                            user.fullPhotoUrl!.isNotEmpty)
                        ? CachedNetworkImage(
                            imageUrl: user.fullPhotoUrl!,
                            fit: BoxFit.cover,
                            placeholder: (_, _) => CircleAvatar(
                              backgroundColor: AppColors.primary,
                              child: Text(
                                user.name.isNotEmpty ? user.name[0] : 'أ',
                                style: const TextStyle(
                                  color: Colors.white,
                                  fontSize: 20,
                                  fontWeight: FontWeight.bold,
                                ),
                              ),
                            ),
                            errorWidget: (_, _, _) => CircleAvatar(
                              backgroundColor: AppColors.primary,
                              child: Text(
                                user.name.isNotEmpty ? user.name[0] : 'أ',
                                style: const TextStyle(
                                  color: Colors.white,
                                  fontSize: 20,
                                  fontWeight: FontWeight.bold,
                                ),
                              ),
                            ),
                          )
                        : CircleAvatar(
                            backgroundColor: AppColors.primary,
                            child: Text(
                              user.name.isNotEmpty ? user.name[0] : 'أ',
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 20,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          ),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        user.name,
                        style: TextStyle(
                          fontSize: 15,
                          fontWeight: FontWeight.bold,
                          color: isDark
                              ? Colors.white
                              : const Color(0xFF0F172A),
                        ),
                        overflow: TextOverflow.ellipsis,
                      ),
                      const SizedBox(height: 4),
                      Text(
                        '${user.jobTitle} • كود: ${user.code}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 11,
                          color: isDark
                              ? Colors.grey.shade400
                              : const Color(0xFF64748B),
                        ),
                      ),
                    ],
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 4,
                  ),
                  decoration: BoxDecoration(
                    color: AppColors.primaryDark,
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Text(
                    '${user.annualLeaveBalance}د',
                    style: const TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.bold,
                      color: Colors.white,
                    ),
                  ),
                ),
              ],
            ),
          ),

          // عناصر القائمة المصنفة
          Expanded(
            child: ListView(
              padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 8),
              children: [
                if (canShowWorkspaceSwitcher) ...[
                  _buildSectionHeader(context, 'الأنظمة ومسارات العمل'),
                  ListTile(
                    dense: true,
                    leading: Container(
                      padding: const EdgeInsets.all(6),
                      decoration: BoxDecoration(
                        color: AppColors.primary.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: const Icon(
                        Icons.swap_horiz_rounded,
                        color: AppColors.primary,
                        size: 20,
                      ),
                    ),
                    title: const Text(
                      'تبديل مسار العمل / مساحات العمل 🔄',
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 13,
                        color: AppColors.primary,
                      ),
                    ),
                    subtitle: const Text(
                      'التبديل بين إدارة المشتريات، الصيدلية، وبوابتي الشخصية',
                      style: TextStyle(fontSize: 10.5),
                    ),
                    onTap: () {
                      Navigator.of(context).pop();
                      Navigator.of(context).push(
                        MaterialPageRoute(
                          builder: (_) => const WorkspaceSelectionScreen(
                            isStandaloneModal: true,
                          ),
                        ),
                      );
                    },
                  ),
                  const SizedBox(height: 6),
                ],
                _buildSectionHeader(context, 'الرئيسية والدوام'),
                _buildDrawerItem(
                  context,
                  'dashboard',
                  'لوحة التحكم والمؤشرات',
                  Icons.dashboard_rounded,
                ),
                PermissionGate(
                  permission: 'canViewShifts',
                  permissions: user.permissions,
                  child: _buildDrawerItem(
                    context,
                    'shifts',
                    'سجل البصمات وتفاصيل الدوام',
                    Icons.access_time_filled,
                  ),
                ),
                PermissionGate(
                  permission: 'canViewRoster',
                  permissions: user.permissions,
                  child: _buildDrawerItem(
                    context,
                    'roster',
                    'الجدول الشهري لورديات الفروع',
                    Icons.calendar_month_rounded,
                  ),
                ),
                PermissionGate(
                  permission: 'canManualShift',
                  permissions: user.permissions,
                  child: _buildDrawerItem(
                    context,
                    'shift-adjustment',
                    'تسجيل وردية يدوية وتوثيق الدوام',
                    Icons.edit_calendar_rounded,
                  ),
                ),
                if (user.permissions.canLivePunch ||
                    user.permissions.canEnrollBiometric)
                  _buildDrawerItem(
                    context,
                    'biometric',
                    'البصمة الإلكترونية (بصمة الوجه)',
                    Icons.face_rounded,
                  )
                else if (user.mobileDisplayMode == 'locked')
                  _buildDrawerItem(
                    context,
                    'biometric',
                    'البصمة الإلكترونية (بصمة الوجه)',
                    Icons.face_rounded,
                    forceDenied: true,
                  ),
                if (user.permissions.canAccessKiosk)
                  _buildDrawerItem(
                    context,
                    'kiosk',
                    'كشك البصمة والدوام الذكي (Kiosk)',
                    Icons.desktop_windows_rounded,
                  ),

                Divider(
                  height: 24,
                  color: isDark
                      ? AppColors.darkBorder
                      : const Color(0xFFE2E8F0),
                ),
                _buildSectionHeader(context, 'الخدمات والطلبات'),
                _buildGuardedDrawerItem(
                  context,
                  allowed: user.permissions.hasAnyRequestAccess,
                  tabId: 'requests',
                  title: 'مركز الطلبات الشامل',
                  icon: Icons.inbox_rounded,
                ),
                PermissionGate(
                  permission: 'canApplyLeave',
                  permissions: user.permissions,
                  child: _buildDrawerItem(
                    context,
                    'leaves',
                    'تقديم ومتابعة الإجازات (21 يوم)',
                    Icons.beach_access_rounded,
                  ),
                ),
                PermissionGate(
                  permission: 'canApplyPermission',
                  permissions: user.permissions,
                  child: _buildDrawerItem(
                    context,
                    'permissions',
                    'أذونات الاستئذان وساعات الخروج',
                    Icons.exit_to_app_rounded,
                  ),
                ),
                PermissionGate(
                  permission: 'canApplyLoan',
                  permissions: user.permissions,
                  child: _buildDrawerItem(
                    context,
                    'loans',
                    'سلف مالية ومشتريات علاج آجل',
                    Icons.payments_rounded,
                  ),
                ),
                PermissionGate(
                  permission: 'canApplySwap',
                  permissions: user.permissions,
                  child: _buildDrawerItem(
                    context,
                    'swaps',
                    'طلبات تبديل ونقل الورديات',
                    Icons.swap_horiz_rounded,
                  ),
                ),
                PermissionGate(
                  permission: 'canApplyResignation',
                  permissions: user.permissions,
                  child: _buildDrawerItem(
                    context,
                    'resignations',
                    'طلب استقالة وإخلاء طرف',
                    Icons.assignment_return_rounded,
                  ),
                ),

                Divider(
                  height: 24,
                  color: isDark
                      ? AppColors.darkBorder
                      : const Color(0xFFE2E8F0),
                ),
                _buildSectionHeader(context, 'الرواتب والمالية'),
                PermissionGate(
                  permission: 'canViewSalary',
                  permissions: user.permissions,
                  child: _buildDrawerItem(
                    context,
                    'salary',
                    'كشف الراتب ومسير الأجور',
                    Icons.monetization_on_rounded,
                  ),
                ),
                PermissionGate(
                  permission: 'canViewAdjustments',
                  permissions: user.permissions,
                  child: _buildDrawerItem(
                    context,
                    'adjustments',
                    'سجل المكافآت والخصومات',
                    Icons.receipt_long_rounded,
                  ),
                ),
                _buildGuardedDrawerItem(
                  context,
                  allowed: user.permissions.canViewBylaws,
                  tabId: 'penalties',
                  title: 'سجل الجزاءات والمخالفات',
                  icon: Icons.gavel_rounded,
                ),

                Divider(
                  height: 24,
                  color: isDark
                      ? AppColors.darkBorder
                      : const Color(0xFFE2E8F0),
                ),
                _buildSectionHeader(context, 'اللائحة والتقييمات'),
                PermissionGate(
                  permission: 'canViewBylaws',
                  permissions: user.permissions,
                  child: _buildDrawerItem(
                    context,
                    'bylaws',
                    'لائحة العمل وجدول الجزاءات',
                    Icons.gavel_rounded,
                  ),
                ),
                PermissionGate(
                  permission: 'canViewEvaluations',
                  permissions: user.permissions,
                  child: _buildDrawerItem(
                    context,
                    'evaluations',
                    'تقييمات الأداء الشهرية والشكاوى',
                    Icons.stars_rounded,
                  ),
                ),
                PermissionGate(
                  permission: 'canViewAddresses',
                  permissions: user.permissions,
                  child: _buildDrawerItem(
                    context,
                    'addresses',
                    'دليل الفروع وعناوين GPS',
                    Icons.map_rounded,
                  ),
                ),

                Divider(
                  height: 24,
                  color: isDark
                      ? AppColors.darkBorder
                      : const Color(0xFFE2E8F0),
                ),
                _buildSectionHeader(context, 'التطبيق والمظهر'),
                _buildGuardedDrawerItem(
                  context,
                  allowed: user.permissions.canViewProfile,
                  tabId: 'profile',
                  title: 'الملف الشخصي وبيانات التعاقد',
                  icon: Icons.person_rounded,
                ),
                _buildDrawerItem(
                  context,
                  'settings',
                  'إعدادات التطبيق والمظهر',
                  Icons.settings_rounded,
                ),
                _buildDrawerItem(
                  context,
                  'check_update',
                  'فحص تحديثات التطبيق 🔄',
                  Icons.system_update_alt_rounded,
                ),
              ],
            ),
          ),

          // زر تسجيل الخروج
          Padding(
            padding: const EdgeInsets.all(12),
            child: ListTile(
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(12),
              ),
              tileColor: AppColors.danger.withValues(alpha: 0.1),
              leading: const Icon(
                Icons.logout,
                color: AppColors.danger,
                size: 20,
              ),
              title: const Text(
                'تسجيل الخروج',
                style: TextStyle(
                  fontWeight: FontWeight.bold,
                  fontSize: 13,
                  color: AppColors.danger,
                ),
              ),
              onTap: onLogout,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildSectionHeader(BuildContext context, String title) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Padding(
      padding: const EdgeInsets.only(right: 12, top: 4, bottom: 6),
      child: Text(
        title,
        style: TextStyle(
          fontSize: 10.5,
          fontWeight: FontWeight.w800,
          color: isDark ? Colors.grey.shade400 : const Color(0xFF64748B),
          letterSpacing: 0.5,
        ),
      ),
    );
  }

  Widget _buildGuardedDrawerItem(
    BuildContext context, {
    required bool allowed,
    required String tabId,
    required String title,
    required IconData icon,
  }) {
    final bool stealth =
        MobilePermissionService.isStealthMode(orgSettings) ||
        user.mobileDisplayMode == 'stealth';
    if (!allowed && stealth) {
      return const SizedBox.shrink();
    }
    return _buildDrawerItem(
      context,
      tabId,
      title,
      icon,
      forceDenied: !allowed,
    );
  }

  Widget _buildDrawerItem(
    BuildContext context,
    String tabId,
    String title,
    IconData icon, {
    bool forceDenied = false,
  }) {
    final bool canService =
        orgSettings == null ||
        MobilePermissionService.canAccess(
          tabId,
          user: user,
          orgSettings: orgSettings,
        );
    final bool isAllowed = !forceDenied && canService;
    final bool stealth =
        MobilePermissionService.isStealthMode(orgSettings) ||
        user.mobileDisplayMode == 'stealth';
    if (!isAllowed && stealth) {
      return const SizedBox.shrink();
    }
    final isSelected = activeTab == tabId;
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return ListTile(
      dense: true,
      visualDensity: const VisualDensity(horizontal: 0, vertical: -1.5),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      selected: isSelected,
      selectedTileColor: AppColors.primary.withValues(
        alpha: isDark ? 0.18 : 0.12,
      ),
      leading: Icon(
        icon,
        size: 19,
        color: !isAllowed
            ? const Color(0xFF94A3B8)
            : isSelected
            ? AppColors.primary
            : (isDark ? Colors.grey.shade400 : const Color(0xFF64748B)),
      ),
      title: Text(
        title,
        style: TextStyle(
          fontSize: 12.5,
          fontWeight: isSelected ? FontWeight.bold : FontWeight.w500,
          color: !isAllowed
              ? const Color(0xFF94A3B8)
              : isSelected
              ? AppColors.primary
              : (isDark ? Colors.white70 : const Color(0xFF334155)),
        ),
      ),
      trailing: !isAllowed
          ? const Icon(Icons.lock_rounded, size: 14, color: Color(0xFFEF4444))
          : null,
      onTap: () => onTabSelected(tabId),
    );
  }
}
