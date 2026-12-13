import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/services/app_realtime_socket_service.dart';
import '../../core/services/network_connectivity_service.dart';
import '../../core/services/offline_sync_engine.dart';
import '../../core/services/shift_persistence_service.dart';
import '../../data/models/request_models.dart';
import '../../data/models/user_model.dart';
import '../../data/repositories/employee_repository.dart';
import 'auth_provider.dart';

class RequestsState {
  final List<LeaveRequest> leaves;
  final List<PermissionRequest> permissions;
  final List<LoanRequest> loans;
  final List<ShiftSwapRequest> swaps;
  final List<MissedPunchRequest> missedPunches;
  final List<ResignationRequest> resignations;
  final bool isLoading;
  final String statusFilter; // 'all' | 'pending' | 'approved' | 'rejected'

  const RequestsState({
    this.leaves = const [],
    this.permissions = const [],
    this.loans = const [],
    this.swaps = const [],
    this.missedPunches = const [],
    this.resignations = const [],
    this.isLoading = false,
    this.statusFilter = 'all',
  });

  RequestsState copyWith({
    List<LeaveRequest>? leaves,
    List<PermissionRequest>? permissions,
    List<LoanRequest>? loans,
    List<ShiftSwapRequest>? swaps,
    List<MissedPunchRequest>? missedPunches,
    List<ResignationRequest>? resignations,
    bool? isLoading,
    String? statusFilter,
  }) {
    return RequestsState(
      leaves: leaves ?? this.leaves,
      permissions: permissions ?? this.permissions,
      loans: loans ?? this.loans,
      swaps: swaps ?? this.swaps,
      missedPunches: missedPunches ?? this.missedPunches,
      resignations: resignations ?? this.resignations,
      isLoading: isLoading ?? this.isLoading,
      statusFilter: statusFilter ?? this.statusFilter,
    );
  }
}

class RequestsNotifier extends Notifier<RequestsState> {
  EmployeeRepository get _employeeRepo => ref.read(employeeRepositoryProvider);
  bool _isFetching = false;
  DateTime? _lastFetchAt;

  @override
  RequestsState build() {
    ref.watch(employeeRepositoryProvider);
    final authKey = ref.watch(
      authProvider.select((s) => (s.isAuthenticated, s.user?.id ?? '', s.user?.code ?? '')),
    );
    final authState = ref.read(authProvider);
    if (!authKey.$1 || !authState.isAuthenticated || authState.user == null) {
      return const RequestsState();
    }

    final user = authState.user!;
    RequestsState initialState = const RequestsState();

    // 🚀 استرجاع فوري متزامن لكافة طلبات الموظف من الكاش المحلي (0ms Synchronous Hydration)
    final cachedMap = ShiftPersistenceService.instance
        .getCachedEmployeeSnapshotSync(user.code);
    if (cachedMap != null) {
      try {
        final cachedSnap = EmployeeRepository.parseSnapshotForTest(
          val: cachedMap,
          employeeCode: user.code,
        );
        initialState = RequestsState(
          leaves: cachedSnap.leaves,
          permissions: cachedSnap.permissions,
          loans: cachedSnap.loans,
          swaps: cachedSnap.swaps,
          missedPunches: cachedSnap.missedPunches,
          resignations: cachedSnap.resignations,
        );
      } catch (_) {}
    }

    // 🔄 الاستماع لمزامنة الطلبات غير المتصلة لتحديث القائمة فوراً
    final sub = OfflineSyncEngine.instance.onSyncedItem.listen((item) {
      if (item.type == 'request') {
        loadServerRequests(user.code);
      }
    });

    final subNet = NetworkConnectivityService.instance.onConnectivityChanged
        .listen((isOnline) {
          if (isOnline) {
            forceReloadServerRequests(user.code);
          }
        });

    void onSocketEvent(String eventName, dynamic data) {
      if (!ref.mounted) return;
      bool matchesMe(Map m) {
        final eId = m['employeeId']?.toString().trim() ?? '';
        final eCode = m['employeeCode']?.toString().trim() ?? '';
        if (eId.isEmpty && eCode.isEmpty) return true;
        return eId == user.id || eCode == user.code;
      }

      if (eventName == 'request:updated' || eventName == 'request:created') {
        if (data is Map) {
          final m = Map<String, dynamic>.from(data);
          final reqObj = m['request'] is Map
              ? Map<String, dynamic>.from(m['request'] as Map)
              : m;
          if (matchesMe(reqObj)) {
            _patchIncomingRequestIfApplicable(reqObj);
            forceReloadServerRequests(user.code);
          }
        } else {
          forceReloadServerRequests(user.code);
        }
      } else if (eventName == 'entity:changed' && data is Map) {
        final eType = data['entityType']?.toString() ?? '';
        if (const {
          'requests',
          'permissionRequests',
          'permissions',
          'leaveRequests',
          'loans',
          'shiftSwaps',
          'resignationRequests',
        }.contains(eType)) {
          final rawData = data['data'];
          if (rawData is Map) {
            final dm = Map<String, dynamic>.from(rawData);
            if (matchesMe(dm)) {
              _patchIncomingRequestIfApplicable(dm);
              forceReloadServerRequests(user.code);
            }
          } else {
            forceReloadServerRequests(user.code);
          }
        }
      } else if (eventName == 'requests:batch_saved' ||
          eventName == 'state:updated') {
        forceReloadServerRequests(user.code);
      }
    }

    AppRealtimeSocketService.instance.addListener(onSocketEvent);

    ref.onDispose(() {
      sub.cancel();
      subNet.cancel();
      AppRealtimeSocketService.instance.removeListener(onSocketEvent);
    });

    Future.microtask(() => loadServerRequests(user.code));

    return initialState;
  }

  void _patchIncomingRequestIfApplicable(Map<String, dynamic> raw) {
    final id = raw['id']?.toString() ?? '';
    if (id.isEmpty) return;
    final type = (raw['type'] ?? raw['requestType'] ?? '').toString().toLowerCase();
    final isPerm = type == 'permission' ||
        type.contains('perm') ||
        raw.containsKey('permType') ||
        id.startsWith('perm_');
    if (isPerm) {
      try {
        final parsed = PermissionRequest.fromJson({
          ...raw,
          'reason': raw['reason'] ?? raw['details'] ?? '',
          'adminNote': raw['rejectionReason'] ?? raw['adminNotes'] ?? raw['adminNote'] ?? raw['comment'],
        });
        final idx = state.permissions.indexWhere((p) => p.id == id);
        if (idx >= 0) {
          final updated = [...state.permissions];
          updated[idx] = parsed;
          state = state.copyWith(permissions: updated);
        } else {
          state = state.copyWith(permissions: [parsed, ...state.permissions]);
        }
      } catch (_) {}
    }
  }

  void clearState() {
    _isFetching = false;
    _lastFetchAt = null;
    state = const RequestsState();
  }

  Future<void> loadServerRequests([String? employeeCode]) async {
    await _loadServerRequestsInternal(employeeCode, false);
  }

  Future<void> forceReloadServerRequests([String? employeeCode]) async {
    await _loadServerRequestsInternal(employeeCode, true);
  }

  Future<void> _loadServerRequestsInternal([String? employeeCode, bool force = false]) async {
    final code = (employeeCode != null && employeeCode.trim().isNotEmpty)
        ? employeeCode.trim()
        : (ref.read(authProvider).user?.code ?? '');
    if (code.isEmpty) return;
    if (_isFetching) return;
    if (!force &&
        _lastFetchAt != null &&
        DateTime.now().difference(_lastFetchAt!) < const Duration(seconds: 12)) {
      return;
    }
    _isFetching = true;

    if (state.leaves.isEmpty &&
        state.permissions.isEmpty &&
        state.loans.isEmpty) {
      state = state.copyWith(isLoading: true);
    }

    try {
      final snapshot = await _employeeRepo.fetchEmployeeData(
        employeeCode: code,
      );
      _lastFetchAt = DateTime.now();
      if (!ref.mounted) return;
      state = state.copyWith(
        leaves: snapshot.leaves,
        loans: snapshot.loans,
        swaps: snapshot.swaps,
        permissions: snapshot.permissions,
        missedPunches: snapshot.missedPunches,
        resignations: snapshot.resignations,
        isLoading: false,
      );
    } catch (_) {
      if (!ref.mounted) return;
      state = state.copyWith(isLoading: false);
    } finally {
      _isFetching = false;
    }
  }

  void setFilter(String filter) {
    state = state.copyWith(statusFilter: filter);
  }

  Future<void> addLeave(LeaveRequest req, {UserModel? user}) async {
    state = state.copyWith(leaves: [req, ...state.leaves]);
    if (user != null) {
      await _employeeRepo.submitRequestToServer(
        user: user,
        requestType: 'leave',
        reqId: req.id,
        reason: req.reason,
        details:
            'طلب إجازة ${req.type.labelAr} لمدة ${req.daysCount} يوم من ${req.startDate.toString().split(' ')[0]} إلى ${req.endDate.toString().split(' ')[0]}',
        targetBranchId: req.branchId ?? user.branchId,
        targetBranchName: req.branchName ?? user.branchName,
        extraPayload: req.toJson(),
      );
    }
  }

  Future<void> addPermission(PermissionRequest req, {UserModel? user}) async {
    state = state.copyWith(permissions: [req, ...state.permissions]);
    if (user != null) {
      try {
        await _employeeRepo.submitRequestToServer(
          user: user,
          requestType: 'permission',
          reqId: req.id,
          reason: req.reason,
          details:
              'إذن خروج مؤقت لمدة ${req.hours} ساعة من ${req.exitTime} إلى ${req.returnTime}',
          targetBranchId: req.branchId ?? user.branchId,
          targetBranchName: req.branchName ?? user.branchName,
          extraPayload: req.toJson(),
        );
      } catch (e) {
        // تراجع فوري عن الإضافة المتفائلة في حال رفض الخادم الطلب (مثل تجاوز الحد الشهري)
        state = state.copyWith(
          permissions: state.permissions.where((p) => p.id != req.id).toList(),
        );
        rethrow;
      }
    }
  }

  Future<void> addLoan(LoanRequest req, {UserModel? user}) async {
    state = state.copyWith(loans: [req, ...state.loans]);
    if (user != null) {
      final resolvedReqType =
          req.loanType == LoanType.medicine ? 'meds' : 'loan';
      await _employeeRepo.submitRequestToServer(
        user: user,
        requestType: resolvedReqType,
        reqId: req.id,
        reason: req.reason,
        details:
            'طلب ${req.loanType.labelAr} بمبلغ ${req.amount} ج.م على ${req.installmentsCount} أقساط',
        targetBranchId: req.branchId ?? user.branchId,
        targetBranchName: req.branchName ?? user.branchName,
        extraPayload: req.toJson(),
      );
    }
  }

  Future<void> addSwap(ShiftSwapRequest req, {UserModel? user}) async {
    state = state.copyWith(swaps: [req, ...state.swaps]);
    if (user != null) {
      await _employeeRepo.submitRequestToServer(
        user: user,
        requestType: 'swap',
        reqId: req.id,
        reason: req.reason,
        details:
            'طلب تبديل وردية مع ${req.targetEmployeeName} بتاريخ ${req.shiftDate.toString().split(' ')[0]}',
        targetBranchId: req.branchId,
        targetBranchName: req.branchName,
        extraPayload: req.toJson(),
      );
    }
  }

  Future<void> addMissedPunch(MissedPunchRequest req, {UserModel? user}) async {
    state = state.copyWith(missedPunches: [req, ...state.missedPunches]);
    if (user != null) {
      await _employeeRepo.submitRequestToServer(
        user: user,
        requestType: 'missed_punch',
        reqId: req.id,
        reason: req.reason,
        details:
            'توثيق وردية يدوية بتاريخ ${req.punchDate.toString().split(' ')[0]} (${req.checkIn} - ${req.checkOut})',
        targetBranchId: req.branchId,
        targetBranchName: req.branchName,
        extraPayload: req.toJson(),
      );
    }
  }

  Future<void> addResignation(ResignationRequest req, {UserModel? user}) async {
    state = state.copyWith(resignations: [req, ...state.resignations]);
    if (user != null) {
      await _employeeRepo.submitRequestToServer(
        user: user,
        requestType: 'resignation',
        reqId: req.id,
        reason: req.reason,
        details:
            'طلب استقالة وإخلاء طرف - آخر يوم عمل: ${req.lastWorkingDay.toString().split(' ')[0]}',
        targetBranchId: user.branchId,
        targetBranchName: user.branchName,
        extraPayload: req.toJson(),
      );
    }
  }
}

final requestsProvider = NotifierProvider<RequestsNotifier, RequestsState>(
  RequestsNotifier.new,
);
