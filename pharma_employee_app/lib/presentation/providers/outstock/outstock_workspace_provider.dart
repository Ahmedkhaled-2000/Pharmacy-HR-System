import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/services/security_service.dart';
import '../../../data/models/branch_model.dart';
import '../../../data/models/outstock/outstock_workspace_model.dart';
import '../../../data/models/user_model.dart';
import '../auth_provider.dart';

final outstockWorkspaceProvider =
    NotifierProvider<OutstockWorkspaceNotifier, OutstockWorkspaceState>(
      OutstockWorkspaceNotifier.new,
    );

class OutstockWorkspaceState {
  final List<OutstockWorkspaceModel> availableWorkspaces;
  final OutstockWorkspaceModel? currentWorkspace;
  final bool hasMultipleWorkspaces;
  final bool hasUserExplicitlyChosenWorkspace;
  bool get isMultiWorkspaceUser => hasMultipleWorkspaces;

  const OutstockWorkspaceState({
    this.availableWorkspaces = const [],
    this.currentWorkspace,
    this.hasMultipleWorkspaces = false,
    this.hasUserExplicitlyChosenWorkspace = false,
  });

  OutstockWorkspaceState copyWith({
    List<OutstockWorkspaceModel>? availableWorkspaces,
    OutstockWorkspaceModel? currentWorkspace,
    bool? hasMultipleWorkspaces,
    bool? hasUserExplicitlyChosenWorkspace,
  }) {
    return OutstockWorkspaceState(
      availableWorkspaces: availableWorkspaces ?? this.availableWorkspaces,
      currentWorkspace: currentWorkspace ?? this.currentWorkspace,
      hasMultipleWorkspaces:
          hasMultipleWorkspaces ?? this.hasMultipleWorkspaces,
      hasUserExplicitlyChosenWorkspace:
          hasUserExplicitlyChosenWorkspace ??
          this.hasUserExplicitlyChosenWorkspace,
    );
  }
}

class OutstockWorkspaceNotifier extends Notifier<OutstockWorkspaceState> {
  static const String _keyLastWorkspaceId =
      'outstock_last_selected_workspace_id';
  String? _lastUserKey;

  @override
  OutstockWorkspaceState build() {
    final authState = ref.watch(authProvider);
    final user = authState.user;
    if (user == null) {
      _lastUserKey = null;
      return const OutstockWorkspaceState();
    }

    final currentUserKey = '${user.id}:${user.code}';
    final sameUser = _lastUserKey == currentUserKey;
    _lastUserKey = currentUserKey;

    final workspaces = _resolveWorkspacesForUser(user);
    final prevState = stateOrNull;
    final prevWs = sameUser ? prevState?.currentWorkspace : null;
    final preserved = prevWs != null
        ? workspaces.where((w) => w.id == prevWs.id).firstOrNull
        : null;
    final initial =
        preserved ?? (workspaces.length == 1 ? workspaces.first : null);
    final chosen = preserved != null
        ? (prevState?.hasUserExplicitlyChosenWorkspace ?? true)
        : (workspaces.length == 1);

    return OutstockWorkspaceState(
      availableWorkspaces: workspaces,
      currentWorkspace: initial,
      hasMultipleWorkspaces: workspaces.length > 1,
      hasUserExplicitlyChosenWorkspace: chosen,
    );
  }

  /// استرجاع مسار العمل السابق المحفوظ لتسريع الدخول السلس
  Future<void> restoreSavedWorkspace() async {
    try {
      if (state.availableWorkspaces.length <= 1) return;
      final savedId = await SecurityService.instance.read(_keyLastWorkspaceId);
      if (savedId != null && savedId.isNotEmpty) {
        final match = state.availableWorkspaces
            .where((w) => w.id == savedId)
            .firstOrNull;
        if (match != null && state.currentWorkspace == null) {
          state = state.copyWith(
            currentWorkspace: match,
            hasUserExplicitlyChosenWorkspace: true,
          );
        }
      }
    } catch (_) {}
  }

  /// تبديل مسار العمل النشط فورياً وحفظ التفضيل
  void selectWorkspace(OutstockWorkspaceModel ws) {
    try {
      SecurityService.instance.write(_keyLastWorkspaceId, ws.id);
    } catch (_) {}
    state = state.copyWith(
      currentWorkspace: ws,
      hasUserExplicitlyChosenWorkspace: true,
    );
  }

  /// إعادة طلب اختيار مساحة العمل من المستخدم ومسح التفضيل القديم
  void requestWorkspaceSelection() {
    try {
      SecurityService.instance.delete(_keyLastWorkspaceId);
    } catch (_) {}
    state = state.copyWith(
      currentWorkspace: null,
      hasUserExplicitlyChosenWorkspace: false,
    );
  }

  /// إعادة ضبط حالة مساحات العمل بالكامل عند تسجيل الخروج
  void reset() {
    try {
      SecurityService.instance.delete(_keyLastWorkspaceId);
    } catch (_) {}
    state = const OutstockWorkspaceState();
  }

  /// فحص وحل مساحات العمل المتاحة للمستخدم الموحد بدقة تامة وفق صلاحيات المالك
  List<OutstockWorkspaceModel> _resolveWorkspacesForUser(UserModel user) {
    final List<OutstockWorkspaceModel> list = [];
    final isDirectBranch = user.isDirectBranchTerminal;

    // 1. بوابتي الشخصية بالـ HR (متاحة لجميع موظفي الكادر، ومحجوبة تماماً عن حسابات فروع الصيدليات المباشرة)
    if (!isDirectBranch) {
      list.add(
        const OutstockWorkspaceModel(
          id: 'hr_portal',
          title: 'بوابتي الشخصية (HR Portal)',
          iconEmoji: '👤',
          iconData: Icons.person_rounded,
          badge: 'الخدمات الذاتية',
          desc: 'سجل الحضور والانصراف، الورديات، تفاصيل الراتب الشهري، وتقديم طلبات الإجازات والسلف.',
          role: 'employee',
          gradientColors: [Color(0xFF0D9488), Color(0xFF0F766E)],
        ),
      );
    }

    // 2. إدارة المشتريات (Procurement Hub) - حصرياً للمصرح لهم من بوابة المالك
    if (user.isProcurementManager) {
      list.add(
        const OutstockWorkspaceModel(
          id: 'procurement_hub',
          title: 'إدارة المشتريات (Procurement Hub)',
          iconEmoji: '💊',
          iconData: Icons.inventory_2_rounded,
          badge: 'مدير مشتريات (مركزي 🌐)',
          desc: 'استعراض طلبات الفروع المجمعة، اتخاذ قرارات التوريد (متوفر / قيد التجهيز)، وسجل النواقص.',
          role: 'procurement_manager',
          gradientColors: [Color(0xFFE11D48), Color(0xFFBE123C)],
        ),
      );
    }

    // 3. مسؤول مستحضرات التجميل - حصرياً للمصرح لهم من بوابة المالك
    if (user.isCosmeticsOfficer) {
      list.add(
        const OutstockWorkspaceModel(
          id: 'cosmetics_hub',
          title: 'مسؤول مستحضرات التجميل',
          iconEmoji: '💄',
          iconData: Icons.spa_rounded,
          badge: 'قسم العناية والتجميل',
          desc: 'متابعة وتوفير طلبيات مستحضرات التجميل والعناية بالبشرة وحملات التوعية الميدانية.',
          role: 'cosmetics_officer',
          categoryScope: 'cosmetics',
          gradientColors: [Color(0xFF9333EA), Color(0xFF7E22CE)],
        ),
      );
    }

    // 4. بوابة الصيدلية وطلبات العملاء - فقط عند الدخول المباشر بالفرع أو منح الصلاحية صراحة من المالك
    if (user.isPharmacyOutstockAuthorized) {
      String? targetBranchId = user.branchId;
      String? targetBranchName = user.branchName;

      final u = user.unifiedAccess;
      if (u != null &&
          u['permissions'] is Map &&
          u['permissions']['outstockHandling'] is Map) {
        final p = u['permissions']['outstockHandling'];
        final String? explicitBranchId = p['assignedBranchId']?.toString();
        if (explicitBranchId != null &&
            explicitBranchId.trim().isNotEmpty &&
            explicitBranchId != 'null') {
          targetBranchId = explicitBranchId.trim();
        } else if (p['assignedBranchIds'] is List &&
            (p['assignedBranchIds'] as List).isNotEmpty) {
          targetBranchId = (p['assignedBranchIds'] as List).first
              .toString()
              .trim();
        }
      }

      if (targetBranchId != null && user.branches.isNotEmpty) {
        final match = user.branches.firstWhere(
          (b) => b.id == targetBranchId || b.code == targetBranchId,
          orElse: () => BranchModel(
            id: targetBranchId!,
            name: targetBranchName ?? 'فرع الصيدلية',
          ),
        );
        if (match.name.isNotEmpty && match.name != match.id) {
          targetBranchName = match.name;
        }
      }

      list.add(
        OutstockWorkspaceModel(
          id: 'pharmacy_hub',
          title: 'بوابة الصيدلية وطلبات العملاء',
          iconEmoji: '🏢',
          iconData: Icons.local_pharmacy_rounded,
          badge: targetBranchName ?? (user.branchName ?? 'فرع الصيدلية'),
          desc: 'تسجيل طلبيات المرضى، نواقص الفرع، متابعة ردود المشتريات، وتسليم الفواتير للعملاء.',
          role: 'branch',
          assignedBranchId: targetBranchId ?? user.branchId,
          assignedBranchName: targetBranchName ?? user.branchName,
          gradientColors: const [Color(0xFF0284C7), Color(0xFF0369A1)],
        ),
      );
    }

    // 5. لوحة مدير الفرع - فقط عند منح الصلاحية صراحة من المالك
    if (user.isBranchManagerAuthorized) {
      String? targetBranchId = user.branchId;
      String? targetBranchName = user.branchName;

      final u = user.unifiedAccess;
      if (u != null &&
          u['permissions'] is Map &&
          u['permissions']['branchManager'] is Map) {
        final p = u['permissions']['branchManager'];
        final String? explicitBranchId = p['assignedBranchId']?.toString();
        if (explicitBranchId != null &&
            explicitBranchId.trim().isNotEmpty &&
            explicitBranchId != 'null') {
          targetBranchId = explicitBranchId.trim();
        }
      }

      if (targetBranchId != null && user.branches.isNotEmpty) {
        final match = user.branches.firstWhere(
          (b) => b.id == targetBranchId || b.code == targetBranchId,
          orElse: () => BranchModel(
            id: targetBranchId!,
            name: targetBranchName ?? 'إدارة الفرع',
          ),
        );
        if (match.name.isNotEmpty && match.name != match.id) {
          targetBranchName = match.name;
        }
      }

      list.add(
        OutstockWorkspaceModel(
          id: 'branch_manager',
          title: 'لوحة مدير الفرع',
          iconEmoji: '🛡️',
          iconData: Icons.admin_panel_settings_rounded,
          badge: 'إدارة فرع: ${targetBranchName ?? user.branchName ?? ""}',
          desc: 'متابعة شفتات وجداول كادر الفرع، حضورهم اللحظي، واعتماد طلبات الموظفين.',
          role: 'branch_manager',
          assignedBranchId: targetBranchId ?? user.branchId,
          assignedBranchName: targetBranchName ?? user.branchName,
          gradientColors: const [Color(0xFFEA580C), Color(0xFFC2410C)],
        ),
      );
    }

    return list;
  }
}
