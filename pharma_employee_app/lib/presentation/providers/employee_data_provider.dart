import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/services/app_realtime_socket_service.dart';
import '../../core/services/network_connectivity_service.dart';
import '../../core/services/offline_sync_engine.dart';
import '../../core/services/shift_persistence_service.dart';
import '../../data/repositories/employee_repository.dart';
import 'auth_provider.dart';

class EmployeeDataState {
  final EmployeeDataSnapshot? snapshot;
  final bool isLoading;
  final String? error;

  const EmployeeDataState({
    this.snapshot,
    this.isLoading = false,
    this.error,
  });

  EmployeeDataState copyWith({
    EmployeeDataSnapshot? snapshot,
    bool? isLoading,
    String? error,
  }) {
    return EmployeeDataState(
      snapshot: snapshot ?? this.snapshot,
      isLoading: isLoading ?? this.isLoading,
      error: error,
    );
  }
}

class EmployeeDataNotifier extends Notifier<EmployeeDataState> {
  EmployeeRepository get _repo => ref.read(employeeRepositoryProvider);

  @override
  EmployeeDataState build() {
    ref.watch(employeeRepositoryProvider);
    final authState = ref.watch(authProvider);

    EmployeeDataSnapshot? initialSnapshot;

    if (authState.isAuthenticated && authState.user != null) {
      final user = authState.user!;
      // 🚀 1. استرجاع فوري لحظي متزامن (0ms Synchronous Hydration) من الكاش المشفر
      final cachedMap = ShiftPersistenceService.instance.getCachedEmployeeSnapshotSync(user.code);
      if (cachedMap != null) {
        try {
          final cachedSnap = EmployeeRepository.parseSnapshotForTest(
            val: cachedMap,
            employeeCode: user.code,
          );
          final localShift = ShiftPersistenceService.instance.getShiftStateSync(cachedSnap.user.id, user.code);
          initialSnapshot = cachedSnap.copyWith(
            isLiveOnline: false,
            isShiftActive: localShift.isShiftActive,
            isOnBreak: localShift.isOnBreak,
            activeShiftBranchId: localShift.branchId ?? cachedSnap.activeShiftBranchId,
            activeShiftBranchName: localShift.branchName ?? cachedSnap.activeShiftBranchName,
            activeShiftTimeIn: localShift.timeIn ?? cachedSnap.activeShiftTimeIn,
            activeShiftStartEpoch: localShift.startEpoch != null
                ? localShift.startEpoch.toString()
                : cachedSnap.activeShiftStartEpoch,
            activeShiftData: localShift.activeShiftData ?? cachedSnap.activeShiftData,
          );
        } catch (_) {}
      }

      // إذا لم يتوفر كاش كامل، يتم استرداد حالة الوردية المستدامة فوراً فوق بيانات المستخدم
      if (initialSnapshot == null) {
        final localShift = ShiftPersistenceService.instance.getShiftStateSync(user.id, user.code);
        initialSnapshot = EmployeeDataSnapshot(
          user: user,
          isShiftActive: localShift.isShiftActive,
          isOnBreak: localShift.isOnBreak,
          activeShiftBranchId: localShift.branchId ?? user.branchId,
          activeShiftBranchName: localShift.branchName ?? user.branchName,
          activeShiftTimeIn: localShift.timeIn,
          activeShiftStartEpoch: localShift.startEpoch?.toString(),
          activeShiftData: localShift.activeShiftData,
        );
      }

      Future.microtask(() => loadData(user.code));
    }

    // 🔄 الاستماع التلقائي لمزامنة أي عنصر في طابور الأوفلاين لتحديث البيانات فوراً
    final subSync = OfflineSyncEngine.instance.onSyncedItem.listen((_) {
      refresh();
    });
    // 🌐 الاستماع التلقائي لعودة الإنترنت لتحديث الواجهة بالخلفية
    final subNet = NetworkConnectivityService.instance.onConnectivityChanged.listen((isOnline) {
      if (isOnline) {
        refresh();
      }
    });

    // ⚡ الاستماع لتحديثات سياسة الأذونات والحالة الفورية من السيرفر
    void onSocketEvent(String eventName, dynamic data) {
      if (eventName == 'permission_policy:updated' && data is Map) {
        updatePermissionPolicyInstant(Map<String, dynamic>.from(data));
      } else if (eventName == 'state:updated') {
        if (data is Map && data['value'] is Map) {
          final valMap = data['value'] as Map;
          final rawPol = valMap['permissionPolicy'] ?? (valMap['orgSettings'] is Map ? (valMap['orgSettings'] as Map)['permissionPolicy'] : null);
          if (rawPol is Map) {
            updatePermissionPolicyInstant(Map<String, dynamic>.from(rawPol));
          }
        }
      }
    }
    AppRealtimeSocketService.instance.addListener(onSocketEvent);

    ref.onDispose(() {
      subSync.cancel();
      subNet.cancel();
      AppRealtimeSocketService.instance.removeListener(onSocketEvent);
    });

    return EmployeeDataState(snapshot: initialSnapshot);
  }

  Future<void> loadData(String code) async {
    // استراتيجية Stale-While-Revalidate: الحفاظ على البيانات السابقة وتحديثها بالخلفية بسلاسة
    if (state.snapshot == null) {
      state = state.copyWith(isLoading: true, error: null);
    }
    try {
      final snap = await _repo.fetchEmployeeData(employeeCode: code);
      state = state.copyWith(
        snapshot: snap,
        isLoading: false,
      );
    } catch (e) {
      // 🛡️ صمام أمان فائق: إذا تعذر جلب البيانات وكان الـ snapshot فارغاً، نبني كائناً احتياطياً فورياً من بيانات الموظف الموثقة محلياً
      if (state.snapshot == null) {
        final authUser = ref.read(authProvider).user;
        if (authUser != null) {
          final localShift = ShiftPersistenceService.instance.getShiftStateSync(authUser.id, authUser.code);
          final fallbackSnap = EmployeeDataSnapshot(
            user: authUser,
            isLiveOnline: false,
            isShiftActive: localShift.isShiftActive,
            isOnBreak: localShift.isOnBreak,
            activeShiftBranchId: localShift.branchId ?? authUser.branchId,
            activeShiftBranchName: localShift.branchName ?? authUser.branchName,
            activeShiftTimeIn: localShift.timeIn,
            activeShiftStartEpoch: localShift.startEpoch?.toString(),
            activeShiftData: localShift.activeShiftData,
          );
          state = state.copyWith(
            snapshot: fallbackSnap,
            isLoading: false,
          );
          return;
        }
      }

      state = state.copyWith(
        isLoading: false,
        error: e.toString().replaceAll('Exception: ', ''),
      );
    }
  }

  Future<void> refresh() async {
    final user = ref.read(authProvider).user;
    if (user != null) {
      await loadData(user.code);
    }
  }

  /// ⚡ تحديث فوري لحظي (0ms Instant Live Update) لسياسة الأذونات الشهرية على الموبايل
  void updatePermissionPolicyInstant(Map<String, dynamic> policy) {
    if (state.snapshot == null) return;
    final currentOrg = Map<String, dynamic>.from(state.snapshot!.orgSettings);
    currentOrg['permissionPolicy'] = policy;
    final updatedSnap = state.snapshot!.copyWith(orgSettings: currentOrg);
    state = state.copyWith(snapshot: updatedSnap);

    final code = state.snapshot!.user.code;
    ShiftPersistenceService.instance.updateCachedOrgSettingsSync(code, currentOrg);
  }

  /// ⚡ تحديث فوري لحظي (0ms Instant Live Update) لصلاحيات شاشات الموبايل بدون أي انتظار شبكي
  void updateMobilePermissionsInstant(Map<String, dynamic> mobilePermissions) {
    if (state.snapshot == null) return;
    final currentOrg = Map<String, dynamic>.from(state.snapshot!.orgSettings);
    currentOrg['mobileAppPermissions'] = mobilePermissions;
    final updatedSnap = state.snapshot!.copyWith(orgSettings: currentOrg);
    state = state.copyWith(snapshot: updatedSnap);

    // حفظ فوري في صندوق Hive المشفر
    final code = state.snapshot!.user.code;
    ShiftPersistenceService.instance.updateCachedOrgSettingsSync(code, currentOrg);
  }

  /// ⚡ تحديث فوري لحظي (0ms Optimistic UI) لبدء الوردية مع حفظ مستدام
  void applyOptimisticClockIn({required String branchId, required String branchName}) {
    if (state.snapshot == null) return;
    final now = DateTime.now();
    final timeStr = '${now.hour.toString().padLeft(2, '0')}:${now.minute.toString().padLeft(2, '0')}';
    final dateStr = '${now.year}-${now.month.toString().padLeft(2, '0')}-${now.day.toString().padLeft(2, '0')}';

    final shiftData = {
      'shiftId': 'shift_opt_${now.millisecondsSinceEpoch}',
      'branchId': branchId,
      'branchName': branchName,
      'date': dateStr,
      'timeIn': timeStr,
      'startEpoch': now.millisecondsSinceEpoch,
      'isPaused': false,
      'isOnBreak': false,
    };

    final updatedSnap = state.snapshot!.copyWith(
      isShiftActive: true,
      isOnBreak: false,
      activeShiftBranchId: branchId,
      activeShiftBranchName: branchName,
      activeShiftTimeIn: timeStr,
      activeShiftStartEpoch: now.millisecondsSinceEpoch.toString(),
      activeShiftData: shiftData,
    );
    state = state.copyWith(snapshot: updatedSnap);

    // 💾 حفظ الحالة فوراً في الذاكرة المشفرة المستدامة
    ShiftPersistenceService.instance.recordLocalClockIn(
      employeeId: state.snapshot!.user.id,
      employeeCode: state.snapshot!.user.code,
      branchId: branchId,
      branchName: branchName,
      timeStr: timeStr,
      dateStr: dateStr,
      startEpoch: now.millisecondsSinceEpoch,
      isPendingSync: true,
    );
  }

  /// ⚡ تحديث فوري لحظي (0ms Optimistic UI) لتبديل حالة الاستراحة (البريك) مع حفظ مستدام
  void applyOptimisticBreakToggle({required bool isOnBreak}) {
    if (state.snapshot == null) return;
    final now = DateTime.now();
    final timeStr = '${now.hour.toString().padLeft(2, '0')}:${now.minute.toString().padLeft(2, '0')}';

    final currentData = state.snapshot!.activeShiftData != null 
        ? Map<String, dynamic>.from(state.snapshot!.activeShiftData!) 
        : <String, dynamic>{};
    currentData['isOnBreak'] = isOnBreak;
    currentData['isPaused'] = isOnBreak;
    if (isOnBreak) {
      currentData['breakStartTime'] = timeStr;
      currentData['pauseStartEpoch'] = now.millisecondsSinceEpoch;
    } else {
      currentData['breakEndTime'] = timeStr;
    }

    final updatedSnap = state.snapshot!.copyWith(
      isOnBreak: isOnBreak,
      activeShiftData: currentData,
    );
    state = state.copyWith(snapshot: updatedSnap);

    // 💾 حفظ الحالة فوراً في الذاكرة المشفرة المستدامة
    ShiftPersistenceService.instance.recordLocalBreakToggle(
      employeeId: state.snapshot!.user.id,
      employeeCode: state.snapshot!.user.code,
      isOnBreak: isOnBreak,
      timeStr: timeStr,
    );
  }

  /// ⚡ تحديث فوري لحظي (0ms Optimistic UI) لإنهاء الوردية مع حفظ مستدام
  void applyOptimisticClockOut() {
    if (state.snapshot == null) return;
    final user = state.snapshot!.user;
    final updatedSnap = state.snapshot!.copyWith(
      isShiftActive: false,
      isOnBreak: false,
      activeShiftTimeIn: null,
      activeShiftStartEpoch: null,
      activeShiftData: null,
    );
    state = state.copyWith(snapshot: updatedSnap);

    // 💾 حفظ الحالة فوراً في الذاكرة المشفرة المستدامة
    ShiftPersistenceService.instance.recordLocalClockOut(
      user.id,
      employeeCode: user.code,
    );
  }

  /// ⚡ تحديث فوري لحظي (0ms Optimistic UI) لطلب إعادة تعيين البصمة
  void applyOptimisticBiometricResetRequest({required String reason}) {
    if (state.snapshot == null) return;
    final now = DateTime.now();
    final updatedSnap = state.snapshot!.copyWith(
      pendingBiometricRequest: {
        'id': 'bio_reset_opt_${now.millisecondsSinceEpoch}',
        'type': 'biometric_reset',
        'status': 'pending_admin',
        'reason': reason,
        'createdAt': now.toIso8601String(),
      },
    );
    state = state.copyWith(snapshot: updatedSnap);
  }

  /// ⚡ تحديث فوري لحظي (0ms Optimistic UI) لطلب تسجيل بصمة جديدة
  void applyOptimisticBiometricRegistration({required String descriptor}) {
    if (state.snapshot == null) return;
    final now = DateTime.now();
    final updatedSnap = state.snapshot!.copyWith(
      hasFaceDescriptor: false,
      isFaceResetApproved: false,
      pendingBiometricRequest: {
        'id': 'bio_reg_opt_${now.millisecondsSinceEpoch}',
        'type': 'biometric_registration',
        'status': 'pending_admin',
        'descriptor': descriptor,
        'has_face_descriptor': true,
        'createdAt': now.toIso8601String(),
      },
    );
    state = state.copyWith(snapshot: updatedSnap);
  }

  void clearState() {
    state = const EmployeeDataState();
  }

  Future<void> loadAllData() => refresh();
}

final employeeDataProvider = NotifierProvider<EmployeeDataNotifier, EmployeeDataState>(EmployeeDataNotifier.new);
