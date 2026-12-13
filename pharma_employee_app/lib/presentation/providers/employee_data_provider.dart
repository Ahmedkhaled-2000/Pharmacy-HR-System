import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/services/app_realtime_socket_service.dart';
import '../../core/services/network_connectivity_service.dart';
import '../../core/services/offline_sync_engine.dart';
import '../../core/services/shift_persistence_service.dart';
import '../../data/models/permission_model.dart';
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
  bool _isFetching = false;
  DateTime? _lastFetchAt;
  Timer? _timedGrantExpiryTimer;

  @override
  EmployeeDataState build() {
    ref.watch(employeeRepositoryProvider);
    final authKey = ref.watch(
      authProvider.select((s) => (s.isAuthenticated, s.user?.id ?? '', s.user?.code ?? '')),
    );
    final authState = ref.read(authProvider);

    EmployeeDataSnapshot? initialSnapshot;

    if (authKey.$1 && authState.isAuthenticated && authState.user != null) {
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

    // ⚡ الاستماع اللحظي الفوري لكافة تحديثات الصلاحيات وحالة المنظومة من السيرفر (< 1ms)
    void onSocketEvent(String eventName, dynamic data) {
      if (eventName == 'permission_policy:updated' && data is Map) {
        updatePermissionPolicyInstant(Map<String, dynamic>.from(data));
      } else if (eventName == 'mobile_permissions:updated') {
        if (data is Map &&
            (data.containsKey('global') ||
                data.containsKey('branches') ||
                data.containsKey('employees') ||
                data.containsKey('displayMode'))) {
          updateMobilePermissionsInstant(Map<String, dynamic>.from(data));
        } else {
          unawaited(syncAuthoritativePermissionsOnly());
        }
      } else if (eventName == 'permissions:employee_access_updated' ||
          eventName == 'socket:connected') {
        unawaited(syncAuthoritativePermissionsOnly());
      } else if (eventName == 'entity:changed' && data is Map) {
        if (data['entityType'] == 'orgSettings' && data['data'] is Map) {
          final orgMap = Map<String, dynamic>.from(data['data'] as Map);
          if (orgMap['mobileAppPermissions'] is Map) {
            updateMobilePermissionsInstant(
              Map<String, dynamic>.from(orgMap['mobileAppPermissions'] as Map),
            );
          }
          if (orgMap['permissionPolicy'] is Map) {
            updatePermissionPolicyInstant(
              Map<String, dynamic>.from(orgMap['permissionPolicy'] as Map),
            );
          }
        } else if (const {
          'requests',
          'permissionRequests',
          'permissions',
          'employees',
          'loans',
          'leaveRequests',
          'adjustments',
        }.contains(data['entityType']?.toString())) {
          final rawData = data['data'];
          final curUser = state.snapshot?.user;
          if (rawData is Map && curUser != null) {
            final eId = rawData['employeeId']?.toString().trim() ?? rawData['id']?.toString().trim() ?? '';
            final eCode = rawData['employeeCode']?.toString().trim() ?? rawData['code']?.toString().trim() ?? '';
            if (eId.isEmpty || eId == curUser.id || eCode == curUser.code) {
              unawaited(refresh(force: true));
            }
          } else {
            unawaited(refresh(force: true));
          }
        }
      } else if (eventName == 'request:updated' || eventName == 'requests:batch_saved') {
        final curUser = state.snapshot?.user;
        if (data is Map && curUser != null) {
          final reqObj = data['request'] is Map ? (data['request'] as Map) : data;
          final eId = reqObj['employeeId']?.toString().trim() ?? '';
          final eCode = reqObj['employeeCode']?.toString().trim() ?? '';
          if (eId.isEmpty || eId == curUser.id || eCode == curUser.code) {
            unawaited(refresh(force: true));
          }
        } else {
          unawaited(refresh(force: true));
        }
      } else if (eventName == 'state:updated') {
        if (data is Map && data['value'] is Map) {
          final valMap = data['value'] as Map;
          final orgMap = valMap['orgSettings'] is Map ? (valMap['orgSettings'] as Map) : null;
          final rawPol = valMap['permissionPolicy'] ?? orgMap?['permissionPolicy'];
          if (rawPol is Map) {
            updatePermissionPolicyInstant(Map<String, dynamic>.from(rawPol));
          }
          final rawMob = orgMap?['mobileAppPermissions'];
          if (rawMob is Map) {
            updateMobilePermissionsInstant(Map<String, dynamic>.from(rawMob));
          }
        }
      }
    }
    AppRealtimeSocketService.instance.addListener(onSocketEvent);

    _timedGrantExpiryTimer?.cancel();
    _timedGrantExpiryTimer = Timer.periodic(const Duration(seconds: 15), (_) {
      final snap = state.snapshot;
      if (snap == null || snap.user.activeTimedGrants.isEmpty) return;
      final nowDt = DateTime.now();
      bool hasExpired = false;
      for (final g in snap.user.activeTimedGrants) {
        if (g['permanent'] == true || g['expiresAt'] == null) continue;
        final expDt = DateTime.tryParse(g['expiresAt'].toString());
        if (expDt != null && !expDt.isAfter(nowDt)) {
          hasExpired = true;
          break;
        }
      }
      if (!hasExpired) return;
      final mobCfg = snap.orgSettings['mobileAppPermissions'] is Map
          ? Map<String, dynamic>.from(snap.orgSettings['mobileAppPermissions'] as Map)
          : <String, dynamic>{};
      updateMobilePermissionsInstant(mobCfg);
      unawaited(syncAuthoritativePermissionsOnly());
    });

    ref.onDispose(() {
      subSync.cancel();
      subNet.cancel();
      _timedGrantExpiryTimer?.cancel();
      _timedGrantExpiryTimer = null;
      AppRealtimeSocketService.instance.removeListener(onSocketEvent);
    });

    return EmployeeDataState(snapshot: initialSnapshot);
  }

  Future<void> loadData(String code) async {
    await _loadDataInternal(code, force: false);
  }

  Future<void> _loadDataInternal(String code, {bool force = false}) async {
    if (_isFetching) return;
    if (!force &&
        state.snapshot != null &&
        _lastFetchAt != null &&
        DateTime.now().difference(_lastFetchAt!) < const Duration(seconds: 12)) {
      return;
    }
    _isFetching = true;
    // استراتيجية Stale-While-Revalidate: الحفاظ على البيانات السابقة وتحديثها بالخلفية بسلاسة
    if (state.snapshot == null) {
      state = state.copyWith(isLoading: true, error: null);
    }
    try {
      final snap = await _repo.fetchEmployeeData(employeeCode: code);
      _lastFetchAt = DateTime.now();
      state = state.copyWith(
        snapshot: snap,
        isLoading: false,
      );
      if (snap.user.id.isNotEmpty) {
        ref.read(authProvider.notifier).updateUser(snap.user);
      }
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
    } finally {
      _isFetching = false;
    }
  }

  Future<void> refresh({bool force = false}) async {
    final user = ref.read(authProvider).user;
    if (user != null) {
      await _loadDataInternal(user.code, force: force);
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

  /// ⚡ تحديث فوري لحظي (0ms Instant Live Update) لصلاحيات شاشات الموبايل + إعادة حساب PermissionModel وتحديث الجلسة
  void updateMobilePermissionsInstant(Map<String, dynamic> mobilePermissions) {
    if (state.snapshot == null) return;
    final currentSnap = state.snapshot!;
    final currentOrg = Map<String, dynamic>.from(currentSnap.orgSettings);
    currentOrg['mobileAppPermissions'] = mobilePermissions;

    final currentUser = currentSnap.user;
    final resolvedMode =
        mobilePermissions['displayMode']?.toString() ??
        currentUser.mobileDisplayMode;
    final empMapForResolve = {
      ...currentUser.toMap(),
      'isSuperAdmin': currentUser.isSuperAdmin,
      'isOwner': currentUser.isOwner,
    };
    final updatedPermissions = PermissionModel.resolveHierarchical(
      empJson: empMapForResolve,
      orgSettings: currentOrg,
    );
    final updatedBlockModes = PermissionModel.resolveScreenBlockModes(
      empJson: empMapForResolve,
      orgSettings: currentOrg,
    );
    final updatedGrants = PermissionModel.extractActiveTimedGrants(
      empJson: empMapForResolve,
      orgSettings: currentOrg,
    );
    final updatedUser = currentUser.copyWith(
      permissions: updatedPermissions,
      mobileDisplayMode: resolvedMode,
      screenBlockModes: updatedBlockModes,
      activeTimedGrants: updatedGrants,
    );

    final updatedSnap = currentSnap.copyWith(
      user: updatedUser,
      orgSettings: currentOrg,
    );
    state = state.copyWith(snapshot: updatedSnap);

    // مزامنة الجلسة الحية فوراً لضمان انعكاس التعديل في كل الشاشات دون إعادة تشغيل
    ref.read(authProvider.notifier).updateUser(updatedUser);

    // حفظ غير حاجز في صندوق Hive المشفر
    final code = updatedUser.code;
    unawaited(Future.microtask(() {
      ShiftPersistenceService.instance.updateCachedOrgSettingsSync(code, currentOrg);
    }));
  }

  /// 🔄 مزامنة خفيفة وفورية (< 20ms) للصلاحيات المعتمدة من السيرفر عند تغير الهاش أو إعادة الاتصال
  Future<void> syncAuthoritativePermissionsOnly() async {
    final currentUser = state.snapshot?.user ?? ref.read(authProvider).user;
    if (currentUser == null || currentUser.isDirectBranchTerminal) return;
    final code = currentUser.code.isNotEmpty ? currentUser.code : currentUser.id;
    if (code.trim().isEmpty) return;
    try {
      final authPerms = await _repo.fetchAuthoritativePermissions(code.trim());
      if (authPerms == null) return;
      final updatedUser = currentUser.copyWith(
        permissions: authPerms.permissions,
        mobileDisplayMode: authPerms.displayMode,
        screenBlockModes: authPerms.screenBlockModes,
        activeTimedGrants: authPerms.activeTimedGrants,
        permissionsHash: authPerms.hash,
      );
      if (state.snapshot != null) {
        state = state.copyWith(
          snapshot: state.snapshot!.copyWith(user: updatedUser),
        );
      }
      ref.read(authProvider.notifier).updateUser(updatedUser);
    } catch (_) {}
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
    _isFetching = false;
    _lastFetchAt = null;
    _timedGrantExpiryTimer?.cancel();
    _timedGrantExpiryTimer = null;
    state = const EmployeeDataState();
  }

  Future<void> loadAllData({bool force = false}) => refresh(force: force);
}

final employeeDataProvider = NotifierProvider<EmployeeDataNotifier, EmployeeDataState>(EmployeeDataNotifier.new);
