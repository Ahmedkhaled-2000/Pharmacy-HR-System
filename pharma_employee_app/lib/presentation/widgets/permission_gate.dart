import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/services/mobile_permission_service.dart';
import '../../data/models/permission_model.dart';
import '../../data/models/user_model.dart';
import '../providers/auth_provider.dart';
import '../providers/employee_data_provider.dart';
import 'dialogs/access_denied_dialog.dart';

PermissionModel resolveLivePermissions(
  WidgetRef ref, {
  UserModel? fallbackUser,
}) {
  final snap = ref.watch(employeeDataProvider).snapshot;
  final authUser = ref.watch(authProvider).user;
  final user = snap?.user ?? authUser ?? fallbackUser;
  if (user == null) return const PermissionModel.restrictedFallback();
  return user.permissions;
}

class AccessDeniedScaffold extends StatelessWidget {
  final String screenTitle;
  final String? permissionKey;
  final bool showAppBar;

  const AccessDeniedScaffold({
    super.key,
    required this.screenTitle,
    this.permissionKey,
    this.showAppBar = true,
  });

  @override
  Widget build(BuildContext context) {
    final body = Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Container(
          constraints: const BoxConstraints(maxWidth: 360),
          padding: const EdgeInsets.all(22),
          decoration: BoxDecoration(
            color: const Color(0xFFFEF2F2),
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: const Color(0xFFFCA5A5), width: 1.4),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.lock_person_rounded, size: 46, color: Color(0xFFDC2626)),
              const SizedBox(height: 12),
              const Text(
                'تم تقييد الوصول لهذه الصفحة من الإدارة العليا',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.w800,
                  color: Color(0xFF991B1B),
                ),
              ),
              const SizedBox(height: 8),
              const Text(
                'صلاحية فتح هذه الشاشة ملغاة حالياً لحسابك أو لفرعك، ويُفرض التقييد مباشرة من خادم المنظومة.',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 12, color: Color(0xFF7F1D1D), height: 1.5),
              ),
              const SizedBox(height: 16),
              Wrap(
                spacing: 10,
                runSpacing: 8,
                alignment: WrapAlignment.center,
                children: [
                  OutlinedButton.icon(
                    onPressed: () => AccessDeniedDialog.showUnlockRequestSheet(
                      context,
                      screenKey: permissionKey ?? screenTitle,
                      customTitle: screenTitle,
                    ),
                    icon: const Icon(Icons.vpn_key_rounded, size: 17),
                    label: const Text('طلب إتاحة الصلاحية'),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: const Color(0xFF059669),
                      side: const BorderSide(color: Color(0xFF059669), width: 1.3),
                    ),
                  ),
                  if (Navigator.of(context).canPop())
                    ElevatedButton.icon(
                      onPressed: () => Navigator.of(context).pop(),
                      icon: const Icon(Icons.arrow_back_rounded, size: 18),
                      label: const Text('العودة للوحة الرئيسية'),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: const Color(0xFFDC2626),
                        foregroundColor: Colors.white,
                      ),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );

    if (!showAppBar) return body;
    return Scaffold(
      appBar: AppBar(title: Text(screenTitle)),
      body: body,
    );
  }
}

class PermissionGate extends StatelessWidget {
  final String permission;
  final PermissionModel permissions;
  final Widget child;
  final Widget? fallback;
  final bool showLockBadge;

  const PermissionGate({
    super.key,
    required this.permission,
    required this.permissions,
    required this.child,
    this.fallback,
    this.showLockBadge = false,
  });

  @override
  Widget build(BuildContext context) {
    final isAllowed = permissions.isPermActive(permission);

    if (isAllowed) {
      return child;
    }

    if (fallback != null) {
      return fallback!;
    }

    if (showLockBadge) {
      return Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        decoration: BoxDecoration(
          color: Colors.amber.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: Colors.amber.shade700.withValues(alpha: 0.4)),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.lock_outline, size: 16, color: Colors.amber.shade700),
            const SizedBox(width: 8),
            Text(
              'صلاحية مقيدة من الإدارة العليا',
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.bold,
                color: Colors.amber.shade800,
              ),
            ),
          ],
        ),
      );
    }

    return const SizedBox.shrink();
  }
}

/// 🛡️ غلاف حماية كامل للشاشات: يمنع عرض المحتوى أو الوصول للشاشة عند سحب الصلاحية
class PermissionScreenGuard extends StatelessWidget {
  final String permission;
  final PermissionModel permissions;
  final String screenTitle;
  final Widget child;
  final bool showAppBarIfDenied;

  const PermissionScreenGuard({
    super.key,
    required this.permission,
    required this.permissions,
    required this.child,
    this.screenTitle = 'صلاحية مقيدة',
    this.showAppBarIfDenied = true,
  });

  @override
  Widget build(BuildContext context) {
    if (permissions.isPermActive(permission)) {
      return child;
    }

    final body = Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Container(
          constraints: const BoxConstraints(maxWidth: 360),
          padding: const EdgeInsets.all(22),
          decoration: BoxDecoration(
            color: const Color(0xFFFEF2F2),
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: const Color(0xFFFCA5A5), width: 1.4),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.lock_person_rounded, size: 46, color: Color(0xFFDC2626)),
              const SizedBox(height: 12),
              const Text(
                'تم تقييد الوصول لهذه الصفحة من الإدارة العليا',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.w800,
                  color: Color(0xFF991B1B),
                ),
              ),
              const SizedBox(height: 8),
              const Text(
                'صلاحية فتح هذه الشاشة ملغاة حالياً لحسابك أو لفرعك، ويُفرض التقييد مباشرة من خادم المنظومة.',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 12, color: Color(0xFF7F1D1D), height: 1.5),
              ),
              const SizedBox(height: 16),
              Wrap(
                spacing: 10,
                runSpacing: 8,
                alignment: WrapAlignment.center,
                children: [
                  OutlinedButton.icon(
                    onPressed: () => AccessDeniedDialog.showUnlockRequestSheet(
                      context,
                      screenKey: permission,
                      customTitle: MobilePermissionService.getScreenTitle(permission),
                    ),
                    icon: const Icon(Icons.vpn_key_rounded, size: 17),
                    label: const Text('طلب إتاحة الصلاحية'),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: const Color(0xFF059669),
                      side: const BorderSide(color: Color(0xFF059669), width: 1.3),
                    ),
                  ),
                  if (Navigator.of(context).canPop())
                    ElevatedButton.icon(
                      onPressed: () => Navigator.of(context).pop(),
                      icon: const Icon(Icons.arrow_back_rounded, size: 18),
                      label: const Text('العودة للوحة الرئيسية'),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: const Color(0xFFDC2626),
                        foregroundColor: Colors.white,
                      ),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );

    if (!showAppBarIfDenied) return body;
    return Scaffold(
      appBar: AppBar(title: Text(screenTitle)),
      body: body,
    );
  }
}

