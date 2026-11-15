import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:cached_network_image/cached_network_image.dart';

import '../../core/constants/app_colors.dart';
import '../../core/services/period_cycle_service.dart';
import '../../core/services/app_notification_service.dart';
import '../../core/services/security_service.dart';
import '../../core/services/notification_persistence_service.dart';
import '../../core/services/app_realtime_socket_service.dart';
import '../../core/theme/theme_provider.dart';
import '../../data/models/branch_model.dart';
import '../../data/models/notification_model.dart';
import '../../data/models/user_model.dart';
import '../../data/models/request_models.dart';
import '../../data/repositories/employee_repository.dart';
import '../providers/auth_provider.dart';
import '../providers/requests_provider.dart';
import '../providers/employee_data_provider.dart';
import '../widgets/bento_action_grid.dart';
import '../widgets/hero_clock_in_card.dart';
import '../widgets/horizontal_shift_strip.dart';
import '../widgets/radial_activity_rings.dart';
import '../widgets/connectivity_banner.dart';
import '../../core/services/network_connectivity_service.dart';
import '../widgets/navigation/enterprise_drawer.dart';
import '../widgets/navigation/modern_bottom_bar.dart';
import '../widgets/navigation/notification_sheet.dart';
import 'requests/requests_hub_screen.dart';
import 'requests/category_requests_screen.dart';
import 'ledger/salary_ledger_screen.dart';
import 'ledger/attendance_history_screen.dart';
import 'ledger/monthly_roster_screen.dart';
import 'governance/bylaws_screen.dart';
import 'governance/employee_penalties_screen.dart';
import 'governance/evaluations_screen.dart';
import 'governance/branch_directory_screen.dart';
import 'governance/electronic_biometrics_screen.dart';
import 'kiosk/biometric_kiosk_screen.dart';
import 'profile/profile_screen.dart';
import 'settings/app_settings_screen.dart';
import 'ledger/employee_adjustments_screen.dart';
import '../widgets/skeletons/dashboard_skeleton.dart';
import '../widgets/biometrics/face_camera_scanner_modal.dart';

class DashboardScreen extends ConsumerStatefulWidget {
  final UserModel user;

  const DashboardScreen({super.key, required this.user});

  @override
  ConsumerState<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends ConsumerState<DashboardScreen> {
  late String _selectedBranchId;
  int _bottomNavIndex = 0;
  String _activeTab = 'dashboard';
  final GlobalKey<ScaffoldState> _scaffoldKey = GlobalKey<ScaffoldState>();

  Timer? _elapsedTicker;
  bool _isPunching = false;

  @override
  void initState() {
    super.initState();
    _initNotificationsAndSocket();
    _selectedBranchId = widget.user.isMultiBranch
        ? ''
        : (widget.user.branchId ?? '');
    // عداد زمني حي يتجدد كل ثانية لحساب مدة الوردية الحية بدقة تامة
    _elapsedTicker = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() {});
    });

    // 🔔 الاستماع للنقر على إشعارات شريط الهاتف والتوجيه للشاشة المعنية
    AppNotificationService.onNotificationPayloadClicked.addListener(
      _onSystemNotificationClicked,
    );

    // 🔔 طلب إذن إشعارات النظام تلقائياً للموظف (POST_NOTIFICATIONS)
    WidgetsBinding.instance.addPostFrameCallback((_) {
      AppNotificationService.requestNotificationPermission();
    });
  }

  Future<void> _initNotificationsAndSocket() async {
    await NotificationPersistenceService.instance.init(widget.user.code);
    if (mounted) setState(() {});

    final token = await SecurityService.instance.read('jwt_token') ?? '';
    AppRealtimeSocketService.instance.connect(user: widget.user, token: token);
    AppRealtimeSocketService.instance.addListener(_onRealtimeSocketEvent);
  }

  void _onRealtimeSocketEvent(String eventName, dynamic data) {
    debugPrint('⚡ [Dashboard Realtime] Received event: $eventName');
    if (!mounted) return;

    if (eventName == 'request:updated' ||
        eventName == 'request:created' ||
        eventName == 'requests:batch_saved' ||
        eventName == 'punch:recorded' ||
        eventName == 'entity:changed' ||
        eventName == 'state:updated') {
      // ⚡ تحديث فوري لكافة مزامنات وسجلات الموظف في الواجهة بدون إعادة تحميل
      ref.read(employeeDataProvider.notifier).loadData(widget.user.code);
      ref.read(requestsProvider.notifier).loadServerRequests(widget.user.code);
    }
  }

  void _onSystemNotificationClicked() {
    final payload = AppNotificationService.onNotificationPayloadClicked.value;
    if (payload != null && mounted) {
      _handleNotificationNavigation(payload);
      AppNotificationService.onNotificationPayloadClicked.value = null;
    }
  }

  @override
  void dispose() {
    AppRealtimeSocketService.instance.removeListener(_onRealtimeSocketEvent);
    AppNotificationService.onNotificationPayloadClicked.removeListener(
      _onSystemNotificationClicked,
    );
    _elapsedTicker?.cancel();
    super.dispose();
  }

  /// حساب الوقت المنقضي للوردية الحية بدقة تامة ومناعة من فروق التوقيت
  String _calculateElapsed(EmployeeDataSnapshot? snapshot) {
    if (snapshot == null || !snapshot.isShiftActive) return '00:00:00';
    final now = DateTime.now();
    int startEpochMs = 0;

    if (snapshot.activeShiftStartEpoch != null) {
      startEpochMs = int.tryParse(snapshot.activeShiftStartEpoch!) ?? 0;
    }

    if (startEpochMs <= 0 && snapshot.activeShiftTimeIn != null) {
      final parts = snapshot.activeShiftTimeIn!.split(':');
      if (parts.length >= 2) {
        final h = int.tryParse(parts[0]) ?? 0;
        final m = int.tryParse(parts[1]) ?? 0;
        final shiftStart = DateTime(now.year, now.month, now.day, h, m);
        startEpochMs = shiftStart.millisecondsSinceEpoch;
      }
    }

    if (startEpochMs <= 0) return '00:00:00';

    final diffSeconds = ((now.millisecondsSinceEpoch - startEpochMs) / 1000)
        .clamp(0, 86400 * 2)
        .toInt();
    final hours = (diffSeconds ~/ 3600).toString().padLeft(2, '0');
    final minutes = ((diffSeconds % 3600) ~/ 60).toString().padLeft(2, '0');
    final seconds = (diffSeconds % 60).toString().padLeft(2, '0');
    return '$hours:$minutes:$seconds';
  }

  Future<void> _handleClockIn() async {
    if (_isPunching) return;
    setState(() => _isPunching = true);

    final branchId = _selectedBranchId.isNotEmpty
        ? _selectedBranchId
        : (widget.user.branchId ??
              (widget.user.branches.isNotEmpty
                  ? widget.user.branches.first.id
                  : 'BR-1'));
    final branchName = widget.user.branches
        .firstWhere(
          (b) => b.id == branchId,
          orElse: () => BranchModel(
            id: branchId,
            name: widget.user.branchName ?? 'الفرع',
          ),
        )
        .name;

    ref
        .read(employeeDataProvider.notifier)
        .applyOptimisticClockIn(branchId: branchId, branchName: branchName);
    final repo = ref.read(employeeRepositoryProvider);
    await repo.recordPunch(
      user: widget.user,
      actionType: 'start_shift',
      branchId: branchId,
      branchName: branchName,
    );

    setState(() => _isPunching = false);
    await ref.read(employeeDataProvider.notifier).refresh();

    if (mounted) {
      final isOnline = NetworkConnectivityService.instance.isOnline;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            isOnline
                ? '✅ تم بدء الوردية وتوثيق الحضور بالفرع بنجاح'
                : '⚠️ تم بدء الوردية محلياً وسيتم المزامنة تلقائياً فور عودة الإنترنت 📴',
          ),
          backgroundColor: AppColors.primary,
        ),
      );
    }
  }

  Future<void> _handleClockOut() async {
    if (_isPunching) return;

    final currentSnap = ref.read(employeeDataProvider).snapshot;
    if (currentSnap?.isOnBreak == true) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            '⚠️ أنت في فترة استراحة حالياً. يرجى استئناف العمل أولاً قبل إنهاء الوردية.',
          ),
          backgroundColor: AppColors.warning,
        ),
      );
      return;
    }
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
        title: const Row(
          children: [
            Icon(Icons.face_rounded, color: AppColors.danger, size: 22),
            SizedBox(width: 8),
            Text(
              'تأكيد إنهاء الوردية بالوجه',
              style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
            ),
          ],
        ),
        content: const Text(
          'لإنهاء الوردية وتوثيق بصمة الانصراف، سيتم فتح كاميرا الوجه للتحقق البيومتري من هويتك ومنع التسجيل بالنيابة.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('إلغاء'),
          ),
          ElevatedButton.icon(
            onPressed: () => Navigator.pop(ctx, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.danger,
              foregroundColor: Colors.white,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(12),
              ),
            ),
            icon: const Icon(Icons.camera_alt_rounded, size: 16),
            label: const Text('فتح الكاميرا والتحقق'),
          ),
        ],
      ),
    );

    if (confirmed != true) return;

    final snap = ref.read(employeeDataProvider).snapshot;
    final registeredDesc =
        snap?.faceDescriptor ??
        snap?.allFaceDescriptors[widget.user.id] ??
        snap?.allFaceDescriptors[widget.user.code];

    if (registeredDesc == null || registeredDesc.trim().isEmpty) {
      if (mounted) {
        showDialog(
          context: context,
          builder: (ctx) => AlertDialog(
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(20),
            ),
            title: const Text('⚠️ تنبيه البصمة البيومترية'),
            content: const Text(
              'لا توجد بصمة وجه معتمدة مسجلة لك في النظام. يرجى التوجه لصفحة البصمة الإلكترونية أولاً لتوثيق بصمة وجهك.',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('حسناً'),
              ),
              ElevatedButton(
                onPressed: () {
                  Navigator.pop(ctx);
                  _navigate(const ElectronicBiometricsScreen());
                },
                child: const Text('تسجيل البصمة الآن'),
              ),
            ],
          ),
        );
      }
      return;
    }

    if (!mounted) return;

    // 📸 فتح كاميرا الذكاء الاصطناعي لفحص ومطابقة ملامح الوجه وحيوية الموظف
    final result = await Navigator.push<FaceScannerResult>(
      context,
      MaterialPageRoute(
        builder: (_) => FaceCameraScannerModal(
          mode: FaceScannerMode.verify,
          registeredDescriptor: registeredDesc,
          employeeName: widget.user.name,
        ),
      ),
    );

    if (result == null || !result.success) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              result?.message ??
                  '⚠️ تم إلغاء مطابقة الوجه — لم يتم توثيق الانصراف',
            ),
            backgroundColor: AppColors.danger,
          ),
        );
      }
      return;
    }

    setState(() => _isPunching = true);
    // ⚡ تحديث الـ Optimistic UI محلياً فوراً لإنهاء الوردية
    ref.read(employeeDataProvider.notifier).applyOptimisticClockOut();

    final repo = ref.read(employeeRepositoryProvider);
    await repo.recordPunch(
      user: widget.user,
      actionType: 'stop_shift',
      branchId: _selectedBranchId.isNotEmpty
          ? _selectedBranchId
          : (widget.user.branchId ?? ''),
      punchType: 'biometric_face',
    );

    setState(() => _isPunching = false);
    await ref.read(employeeDataProvider.notifier).refresh();

    if (mounted) {
      final isOnline = NetworkConnectivityService.instance.isOnline;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            isOnline
                ? '✅ تم التحقق من بصمة الوجه بنسبة ${result.matchPercentage.toStringAsFixed(1)}% وإنهاء الوردية بنجاح'
                : '⚠️ تم تسجيل إنهاء الوردية محلياً وسيتم المزامنة فور عودة الإنترنت 📴',
          ),
          backgroundColor: AppColors.danger,
        ),
      );
    }
  }

  Future<void> _handleTakeBreak() async {
    if (_isPunching) return;
    final snap = ref.read(employeeDataProvider).snapshot;
    final isOnBreak = snap?.isOnBreak ?? false;
    final action = isOnBreak ? 'break_end' : 'break_start';
    final actionTitle = isOnBreak ? 'استئناف العمل' : 'بدء الاستراحة (البريك)';

    final registeredDesc =
        snap?.faceDescriptor ??
        snap?.allFaceDescriptors[widget.user.id] ??
        snap?.allFaceDescriptors[widget.user.code];

    if (registeredDesc == null || registeredDesc.trim().isEmpty) {
      if (mounted) {
        showDialog(
          context: context,
          builder: (ctx) => AlertDialog(
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(20),
            ),
            title: const Text('⚠️ تنبيه البصمة البيومترية'),
            content: const Text(
              'لا توجد بصمة وجه معتمدة مسجلة لك في النظام. يرجى تسجيل بصمتك الإلكترونية أولاً.',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('حسناً'),
              ),
              ElevatedButton(
                onPressed: () {
                  Navigator.pop(ctx);
                  _navigate(const ElectronicBiometricsScreen());
                },
                child: const Text('تسجيل البصمة الآن'),
              ),
            ],
          ),
        );
      }
      return;
    }

    // 📸 فتح كاميرا الذكاء الاصطناعي لفحص ومطابقة ملامح الوجه وحيوية الموظف
    final result = await Navigator.push<FaceScannerResult>(
      context,
      MaterialPageRoute(
        builder: (_) => FaceCameraScannerModal(
          mode: FaceScannerMode.verify,
          registeredDescriptor: registeredDesc,
          employeeName: widget.user.name,
        ),
      ),
    );

    if (result == null || !result.success) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              result?.message ??
                  '⚠️ تم إلغاء مطابقة الوجه — لم يتم توثيق $actionTitle',
            ),
            backgroundColor: AppColors.warning,
          ),
        );
      }
      return;
    }

    setState(() => _isPunching = true);
    // ⚡ تحديث الـ Optimistic UI محلياً فوراً للاستراحة
    ref.read(employeeDataProvider.notifier).applyOptimisticBreakToggle(isOnBreak: !isOnBreak);

    final repo = ref.read(employeeRepositoryProvider);
    await repo.recordPunch(
      user: widget.user,
      actionType: action,
      branchId: _selectedBranchId.isNotEmpty
          ? _selectedBranchId
          : (widget.user.branchId ?? ''),
      punchType: 'biometric_face',
    );

    setState(() => _isPunching = false);
    await ref.read(employeeDataProvider.notifier).refresh();

    if (mounted) {
      final isOnline = NetworkConnectivityService.instance.isOnline;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            isOnline
                ? (isOnBreak
                      ? '☕ تم تأكيد الوجه بنسبة ${result.matchPercentage.toStringAsFixed(1)}% وإنهاء البريك واستئناف العمل'
                      : '☕ تم تأكيد الوجه بنسبة ${result.matchPercentage.toStringAsFixed(1)}% وبدء فترة الاستراحة')
                : '⚠️ تم تسجيل $actionTitle محلياً وسيتم المزامنة فور عودة الإنترنت 📴',
          ),
          backgroundColor: AppColors.warning,
        ),
      );
    }
  }

  void _showBranchSelector() {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    showModalBottomSheet(
      context: context,
      backgroundColor:
          Theme.of(context).cardTheme.color ??
          (isDark ? AppColors.darkSurface : Colors.white),
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
      builder: (ctx) {
        return Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'تبديل فرع العمل',
                style: TextStyle(
                  fontWeight: FontWeight.bold,
                  fontSize: 16,
                  color: isDark ? Colors.white : const Color(0xFF0F172A),
                ),
              ),
              const SizedBox(height: 12),
              ListTile(
                leading: const Icon(Icons.hub, color: AppColors.primary),
                title: Text(
                  'جميع الفروع (ملخص شامل)',
                  style: TextStyle(
                    fontWeight: FontWeight.bold,
                    fontSize: 13,
                    color: isDark ? Colors.white : const Color(0xFF0F172A),
                  ),
                ),
                trailing: _selectedBranchId == ''
                    ? const Icon(Icons.check_circle, color: AppColors.primary)
                    : null,
                onTap: () {
                  setState(() => _selectedBranchId = '');
                  Navigator.pop(ctx);
                },
              ),
              ...widget.user.branches.map((b) {
                final isSel = _selectedBranchId == b.id;
                return ListTile(
                  leading: const Icon(
                    Icons.storefront,
                    color: AppColors.morningShift,
                  ),
                  title: Text(
                    b.name,
                    style: TextStyle(
                      fontWeight: FontWeight.bold,
                      fontSize: 13,
                      color: isDark ? Colors.white : const Color(0xFF0F172A),
                    ),
                  ),
                  trailing: isSel
                      ? const Icon(Icons.check_circle, color: AppColors.primary)
                      : null,
                  onTap: () {
                    setState(() => _selectedBranchId = b.id);
                    Navigator.pop(ctx);
                  },
                );
              }),
            ],
          ),
        );
      },
    );
  }

  void _showNotificationsSheet() {
    final snap = ref.read(employeeDataProvider).snapshot;
    final liveNotifications = _getLiveNotifications(snap);

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => NotificationSheet(
        notifications: liveNotifications,
        onNotificationTap: (n) {
          Navigator.pop(context);
          NotificationPersistenceService.instance.markAsRead(n.id);
          setState(() {});
          _handleNotificationNavigation(n.targetTab);
        },
        onNotificationDelete: (id) async {
          await NotificationPersistenceService.instance.deleteNotification(id, widget.user.code);
          if (mounted) setState(() {});
        },
        onClearAll: () async {
          final ids = liveNotifications.map((e) => e.id).toList();
          await NotificationPersistenceService.instance.deleteAllNotifications(ids, widget.user.code);
          if (mounted) {
            setState(() {});
            Navigator.pop(context);
            ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(content: Text('🗑️ تم مسح جميع الإشعارات بنجاح')),
            );
          }
        },
        onMarkAllRead: () {
          final ids = liveNotifications.map((e) => e.id).toList();
          NotificationPersistenceService.instance.markAllAsRead(ids);
          setState(() {});
          Navigator.pop(context);
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('✅ تم تحديد جميع الإشعارات كمقروءة')),
          );
        },
      ),
    );
  }

  List<InAppNotificationModel> _getLiveNotifications(
    EmployeeDataSnapshot? snapshot,
  ) {
    if (snapshot == null) return [];
    final list = <InAppNotificationModel>[];

    // 1. طلبات الإجازات المعتمدة أو المرفوضة
    for (final l in snapshot.leaves) {
      if (l.status == RequestStatus.approved ||
          l.status == RequestStatus.rejected) {
        final isApp = l.status == RequestStatus.approved;
        final nid = 'leave_${l.id}_${l.status.name}';
        if (NotificationPersistenceService.instance.isDeleted(nid)) continue;

        list.add(
          InAppNotificationModel(
            id: nid,
            title: isApp ? 'تم اعتماد طلب الإجازة ✅' : 'تم رفض طلب الإجازة ❌',
            body: isApp
                ? 'وافقت الإدارة على إجازتك (${l.daysCount} يوم) من ${l.startDate.toString().split(" ")[0]} إلى ${l.endDate.toString().split(" ")[0]}.'
                : 'تم رفض طلب إجازتك. ${l.adminNote != null && l.adminNote!.isNotEmpty ? "السبب: ${l.adminNote}" : ""}',
            type: isApp ? NotificationType.approval : NotificationType.general,
            timestamp: l.createdAt,
            isRead: NotificationPersistenceService.instance.isRead(nid),
            targetTab: 'leaves',
          ),
        );
      }
    }

    // 2. طلبات الأذونات
    for (final p in snapshot.permissions) {
      if (p.status == RequestStatus.approved ||
          p.status == RequestStatus.rejected) {
        final isApp = p.status == RequestStatus.approved;
        final nid = 'perm_${p.id}_${p.status.name}';
        if (NotificationPersistenceService.instance.isDeleted(nid)) continue;

        final dStr =
            '${p.date.year}-${p.date.month.toString().padLeft(2, '0')}-${p.date.day.toString().padLeft(2, '0')}';
        list.add(
          InAppNotificationModel(
            id: nid,
            title: isApp ? 'تم اعتماد طلب الإذن ✅' : 'تم رفض طلب الإذن ❌',
            body: isApp
                ? 'وافقت الإدارة على طلب الإذن (${p.hours} ساعة) لتاريخ $dStr.'
                : 'تم رفض طلب الإذن.',
            type: isApp ? NotificationType.approval : NotificationType.general,
            timestamp: p.createdAt,
            isRead: NotificationPersistenceService.instance.isRead(nid),
            targetTab: 'permissions',
          ),
        );
      }
    }

    // 3. طلبات السلف المالية وسلف الأدوية
    for (final loan in snapshot.loans) {
      if (loan.status == RequestStatus.approved ||
          loan.status == RequestStatus.rejected) {
        final isApp = loan.status == RequestStatus.approved;
        final nid = 'loan_${loan.id}_${loan.status.name}';
        if (NotificationPersistenceService.instance.isDeleted(nid)) continue;

        list.add(
          InAppNotificationModel(
            id: nid,
            title: isApp ? 'تم اعتماد طلب السلفة ✅' : 'تم رفض طلب السلفة ❌',
            body: isApp
                ? 'وافقت الإدارة على سلفة بقيمة ${loan.amount.toStringAsFixed(0)} ج.م.'
                : 'تم رفض طلب السلفة المقدم.',
            type: isApp ? NotificationType.approval : NotificationType.general,
            timestamp: loan.createdAt,
            isRead: NotificationPersistenceService.instance.isRead(nid),
            targetTab: 'loans',
          ),
        );
      }
    }

    // 4. طلبات تبديل الشيفت
    for (final sw in snapshot.swaps) {
      if (sw.status == RequestStatus.approved ||
          sw.status == RequestStatus.rejected) {
        final isApp = sw.status == RequestStatus.approved;
        final nid = 'swap_${sw.id}_${sw.status.name}';
        if (NotificationPersistenceService.instance.isDeleted(nid)) continue;

        list.add(
          InAppNotificationModel(
            id: nid,
            title: isApp ? 'تم اعتماد تبديل الشيفت ✅' : 'تم رفض تبديل الشيفت ❌',
            body: isApp
                ? 'وافقت الإدارة على طلب تبديل الشيفت مع الزميل.'
                : 'تم رفض طلب تبديل الشيفت.',
            type: isApp ? NotificationType.approval : NotificationType.general,
            timestamp: sw.createdAt,
            isRead: NotificationPersistenceService.instance.isRead(nid),
            targetTab: 'swaps',
          ),
        );
      }
    }

    // 5. طلبات توثيق البصمة المنسية
    for (final mp in snapshot.missedPunches) {
      if (mp.status == RequestStatus.approved ||
          mp.status == RequestStatus.rejected) {
        final isApp = mp.status == RequestStatus.approved;
        final nid = 'mp_${mp.id}_${mp.status.name}';
        if (NotificationPersistenceService.instance.isDeleted(nid)) continue;

        final pDateStr =
            '${mp.punchDate.year}-${mp.punchDate.month.toString().padLeft(2, '0')}-${mp.punchDate.day.toString().padLeft(2, '0')}';
        list.add(
          InAppNotificationModel(
            id: nid,
            title: isApp
                ? 'تم توثيق البصمة المنسية ✅'
                : 'تم رفض توثيق البصمة ❌',
            body: isApp
                ? 'اعتمدت الإدارة تسجيل وتوثيق البصمة لتاريخ $pDateStr.'
                : 'تم رفض طلب توثيق البصمة المنسية.',
            type: isApp ? NotificationType.approval : NotificationType.general,
            timestamp: mp.createdAt,
            isRead: NotificationPersistenceService.instance.isRead(nid),
            targetTab: 'shift-adjustment',
          ),
        );
      }
    }

    // 6. طلبات الاستقالة الرسمية
    for (final res in snapshot.resignations) {
      if (res.status == RequestStatus.approved ||
          res.status == RequestStatus.rejected) {
        final isApp = res.status == RequestStatus.approved;
        final nid = 'res_${res.id}_${res.status.name}';
        if (NotificationPersistenceService.instance.isDeleted(nid)) continue;

        list.add(
          InAppNotificationModel(
            id: nid,
            title: isApp ? 'تم اعتماد طلب الاستقالة 📄' : 'تم رفض طلب الاستقالة ❌',
            body: isApp
                ? 'وافقت الإدارة على طلب الاستقالة وتاريخ آخر يوم عمل.'
                : 'تم رفض طلب الاستقالة المقدم.',
            type: isApp ? NotificationType.approval : NotificationType.general,
            timestamp: res.createdAt,
            isRead: NotificationPersistenceService.instance.isRead(nid),
            targetTab: 'resignations',
          ),
        );
      }
    }

    // 7. طلبات تعديل واعتماد الجداول الشهرية وبصمات الوجه
    final rawOrgRequests = snapshot.orgSettings['requests'] as List<dynamic>? ?? [];
    for (final r in rawOrgRequests) {
      if (r is Map) {
        final rType = r['requestType']?.toString() ?? r['type']?.toString();
        final empId = r['employeeId']?.toString();
        final empCode = r['employeeCode']?.toString();
        final isTargetUser = empId == widget.user.id || empCode == widget.user.code;
        if (!isTargetUser) continue;

        final statusStr = r['status']?.toString();
        final isApproved = statusStr == 'approved' || r['adminApproved'] == true;
        final isRejected = statusStr == 'rejected';

        if (isApproved || isRejected) {
          final rid = r['id']?.toString() ?? 'req_${r.hashCode}';
          if (rType == 'roster_update' || rType == 'roster_approval') {
            final nid = 'roster_${rid}_$statusStr';
            if (NotificationPersistenceService.instance.isDeleted(nid)) continue;

            list.add(
              InAppNotificationModel(
                id: nid,
                title: isApproved ? 'تم اعتماد الجدول الشهري ✅' : 'تم رفض طلب الجدول ❌',
                body: isApproved
                    ? 'وافقت الإدارة على جدول الورديات المقترح لشهرك.'
                    : 'تم رفض طلب تعديل وتوزيع الجدول الشهري.',
                type: isApproved ? NotificationType.approval : NotificationType.general,
                timestamp: DateTime.tryParse(r['createdAt']?.toString() ?? '') ?? DateTime.now(),
                isRead: NotificationPersistenceService.instance.isRead(nid),
                targetTab: 'roster',
              ),
            );
          } else if (rType == 'biometric_reset' ||
              rType == 'biometric_registration' ||
              rType == 'biometric_self_registration') {
            final nid = 'bio_${rid}_$statusStr';
            if (NotificationPersistenceService.instance.isDeleted(nid)) continue;

            list.add(
              InAppNotificationModel(
                id: nid,
                title: isApproved ? 'تم اعتماد بصمة الوجه الذكية ✅' : 'تم رفض طلب البصمة ❌',
                body: isApproved
                    ? 'تم توثيق واعتماد بصمة وجهك الإلكترونية بنجاح في المنظومة.'
                    : 'تم رفض طلب اعتماد بصمة الوجه.',
                type: isApproved ? NotificationType.approval : NotificationType.general,
                timestamp: DateTime.tryParse(r['createdAt']?.toString() ?? '') ?? DateTime.now(),
                isRead: NotificationPersistenceService.instance.isRead(nid),
                targetTab: 'biometric',
              ),
            );
          }
        }
      }
    }

    // 8. القرارات الإدارية والجزاءات
    for (final pen in snapshot.penalties) {
      final pid = pen['id']?.toString() ?? 'p_${list.length}';
      final nid = 'pen_$pid';
      if (NotificationPersistenceService.instance.isDeleted(nid)) continue;

      final isLate = pen['categoryType'] == 'lateness';
      list.add(
        InAppNotificationModel(
          id: nid,
          title: isLate
              ? 'تنبيه جزاء تأخير عن الشيفت ⚠️'
              : 'قرار إداري رسمي ⚖️',
          body:
              '${pen['ruleTitle'] ?? pen['actionTitle'] ?? "مخالفة إدارية مسجلة"} — ${pen['date'] ?? ""}',
          type: NotificationType.penalty,
          timestamp:
              DateTime.tryParse(pen['date']?.toString() ?? '') ??
              DateTime.now(),
          isRead: NotificationPersistenceService.instance.isRead(nid),
          targetTab: 'penalties',
        ),
      );
    }

    // 9. تعليمات وتوجيهات الإدارة العليا (Announcements)
    final annList =
        snapshot.orgSettings['announcements'] as List<dynamic>? ?? [];
    for (final a in annList) {
      if (a is Map) {
        final aid = a['id']?.toString() ?? 'ann_${list.length}';
        final nid = 'ann_$aid';
        if (NotificationPersistenceService.instance.isDeleted(nid)) continue;

        list.add(
          InAppNotificationModel(
            id: nid,
            title: 'تعليمات إدارية من الإدارة العليا 📢',
            body:
                a['title']?.toString() ??
                a['text']?.toString() ??
                'تعليمات تنظيمية جديدة',
            type: NotificationType.general,
            timestamp:
                DateTime.tryParse(a['date']?.toString() ?? '') ??
                DateTime.now(),
            isRead: NotificationPersistenceService.instance.isRead(nid),
            targetTab: 'bylaws',
          ),
        );
      }
    }

    // 10. 🔔 إشعارات وتنبيهات الخادم العامة والموجهة للموظف (Server-Side Notifications)
    final rawServerNotifs =
        snapshot.orgSettings['notifications'] as List<dynamic>? ?? [];
    for (final sn in rawServerNotifs) {
      if (sn is Map) {
        final snId = sn['id']?.toString() ?? 'sn_${sn.hashCode}';
        final nid = 'srv_$snId';
        if (NotificationPersistenceService.instance.isDeleted(nid)) continue;

        final targetEmpId = sn['targetEmployeeId']?.toString();
        final targetEmpCode = sn['targetEmployeeCode']?.toString();
        final empId = sn['employeeId']?.toString();
        final empCode = sn['employeeCode']?.toString();
        final targetRole = sn['targetRole']?.toString() ?? '';
        final notifTypeStr = sn['type']?.toString() ?? '';

        // 🛡️ حماية الصلاحيات: تنبيهات الساعات الإضافية ونسيان البريك لا تُعرض للموظف العادي مطلقاً
        if (notifTypeStr == 'overtime_alert' || notifTypeStr == 'forgotten_break_alert') {
          if (!widget.user.isAdmin && !widget.user.isSuperAdmin) {
            continue;
          }
          final branchId = sn['branchId']?.toString() ?? '';
          final myBranch = widget.user.branchId ?? '';
          if (!widget.user.isSuperAdmin && !widget.user.isMultiBranch && myBranch.isNotEmpty && branchId.isNotEmpty && myBranch != branchId) {
            continue;
          }
        }

        // فحص الاستهداف الصارم: إذا كان الإشعار موجهاً لشخص محدد، يجب أن يطابق المستخدم الحالي فقط
        bool isTargetMe = false;
        if (targetEmpId != null && targetEmpId.isNotEmpty) {
          isTargetMe = (targetEmpId == widget.user.id || targetEmpId == widget.user.code);
        } else if (targetEmpCode != null && targetEmpCode.isNotEmpty) {
          isTargetMe = (targetEmpCode == widget.user.id || targetEmpCode == widget.user.code);
        } else if (empId != null && (empId == widget.user.id || empId == widget.user.code)) {
          isTargetMe = (notifTypeStr != 'overtime_alert' && notifTypeStr != 'forgotten_break_alert');
        } else if (targetRole == 'all' && notifTypeStr != 'overtime_alert' && notifTypeStr != 'forgotten_break_alert') {
          isTargetMe = true;
        }

        if (!isTargetMe) continue;

        final title = sn['title']?.toString() ?? 'إشعار إداري جديد 🔔';
        final body = sn['message']?.toString() ?? sn['body']?.toString() ?? sn['text']?.toString() ?? '';

        NotificationType resolvedType = NotificationType.general;
        if (notifTypeStr.contains('bio') || notifTypeStr.contains('face')) {
          resolvedType = NotificationType.approval;
        } else if (notifTypeStr.contains('penalty') || notifTypeStr.contains('warning')) {
          resolvedType = NotificationType.penalty;
        } else if (notifTypeStr.contains('salary') || notifTypeStr.contains('payroll')) {
          resolvedType = NotificationType.salary;
        } else if (notifTypeStr.contains('shift') || notifTypeStr.contains('roster')) {
          resolvedType = NotificationType.shift;
        }

        list.add(
          InAppNotificationModel(
            id: nid,
            title: title,
            body: body,
            type: resolvedType,
            timestamp: DateTime.tryParse(sn['createdAt']?.toString() ?? sn['date']?.toString() ?? '') ??
                DateTime.now(),
            isRead: NotificationPersistenceService.instance.isRead(nid) || sn['read'] == true,
            targetTab: sn['targetTab']?.toString() ?? sn['action']?.toString(),
          ),
        );
      }
    }

    // 11. 🔄 قرارات الانتداب والنقل بين الفروع
    final rawSecondments =
        snapshot.orgSettings['secondments'] as List<dynamic>? ?? [];
    for (final sec in rawSecondments) {
      if (sec is Map) {
        final secEmpId = sec['employeeId']?.toString() ?? '';
        final secEmpCode = sec['employeeCode']?.toString() ?? '';
        if (secEmpId != widget.user.id &&
            secEmpCode != widget.user.code &&
            secEmpId != widget.user.code) {
          continue;
        }

        final secId = sec['id']?.toString() ?? 'sec_${sec.hashCode}';
        final nid = 'sec_$secId';
        if (NotificationPersistenceService.instance.isDeleted(nid)) continue;

        final isPermanent = sec['assignmentType'] == 'permanent_transfer';
        final targetBranch = sec['targetBranchName']?.toString() ?? 'الفرع المحدد';
        final startD = sec['startDate']?.toString() ?? '';

        list.add(
          InAppNotificationModel(
            id: nid,
            title: isPermanent ? 'قرار نقل دائم للفرع 🏢' : 'قرار انتداب فرع جديد 🔄',
            body: isPermanent
                ? 'صدر قرار إداري بنقلك نهائياً إلى $targetBranch اعتباراً من $startD.'
                : 'صدر قرار إداري بانتدابك للعمل بـ $targetBranch اعتباراً من $startD وحتى ${sec['endDate'] ?? "إشعار آخر"}.',
            type: NotificationType.shift,
            timestamp: DateTime.tryParse(sec['createdAt']?.toString() ?? '') ?? DateTime.now(),
            isRead: NotificationPersistenceService.instance.isRead(nid),
            targetTab: 'roster',
          ),
        );
      }
    }

    // 12. 💵 كشوف المرتبات ومسير الأجور المعتمدة
    for (final sal in snapshot.salaries) {
      final sId = sal['id']?.toString() ?? sal['month']?.toString() ?? 'sal_${list.length}';
      final nid = 'sal_$sId';
      if (NotificationPersistenceService.instance.isDeleted(nid)) continue;

      final netAmount = sal['netSalary'] ?? sal['totalNet'] ?? sal['amount'] ?? 0;
      final mStr = sal['month']?.toString() ?? '';

      list.add(
        InAppNotificationModel(
          id: nid,
          title: 'اعتماد مسير الراتب الشهري 💰',
          body: 'تم اعتماد مفردات راتبك لشهر $mStr بصافي مستحق: $netAmount ج.م.',
          type: NotificationType.salary,
          timestamp: DateTime.tryParse(sal['createdAt']?.toString() ?? '') ?? DateTime.now(),
          isRead: NotificationPersistenceService.instance.isRead(nid),
          targetTab: 'salary',
        ),
      );
    }

    // ترتيب الإشعارات حسب الحداثة الزمنية
    list.sort((a, b) => b.timestamp.compareTo(a.timestamp));

    // 📲 التحقق ودفع أي إشعار جديد إلى شريط إشعارات هاتف الأندرويد مع صمام الأمان الزمني
    _dispatchNewSystemNotifications(list);

    return list;
  }

  void _dispatchNewSystemNotifications(List<InAppNotificationModel> list) {
    if (!NotificationPersistenceService.instance.isLoaded) return;
    for (final n in list) {
      if (NotificationPersistenceService.instance.shouldPushToSystemTray(
        notifId: n.id,
        timestamp: n.timestamp,
        isRead: n.isRead,
      )) {
        NotificationPersistenceService.instance.recordPushed(n.id);
        AppNotificationService.showNotification(
          id: n.id.hashCode,
          title: n.title,
          body: n.body,
          payload: n.targetTab,
        );
      }
    }
  }

  void _handleNotificationNavigation(String? targetTab) {
    if (targetTab == null) return;
    switch (targetTab) {
      case 'leaves':
        _navigate(CategoryRequestsScreen(category: 'leaves'));
        break;
      case 'permissions':
        _navigate(CategoryRequestsScreen(category: 'permissions'));
        break;
      case 'loans':
        _navigate(CategoryRequestsScreen(category: 'loans'));
        break;
      case 'swaps':
        _navigate(CategoryRequestsScreen(category: 'swaps'));
        break;
      case 'missedPunches':
      case 'shift-adjustment':
        _navigate(CategoryRequestsScreen(category: 'missedPunches'));
        break;
      case 'resignations':
      case 'resignation':
        _navigate(CategoryRequestsScreen(category: 'resignations'));
        break;
      case 'penalties':
        _navigate(const EmployeePenaltiesScreen());
        break;
      case 'salary':
        _navigate(const SalaryLedgerScreen());
        break;
      case 'adjustments':
        _navigate(const EmployeeAdjustmentsScreen());
        break;
      case 'bylaws':
        _navigate(const BylawsScreen());
        break;
      case 'evaluations':
        _navigate(const EvaluationsScreen());
        break;
      case 'roster':
        _navigate(const MonthlyRosterScreen());
        break;
      case 'biometric':
        _navigate(const ElectronicBiometricsScreen());
        break;
    }
  }

  void _handleDrawerTabSelected(String tabId) {
    Navigator.pop(context); // إغلاق الدرج
    setState(() => _activeTab = tabId);

    switch (tabId) {
      case 'dashboard':
        setState(() => _bottomNavIndex = 0);
        break;
      case 'shifts':
        setState(() => _bottomNavIndex = 1);
        break;
      case 'roster':
        _navigate(const MonthlyRosterScreen());
        break;
      case 'requests':
        setState(() => _bottomNavIndex = 2);
        break;
      case 'leaves':
        _navigate(CategoryRequestsScreen(category: 'leaves'));
        break;
      case 'permissions':
        _navigate(CategoryRequestsScreen(category: 'permissions'));
        break;
      case 'loans':
        _navigate(CategoryRequestsScreen(category: 'loans'));
        break;
      case 'swaps':
        _navigate(CategoryRequestsScreen(category: 'swaps'));
        break;
      case 'shift-adjustment':
        _navigate(CategoryRequestsScreen(category: 'missedPunches'));
        break;
      case 'resignations':
        _navigate(CategoryRequestsScreen(category: 'resignations'));
        break;
      case 'biometric':
        _navigate(const ElectronicBiometricsScreen());
        break;
      case 'kiosk':
        _navigate(const BiometricKioskScreen());
        break;
      case 'salary':
        setState(() => _bottomNavIndex = 3);
        break;
      case 'adjustments':
        _navigate(const EmployeeAdjustmentsScreen());
        break;
      case 'penalties':
        _navigate(const EmployeePenaltiesScreen());
        break;
      case 'bylaws':
        _navigate(const BylawsScreen());
        break;
      case 'evaluations':
        _navigate(const EvaluationsScreen());
        break;
      case 'addresses':
        _navigate(const BranchDirectoryScreen());
        break;
      case 'profile':
        setState(() => _bottomNavIndex = 4);
        break;
      case 'settings':
        _navigate(const AppSettingsScreen());
        break;
    }
  }

  void _navigate(Widget screen) {
    Navigator.push(context, MaterialPageRoute(builder: (_) => screen));
  }

  void _handleLogout() async {
    // إغلاق أي شاشات أو نوافذ فرعية والعودة للواجهة الرئيسية، ثم مسح الجلسة بيقين
    if (_scaffoldKey.currentState?.isDrawerOpen == true) {
      Navigator.of(context).pop();
    }
    Navigator.of(context).popUntil((route) => route.isFirst);
    await ref.read(authProvider.notifier).logout();
  }

  @override
  Widget build(BuildContext context) {
    final themeSettings = ref.watch(themeSettingsProvider);
    final isDark = Theme.of(context).brightness == Brightness.dark;

    // 🔔 المزامنة اللحظية للإشعار الدائم للوردية النشطة بالهاتف
    ref.listen<EmployeeDataState>(employeeDataProvider, (prev, next) {
      final snap = next.snapshot;
      if (snap != null) {
        if (snap.isShiftActive) {
          int startEpochMs = 0;
          if (snap.activeShiftStartEpoch != null) {
            startEpochMs = int.tryParse(snap.activeShiftStartEpoch!) ?? 0;
          }
          final startTime = startEpochMs > 0
              ? DateTime.fromMillisecondsSinceEpoch(startEpochMs)
              : DateTime.now();

          AppNotificationService.showOngoingShiftNotification(
            branchName:
                snap.activeShiftBranchName ??
                widget.user.branchName ??
                'الفرع المعتمد',
            startTime: startTime,
            isOnBreak: snap.isOnBreak,
          );
        } else {
          AppNotificationService.cancelOngoingShiftNotification();
        }
      }
    });

    final activeBranchName = _selectedBranchId.isEmpty
        ? 'جميع الفروع (شامل)'
        : (widget.user.branches
              .firstWhere(
                (b) => b.id == _selectedBranchId,
                orElse: () => BranchModel(id: '', name: 'الفرع'),
              )
              .name);

    return Scaffold(
      key: _scaffoldKey,
      drawer: EnterpriseDrawer(
        user: widget.user,
        activeTab: _activeTab,
        onTabSelected: _handleDrawerTabSelected,
        onLogout: _handleLogout,
      ),
      appBar: AppBar(
        leading: IconButton(
          icon: const Icon(Icons.menu_rounded, size: 24),
          onPressed: () => _scaffoldKey.currentState?.openDrawer(),
        ),
        title: Row(
          children: [
            Container(
              width: 34,
              height: 34,
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(
                  color: isDark
                      ? AppColors.darkBorder
                      : const Color(0xFFE2E8F0),
                ),
                boxShadow: [
                  BoxShadow(
                    color: Colors.black.withValues(alpha: 0.06),
                    blurRadius: 4,
                  ),
                ],
              ),
              padding: const EdgeInsets.all(2),
              child: ClipRRect(
                borderRadius: BorderRadius.circular(8),
                child: Image.asset(
                  'assets/images/app_logo.png',
                  fit: BoxFit.contain,
                ),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    'نظام إدارة الصيدليات',
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.bold,
                      color: isDark ? Colors.white : const Color(0xFF0F172A),
                    ),
                    overflow: TextOverflow.ellipsis,
                  ),
                  Text(
                    'بوابة الموظف الذكية',
                    style: TextStyle(
                      fontSize: 10,
                      color: isDark
                          ? Colors.grey.shade400
                          : const Color(0xFF64748B),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          // زر جرس الإشعارات مع نقطة تنبيه حية
          IconButton(
            icon: Stack(
              clipBehavior: Clip.none,
              children: [
                const Icon(Icons.notifications_outlined, size: 22),
                if (_getLiveNotifications(
                  ref.watch(employeeDataProvider).snapshot,
                ).any((n) => !n.isRead))
                  Positioned(
                    top: -2,
                    right: -2,
                    child: Container(
                      width: 8,
                      height: 8,
                      decoration: const BoxDecoration(
                        color: AppColors.danger,
                        shape: BoxShape.circle,
                      ),
                    ),
                  ),
              ],
            ),
            onPressed: _showNotificationsSheet,
          ),

          // زر اختيار الفروع للموظفين متعددي الفروع
          if (widget.user.isMultiBranch)
            TextButton.icon(
              onPressed: _showBranchSelector,
              style: TextButton.styleFrom(
                backgroundColor: themeSettings.primaryColor.withValues(
                  alpha: isDark ? 0.15 : 0.1,
                ),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(20),
                ),
              ),
              icon: Icon(
                Icons.location_on,
                size: 13,
                color: themeSettings.primaryColor,
              ),
              label: Text(
                activeBranchName,
                style: TextStyle(
                  fontSize: 10.5,
                  fontWeight: FontWeight.bold,
                  color: themeSettings.primaryColor,
                ),
              ),
            ),
          const SizedBox(width: 8),
        ],
      ),
      bottomNavigationBar: ModernBottomBar(
        currentIndex: _bottomNavIndex,
        onIndexChanged: (idx) => setState(() => _bottomNavIndex = idx),
      ),
      body: _buildCurrentView(),
    );
  }

  Widget _buildCurrentView() {
    switch (_bottomNavIndex) {
      case 0:
        return _buildHomeDashboard();
      case 1:
        return const AttendanceHistoryScreen();
      case 2:
        return const RequestsHubScreen();
      case 3:
        return const SalaryLedgerScreen();
      case 4:
        return ProfileScreen(user: widget.user);
      default:
        return _buildHomeDashboard();
    }
  }

  Widget _buildHomeDashboard() {
    final themeSettings = ref.watch(themeSettingsProvider);
    final isDark = Theme.of(context).brightness == Brightness.dark;

    final empState = ref.watch(employeeDataProvider);
    final snapshot = empState.snapshot;

    // 1. حساب ساعات العمل الفعلية المسجلة في الدورة المحاسبية المعتمدة بدقة تامة وبدون تراكم عشوائي
    final activeCycle =
        snapshot?.activePayrollCycle ??
        PeriodCycleService.getCycleDateRange(null, snapshot?.orgSettings);
    double workedHours = 0.0;

    if (snapshot != null) {
      for (final rec in snapshot.attendanceRecords) {
        if (activeCycle.containsDateStr(rec.date)) {
          workedHours += rec.workedHours;
        }
      }
    }

    // 2. رصيد الإجازات الفعلي
    final leaveBalanceDays =
        snapshot?.user.annualLeaveBalance ?? widget.user.annualLeaveBalance;

    // 3. ساعات الأذونات المستهلكة في الدورة المحاسبية الحالية
    double usedPermissionHours = 0.0;
    if (snapshot != null) {
      for (final p in snapshot.permissions) {
        if (activeCycle.containsDate(p.date) &&
            p.status == RequestStatus.approved) {
          usedPermissionHours += p.hours;
        }
      }
    }

    // 4. سلف الأدوية المستهلكة في الشهر الحالي
    double loanBalanceUsed = 0.0;
    if (snapshot != null) {
      for (final l in snapshot.loans) {
        if (l.loanType == LoanType.medicine &&
            (l.status == RequestStatus.approved ||
                l.status == RequestStatus.pending)) {
          loanBalanceUsed += l.amount;
        }
      }
    }

    // 5. الحد الأقصى لسلفة الأدوية
    final loanLimit =
        double.tryParse(
          snapshot?.orgSettings['maxMedicineLoanLimit']?.toString() ?? '1000',
        ) ??
        1000.0;

    return RefreshIndicator(
      color: themeSettings.primaryColor,
      onRefresh: () async {
        await ref.read(employeeDataProvider.notifier).loadAllData();
        await ref.read(requestsProvider.notifier).loadServerRequests();
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text(
                '🔄 تم تحديث ومزامنة بيانات الموظف والطلبات من السيرفر بنجاح',
              ),
            ),
          );
        }
      },
      child:
          (ref.watch(employeeDataProvider).isLoading &&
              ref.watch(employeeDataProvider).snapshot == null)
          ? const DashboardSkeleton()
          : SingleChildScrollView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const InAppConnectivityBanner(),
                  const SizedBox(height: 6),
                  // 🪪 بطاقة هوية الموظف (مطابقة تماماً للصورة 2)
                  Container(
                    padding: const EdgeInsets.all(16),
                    decoration: BoxDecoration(
                      gradient: LinearGradient(
                        colors: [
                          themeSettings.primaryColor.withValues(
                            alpha: isDark ? 0.2 : 0.12,
                          ),
                          AppColors.accentCyan.withValues(
                            alpha: isDark ? 0.08 : 0.05,
                          ),
                        ],
                        begin: Alignment.topRight,
                        end: Alignment.bottomLeft,
                      ),
                      borderRadius: BorderRadius.circular(20),
                      border: Border.all(
                        color: isDark
                            ? themeSettings.primaryColor.withValues(alpha: 0.3)
                            : const Color(0xFFE2E8F0),
                        width: 1.2,
                      ),
                      boxShadow: isDark
                          ? null
                          : [
                              BoxShadow(
                                color: const Color(0xFF0F172A)
                                    .withValues(alpha: 0.03),
                                blurRadius: 10,
                                offset: const Offset(0, 4),
                              ),
                            ],
                    ),
                    child: Row(
                      children: [
                        Container(
                          width: 54,
                          height: 54,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            border: Border.all(
                              color: themeSettings.primaryColor,
                              width: 2,
                            ),
                            boxShadow: [
                              BoxShadow(
                                color: themeSettings.primaryColor.withValues(
                                  alpha: 0.25,
                                ),
                                blurRadius: 8,
                                offset: const Offset(0, 3),
                              ),
                            ],
                          ),
                          child: ClipOval(
                            child:
                                ((snapshot?.user.fullPhotoUrl ??
                                            widget.user.fullPhotoUrl) !=
                                        null &&
                                    (snapshot?.user.fullPhotoUrl ??
                                            widget.user.fullPhotoUrl)!
                                        .isNotEmpty)
                                ? CachedNetworkImage(
                                    imageUrl:
                                        (snapshot?.user.fullPhotoUrl ??
                                        widget.user.fullPhotoUrl)!,
                                    fit: BoxFit.cover,
                                    placeholder: (_, _) => CircleAvatar(
                                      backgroundColor:
                                          themeSettings.primaryColor,
                                      child: Text(
                                        (snapshot?.user.name ??
                                                    widget.user.name)
                                                .isNotEmpty
                                            ? (snapshot?.user.name ??
                                                  widget.user.name)[0]
                                            : 'أ',
                                        style: const TextStyle(
                                          color: Colors.white,
                                          fontSize: 18,
                                          fontWeight: FontWeight.bold,
                                        ),
                                      ),
                                    ),
                                    errorWidget: (_, _, _) => CircleAvatar(
                                      backgroundColor:
                                          themeSettings.primaryColor,
                                      child: Text(
                                        (snapshot?.user.name ??
                                                    widget.user.name)
                                                .isNotEmpty
                                            ? (snapshot?.user.name ??
                                                  widget.user.name)[0]
                                            : 'أ',
                                        style: const TextStyle(
                                          color: Colors.white,
                                          fontSize: 18,
                                          fontWeight: FontWeight.bold,
                                        ),
                                      ),
                                    ),
                                  )
                                : CircleAvatar(
                                    backgroundColor: themeSettings.primaryColor,
                                    child: Text(
                                      (snapshot?.user.name ?? widget.user.name)
                                              .isNotEmpty
                                          ? (snapshot?.user.name ??
                                                widget.user.name)[0]
                                          : 'أ',
                                      style: const TextStyle(
                                        color: Colors.white,
                                        fontSize: 18,
                                        fontWeight: FontWeight.bold,
                                      ),
                                    ),
                                  ),
                          ),
                        ),
                        const SizedBox(width: 14),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                snapshot?.user.name ?? widget.user.name,
                                style: TextStyle(
                                  fontSize: 16,
                                  fontWeight: FontWeight.bold,
                                  color: isDark
                                      ? Colors.white
                                      : const Color(0xFF0F172A),
                                ),
                              ),
                              const SizedBox(height: 4),
                              Row(
                                children: [
                                  Container(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 8,
                                      vertical: 3,
                                    ),
                                    decoration: BoxDecoration(
                                      color: isDark
                                          ? Colors.black.withValues(alpha: 0.25)
                                          : const Color(0xFFF1F5F9),
                                      borderRadius: BorderRadius.circular(6),
                                      border: Border.all(
                                        color: isDark
                                            ? Colors.transparent
                                            : const Color(0xFFE2E8F0),
                                      ),
                                    ),
                                    child: Text(
                                      '${widget.user.jobTitle} | كود: ${widget.user.code}',
                                      style: TextStyle(
                                        fontSize: 11,
                                        fontWeight: FontWeight.bold,
                                        color: isDark
                                            ? Colors.white70
                                            : const Color(0xFF334155),
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                        // شارة رصيد الإجازات من الصورة 2
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 6,
                          ),
                          decoration: BoxDecoration(
                            color: AppColors.primaryDark,
                            borderRadius: BorderRadius.circular(12),
                          ),
                          child: Column(
                            children: [
                              const Text(
                                'رصيد الإجازات',
                                style: TextStyle(
                                  fontSize: 9,
                                  color: Colors.white70,
                                ),
                              ),
                              Text(
                                '$leaveBalanceDays يوم',
                                style: const TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.bold,
                                  color: Colors.white,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),

                  const SizedBox(height: 16),

                  // ⏱️ بطاقة البصمة الحية للموظف وحاجز تقييد البصمة
                  HeroClockInCard(
                    isShiftActive: snapshot?.isShiftActive ?? false,
                    isOnBreak: snapshot?.isOnBreak ?? false,
                    isOffline: !NetworkConnectivityService.instance.isOnline,
                    activeElapsedStr: _calculateElapsed(snapshot),
                    permissions: widget.user.permissions,
                    isMultiBranch: widget.user.isMultiBranch,
                    activeBranches: widget.user.branches,
                    selectedBranchId: _selectedBranchId,
                    onBranchChanged: (bId) =>
                        setState(() => _selectedBranchId = bId),
                    onClockIn: _handleClockIn,
                    onClockOut: _handleClockOut,
                    onTakeBreak: _handleTakeBreak,
                    onOpenBiometrics: () =>
                        _navigate(const BiometricKioskScreen()),
                  ),

                  const SizedBox(height: 16),

                  // 🏛️ شارة الدورة الشهرية المعتمدة رسمياً من الإدارة العليا
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 8,
                    ),
                    decoration: BoxDecoration(
                      color: isDark
                          ? const Color(0xFF1E293B)
                          : const Color(0xFFF1F5F9),
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(
                        color: AppColors.primary.withValues(alpha: 0.25),
                      ),
                    ),
                    child: Row(
                      children: [
                        const Icon(
                          Icons.verified_rounded,
                          size: 16,
                          color: AppColors.primary,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            'الدورة المعتمدة من الإدارة: ${activeCycle.label}',
                            style: const TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.bold,
                              color: AppColors.primary,
                            ),
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      ],
                    ),
                  ),

                  const SizedBox(height: 12),

                  // 🎯 حلقات الأنشطة والمؤشرات الحيوية الشهرية الحقيقية
                  RadialActivityRings(
                    workedHours: workedHours,
                    targetHours: 180.0,
                    leaveBalanceDays: leaveBalanceDays,
                    usedPermissionHours: usedPermissionHours,
                    loanBalanceUsed: loanBalanceUsed,
                    loanLimit: loanLimit,
                  ),

                  const SizedBox(height: 16),

                  // 📅 شريط الورديات الأسبوعي التفاعلي
                  const HorizontalShiftStrip(),

                  const SizedBox(height: 16),

                  // ⚡ شبكة الخدمات والطلبات السريعة (Bento Grid)
                  BentoActionGrid(
                    permissions: widget.user.permissions,
                    onApplyLeave: () =>
                        _navigate(CategoryRequestsScreen(category: 'leaves')),
                    onApplySwap: () =>
                        _navigate(CategoryRequestsScreen(category: 'swaps')),
                    onApplyLoan: () =>
                        _navigate(CategoryRequestsScreen(category: 'loans')),
                    onMissedPunch: () => _navigate(
                      CategoryRequestsScreen(category: 'missedPunches'),
                    ),
                    onViewSalary: () => setState(() => _bottomNavIndex = 3),
                    onViewBylaws: () => _navigate(const BylawsScreen()),
                  ),

                  const SizedBox(height: 30),
                ],
              ),
            ),
    );
  }
}
