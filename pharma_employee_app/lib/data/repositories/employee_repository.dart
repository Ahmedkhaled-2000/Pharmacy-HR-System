import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/network/api_client.dart';
import '../models/user_model.dart';
import '../models/branch_model.dart';
import '../models/permission_model.dart';
import '../models/request_models.dart';
import '../models/attendance_model.dart';
import '../models/roster_model.dart';
import '../../core/services/period_cycle_service.dart';
import '../../core/services/payroll_calculation_service.dart';
import '../../core/services/offline_sync_engine.dart';
import '../../core/services/shift_persistence_service.dart';
import '../../core/services/network_connectivity_service.dart';
import '../../core/services/security_service.dart';

class EmployeeDataSnapshot {
  final UserModel user;
  final List<LeaveRequest> leaves;
  final List<PermissionRequest> permissions;
  final List<LoanRequest> loans;
  final List<ShiftSwapRequest> swaps;
  final List<MissedPunchRequest> missedPunches;
  final List<ResignationRequest> resignations;
  final List<AttendanceRecord> attendanceRecords;
  final List<ShiftRosterItem> rosterItems;
  final List<Map<String, dynamic>> penalties;
  final List<Map<String, dynamic>> lateIncidents;
  final List<Map<String, dynamic>> adjustments;
  final List<Map<String, dynamic>> evaluations;
  final List<Map<String, dynamic>> secondments;
  final List<Map<String, dynamic>> delayTiers;
  final List<Map<String, dynamic>> complaints;
  final List<Map<String, dynamic>> disciplinaryPolicy;
  final List<Map<String, dynamic>> bylawsSections;
  final String bylawsText;
  final Map<String, dynamic> orgSettings;
  final List<Map<String, dynamic>> salaries;
  final List<Map<String, dynamic>> allEmployees;
  final List<BranchModel> allBranches;
  final Map<String, dynamic> activeRosterSchedule;
  final bool hasFaceDescriptor;
  final String? faceDescriptor;
  final bool isFaceResetApproved;
  final Map<String, dynamic>? pendingBiometricRequest;
  final bool isLiveOnline;
  final bool isShiftActive;
  final bool isOnBreak;
  final Map<String, dynamic>? activeShiftData;
  final String? activeShiftStartEpoch;
  final String? activeShiftTimeIn;
  final String? activeShiftBranchId;
  final String? activeShiftBranchName;
  final Map<String, dynamic> allFaceDescriptors;
  final Map<String, dynamic> ipRestrictions;
  final PayrollCycleRange? activePayrollCycle;
  final Map<String, dynamic> allActiveShifts;
  final List<dynamic> allShifts;
  final String? authoritativePayrollMonth;
  final Map<String, dynamic>? authoritativePayrollSummary;
  final Map<String, dynamic>? authoritativeTimeline;
  final Map<String, dynamic>? pendingProfileUpdate;
  final List<String> acknowledgedPayslipMonths;

  EmployeeDataSnapshot copyWith({
    UserModel? user,
    List<LeaveRequest>? leaves,
    List<PermissionRequest>? permissions,
    List<LoanRequest>? loans,
    List<ShiftSwapRequest>? swaps,
    List<MissedPunchRequest>? missedPunches,
    List<ResignationRequest>? resignations,
    List<AttendanceRecord>? attendanceRecords,
    List<ShiftRosterItem>? rosterItems,
    List<Map<String, dynamic>>? penalties,
    List<Map<String, dynamic>>? lateIncidents,
    List<Map<String, dynamic>>? adjustments,
    List<Map<String, dynamic>>? evaluations,
    List<Map<String, dynamic>>? secondments,
    List<Map<String, dynamic>>? complaints,
    List<Map<String, dynamic>>? delayTiers,
    List<Map<String, dynamic>>? disciplinaryPolicy,
    List<Map<String, dynamic>>? bylawsSections,
    String? bylawsText,
    Map<String, dynamic>? orgSettings,
    List<Map<String, dynamic>>? salaries,
    List<Map<String, dynamic>>? allEmployees,
    List<BranchModel>? allBranches,
    Map<String, dynamic>? activeRosterSchedule,
    bool? hasFaceDescriptor,
    String? faceDescriptor,
    bool? isFaceResetApproved,
    Map<String, dynamic>? pendingBiometricRequest,
    bool? isLiveOnline,
    bool? isShiftActive,
    bool? isOnBreak,
    Map<String, dynamic>? activeShiftData,
    String? activeShiftStartEpoch,
    String? activeShiftTimeIn,
    String? activeShiftBranchId,
    String? activeShiftBranchName,
    Map<String, dynamic>? allFaceDescriptors,
    Map<String, dynamic>? ipRestrictions,
    PayrollCycleRange? activePayrollCycle,
    Map<String, dynamic>? allActiveShifts,
    List<dynamic>? allShifts,
    String? authoritativePayrollMonth,
    Map<String, dynamic>? authoritativePayrollSummary,
    Map<String, dynamic>? authoritativeTimeline,
    Map<String, dynamic>? pendingProfileUpdate,
    List<String>? acknowledgedPayslipMonths,
  }) {
    return EmployeeDataSnapshot(
      user: user ?? this.user,
      leaves: leaves ?? this.leaves,
      permissions: permissions ?? this.permissions,
      loans: loans ?? this.loans,
      swaps: swaps ?? this.swaps,
      missedPunches: missedPunches ?? this.missedPunches,
      resignations: resignations ?? this.resignations,
      attendanceRecords: attendanceRecords ?? this.attendanceRecords,
      rosterItems: rosterItems ?? this.rosterItems,
      penalties: penalties ?? this.penalties,
      lateIncidents: lateIncidents ?? this.lateIncidents,
      adjustments: adjustments ?? this.adjustments,
      evaluations: evaluations ?? this.evaluations,
      secondments: secondments ?? this.secondments,
      complaints: complaints ?? this.complaints,
      delayTiers: delayTiers ?? this.delayTiers,
      disciplinaryPolicy: disciplinaryPolicy ?? this.disciplinaryPolicy,
      bylawsSections: bylawsSections ?? this.bylawsSections,
      bylawsText: bylawsText ?? this.bylawsText,
      orgSettings: orgSettings ?? this.orgSettings,
      salaries: salaries ?? this.salaries,
      allEmployees: allEmployees ?? this.allEmployees,
      allBranches: allBranches ?? this.allBranches,
      activeRosterSchedule: activeRosterSchedule ?? this.activeRosterSchedule,
      hasFaceDescriptor: hasFaceDescriptor ?? this.hasFaceDescriptor,
      faceDescriptor: faceDescriptor ?? this.faceDescriptor,
      isFaceResetApproved: isFaceResetApproved ?? this.isFaceResetApproved,
      pendingBiometricRequest:
          pendingBiometricRequest ?? this.pendingBiometricRequest,
      isLiveOnline: isLiveOnline ?? this.isLiveOnline,
      isShiftActive: isShiftActive ?? this.isShiftActive,
      isOnBreak: isOnBreak ?? this.isOnBreak,
      activeShiftData: (isShiftActive == false)
          ? null
          : (activeShiftData ?? this.activeShiftData),
      activeShiftStartEpoch: (isShiftActive == false)
          ? null
          : (activeShiftStartEpoch ?? this.activeShiftStartEpoch),
      activeShiftTimeIn: (isShiftActive == false)
          ? null
          : (activeShiftTimeIn ?? this.activeShiftTimeIn),
      activeShiftBranchId: (isShiftActive == false)
          ? null
          : (activeShiftBranchId ?? this.activeShiftBranchId),
      activeShiftBranchName: (isShiftActive == false)
          ? null
          : (activeShiftBranchName ?? this.activeShiftBranchName),
      allFaceDescriptors: allFaceDescriptors ?? this.allFaceDescriptors,
      ipRestrictions: ipRestrictions ?? this.ipRestrictions,
      activePayrollCycle: activePayrollCycle ?? this.activePayrollCycle,
      allActiveShifts: allActiveShifts ?? this.allActiveShifts,
      allShifts: allShifts ?? this.allShifts,
      authoritativePayrollMonth:
          authoritativePayrollMonth ?? this.authoritativePayrollMonth,
      authoritativePayrollSummary:
          authoritativePayrollSummary ?? this.authoritativePayrollSummary,
      authoritativeTimeline:
          authoritativeTimeline ?? this.authoritativeTimeline,
      pendingProfileUpdate: pendingProfileUpdate ?? this.pendingProfileUpdate,
      acknowledgedPayslipMonths:
          acknowledgedPayslipMonths ?? this.acknowledgedPayslipMonths,
    );
  }

  /// 🔍 استرجاع ذري وموثوق للوردية النشطة أو المفتوحة لأي موظف بالمنظومة
  Map<String, dynamic>? getActiveShiftForEmployee(
    String empId, [
    String? empCode,
  ]) {
    final cleanId = empId.replaceAll('emp_', '').trim();
    final cleanCode = (empCode ?? '').replaceAll('emp_', '').trim();
    if (cleanId.isEmpty && cleanCode.isEmpty) return null;

    final candidateKeys = <String>{
      empId.trim(),
      'emp_$cleanId',
      cleanId,
      if (empCode != null && empCode.trim().isNotEmpty) ...[
        empCode.trim(),
        'emp_$cleanCode',
        cleanCode,
      ],
    };

    // 1. فحص خريطة الورديات النشطة بالذاكرة السريعة (allActiveShifts)
    for (final k in candidateKeys) {
      if (allActiveShifts.containsKey(k) && allActiveShifts[k] is Map) {
        final act = Map<String, dynamic>.from(allActiveShifts[k] as Map);
        final startEpoch = act['startEpoch'] ?? act['startTime'];
        final num? sEpoch = startEpoch is num
            ? startEpoch
            : num.tryParse(startEpoch?.toString() ?? '');
        if (sEpoch != null && sEpoch > 0) {
          final elapsedHours =
              (DateTime.now().millisecondsSinceEpoch - sEpoch) / (3600 * 1000);
          if (elapsedHours > 36) continue; // وردية مهجورة متجاوزة 36 ساعة
        }
        return act;
      }
    }

    // فحص إضافي في قيم allActiveShifts
    for (final entry in allActiveShifts.values) {
      if (entry is Map) {
        final eId = entry['employeeId']
            ?.toString()
            .replaceAll('emp_', '')
            .trim();
        final eCode = entry['employeeCode']
            ?.toString()
            .replaceAll('emp_', '')
            .trim();
        final isMatch =
            (cleanId.isNotEmpty && (eId == cleanId || eCode == cleanId)) ||
            (cleanCode.isNotEmpty && (eId == cleanCode || eCode == cleanCode));
        if (isMatch) {
          final act = Map<String, dynamic>.from(entry);
          final startEpoch = act['startEpoch'] ?? act['startTime'];
          final num? sEpoch = startEpoch is num
              ? startEpoch
              : num.tryParse(startEpoch?.toString() ?? '');
          if (sEpoch != null && sEpoch > 0) {
            final elapsedHours =
                (DateTime.now().millisecondsSinceEpoch - sEpoch) /
                (3600 * 1000);
            if (elapsedHours > 36) continue;
          }
          return act;
        }
      }
    }

    // 2. فحص سجلات الورديات العامة (allShifts) لمعرفة ما إذا كانت هناك وردية مفتوحة بدون انصراف
    for (final s in allShifts) {
      if (s is Map) {
        final sEmpId =
            s['employeeId']?.toString().replaceAll('emp_', '').trim() ?? '';
        final sEmpCode =
            s['employeeCode']?.toString().replaceAll('emp_', '').trim() ?? '';

        final isMatch =
            (cleanId.isNotEmpty &&
                (sEmpId == cleanId || sEmpCode == cleanId)) ||
            (cleanCode.isNotEmpty &&
                (sEmpId == cleanCode || sEmpCode == cleanCode));

        if (isMatch) {
          final tOut = s['timeOut'] ?? s['checkOut'] ?? '';
          final tIn = s['timeIn'] ?? s['checkIn'] ?? '';
          final isOpen =
              tIn.toString().isNotEmpty &&
              (tOut == null ||
                  tOut.toString().trim().isEmpty ||
                  tOut.toString().trim() == '--:--' ||
                  tOut.toString().trim() == '—' ||
                  tOut.toString().trim() == '-' ||
                  tOut.toString().trim() == 'قيد العمل الآن' ||
                  s['isLiveActive'] == true);

          if (isOpen) {
            return Map<String, dynamic>.from(s);
          }
        }
      }
    }

    return null;
  }

  const EmployeeDataSnapshot({
    required this.user,
    this.leaves = const [],
    this.permissions = const [],
    this.loans = const [],
    this.swaps = const [],
    this.missedPunches = const [],
    this.resignations = const [],
    this.attendanceRecords = const [],
    this.rosterItems = const [],
    this.penalties = const [],
    this.lateIncidents = const [],
    this.adjustments = const [],
    this.evaluations = const [],
    this.secondments = const [],
    this.complaints = const [],
    this.delayTiers = const [],
    this.disciplinaryPolicy = const [],
    this.bylawsSections = const [],
    this.bylawsText = '',
    this.orgSettings = const {},
    this.salaries = const [],
    this.allEmployees = const [],
    this.allBranches = const [],
    this.activeRosterSchedule = const {},
    this.hasFaceDescriptor = false,
    this.faceDescriptor,
    this.isFaceResetApproved = false,
    this.pendingBiometricRequest,
    this.isLiveOnline = false,
    this.isShiftActive = false,
    this.isOnBreak = false,
    this.activeShiftData,
    this.activeShiftStartEpoch,
    this.activeShiftTimeIn,
    this.activeShiftBranchId,
    this.activeShiftBranchName,
    this.allFaceDescriptors = const {},
    this.ipRestrictions = const {},
    this.activePayrollCycle,
    this.allActiveShifts = const {},
    this.allShifts = const [],
    this.authoritativePayrollMonth,
    this.authoritativePayrollSummary,
    this.authoritativeTimeline,
    this.pendingProfileUpdate,
    this.acknowledgedPayslipMonths = const [],
  });
}

class EmployeeRepository {
  final ApiClient _apiClient;
  static final Map<String, Future<EmployeeDataSnapshot>> _inFlightFetches = {};

  EmployeeRepository({ApiClient? apiClient})
    : _apiClient = apiClient ?? ApiClient();

  static const String _storageKey = 'pharmacy-tracker-data';

  // 🧬 كاش الذاكرة الحية الموحد لبصمات الوجه لكافة موظفي الفروع
  static final Map<String, String> _globalFaceDescriptors = {};

  /// فهرسة بصمة الوجه للموظف بكافة المفاتيح (ID, Code, emp_id, emp_code)
  static void indexFaceDescriptor(String id, String code, String descriptor) {
    if (descriptor.isEmpty || descriptor == 'null' || descriptor == '[]') {
      return;
    }
    final cleanId = id.replaceAll('emp_', '').trim();
    final cleanCode = code.replaceAll('emp_', '').trim();
    if (id.isNotEmpty) _globalFaceDescriptors[id] = descriptor;
    if (cleanId.isNotEmpty) {
      _globalFaceDescriptors[cleanId] = descriptor;
      _globalFaceDescriptors['emp_$cleanId'] = descriptor;
    }
    if (code.isNotEmpty) _globalFaceDescriptors[code] = descriptor;
    if (cleanCode.isNotEmpty) {
      _globalFaceDescriptors[cleanCode] = descriptor;
      _globalFaceDescriptors['emp_$cleanCode'] = descriptor;
    }
  }

  /// استرجاع البصمة من كاش الذاكرة الحية (0ms)
  static String? getCachedFaceDescriptor(String id, [String? code]) {
    final cleanId = id.replaceAll('emp_', '').trim();
    final cleanCode = code?.replaceAll('emp_', '').trim() ?? '';
    return _globalFaceDescriptors[id] ??
        _globalFaceDescriptors[cleanId] ??
        _globalFaceDescriptors['emp_$cleanId'] ??
        (code != null ? _globalFaceDescriptors[code] : null) ??
        (cleanCode.isNotEmpty ? _globalFaceDescriptors[cleanCode] : null) ??
        (cleanCode.isNotEmpty
            ? _globalFaceDescriptors['emp_$cleanCode']
            : null);
  }

  /// ⚡ استرجاع بصمة وجه موظف بالطلب الفوري من الكاش الحي أو المخزن المحلي أو السيرفر (JIT Fetch)
  Future<String?> getFaceDescriptorForEmployee(
    String id, [
    String? code,
  ]) async {
    final inMem = getCachedFaceDescriptor(id, code);
    if (inMem != null && inMem.isNotEmpty) return inMem;

    // 1. فحص التخزين المحلي الآمن المشفر (المستوى الثاني 0ms)
    final cleanId = id.replaceAll('emp_', '').trim();
    final cleanCode = code?.replaceAll('emp_', '').trim() ?? '';
    final candidateKeys = <String>{
      if (id.isNotEmpty) id,
      if (cleanId.isNotEmpty) cleanId,
      if (cleanId.isNotEmpty) 'emp_$cleanId',
      if (code != null && code.isNotEmpty) code,
      if (cleanCode.isNotEmpty) cleanCode,
      if (cleanCode.isNotEmpty) 'emp_$cleanCode',
    };

    for (final k in candidateKeys) {
      try {
        final localFace = await SecurityService.instance.read(
          'app_face_descriptor_$k',
        );
        if (localFace != null &&
            localFace.trim().isNotEmpty &&
            localFace != 'null' &&
            localFace != '[]') {
          indexFaceDescriptor(id, code ?? '', localFace);
          return localFace;
        }
      } catch (_) {}
    }

    // 2. الجلب من السيرفر السحابي وحفظه محلياً في المخزن الدائم
    try {
      final res = await _apiClient
          .get(
            '/faces',
            queryParameters: {'employee_id': id.isNotEmpty ? id : (code ?? '')},
          )
          .timeout(const Duration(milliseconds: 3500));

      if (res.statusCode == 200 && res.data is Map) {
        final fData = res.data['data'];
        if (fData is Map && fData['descriptor'] != null) {
          final desc = fData['descriptor'];
          final strDesc = desc is String ? desc : jsonEncode(desc);
          if (strDesc.isNotEmpty && strDesc != 'null' && strDesc != '[]') {
            indexFaceDescriptor(id, code ?? '', strDesc);
            // حفظ دائم في المخزن الآمن المشفر للأوفلاين
            try {
              if (id.isNotEmpty) {
                await SecurityService.instance.write(
                  'app_face_descriptor_$id',
                  strDesc,
                );
              }
              if (cleanId.isNotEmpty) {
                await SecurityService.instance.write(
                  'app_face_descriptor_$cleanId',
                  strDesc,
                );
              }
              if (cleanCode.isNotEmpty) {
                await SecurityService.instance.write(
                  'app_face_descriptor_$cleanCode',
                  strDesc,
                );
              }
            } catch (_) {}
            return strDesc;
          }
        }
      }
    } catch (e) {
      debugPrint('[EmployeeRepo] getFaceDescriptorForEmployee note: $e');
    }
    return null;
  }

  /// 🧬 تحميل واستباق بصمات موظفي الفرع في الخلفية لكشك البصمة الميداني
  Future<void> preloadFaceDescriptors({String? branchId}) async {
    try {
      final res = await _apiClient
          .get(
            '/faces',
            queryParameters: branchId != null && branchId.isNotEmpty
                ? {'branch_id': branchId}
                : null,
          )
          .timeout(const Duration(milliseconds: 5000));

      if (res.statusCode == 200 && res.data is Map) {
        final fData = res.data['data'];
        if (fData is List) {
          for (final f in fData) {
            if (f is Map &&
                f['employee_id'] != null &&
                f['descriptor'] != null) {
              final eId = f['employee_id'].toString().trim();
              final desc = f['descriptor'];
              final strDesc = desc is String ? desc : jsonEncode(desc);
              if (strDesc.isNotEmpty && strDesc != 'null' && strDesc != '[]') {
                indexFaceDescriptor(eId, '', strDesc);
              }
            }
          }
        }
      }
    } catch (e) {
      debugPrint('[EmployeeRepo] preloadFaceDescriptors note: $e');
    }
  }

  /// 💰 جلب ملخص مسير الراتب والخط الزمني المعتمد لدورة مالية محددة من السيرفر
  Future<Map<String, dynamic>?> fetchEmployeePayrollSummary(
    String employeeCode,
    String month,
  ) async {
    final cleanCode = employeeCode.trim();
    final cleanMonth = month.trim();
    if (cleanCode.isEmpty || cleanMonth.isEmpty) return null;
    if (!NetworkConnectivityService.instance.isOnline) return null;
    try {
      final res = await _apiClient
          .get(
            '/employee/payroll-summary',
            queryParameters: {'employeeCode': cleanCode, 'month': cleanMonth},
          )
          .timeout(const Duration(milliseconds: 5000));
      if (res.statusCode == 200 && res.data is Map) {
        final body = Map<String, dynamic>.from(res.data as Map);
        if (body['success'] == true) {
          return body;
        }
      }
    } catch (e) {
      debugPrint('[EmployeeRepo] fetchEmployeePayrollSummary note: $e');
    }
    return null;
  }

  /// جلب البيانات الحقيقية الكاملة للموظف مع دمج الطلبات المتزامنة (Single-Flight Deduplication)
  Future<EmployeeDataSnapshot> fetchEmployeeData({
    required String employeeCode,
  }) {
    final cleanCode = employeeCode.trim();
    if (cleanCode.isEmpty) {
      return Future.error(Exception('يرجى تحديد كود الموظف'));
    }

    final existing = _inFlightFetches[cleanCode];
    if (existing != null) {
      return existing;
    }

    final future = _fetchEmployeeDataInternal(cleanCode).whenComplete(() {
      _inFlightFetches.remove(cleanCode);
    });
    _inFlightFetches[cleanCode] = future;
    return future;
  }

  Future<EmployeeDataSnapshot> _fetchEmployeeDataInternal(
    String cleanCode,
  ) async {
    // ⚡ 1. صمام الأمان الفوري فائق السرعة في وضع عدم الاتصال (Instant Offline Bailout)
    // إذا كان الهاتف غير متصل بالإنترنت، لا ننتظر مهلة انتهاء الاتصال (8 ثوانٍ) ونرجع الكاش المحلي في أقل من 2ms!
    if (!NetworkConnectivityService.instance.isOnline) {
      debugPrint(
        '📴 [EmployeeRepo] وضع عدم الاتصال نشط — استرجاع فوري فائق السرعة من الكاش المحلي للموظف $cleanCode...',
      );
      final cachedVal =
          ShiftPersistenceService.instance.getCachedEmployeeSnapshotSync(
            cleanCode,
          ) ??
          await ShiftPersistenceService.instance.getCachedEmployeeSnapshot(
            cleanCode,
          );
      if (cachedVal != null) {
        final cachedSnapshot = _parseLiveSnapshot(
          cachedVal,
          cleanCode,
          _globalFaceDescriptors,
        );
        final localShift = ShiftPersistenceService.instance.getShiftStateSync(
          cachedSnapshot.user.id,
          cleanCode,
        );

        debugPrint(
          '✅ [EmployeeRepo] تم استرجاع كاش الموظف الفوري بنجاح (وضع الأوفلاين 📴). حالة الوردية: ${localShift.isShiftActive}',
        );
        return cachedSnapshot.copyWith(
          isLiveOnline: false,
          isShiftActive: localShift.isShiftActive,
          isOnBreak: localShift.isOnBreak,
          activeShiftBranchId:
              localShift.branchId ?? cachedSnapshot.activeShiftBranchId,
          activeShiftBranchName:
              localShift.branchName ?? cachedSnapshot.activeShiftBranchName,
          activeShiftTimeIn:
              localShift.timeIn ?? cachedSnapshot.activeShiftTimeIn,
          activeShiftStartEpoch: localShift.startEpoch != null
              ? localShift.startEpoch.toString()
              : cachedSnapshot.activeShiftStartEpoch,
          activeShiftData:
              localShift.activeShiftData ?? cachedSnapshot.activeShiftData,
        );
      }
    }

    try {
      // 🚀 المسار السريع ذو الحجم الخفيف: جلب لقطة الموظف المخصصة (~25 KB بدلاً من 10 MB)
      try {
        final fastRes = await _apiClient
            .get(
              '/employee/dashboard-snapshot',
              queryParameters: {'employeeCode': cleanCode},
            )
            .timeout(const Duration(milliseconds: 3500));

        if (fastRes.statusCode == 200 && fastRes.data != null) {
          final fBody = fastRes.data;
          if (fBody is Map && fBody['value'] is Map) {
            final Map<String, dynamic> val = Map<String, dynamic>.from(
              fBody['value'] as Map,
            );

            // استخراج بصمات الوجه المرسلة ضمن اللقطة السريعة (SQL employee_faces + State)
            final Map<String, dynamic> snapFaces = Map<String, dynamic>.from(
              _globalFaceDescriptors,
            );
            if (val['faceDescriptors'] is Map) {
              (val['faceDescriptors'] as Map).forEach((k, v) {
                if (v != null) {
                  final s = v is String ? v : jsonEncode(v);
                  if (s.isNotEmpty && s != 'null' && s != '[]') {
                    snapFaces[k.toString().trim()] = s;
                  }
                }
              });
            }
            if (val['user'] is Map) {
              final uMap = val['user'] as Map;
              final uDesc = uMap['face_descriptor'];
              if (uDesc != null) {
                final s = uDesc is String ? uDesc : jsonEncode(uDesc);
                if (s.isNotEmpty && s != 'null' && s != '[]') {
                  final uId = uMap['id']?.toString().trim() ?? '';
                  final uCode = uMap['code']?.toString().trim() ?? cleanCode;
                  if (uId.isNotEmpty) snapFaces[uId] = s;
                  if (uCode.isNotEmpty) {
                    snapFaces[uCode] = s;
                    snapFaces['emp_${uCode.replaceAll('emp_', '')}'] = s;
                  }
                }
              }
            }

            // 💾 حفظ كاش محلي فائق الخفة للموظف (25 KB فقط)
            await ShiftPersistenceService.instance.cacheEmployeeSnapshot(
              cleanCode,
              val,
            );
            final liveSnapshot = _parseLiveSnapshot(val, cleanCode, snapFaces);

            final localShift = ShiftPersistenceService.instance
                .getShiftStateSync(liveSnapshot.user.id, cleanCode);
            if (localShift.isPendingSync) {
              debugPrint(
                '🔄 [EmployeeRepo] دمج حالة الوردية المحلية المعلقة فوق الاستجابة السريعة...',
              );
              return liveSnapshot.copyWith(
                isShiftActive: localShift.isShiftActive,
                isOnBreak: localShift.isOnBreak,
                activeShiftBranchId: localShift.branchId,
                activeShiftBranchName: localShift.branchName,
                activeShiftTimeIn: localShift.timeIn,
                activeShiftStartEpoch: localShift.startEpoch?.toString(),
                activeShiftData: localShift.activeShiftData,
              );
            } else {
              if (liveSnapshot.isShiftActive) {
                await ShiftPersistenceService.instance.saveShiftState(
                  liveSnapshot.user.id,
                  PersistentShiftState(
                    isShiftActive: true,
                    isOnBreak: liveSnapshot.isOnBreak,
                    branchId: liveSnapshot.activeShiftBranchId,
                    branchName: liveSnapshot.activeShiftBranchName,
                    timeIn: liveSnapshot.activeShiftTimeIn,
                    startEpoch:
                        int.tryParse(
                          liveSnapshot.activeShiftStartEpoch ?? '',
                        ) ??
                        DateTime.now().millisecondsSinceEpoch,
                    activeShiftData: liveSnapshot.activeShiftData,
                    isPendingSync: false,
                    lastUpdatedEpoch: DateTime.now().millisecondsSinceEpoch,
                  ),
                  employeeCode: cleanCode,
                );
              } else {
                await ShiftPersistenceService.instance.recordLocalClockOut(
                  liveSnapshot.user.id,
                  employeeCode: cleanCode,
                );
              }
              debugPrint(
                '⚡ [EmployeeRepo] تم جلب وترطيب بيانات الموظف عبر اللقطة السريعة بنجاح (25 KB).',
              );
              return liveSnapshot;
            }
          }
        }
      } catch (fastErr) {
        debugPrint(
          'ℹ️ [EmployeeRepo] Fast snapshot notice (fallback to full sync): $fastErr',
        );
      }

      final futures = await Future.wait([
        _apiClient.get('/settings', queryParameters: {'key': _storageKey}),
        _apiClient.get('/faces').catchError((err) {
          debugPrint('[Faces] Error loading faces in parallel: $err');
          return Response(
            requestOptions: RequestOptions(path: '/faces'),
            statusCode: 500,
          );
        }),
      ]);

      final response = futures[0];
      final facesRes = futures[1];

      final body = response.data;
      if (body != null && body['value'] != null) {
        final dynamic rawVal = body['value'];
        final Map<String, dynamic> val = rawVal is String
            ? (await compute(_decodeJsonMapWorker, rawVal))
            : Map<String, dynamic>.from(rawVal as Map);

        // جلب بصمات الوجه الحيوية المسجلة رسمياً من السيرفر
        final Map<String, dynamic> allFaces = {};
        if (facesRes.statusCode == 200 && facesRes.data is Map) {
          final fData = facesRes.data['data'];
          if (fData is List) {
            for (final f in fData) {
              if (f is Map && f['employee_id'] != null) {
                final eId = f['employee_id'].toString().trim();
                final desc = f['descriptor'];
                if (desc != null) {
                  final strDesc = desc is String ? desc : jsonEncode(desc);
                  if (strDesc.isNotEmpty &&
                      strDesc != 'null' &&
                      strDesc != '[]') {
                    allFaces[eId] = strDesc;
                  }
                }
              }
            }
          }
        }

        // تعزيز وفهرسة البصمات بكل من id و code لكل موظف
        final rawEmps = val['employees'] as List<dynamic>? ?? [];
        for (final emp in rawEmps) {
          if (emp is! Map) continue;
          final id = emp['id']?.toString().trim() ?? '';
          final c = emp['code']?.toString().trim() ?? '';
          final directDesc = emp['face_descriptor'];
          if (directDesc != null) {
            final descStr = directDesc is String
                ? directDesc
                : jsonEncode(directDesc);
            if (descStr.isNotEmpty && descStr != 'null' && descStr != '[]') {
              if (id.isNotEmpty) allFaces[id] = descStr;
              if (c.isNotEmpty) allFaces[c] = descStr;
            }
          }
          final existingFace = allFaces[id] ?? allFaces[c];
          if (existingFace != null) {
            final faceStr = existingFace is String
                ? existingFace
                : jsonEncode(existingFace);
            if (faceStr.isNotEmpty && faceStr != 'null' && faceStr != '[]') {
              if (id.isNotEmpty) allFaces[id] = faceStr;
              if (c.isNotEmpty) allFaces[c] = faceStr;
            }
          }
        }

        // 💾 حفظ كاش محلي كامل لبيانات الموظف للاسترجاع السريع في وضع الأوفلاين
        await ShiftPersistenceService.instance.cacheEmployeeSnapshot(
          cleanCode,
          val,
        );

        // 🚀 تفكيك ومطابقة مصفوفات البيانات الضخمة في Isolate خلفي منعاً لأي تعليق للواجهة (0% ANR)
        final liveSnapshot = await compute(
          _parseSnapshotWorker,
          ParseSnapshotWorkerArgs(
            val: val,
            employeeCode: cleanCode,
            allFaces: allFaces,
          ),
        );

        // 🔄 فحص دمج حالة الوردية المحلية إذا كانت هناك بصمة معلقة لم تُزامن بعد
        final localShift = ShiftPersistenceService.instance.getShiftStateSync(
          liveSnapshot.user.id,
          cleanCode,
        );
        if (localShift.isPendingSync) {
          debugPrint(
            '🔄 [EmployeeRepo] دمج حالة الوردية المحلية المعلقة فوق استجابة السيرفر...',
          );
          return liveSnapshot.copyWith(
            isShiftActive: localShift.isShiftActive,
            isOnBreak: localShift.isOnBreak,
            activeShiftBranchId: localShift.branchId,
            activeShiftBranchName: localShift.branchName,
            activeShiftTimeIn: localShift.timeIn,
            activeShiftStartEpoch: localShift.startEpoch?.toString(),
            activeShiftData: localShift.activeShiftData,
          );
        } else {
          // 💾 مزامنة حالة الوردية المعتمدة من السيرفر في الكاش المستدام محلياً
          if (liveSnapshot.isShiftActive) {
            await ShiftPersistenceService.instance.saveShiftState(
              liveSnapshot.user.id,
              PersistentShiftState(
                isShiftActive: true,
                isOnBreak: liveSnapshot.isOnBreak,
                branchId: liveSnapshot.activeShiftBranchId,
                branchName: liveSnapshot.activeShiftBranchName,
                timeIn: liveSnapshot.activeShiftTimeIn,
                startEpoch:
                    int.tryParse(liveSnapshot.activeShiftStartEpoch ?? '') ??
                    DateTime.now().millisecondsSinceEpoch,
                activeShiftData: liveSnapshot.activeShiftData,
                isPendingSync: false,
                lastUpdatedEpoch: DateTime.now().millisecondsSinceEpoch,
              ),
              employeeCode: cleanCode,
            );
          } else if (!localShift.isPendingSync && localShift.isShiftActive) {
            // إذا أنهى الموظف الوردية على السيرفر، يتم تحديث الحالة المحلية
            await ShiftPersistenceService.instance.recordLocalClockOut(
              liveSnapshot.user.id,
              employeeCode: cleanCode,
            );
          }
        }

        return liveSnapshot;
      }
    } catch (e) {
      if (e is Exception && e.toString().contains('غير مسجل')) {
        rethrow;
      }

      debugPrint(
        '🌐 [EmployeeRepo] تعذر جلب البيانات أونلاين ($e) — جاري فحص الكاش المحلي للموظف $cleanCode...',
      );
      // 🛡️ استرجاع الكاش المحلي فائق السرعة في وضع عدم الاتصال (Offline Stale-While-Revalidate)
      final cachedVal =
          ShiftPersistenceService.instance.getCachedEmployeeSnapshotSync(
            cleanCode,
          ) ??
          await ShiftPersistenceService.instance.getCachedEmployeeSnapshot(
            cleanCode,
          );
      if (cachedVal != null) {
        final cachedSnapshot = _parseLiveSnapshot(
          cachedVal,
          cleanCode,
          const {},
        );
        final localShift = ShiftPersistenceService.instance.getShiftStateSync(
          cachedSnapshot.user.id,
          cleanCode,
        );

        debugPrint(
          '✅ [EmployeeRepo] تم استرجاع كاش الموظف بنجاح (وضع الأوفلاين 📴). حالة الوردية: ${localShift.isShiftActive}',
        );
        return cachedSnapshot.copyWith(
          isLiveOnline: false,
          isShiftActive: localShift.isShiftActive,
          isOnBreak: localShift.isOnBreak,
          activeShiftBranchId:
              localShift.branchId ?? cachedSnapshot.activeShiftBranchId,
          activeShiftBranchName:
              localShift.branchName ?? cachedSnapshot.activeShiftBranchName,
          activeShiftTimeIn:
              localShift.timeIn ?? cachedSnapshot.activeShiftTimeIn,
          activeShiftStartEpoch: localShift.startEpoch != null
              ? localShift.startEpoch.toString()
              : cachedSnapshot.activeShiftStartEpoch,
          activeShiftData:
              localShift.activeShiftData ?? cachedSnapshot.activeShiftData,
        );
      }
    }

    throw Exception(
      'تعذر الاتصال بالسيرفر أو جلب بيانات الموظف بكود $cleanCode',
    );
  }

  /// استخراج كائن فحص البيانات للأغراض البرمجية والاختبارات
  static EmployeeDataSnapshot parseSnapshotForTest({
    required Map<String, dynamic> val,
    required String employeeCode,
    Map<String, dynamic> allFaces = const {},
  }) {
    return _parseLiveSnapshot(
      val,
      employeeCode,
      Map<String, dynamic>.from(allFaces),
    );
  }

  static EmployeeDataSnapshot _parseLiveSnapshot(
    Map<String, dynamic> val,
    String employeeCode, [
    Map<String, dynamic> allFaces = const {},
  ]) {
    final Map<String, dynamic> resolvedFaces = Map<String, dynamic>.from(
      allFaces,
    );
    if (val['faceDescriptors'] is Map) {
      (val['faceDescriptors'] as Map).forEach((k, v) {
        if (v != null) {
          final s = v is String ? v : jsonEncode(v);
          if (s.isNotEmpty && s != 'null' && s != '[]') {
            resolvedFaces[k.toString().trim()] = s;
          }
        }
      });
    }
    final List<dynamic> employees = val['employees'] as List<dynamic>? ?? [];
    final List<dynamic> rawBranches = val['branches'] as List<dynamic>? ?? [];
    final Map<String, dynamic> ipRestrictions = val['ipRestrictions'] is Map
        ? Map<String, dynamic>.from(val['ipRestrictions'] as Map)
        : {};

    // تجميع وتوحيد كافة الطلبات من كافة المصفوفات المعتمدة بالسيرفر باختيار النسخة الأحدث دوماً
    final List<dynamic> rawRequests = [];
    final Map<String, int> reqIndexById = {};
    bool shouldReplaceReq(Map prev, Map next) {
      final revA =
          int.tryParse(prev['decisionRevision']?.toString() ?? '0') ?? 0;
      final revB =
          int.tryParse(next['decisionRevision']?.toString() ?? '0') ?? 0;
      if (revB != revA) return revB > revA;
      final tA =
          DateTime.tryParse(
            (prev['decisionUpdatedAt'] ??
                    prev['cancelledAt'] ??
                    prev['updatedAt'] ??
                    prev['createdAt'] ??
                    '')
                .toString(),
          )?.millisecondsSinceEpoch ??
          0;
      final tB =
          DateTime.tryParse(
            (next['decisionUpdatedAt'] ??
                    next['cancelledAt'] ??
                    next['updatedAt'] ??
                    next['createdAt'] ??
                    '')
                .toString(),
          )?.millisecondsSinceEpoch ??
          0;
      if (tB != tA) return tB > tA;
      final stA = prev['status']?.toString().toLowerCase() ?? '';
      final stB = next['status']?.toString().toLowerCase() ?? '';
      if ((stB == 'cancelled' || next['isCancelled'] == true) &&
          stA != 'cancelled' &&
          prev['isCancelled'] != true) {
        return true;
      }
      return false;
    }

    void addRequestsFrom(dynamic source) {
      if (source is List) {
        for (final item in source) {
          if (item is Map) {
            final rId = item['id']?.toString() ?? '';
            if (rId.isNotEmpty && reqIndexById.containsKey(rId)) {
              final existingIdx = reqIndexById[rId]!;
              final prev = rawRequests[existingIdx] as Map;
              if (shouldReplaceReq(prev, item)) {
                rawRequests[existingIdx] = item;
              }
              continue;
            }
            if (rId.isNotEmpty) reqIndexById[rId] = rawRequests.length;
            rawRequests.add(item);
          }
        }
      }
    }

    addRequestsFrom(val['requests']);
    addRequestsFrom(val['leaveRequests']);
    addRequestsFrom(val['loans']);
    addRequestsFrom(val['shiftSwaps']);
    addRequestsFrom(val['resignationRequests']);
    addRequestsFrom(val['permissionRequests']);
    addRequestsFrom(val['permissions']);

    final List<dynamic> rawShifts = val['shifts'] as List<dynamic>? ?? [];
    final List<dynamic> rawRoster =
        val['rosters'] as List<dynamic>? ??
        val['roster'] as List<dynamic>? ??
        val['monthlyRoster'] as List<dynamic>? ??
        [];
    final List<dynamic> rawPenalties =
        val['disciplinaryPenalties'] as List<dynamic>? ??
        (val['bylaws']?['penalties'] as List<dynamic>?) ??
        [];
    final List<dynamic> rawSalaries = val['salaries'] as List<dynamic>? ?? [];
    final Map<String, dynamic> orgSettings = val['orgSettings'] is Map
        ? Map<String, dynamic>.from(val['orgSettings'] as Map)
        : {};
    if (val['permissionPolicy'] is Map) {
      final topPol = Map<String, dynamic>.from(val['permissionPolicy'] as Map);
      final orgPol = orgSettings['permissionPolicy'] is Map
          ? Map<String, dynamic>.from(orgSettings['permissionPolicy'] as Map)
          : null;
      final topT = DateTime.tryParse(topPol['updatedAt']?.toString() ?? '');
      final orgT = DateTime.tryParse(orgPol?['updatedAt']?.toString() ?? '');
      if (orgPol == null ||
          (topT != null && (orgT == null || !topT.isBefore(orgT)))) {
        orgSettings['permissionPolicy'] = topPol;
      }
    }
    if (val['notifications'] != null) {
      orgSettings['notifications'] = val['notifications'];
    }
    if (val['announcements'] != null) {
      orgSettings['announcements'] = val['announcements'];
    }
    if (val['requests'] != null && orgSettings['requests'] == null) {
      orgSettings['requests'] = val['requests'];
    }
    if (val['secondments'] != null) {
      orgSettings['secondments'] = val['secondments'];
    }
    final Map<String, dynamic> rawBylaws = val['bylaws'] is Map
        ? Map<String, dynamic>.from(val['bylaws'] as Map)
        : {};

    // 1. البحث الصارم عن الموظف الفعلي (إعطاء الأولوية القصوى لكائن الموظف المباشر val['user'])
    dynamic empJson;
    if (val['user'] is Map) {
      final uMap = Map<String, dynamic>.from(val['user'] as Map);
      final c = uMap['code']?.toString().trim();
      final id = uMap['id']?.toString().trim();
      final u = uMap['username']?.toString().trim();
      if (c == employeeCode || id == employeeCode || u == employeeCode) {
        empJson = uMap;
      }
    }

    if (empJson == null) {
      for (final e in employees) {
        if (e == null || e is! Map) continue;
        final c = e['code']?.toString().trim();
        final id = e['id']?.toString().trim();
        final u = e['username']?.toString().trim();
        if (c == employeeCode || id == employeeCode || u == employeeCode) {
          empJson = e;
          break;
        }
      }
    } else {
      for (final e in employees) {
        if (e == null || e is! Map) continue;
        final c = e['code']?.toString().trim();
        final id = e['id']?.toString().trim();
        if (c == employeeCode || id == employeeCode) {
          empJson = {
            ...Map<String, dynamic>.from(e),
            ...Map<String, dynamic>.from(empJson as Map),
          };
          break;
        }
      }
    }

    if (empJson == null) {
      throw Exception('كود الموظف ($employeeCode) غير مسجل في قاعدة البيانات');
    }

    final empId = empJson['id']?.toString() ?? '';
    final empCode = empJson['code']?.toString() ?? employeeCode;

    // تأمين وفهرسة بصمة الموظف الحالي إن وُجدت على حسابه المباشر
    final initialFace = empJson['face_descriptor'];
    if (initialFace != null) {
      final sFace = initialFace is String
          ? initialFace
          : jsonEncode(initialFace);
      if (sFace.isNotEmpty && sFace != 'null' && sFace != '[]') {
        indexFaceDescriptor(empId, empCode, sFace);
        resolvedFaces[empId] = sFace;
        resolvedFaces[empCode] = sFace;
        resolvedFaces['emp_${empCode.replaceAll('emp_', '')}'] = sFace;
        resolvedFaces['emp_${empId.replaceAll('emp_', '')}'] = sFace;
      }
    }
    final empName = empJson['name']?.toString() ?? 'موظف';
    final empJob = empJson['jobTitle']?.toString() ?? 'صيدلي';
    final annualLeave =
        int.tryParse(empJson['annualLeaveBalance']?.toString() ?? '21') ?? 21;
    final primaryBranchId = empJson['branchId']?.toString() ?? '';

    // 2. استخراج الفروع المصرح بها للموظف بدقة فائقة ودعم كافة هياكل البيانات (Polymorphic Branch Resolver)
    final branchList = <BranchModel>[];
    final dynamic rawBd = empJson['branchesDetails'] ?? empJson['branches'];
    final List<Map<String, dynamic>> normalizedBdList = [];

    if (rawBd is List) {
      for (final item in rawBd) {
        if (item is Map) {
          normalizedBdList.add(Map<String, dynamic>.from(item));
        } else if (item is String && item.trim().isNotEmpty) {
          normalizedBdList.add({'branchId': item.trim(), 'id': item.trim()});
        }
      }
    } else if (rawBd is Map) {
      if (rawBd.containsKey('branchId') || rawBd.containsKey('id')) {
        normalizedBdList.add(Map<String, dynamic>.from(rawBd));
      } else {
        for (final entry in rawBd.entries) {
          if (entry.value is Map) {
            final m = Map<String, dynamic>.from(entry.value as Map);
            m['branchId'] ??= entry.key.toString();
            normalizedBdList.add(m);
          } else if (entry.value is String) {
            normalizedBdList.add({
              'branchId': entry.key.toString(),
              'branchName': entry.value.toString(),
            });
          }
        }
      }
    }

    if (normalizedBdList.isNotEmpty) {
      for (final bd in normalizedBdList) {
        final bId = (bd['branchId'] ?? bd['id'])?.toString() ?? '';
        final bName = (bd['branchName'] ?? bd['name'])?.toString() ?? '';
        final matchRaw = rawBranches.cast<dynamic>().firstWhere(
          (b) =>
              b is Map &&
              (b['id']?.toString() == bId ||
                  b['branchCode']?.toString() ==
                      (bd['branchCode'] ?? bId).toString()),
          orElse: () => null,
        );
        final resolvedName = (bName.isNotEmpty && bName != bId)
            ? bName
            : (matchRaw?['name']?.toString() ??
                  (bName.isNotEmpty ? bName : 'فرع'));

        if (bId.isNotEmpty && !branchList.any((x) => x.id == bId)) {
          branchList.add(
            BranchModel(
              id: bId,
              name: resolvedName,
              code:
                  bd['branchCode']?.toString() ??
                  matchRaw?['branchCode']?.toString() ??
                  'BR',
              address:
                  matchRaw?['address']?.toString() ??
                  matchRaw?['locationUrl']?.toString(),
              phone: matchRaw?['phone']?.toString(),
              latitude: matchRaw?['latitude'] != null
                  ? double.tryParse(matchRaw!['latitude'].toString())
                  : (matchRaw?['lat'] != null
                        ? double.tryParse(matchRaw!['lat'].toString())
                        : null),
              longitude: matchRaw?['longitude'] != null
                  ? double.tryParse(matchRaw!['longitude'].toString())
                  : (matchRaw?['lng'] != null
                        ? double.tryParse(matchRaw!['lng'].toString())
                        : null),
            ),
          );
        }
      }
    }

    // مطابقة وإضافة الفرع الأساسي للموظف إن لم يكن مدرجاً
    if (primaryBranchId.isNotEmpty) {
      final matchPrimaryRaw = rawBranches.cast<dynamic>().firstWhere(
        (b) =>
            b is Map &&
            (b['id']?.toString() == primaryBranchId ||
                b['branchCode']?.toString() == primaryBranchId),
        orElse: () => null,
      );
      if (matchPrimaryRaw != null &&
          !branchList.any((x) => x.id == primaryBranchId)) {
        branchList.insert(
          0,
          BranchModel(
            id: primaryBranchId,
            name: matchPrimaryRaw['name']?.toString() ?? 'الفرع المعتمد',
            code: matchPrimaryRaw['branchCode']?.toString() ?? 'BR',
            address:
                matchPrimaryRaw['address']?.toString() ??
                matchPrimaryRaw['locationUrl']?.toString(),
            phone: matchPrimaryRaw['phone']?.toString(),
          ),
        );
      }
    }

    if (branchList.isEmpty) {
      for (final b in rawBranches) {
        if (b is! Map) continue;
        final bId = b['id']?.toString() ?? '';
        final bName = b['name']?.toString() ?? '';
        if (bId == primaryBranchId || empJson['isMultiBranch'] == true) {
          branchList.add(
            BranchModel(
              id: bId,
              name: bName,
              code: b['branchCode']?.toString() ?? 'BR',
              address: b['address']?.toString() ?? b['locationUrl']?.toString(),
              phone: b['phone']?.toString(),
              latitude: b['latitude'] != null
                  ? double.tryParse(b['latitude'].toString())
                  : (b['lat'] != null
                        ? double.tryParse(b['lat'].toString())
                        : null),
              longitude: b['longitude'] != null
                  ? double.tryParse(b['longitude'].toString())
                  : (b['lng'] != null
                        ? double.tryParse(b['lng'].toString())
                        : null),
            ),
          );
        }
      }
    }

    if (branchList.isEmpty && rawBranches.isNotEmpty) {
      final firstB = rawBranches.first;
      if (firstB is Map) {
        branchList.add(
          BranchModel(
            id: firstB['id']?.toString() ?? '',
            name: firstB['name']?.toString() ?? 'الفرع الرئيسي',
            code: firstB['branchCode']?.toString() ?? 'BR',
            address:
                firstB['address']?.toString() ??
                firstB['locationUrl']?.toString(),
            phone: firstB['phone']?.toString(),
            latitude: firstB['latitude'] != null
                ? double.tryParse(firstB['latitude'].toString())
                : (firstB['lat'] != null
                      ? double.tryParse(firstB['lat'].toString())
                      : null),
            longitude: firstB['longitude'] != null
                ? double.tryParse(firstB['longitude'].toString())
                : (firstB['lng'] != null
                      ? double.tryParse(firstB['lng'].toString())
                      : null),
          ),
        );
      }
    }

    // 3. استخراج البيانات المالية والوظيفية الحقيقية
    final photoUrl =
        empJson['photoUrl']?.toString() ??
        empJson['photo']?.toString() ??
        empJson['drivePhotoUrl']?.toString() ??
        empJson['avatar']?.toString() ??
        empJson['image']?.toString();
    final String parsedWageMode =
        empJson['wageMode']?.toString().trim() == 'fixed_salary'
        ? 'fixed_salary'
        : 'monthly_hourly';
    final Map<String, dynamic>? parsedFixedSalaryConfig =
        empJson['fixedSalaryConfig'] is Map
        ? Map<String, dynamic>.from(empJson['fixedSalaryConfig'] as Map)
        : null;
    final List<Map<String, dynamic>> parsedWageHistory = [];
    if (empJson['wageHistory'] is List) {
      for (final wh in (empJson['wageHistory'] as List)) {
        if (wh is Map) parsedWageHistory.add(Map<String, dynamic>.from(wh));
      }
    }

    final cfgBaseSal = parsedFixedSalaryConfig != null
        ? double.tryParse(
            parsedFixedSalaryConfig['monthlyBaseSalary']?.toString() ?? '',
          )
        : null;
    final rawEmpSal = double.tryParse(
      empJson['monthlySalary']?.toString() ??
          empJson['salary']?.toString() ??
          empJson['baseSalary']?.toString() ??
          '',
    );
    final double parsedMonthlySalary = parsedWageMode == 'fixed_salary'
        ? ((cfgBaseSal != null && cfgBaseSal > 0)
              ? cfgBaseSal
              : (rawEmpSal ?? 0.0))
        : (rawEmpSal ?? 5200.0);
    final double parsedWorkHours =
        double.tryParse(
          parsedFixedSalaryConfig?['workHoursPerDay']?.toString() ??
              empJson['workHoursPerDay']?.toString() ??
              empJson['workHours']?.toString() ??
              '8',
        ) ??
        8.0;
    final double parsedWorkDays =
        double.tryParse(
          parsedFixedSalaryConfig?['workDaysPerMonth']?.toString() ??
              empJson['workDaysPerMonth']?.toString() ??
              empJson['workDays']?.toString() ??
              '26',
        ) ??
        26.0;
    final parsedHourlyRate =
        double.tryParse(empJson['hourlyRate']?.toString() ?? '') ??
        (parsedMonthlySalary > 0
            ? (parsedWageMode == 'fixed_salary'
                  ? ((parsedMonthlySalary / parsedWorkDays) / parsedWorkHours)
                  : (parsedMonthlySalary / 208.0))
            : 25.0);
    final parsedDayRate =
        double.tryParse(empJson['dayRate']?.toString() ?? '') ??
        (parsedMonthlySalary > 0
            ? (parsedMonthlySalary / parsedWorkDays)
            : 200.0);
    final parsedMgmtAllowance =
        double.tryParse(
          empJson['managementAllowance']?.toString() ??
              empJson['managementBonus']?.toString() ??
              '0',
        ) ??
        0.0;
    final parsedTransAllowance =
        double.tryParse(empJson['transportAllowance']?.toString() ?? '0') ??
        0.0;
    final parsedDailyAllowance =
        double.tryParse(
          empJson['dailyAttendanceAllowance']?.toString() ??
              empJson['dailyAllowanceAmount']?.toString() ??
              '0',
        ) ??
        0.0;
    final parsedExtraAllowance =
        double.tryParse(empJson['extraAllowance']?.toString() ?? '0') ?? 0.0;
    final parsedExtraTitle = empJson['extraAllowanceTitle']?.toString();
    final parsedFixedAllowances =
        double.tryParse(empJson['fixedAllowances']?.toString() ?? '0') ?? 0.0;

    // تحديد الفرع الأساسي واسمه المعتمد بدقة ومطابقة بياناته
    String finalPrimaryBranchId = primaryBranchId;
    String finalPrimaryBranchName = empJson['branchName']?.toString() ?? '';
    if (finalPrimaryBranchName.isEmpty || finalPrimaryBranchName == 'null') {
      final matchedInList = branchList.firstWhere(
        (b) => b.id == finalPrimaryBranchId,
        orElse: () => branchList.isNotEmpty
            ? branchList.first
            : const BranchModel(id: '', name: 'الفرع المعتمد'),
      );
      if (finalPrimaryBranchId.isEmpty) {
        finalPrimaryBranchId = matchedInList.id;
      }
      finalPrimaryBranchName = matchedInList.name.isNotEmpty
          ? matchedInList.name
          : 'الفرع المعتمد';
    }

    // استخراج الصلاحيات الموحدة وهوية النظام المعتمدة من المالك
    final Map<String, dynamic>? rawUnified = (empJson['unifiedAccess'] is Map)
        ? Map<String, dynamic>.from(empJson['unifiedAccess'] as Map)
        : null;

    final rawOrgUnified = orgSettings['employeeUnifiedAccess'] is Map
        ? orgSettings['employeeUnifiedAccess'] as Map
        : (val['employeeUnifiedAccess'] is Map
              ? val['employeeUnifiedAccess'] as Map
              : {});

    final Map<String, dynamic>? resolvedUnifiedAccess =
        rawUnified ??
        (rawOrgUnified[empId] is Map
            ? Map<String, dynamic>.from(rawOrgUnified[empId] as Map)
            : (rawOrgUnified[empCode] is Map
                  ? Map<String, dynamic>.from(rawOrgUnified[empCode] as Map)
                  : (rawOrgUnified[employeeCode] is Map
                        ? Map<String, dynamic>.from(
                            rawOrgUnified[employeeCode] as Map,
                          )
                        : null)));

    final bool isOutstockExplicitlyEnabled =
        resolvedUnifiedAccess != null &&
        resolvedUnifiedAccess['isEnabled'] != false &&
        resolvedUnifiedAccess['isEnabled']?.toString() != 'false' &&
        resolvedUnifiedAccess['permissions'] is Map &&
        resolvedUnifiedAccess['permissions']['outstockHandling'] is Map &&
        (resolvedUnifiedAccess['permissions']['outstockHandling']['enabled'] ==
                true ||
            resolvedUnifiedAccess['permissions']['outstockHandling']['enabled']
                    ?.toString() ==
                'true');

    final String? resolvedOutstockRole = isOutstockExplicitlyEnabled
        ? resolvedUnifiedAccess['permissions']['outstockHandling']['role']
              ?.toString()
        : null;

    final bool resolvedIsOwner =
        empJson['isOwner'] == true ||
        empJson['is_owner'] == true ||
        empJson['role']?.toString() == 'owner' ||
        empCode == 'saif' ||
        empJson['username']?.toString() == 'saif';

    final Map<String, dynamic>? resolvedEffectivePerms =
        val['effectivePermissions'] is Map
        ? Map<String, dynamic>.from(val['effectivePermissions'] as Map)
        : (empJson['effectivePermissions'] is Map
              ? Map<String, dynamic>.from(
                  empJson['effectivePermissions'] as Map,
                )
              : null);

    final mobCfgMap = orgSettings['mobileAppPermissions'] is Map
        ? Map<String, dynamic>.from(orgSettings['mobileAppPermissions'] as Map)
        : null;

    final String resolvedDisplayMode =
        val['mobileDisplayMode']?.toString() ??
        empJson['mobileDisplayMode']?.toString() ??
        mobCfgMap?['displayMode']?.toString() ??
        'hidden';

    final Map<String, String> resolvedScreenBlockModes =
        PermissionModel.resolveScreenBlockModes(
          empJson: empJson,
          orgSettings: orgSettings,
          serverScreenBlockModes: val['screenBlockModes'] is Map
              ? Map<String, dynamic>.from(val['screenBlockModes'] as Map)
              : (empJson['screenBlockModes'] is Map
                    ? Map<String, dynamic>.from(
                        empJson['screenBlockModes'] as Map,
                      )
                    : null),
        );

    final List<Map<String, dynamic>> resolvedActiveTimedGrants =
        val['activeTimedGrants'] is List
        ? (val['activeTimedGrants'] as List)
              .whereType<Map>()
              .map((g) => Map<String, dynamic>.from(g))
              .toList()
        : (empJson['activeTimedGrants'] is List
              ? (empJson['activeTimedGrants'] as List)
                    .whereType<Map>()
                    .map((g) => Map<String, dynamic>.from(g))
                    .toList()
              : PermissionModel.extractActiveTimedGrants(
                  empJson: empJson,
                  orgSettings: orgSettings,
                ));

    final String? resolvedPermsHash =
        val['permissionsHash']?.toString() ??
        empJson['permissionsHash']?.toString();

    final bool resolvedIsSuperAdmin =
        resolvedIsOwner ||
        empJson['isSuperAdmin'] == true ||
        empJson['isAdmin'] == true ||
        empCode == '00' ||
        empCode == '0';

    final resolvedPermissions = PermissionModel.resolveHierarchical(
      empJson: empJson,
      orgSettings: orgSettings,
      effectivePermissionsOverride: resolvedEffectivePerms,
    );

    final parsedUserMeta = UserModel.fromMap(
      Map<String, dynamic>.from(empJson as Map),
    );

    final user = UserModel(
      id: empId,
      code: empCode,
      name: empName,
      jobTitle: empJob,
      nickname: parsedUserMeta.nickname,
      phone: parsedUserMeta.phone,
      phones: parsedUserMeta.phones,
      email: parsedUserMeta.email,
      relativePhone: parsedUserMeta.relativePhone,
      nationalId: parsedUserMeta.nationalId,
      dob: parsedUserMeta.dob,
      address: parsedUserMeta.address,
      maritalStatus: parsedUserMeta.maritalStatus,
      department: parsedUserMeta.department,
      hireDate: parsedUserMeta.hireDate,
      contractType: parsedUserMeta.contractType,
      weeklyRestDays: parsedUserMeta.weeklyRestDays,
      employmentStatus: parsedUserMeta.employmentStatus,
      documents: parsedUserMeta.documents,
      driveFolderUrl: parsedUserMeta.driveFolderUrl,
      branchId: finalPrimaryBranchId.isNotEmpty
          ? finalPrimaryBranchId
          : (branchList.isNotEmpty ? branchList.first.id : null),
      branchName: finalPrimaryBranchName,
      photoUrl: photoUrl,
      isMultiBranch: branchList.length > 1 || empJson['isMultiBranch'] == true,
      annualLeaveBalance: annualLeave,
      branches: branchList,
      hourlyRate: parsedHourlyRate,
      dayRate: parsedDayRate,
      monthlySalary: parsedMonthlySalary,
      managementAllowance: parsedMgmtAllowance,
      transportAllowance: parsedTransAllowance,
      dailyAttendanceAllowance: parsedDailyAllowance,
      extraAllowance: parsedExtraAllowance,
      extraAllowanceTitle: parsedExtraTitle,
      fixedAllowances: parsedFixedAllowances,
      outstockRole: resolvedOutstockRole,
      unifiedAccess: resolvedUnifiedAccess,
      isOwner: resolvedIsOwner,
      isAdminFlag: empJson['isAdmin'] is bool
          ? empJson['isAdmin'] as bool
          : null,
      isSuperAdminFlag: resolvedIsSuperAdmin,
      mobileDisplayMode: resolvedDisplayMode,
      screenBlockModes: resolvedScreenBlockModes,
      activeTimedGrants: resolvedActiveTimedGrants,
      permissionsHash: resolvedPermsHash,
      wageMode: parsedWageMode,
      fixedSalaryConfig: parsedFixedSalaryConfig,
      wageHistory: parsedWageHistory,
      rawBranchesDetails: normalizedBdList,
      hasFaceDescriptor:
          empJson['has_face_descriptor'] == true ||
          empJson['hasFaceDescriptor'] == true ||
          (empJson['face_descriptor'] != null &&
              empJson['face_descriptor'].toString().trim().isNotEmpty &&
              empJson['face_descriptor'].toString() != 'null' &&
              empJson['face_descriptor'].toString() != '[]'),
      preferredBiometric:
          empJson['preferred_biometric']?.toString() ??
          empJson['preferredBiometric']?.toString() ??
          'face',
      permissions: resolvedPermissions,
    );

    // 4. استخراج طلبات الموظف الفعلية الحقيقية (بدون أي بيانات وهمية)
    final leaves = <LeaveRequest>[];
    final loans = <LoanRequest>[];
    final swaps = <ShiftSwapRequest>[];
    final perms = <PermissionRequest>[];
    final missed = <MissedPunchRequest>[];
    final resigns = <ResignationRequest>[];
    final complaints = <Map<String, dynamic>>[];
    Map<String, dynamic>? pendingProfileUpdate;

    for (final req in rawRequests) {
      if (req == null) continue;
      final rEmpId = req['employeeId']?.toString().trim() ?? '';
      final rEmpCode = req['employeeCode']?.toString().trim() ?? '';
      final isMine =
          (rEmpId.isNotEmpty && rEmpId == empId) ||
          (rEmpCode.isNotEmpty && rEmpCode == empCode);
      if (!isMine) continue;

      final type = req['type']?.toString().toLowerCase() ?? '';
      final statusStr = req['status']?.toString().toLowerCase() ?? 'pending';
      final isCancelled =
          statusStr == 'cancelled' ||
          statusStr == 'waived' ||
          req['isCancelled'] == true;
      final isRejected =
          !isCancelled &&
          (statusStr == 'rejected' ||
              statusStr == 'rejected_admin' ||
              statusStr == 'rejected_branch' ||
              statusStr == 'declined' ||
              req['rejected'] == true ||
              req['isRejected'] == true);
      final isApproved =
          !isCancelled &&
          !isRejected &&
          (statusStr == 'approved' ||
              statusStr == 'active' ||
              statusStr == 'partial' ||
              statusStr == 'paid' ||
              req['adminApproved'] == true);
      final status = isCancelled
          ? RequestStatus.cancelled
          : (isApproved
                ? RequestStatus.approved
                : (isRejected
                      ? RequestStatus.rejected
                      : RequestStatus.pending));
      final id =
          req['id']?.toString() ??
          'req_${DateTime.now().millisecondsSinceEpoch}';
      final reason =
          req['reason']?.toString() ?? req['details']?.toString() ?? 'طلب مسجل';
      final adminNote =
          req['rejectionReason']?.toString() ??
          req['adminNotes']?.toString() ??
          req['adminNote']?.toString() ??
          req['comment']?.toString() ??
          (isApproved
              ? 'معتمد رسمي'
              : (isRejected ? 'تم رفض الطلب من قِبل الإدارة' : null));
      final createdAt =
          DateTime.tryParse(req['createdAt']?.toString() ?? '') ??
          DateTime.now();

      if (type == 'leave' ||
          type.contains('leave') ||
          req['leaveType'] != null) {
        final stDate =
            DateTime.tryParse(req['startDate']?.toString() ?? '') ?? createdAt;
        final enDate =
            DateTime.tryParse(req['endDate']?.toString() ?? '') ?? stDate;
        final days =
            int.tryParse(
              req['daysCount']?.toString() ?? req['days']?.toString() ?? '1',
            ) ??
            1;

        LeaveType lType = LeaveType.annual;
        final rawLType = (req['leaveType']?.toString() ?? type).toLowerCase();
        if (rawLType.contains('sick')) {
          lType = LeaveType.sick;
        } else if (rawLType.contains('casual') ||
            rawLType.contains('emergency')) {
          lType = LeaveType.casual;
        } else if (rawLType.contains('unpaid')) {
          lType = LeaveType.unpaid;
        } else if (rawLType.contains('paternity')) {
          lType = LeaveType.paternity;
        } else if (rawLType.contains('bereavement')) {
          lType = LeaveType.bereavement;
        } else if (rawLType.contains('comp')) {
          lType = LeaveType.compOff;
        } else if (rawLType.contains('weekly')) {
          lType = LeaveType.weeklyRest;
        }

        leaves.add(
          LeaveRequest(
            id: id,
            employeeId: empId,
            type: lType,
            startDate: stDate,
            endDate: enDate,
            daysCount: days,
            reason: reason,
            status: status,
            adminNote: adminNote,
            createdAt: createdAt,
          ),
        );
      } else if (type == 'loan' ||
          type == 'credit_medicine' ||
          type == 'advance' ||
          type == 'meds' ||
          req.containsKey('installmentsCount') ||
          req.containsKey('monthlyDeduction') ||
          req['loanType'] != null) {
        final amount =
            double.tryParse(
              req['amount']?.toString() ??
                  req['totalAmount']?.toString() ??
                  '0',
            ) ??
            0.0;
        final months =
            int.tryParse(
              req['monthsCount']?.toString() ??
                  req['installmentsCount']?.toString() ??
                  '1',
            ) ??
            1;
        final monthlyDed =
            double.tryParse(
              req['monthlyDeduction']?.toString() ??
                  req['installmentAmount']?.toString() ??
                  '0',
            ) ??
            (months > 0 ? (amount / months) : amount);
        final rawLt = req['loanType']?.toString().toLowerCase() ?? '';
        final isMed =
            req['isMedicine'] == true ||
            type == 'credit_medicine' ||
            type == 'meds' ||
            type == 'medication' ||
            rawLt == 'medicine' ||
            rawLt == 'meds';
        final isInst =
            req['isInstallment'] == true ||
            rawLt == 'installment' ||
            rawLt == 'installments' ||
            months > 1 ||
            (monthlyDed > 0 && monthlyDed < amount);
        final paid =
            double.tryParse(req['paidAmount']?.toString() ?? '0') ?? 0.0;
        final remaining =
            double.tryParse(req['remainingAmount']?.toString() ?? '') ??
            (amount - paid);
        final startMonth =
            req['dueMonth']?.toString() ??
            req['firstInstallmentMonth']?.toString() ??
            req['startMonth']?.toString() ??
            PeriodCycleService.getPayrollMonthForDate(
              req['date']?.toString() ?? createdAt.toIso8601String(),
              orgSettings,
            );
        final paymentsHistory = (req['paymentsHistory'] is List)
            ? (req['paymentsHistory'] as List)
                  .whereType<Map>()
                  .map((e) => Map<String, dynamic>.from(e))
                  .toList()
            : const <Map<String, dynamic>>[];
        final deferralsLog = (req['deferralsLog'] is List)
            ? (req['deferralsLog'] as List)
                  .whereType<Map>()
                  .map((e) => Map<String, dynamic>.from(e))
                  .toList()
            : const <Map<String, dynamic>>[];

        loans.add(
          LoanRequest(
            id: id,
            employeeId: empId,
            branchId: req['branchId']?.toString(),
            branchName: req['branchName']?.toString(),
            amount: amount,
            loanType: isMed ? LoanType.medicine : LoanType.cash,
            rawType: isMed ? 'meds' : 'loan',
            isInstallment: isInst,
            installmentsCount: months,
            monthlyDeduction: monthlyDed,
            paidAmount: paid,
            remainingAmount: remaining,
            startMonth: startMonth,
            reason: reason,
            status: status,
            adminNote: adminNote,
            isPaid: req['isPaid'] == true || statusStr == 'paid',
            paymentsHistory: paymentsHistory,
            deferralsLog: deferralsLog,
            createdAt: createdAt,
          ),
        );
      } else if (type == 'permission' || type.contains('perm')) {
        final pDate =
            DateTime.tryParse(req['date']?.toString() ?? '') ?? createdAt;
        final hrs =
            double.tryParse(
              req['hours']?.toString() ?? req['hoursCount']?.toString() ?? '1',
            ) ??
            1.0;
        final isExc =
            req['isExceptional'] == true || reason.startsWith('[إذن استثنائي]');
        perms.add(
          PermissionRequest(
            id: id,
            employeeId: empId,
            branchId: req['branchId']?.toString(),
            branchName: req['branchName']?.toString(),
            date: pDate,
            exitTime:
                req['startTime']?.toString() ??
                req['exitTime']?.toString() ??
                '08:00',
            returnTime:
                req['endTime']?.toString() ??
                req['returnTime']?.toString() ??
                '09:00',
            hours: hrs,
            isDeducted:
                req['isUnpaid'] == true ||
                req['compensationType'] == 'unpaid' ||
                req['isDeducted'] == true,
            isExceptional: isExc,
            permType: req['permType']?.toString(),
            compensationType: req['compensationType']?.toString(),
            reason: reason,
            status: status,
            adminNote: adminNote,
            cancellationReason: req['cancellationReason']?.toString(),
            cancellationMode: req['cancellationMode']?.toString(),
            decisionRevision:
                int.tryParse(req['decisionRevision']?.toString() ?? '0') ?? 0,
            updatedAt: DateTime.tryParse(
              (req['decisionUpdatedAt'] ?? req['updatedAt'] ?? '').toString(),
            ),
            cancelledAt: DateTime.tryParse(
              (req['cancelledAt'] ?? '').toString(),
            ),
            createdAt: createdAt,
          ),
        );
      } else if (type == 'shift_swap' || type.contains('swap')) {
        final sDate =
            DateTime.tryParse(
              req['shiftDate']?.toString() ??
                  req['date']?.toString() ??
                  req['requesterDate']?.toString() ??
                  '',
            ) ??
            createdAt.add(const Duration(days: 1));
        swaps.add(
          ShiftSwapRequest(
            id: id,
            employeeId: empId,
            employeeName: empName,
            shiftDate: sDate,
            targetEmployeeId:
                req['targetEmployeeId']?.toString() ??
                req['targetEmpId']?.toString() ??
                '',
            targetEmployeeName:
                req['targetEmployeeName']?.toString() ??
                req['targetEmpName']?.toString() ??
                'الزميل',
            branchId: req['branchId']?.toString() ?? branchList.first.id,
            branchName: req['branchName']?.toString() ?? branchList.first.name,
            reason: reason,
            status: status,
            adminNote: adminNote,
            createdAt: createdAt,
          ),
        );
      } else if (type == 'missed_punch' ||
          type == 'punch_edit' ||
          type == 'manual_punch' ||
          type == 'punch_correction') {
        final pDate =
            DateTime.tryParse(
              req['punchDate']?.toString() ?? req['date']?.toString() ?? '',
            ) ??
            createdAt;
        missed.add(
          MissedPunchRequest(
            id: id,
            employeeId: empId,
            punchDate: pDate,
            checkIn:
                req['checkIn']?.toString() ??
                req['timeIn']?.toString() ??
                '08:00 ص',
            checkOut:
                req['checkOut']?.toString() ??
                req['timeOut']?.toString() ??
                '04:00 م',
            branchId:
                req['branchId']?.toString() ??
                (branchList.isNotEmpty ? branchList.first.id : 'BR-1'),
            branchName:
                req['branchName']?.toString() ??
                (branchList.isNotEmpty ? branchList.first.name : 'الفرع'),
            reason: reason,
            status: status,
            adminNote: adminNote,
            createdAt: createdAt,
          ),
        );
      } else if (type == 'resignation') {
        resigns.add(
          ResignationRequest(
            id: id,
            employeeId: empId,
            reason: reason,
            lastWorkingDay:
                DateTime.tryParse(
                  req['lastWorkingDay']?.toString() ??
                      req['lastWorkingDate']?.toString() ??
                      '',
                ) ??
                createdAt.add(const Duration(days: 30)),
            status: status,
            adminNote: adminNote,
            createdAt: createdAt,
          ),
        );
      } else if (type == 'complaint' || type == 'grievance') {
        complaints.add(Map<String, dynamic>.from(req));
      } else if ((type == 'profile_update' ||
              type == 'profile_edit' ||
              type == 'profile_update_request' ||
              type.contains('profile')) &&
          status == RequestStatus.pending) {
        pendingProfileUpdate ??= Map<String, dynamic>.from(req);
      }
    }

    // 5. استخراج سجلات البصمات والورديات الفعلية من مصفوفة shifts
    final cleanEmpId = empId.replaceAll('emp_', '').trim();
    final cleanEmpCode = empCode.replaceAll('emp_', '').trim();
    final matchEmpIds = <String>{
      empId,
      cleanEmpId,
      'emp_$cleanEmpId',
      empCode,
      cleanEmpCode,
      'emp_$cleanEmpCode',
      if (int.tryParse(cleanEmpId) != null) int.parse(cleanEmpId).toString(),
      if (int.tryParse(cleanEmpCode) != null)
        int.parse(cleanEmpCode).toString(),
    };

    final attendanceRecords = <AttendanceRecord>[];
    for (final s in rawShifts) {
      if (s == null) continue;
      final sEmpId = s['employeeId']?.toString().trim() ?? '';
      final sCleanEmpId = sEmpId.replaceAll('emp_', '').trim();
      final sEmpCode = s['employeeCode']?.toString().trim() ?? '';
      final sCleanEmpCode = sEmpCode.replaceAll('emp_', '').trim();
      final sName = s['employeeName']?.toString().trim() ?? '';

      final isMatch =
          matchEmpIds.contains(sEmpId) ||
          matchEmpIds.contains(sCleanEmpId) ||
          matchEmpIds.contains(sEmpCode) ||
          matchEmpIds.contains(sCleanEmpCode) ||
          (sName.isNotEmpty && empName.isNotEmpty && sName == empName);

      if (isMatch) {
        attendanceRecords.add(
          AttendanceRecord.fromJson(Map<String, dynamic>.from(s as Map)),
        );
      }
    }

    // 6. استخراج جدول الورديات الشهري والنمط الأسبوعي للموظف
    Map<String, dynamic> activeRosterSchedule = {};
    for (final r in rawRoster) {
      if (r == null || r is! Map) continue;
      final rEmpId = r['employeeId']?.toString().trim() ?? '';
      final rEmpCode = r['employeeCode']?.toString().trim() ?? '';
      if ((rEmpId.isNotEmpty && rEmpId == empId) ||
          (rEmpCode.isNotEmpty && rEmpCode == empCode)) {
        if (r['schedule'] is Map) {
          activeRosterSchedule = Map<String, dynamic>.from(
            r['schedule'] as Map,
          );
          break;
        }
      }
    }

    if (activeRosterSchedule.isEmpty && empJson['weeklySchedule'] is Map) {
      activeRosterSchedule = Map<String, dynamic>.from(
        empJson['weeklySchedule'] as Map,
      );
    }

    // القالب الأسبوعي الافتراضي في حال لم يعتمد جدول بعد
    if (activeRosterSchedule.isEmpty) {
      activeRosterSchedule = {
        'السبت': {'type': 'shift', 'start': '08:00', 'end': '16:00'},
        'الأحد': {'type': 'shift', 'start': '08:00', 'end': '16:00'},
        'الاثنين': {'type': 'shift', 'start': '08:00', 'end': '16:00'},
        'الثلاثاء': {'type': 'shift', 'start': '08:00', 'end': '16:00'},
        'الأربعاء': {'type': 'shift', 'start': '08:00', 'end': '16:00'},
        'الخميس': {'type': 'shift', 'start': '08:00', 'end': '16:00'},
        'الجمعة': {'type': 'off', 'start': '', 'end': ''},
      };
    }

    // إسقاط القالب الأسبوعي على كامل أيام الدورة الشهرية المعتمدة
    final cycleRange = PeriodCycleService.getCycleDateRange(null, orgSettings);
    final rosterItems = <ShiftRosterItem>[];
    final now = DateTime.now();
    final weekdayNames = [
      'الاثنين',
      'الثلاثاء',
      'الأربعاء',
      'الخميس',
      'الجمعة',
      'السبت',
      'الأحد',
    ];

    for (int dayOffset = 0; dayOffset < cycleRange.daysCount; dayOffset++) {
      final date = cycleRange.startDateTime.add(Duration(days: dayOffset));
      final dateStr =
          '${date.year}-${date.month.toString().padLeft(2, '0')}-${date.day.toString().padLeft(2, '0')}';
      final arDayName = weekdayNames[date.weekday - 1];

      dynamic dayConf = activeRosterSchedule[arDayName];
      if (dayConf == null) {
        final normTarget = arDayName.replaceAll(RegExp(r'[إأآ]'), 'ا');
        for (final entry in activeRosterSchedule.entries) {
          if (entry.key.replaceAll(RegExp(r'[إأآ]'), 'ا') == normTarget) {
            dayConf = entry.value;
            break;
          }
        }
      }

      final isOff =
          dayConf is Map &&
          (dayConf['type'] == 'off' || dayConf['isOff'] == true);
      final startTime = dayConf is Map
          ? (dayConf['start']?.toString() ?? '08:00')
          : '08:00';
      final endTime = dayConf is Map
          ? (dayConf['end']?.toString() ?? '16:00')
          : '16:00';

      ShiftPeriod period = ShiftPeriod.morning;
      String timeRange = '$startTime - $endTime';

      if (isOff) {
        period = ShiftPeriod.dayOff;
        timeRange = 'راحة أسبوعية';
      } else {
        final startHour = int.tryParse(startTime.split(':')[0]) ?? 8;
        if (startHour >= 19 || startHour < 4) {
          period = ShiftPeriod.night;
        } else if (startHour >= 12) {
          period = ShiftPeriod.evening;
        } else {
          period = ShiftPeriod.morning;
        }
      }

      // مطابقة أيام الإجازات المعتمدة
      final hasLeave = leaves.any(
        (l) =>
            l.status == RequestStatus.approved &&
            !date.isBefore(
              DateTime(l.startDate.year, l.startDate.month, l.startDate.day),
            ) &&
            !date.isAfter(
              DateTime(l.endDate.year, l.endDate.month, l.endDate.day, 23, 59),
            ),
      );
      if (hasLeave) {
        period = ShiftPeriod.dayOff;
        timeRange = 'إجازة معتمدة 🏖️';
      }

      rosterItems.add(
        ShiftRosterItem(
          date: dateStr,
          dayNumber: date.day,
          dayNameAr: arDayName,
          period: period,
          branchId: branchList.isNotEmpty
              ? branchList.first.id
              : primaryBranchId,
          branchName: branchList.isNotEmpty ? branchList.first.name : 'الفرع',
          timeRange: timeRange,
          isToday:
              date.day == now.day &&
              date.month == now.month &&
              date.year == now.year,
        ),
      );
    }

    // 7. استخراج سجل الجزاءات الفعلي الموقعة على الموظف (إدارية + تأخيرات)
    final penalties = <Map<String, dynamic>>[];
    for (final p in rawPenalties) {
      if (p == null || p is! Map) continue;
      final pEmpId = p['employeeId']?.toString().trim() ?? '';
      final pEmpCode = p['employeeCode']?.toString().trim() ?? '';
      if ((pEmpId.isNotEmpty && pEmpId == empId) ||
          (pEmpCode.isNotEmpty && pEmpCode == empCode)) {
        final penMap = Map<String, dynamic>.from(p);
        penMap['categoryType'] = 'admin'; // جزاء إداري رسمي
        penalties.add(penMap);
      }
    }

    // إضافة طلبات الجزاءات والمخالفات والتأخيرات المسجلة في requests
    for (final r in rawRequests) {
      if (r == null || r is! Map) continue;
      final rType = r['type']?.toString() ?? '';
      final rSubType = r['subType']?.toString() ?? '';
      final isDisciplinary =
          rType == 'penalty' ||
          rType == 'disciplinary_penalty' ||
          rSubType == 'disciplinary_penalty';
      final isLateness =
          rSubType == 'lateness' ||
          r['id']?.toString().startsWith('req_late_') == true;
      if (isDisciplinary || isLateness) {
        final rEmpId = r['employeeId']?.toString().trim() ?? '';
        final rEmpCode = r['employeeCode']?.toString().trim() ?? '';
        if ((rEmpId.isNotEmpty && rEmpId == empId) ||
            (rEmpCode.isNotEmpty && rEmpCode == empCode)) {
          if (!penalties.any(
            (p) => p['id']?.toString() == r['id']?.toString(),
          )) {
            final penMap = Map<String, dynamic>.from(r);
            penMap['categoryType'] = isLateness ? 'lateness' : 'admin';
            penalties.add(penMap);
          }
        }
      }
    }

    // إضافة وقائع وتأخيرات النظام التلقائية (lateIncidents)
    final employeeLateIncidents = <Map<String, dynamic>>[];
    final rawLateIncidents =
        val['lateIncidents'] as List<dynamic>? ??
        val['lateness'] as List<dynamic>? ??
        [];
    for (final li in rawLateIncidents) {
      if (li == null || li is! Map) continue;
      final liEmpId = li['employeeId']?.toString().trim() ?? '';
      final liEmpCode = li['employeeCode']?.toString().trim() ?? '';
      if ((liEmpId.isNotEmpty && liEmpId == empId) ||
          (liEmpCode.isNotEmpty && liEmpCode == empCode)) {
        final incMap = Map<String, dynamic>.from(li);
        incMap['categoryType'] = 'lateness';
        employeeLateIncidents.add(incMap);
        final dedMins =
            double.tryParse(li['deductionMinutes']?.toString() ?? '0') ?? 0;
        final lateMins =
            double.tryParse(li['lateMinutes']?.toString() ?? '0') ?? 0;
        final amt =
            double.tryParse(
              li['penaltyAmount']?.toString() ??
                  li['amount']?.toString() ??
                  '0',
            ) ??
            0;
        final bool isGraceOrWaivedLi =
            li['actionType']?.toString().toLowerCase() == 'grace' ||
            li['waived'] == true ||
            li['isCancelled'] == true ||
            li['isExempted'] == true ||
            li['status']?.toString().toLowerCase() == 'exempted' ||
            li['status']?.toString().toLowerCase() ==
                'approved_permission_exempt' ||
            li['status']?.toString().toLowerCase() == 'cancelled';
        if (dedMins > 0 || lateMins > 0 || amt > 0 || isGraceOrWaivedLi) {
          if (!penalties.any(
            (p) => p['id']?.toString() == li['id']?.toString(),
          )) {
            final penMap = Map<String, dynamic>.from(li);
            penMap['categoryType'] = 'lateness';
            penMap['ruleTitle'] ??= 'تأخير عن الشيفت ($lateMins دقيقة)';
            if (penMap['actionTitle'] == null) {
              if (li['waived'] == true ||
                  li['isCancelled'] == true ||
                  li['isExempted'] == true) {
                penMap['actionTitle'] =
                    'معفى من الخصم بقرار الإدارة / إذن معتمد (0 ج.م)';
              } else if (li['actionType']?.toString().toLowerCase() ==
                      'grace' ||
                  (dedMins <= 0 && amt <= 0)) {
                penMap['actionTitle'] =
                    'سماح تلقائي ضمن حد السماح المعتمد (0 ج.م)';
              } else {
                penMap['actionTitle'] =
                    'خصم $dedMins دقيقة (${amt.toStringAsFixed(1)} ج.م)';
              }
            }
            penalties.add(penMap);
          }
        }
      }
    }

    final deduplicatedPenalties =
        PayrollCalculationService.deduplicateAndNormalizePenalties(
          penalties,
          financialOnly: false,
          includeGraceAndWaived: true,
        );
    final deduplicatedLateIncidents =
        PayrollCalculationService.deduplicateAndNormalizePenalties([
          ...employeeLateIncidents,
          ...deduplicatedPenalties.where(
            (p) => p['categoryType'] == 'lateness',
          ),
        ], financialOnly: true);

    // 7.ب استخراج سجل المكافآت والخصومات الشهرية للموظف مع منع التكرار 1:1
    final List<dynamic> rawAdjustments =
        val['adjustments'] as List<dynamic>? ?? [];
    final empDirectAdjustments = <Map<String, dynamic>>[];
    for (final a in rawAdjustments) {
      if (a == null || a is! Map) continue;
      final aEmpId = a['employeeId']?.toString().trim() ?? '';
      final aEmpCode = a['employeeCode']?.toString().trim() ?? '';
      if ((aEmpId.isNotEmpty && aEmpId == empId) ||
          (aEmpCode.isNotEmpty && aEmpCode == empCode)) {
        empDirectAdjustments.add(Map<String, dynamic>.from(a));
      }
    }
    final empAdjustmentRequests = <Map<String, dynamic>>[];
    for (final r in rawRequests) {
      if (r == null || r is! Map) continue;
      final rType = r['type']?.toString() ?? '';
      final rSubType = r['subType']?.toString() ?? '';
      if (rType == 'adjustment' ||
          rType == 'bonus' ||
          rType == 'deduction' ||
          rSubType == 'bonus') {
        final rEmpId = r['employeeId']?.toString().trim() ?? '';
        final rEmpCode = r['employeeCode']?.toString().trim() ?? '';
        if ((rEmpId.isNotEmpty && rEmpId == empId) ||
            (rEmpCode.isNotEmpty && rEmpCode == empCode)) {
          empAdjustmentRequests.add(Map<String, dynamic>.from(r));
        }
      }
    }
    final employeeAdjustments =
        PayrollCalculationService.deduplicateAdjustments(
          empDirectAdjustments,
          extraRequests: empAdjustmentRequests,
        );

    // 7.ج استخراج تقييمات الأداء الشهرية المعتمدة من مدير الفرع (Evaluations)
    final List<dynamic> rawEvaluations =
        val['evaluations'] as List<dynamic>? ?? [];
    final employeeEvaluations = <Map<String, dynamic>>[];
    for (final ev in rawEvaluations) {
      if (ev == null || ev is! Map) continue;
      final evEmpId = ev['employeeId']?.toString().trim() ?? '';
      final evEmpCode = ev['employeeCode']?.toString().trim() ?? '';
      if ((evEmpId.isNotEmpty && evEmpId == empId) ||
          (evEmpCode.isNotEmpty && evEmpCode == empCode)) {
        employeeEvaluations.add(Map<String, dynamic>.from(ev));
      }
    }

    // 7.د استخراج شرائح التأخيرات والسياسة التأديبية
    final List<Map<String, dynamic>> delayTiers = [];
    final rawLatePolicy = val['latePenaltyPolicy'] is Map
        ? val['latePenaltyPolicy'] as Map
        : null;
    final rawTiers =
        rawLatePolicy?['tiers'] as List<dynamic>? ??
        val['latePenaltyTiers'] as List<dynamic>? ??
        [];
    for (final t in rawTiers) {
      if (t is Map) delayTiers.add(Map<String, dynamic>.from(t));
    }

    final List<Map<String, dynamic>> disciplinaryPolicy = [];
    final rawDisc = val['disciplinaryPolicy'] as List<dynamic>? ?? [];
    for (final d in rawDisc) {
      if (d is Map) disciplinaryPolicy.add(Map<String, dynamic>.from(d));
    }

    // 8. استخراج اللائحة ومسيرات الرواتب
    final bylawsSections = (rawBylaws['sections'] as List<dynamic>? ?? [])
        .map((e) => Map<String, dynamic>.from(e as Map))
        .toList();
    final bylawsText = rawBylaws['text']?.toString() ?? '';
    final employeeSalaries = rawSalaries
        .where(
          (sal) =>
              sal != null &&
              (sal['employeeId']?.toString() == empId ||
                  sal['employeeCode']?.toString() == empCode),
        )
        .map((sal) => Map<String, dynamic>.from(sal as Map))
        .toList();

    // دالة تحليل ومحاذاة التواريخ الزمنية للطلبات بدقة
    DateTime? extractRequestTimestamp(
      dynamic r, {
      bool preferApproval = false,
      bool avoidBulkUpdatedAt = false,
    }) {
      if (r is! Map) return null;
      final keysToCheck = preferApproval
          ? (avoidBulkUpdatedAt
                ? [
                    'approvedAt',
                    'decisionDate',
                    'actionDate',
                    'resolvedAt',
                    'createdAt',
                    'date',
                    'updatedAt',
                  ]
                : [
                    'approvedAt',
                    'decisionDate',
                    'actionDate',
                    'updatedAt',
                    'resolvedAt',
                  ])
          : ['createdAt', 'date', 'decisionDate', 'actionDate', 'updatedAt'];
      for (final key in keysToCheck) {
        final s = r[key]?.toString();
        if (s != null && s.isNotEmpty) {
          final dt = DateTime.tryParse(s);
          if (dt != null) return dt;
        }
      }
      final id = r['id']?.toString() ?? '';
      final match = RegExp(r'(\d{10,13})').firstMatch(id);
      if (match != null) {
        final ms = int.tryParse(match.group(1)!);
        if (ms != null) {
          return DateTime.fromMillisecondsSinceEpoch(
            ms.toString().length == 10 ? ms * 1000 : ms,
          );
        }
      }
      return null;
    }

    // دالة محاذاة الخط الزمني البيومتري لكل موظف وفق قواعد هندسة البيانات
    Map<String, dynamic> evaluateBiometricTimeline({
      required String id,
      required String code,
      DateTime? initialResetTime,
      DateTime? initialAppTime,
    }) {
      DateTime? latestReset = initialResetTime;
      DateTime? latestReg = initialAppTime;
      Map<String, dynamic>? latestRegReq;
      Map<String, dynamic>? pendingReq;
      DateTime? latestPendingTime;

      for (final r in rawRequests) {
        if (r is! Map) continue;
        final t = r['type']?.toString().toLowerCase() ?? '';
        final s = r['status']?.toString().toLowerCase() ?? '';
        final rEmpId =
            r['employeeId']?.toString().replaceAll('emp_', '').trim() ?? '';
        final rEmpCode =
            r['employeeCode']?.toString().replaceAll('emp_', '').trim() ?? '';
        final cleanId = id.replaceAll('emp_', '').trim();
        final cleanCode = code.replaceAll('emp_', '').trim();
        final isMine =
            (rEmpId.isNotEmpty && (rEmpId == cleanId || rEmpId == cleanCode)) ||
            (rEmpCode.isNotEmpty &&
                (rEmpCode == cleanCode || rEmpCode == cleanId));

        if (!isMine) continue;

        final isApproved =
            (s == 'approved' || s == 'completed' || r['adminApproved'] == true);
        final isPending =
            (s == 'pending' || s == 'pending_admin' || s == 'pending_branch');

        if (t == 'biometric_reset') {
          if (isApproved) {
            final tReset =
                extractRequestTimestamp(
                  r,
                  preferApproval: true,
                  avoidBulkUpdatedAt: true,
                ) ??
                DateTime.now();
            if (latestReset == null || tReset.isAfter(latestReset)) {
              latestReset = tReset;
            }
          } else if (isPending) {
            final tPend = extractRequestTimestamp(r) ?? DateTime.now();
            if (latestPendingTime == null || tPend.isAfter(latestPendingTime)) {
              latestPendingTime = tPend;
              pendingReq = Map<String, dynamic>.from(r);
            }
          }
        } else if (t == 'biometric_registration' ||
            t == 'biometric_self_registration' ||
            t == 'تأكيد بصمة الوجه') {
          if (isApproved) {
            final tReg =
                extractRequestTimestamp(r, preferApproval: true) ??
                DateTime.now();
            if (latestReg == null || tReg.isAfter(latestReg)) {
              latestReg = tReg;
              latestRegReq = Map<String, dynamic>.from(r);
            }
          } else if (isPending) {
            final tPend = extractRequestTimestamp(r) ?? DateTime.now();
            if (latestPendingTime == null || tPend.isAfter(latestPendingTime)) {
              latestPendingTime = tPend;
              pendingReq = Map<String, dynamic>.from(r);
            }
          }
        }
      }

      // حساب الحالة الحقيقية: هل إعادة التعيين ما زالت سارية أم جاء بعدها اعتماد تسجيل جديد؟
      final bool isResetActive =
          latestReset != null &&
          (latestReg == null || latestReset.isAfter(latestReg));

      return {
        'isResetActive': isResetActive,
        'latestResetTime': latestReset,
        'latestRegTime': latestReg,
        'latestRegReq': latestRegReq,
        'pendingReq': pendingReq,
        'latestPendingTime': latestPendingTime,
      };
    }

    // 9. استخراج قائمة الزملاء والفروع الحقيقية والبصمة الإلكترونية
    final allEmployeesList = employees.where((e) => e != null).map((e) {
      final m = Map<String, dynamic>.from(e as Map);
      final id = m['id']?.toString().trim() ?? '';
      final c = m['code']?.toString().trim() ?? '';

      // البحث عن بصمة الموظف في خريطة البصمات الموحدة أو كائن الموظف أو الكاش العالمي
      final rawFace =
          resolvedFaces[id] ??
          resolvedFaces[c] ??
          resolvedFaces['emp_$c'] ??
          resolvedFaces['emp_$id'] ??
          _globalFaceDescriptors[id] ??
          _globalFaceDescriptors[c] ??
          _globalFaceDescriptors['emp_$c'] ??
          _globalFaceDescriptors['emp_$id'] ??
          m['face_descriptor'] ??
          (id == empId || c == empCode ? empJson['face_descriptor'] : null);

      final normFace =
          (rawFace != null &&
              rawFace.toString().trim().isNotEmpty &&
              rawFace.toString() != 'null' &&
              rawFace.toString() != '[]')
          ? (rawFace is String ? rawFace : jsonEncode(rawFace))
          : null;

      final bool hasFace =
          normFace != null ||
          m['has_face_descriptor'] == true ||
          m['hasFaceDescriptor'] == true ||
          (id == empId &&
              (empJson['has_face_descriptor'] == true ||
                  empJson['hasFaceDescriptor'] == true));

      if (normFace != null) {
        m['face_descriptor'] = normFace;
        m['hasFaceDescriptor'] = true;
        m['has_face_descriptor'] = true;
        if (id.isNotEmpty) {
          resolvedFaces[id] = normFace;
          indexFaceDescriptor(id, c, normFace);
        }
        if (c.isNotEmpty) {
          resolvedFaces[c] = normFace;
          resolvedFaces['emp_$c'] = normFace;
        }
        if (id.isNotEmpty) resolvedFaces['emp_$id'] = normFace;
      } else {
        m['face_descriptor'] = null;
        m['hasFaceDescriptor'] = hasFace;
        m['has_face_descriptor'] = hasFace;
      }
      return m;
    }).toList();
    final allBranchesList = rawBranches.where((b) => b != null).map((b) {
      final m = b is Map ? Map<String, dynamic>.from(b) : <String, dynamic>{};
      return BranchModel.fromMap(m);
    }).toList();

    // فحص تاريخ إعادة تعيين البصمة للموظف الحالي (Biometric Reset Check)
    final resetStr =
        empJson['biometricFaceResetAt']?.toString() ??
        empJson['biometricResetAt']?.toString();
    final approvedStr =
        empJson['biometricFaceApprovedAt']?.toString() ??
        empJson['biometricApprovedAt']?.toString() ??
        empJson['face_registered_at']?.toString();
    final sqlRegStr = empJson['face_registered_at']?.toString();

    DateTime? resetTime;
    if (resetStr != null && resetStr.isNotEmpty) {
      try {
        resetTime = DateTime.parse(resetStr);
      } catch (_) {}
    }
    DateTime? approvedTime;
    for (final cand in [approvedStr, sqlRegStr]) {
      if (cand != null && cand.isNotEmpty) {
        try {
          final parsed = DateTime.parse(cand);
          if (approvedTime == null || parsed.isAfter(approvedTime)) {
            approvedTime = parsed;
          }
        } catch (_) {}
      }
    }

    final currentBioStatus = evaluateBiometricTimeline(
      id: empId,
      code: empCode,
      initialResetTime: resetTime,
      initialAppTime: approvedTime,
    );

    Map<String, dynamic>? pendingBioReq =
        currentBioStatus['pendingReq'] as Map<String, dynamic>?;

    // استخراج معالم بصمة الوجه المسجلة للموظف من كافة المصادر الحية
    final physicalDesc =
        resolvedFaces[empId] ??
        resolvedFaces[empCode] ??
        resolvedFaces['emp_${empCode.replaceAll('emp_', '')}'] ??
        resolvedFaces['emp_${empId.replaceAll('emp_', '')}'] ??
        resolvedFaces[empId.replaceAll('emp_', '')] ??
        empJson['face_descriptor'];

    String? faceDescriptor =
        (physicalDesc != null &&
            physicalDesc.toString().trim().isNotEmpty &&
            physicalDesc.toString() != 'null' &&
            physicalDesc.toString() != '[]')
        ? (physicalDesc is String ? physicalDesc : jsonEncode(physicalDesc))
        : null;

    // فحص البصمة من الطلب المعتمد الأخير إذا لم تكن موجودة بالفعل
    if (faceDescriptor == null || faceDescriptor.isEmpty) {
      final latestRegReq =
          currentBioStatus['latestRegReq'] as Map<String, dynamic>?;
      if (latestRegReq != null) {
        final reqDesc =
            latestRegReq['descriptors'] ??
            latestRegReq['descriptor'] ??
            latestRegReq['face_descriptor'] ??
            latestRegReq['extraPayload']?['face_descriptor'] ??
            latestRegReq['extraPayload']?['descriptors'];
        if (reqDesc != null) {
          faceDescriptor = reqDesc is String ? reqDesc : jsonEncode(reqDesc);
        }
      }
    }

    // فحص البصمة من الكاش الحي العام الموحد إذا لم تكن موجودة بالفعل
    if (faceDescriptor == null || faceDescriptor.isEmpty) {
      faceDescriptor = getCachedFaceDescriptor(empId, empCode);
    }

    // فحص ما إذا كانت إعادة التعيين سارية ومعتمدة حديثاً
    final latestResetTime = currentBioStatus['latestResetTime'] as DateTime?;
    final latestRegTime = currentBioStatus['latestRegTime'] as DateTime?;

    // إعادة التعيين تكون سارية فقط إذا كان هناك تاريخ إعادة تعيين (سواء على كائن الموظف أو كطلب معتمد)
    // وكان هذا التاريخ أحدث قطعاً من أي تسجيل/اعتماد لاحق
    final bool isResetActive;
    if (latestResetTime == null) {
      isResetActive = false;
    } else if (latestRegTime != null &&
        !latestResetTime.isAfter(latestRegTime)) {
      // هناك تسجيل معتمد أحدث من إعادة التعيين، إذن إعادة التعيين انتهت وتم اعتماد البصمة الجديدة
      isResetActive = false;
    } else {
      // لا يوجد تسجيل معتمد أحدث
      // إذا كان للموظف بصمة مسجلة في قاعدة البيانات ولا يوجد biometricFaceResetAt صريح على حسابه،
      // فلا يتم مسح بصمته بمجرد وجود طلب قديم في الأرشيف
      final bool hasExistingPhysicalFace =
          (physicalDesc != null &&
              physicalDesc.toString().trim().isNotEmpty &&
              physicalDesc.toString() != 'null' &&
              physicalDesc.toString() != '[]') ||
          empJson['has_face_descriptor'] == true ||
          empJson['hasFaceDescriptor'] == true;

      if (hasExistingPhysicalFace &&
          resetTime == null &&
          approvedTime == null) {
        // بصمة نشطة بدون طابع إعادة تعيين صريح على الموظف -> أولوية للبصمة النشطة
        isResetActive = false;
      } else if (latestRegTime == null ||
          latestResetTime.isAfter(latestRegTime)) {
        isResetActive = true;
      } else {
        isResetActive = false;
      }
    }

    final bool hasFaceDescriptor;
    bool isFaceResetApproved = false;

    if (isResetActive) {
      // 🔄 إذا تمت الموافقة على إعادة التعيين وكانت أحدث من تسجيل البصمة:
      // تصبح البصمة السابقة لاغية ومسحوبة حكماً (Revoked) وتفتح الشاشة لتسجيل بصمة جديدة
      hasFaceDescriptor = false;
      faceDescriptor = null;
      isFaceResetApproved = true;

      // مسح البصمة اللاغية من خريطة البصمات لكافة المعرفات منعاً لأي تعارض
      resolvedFaces.remove(empId);
      resolvedFaces.remove(cleanEmpId);
      resolvedFaces.remove('emp_$cleanEmpId');
      resolvedFaces.remove(empCode);
      resolvedFaces.remove(cleanEmpCode);
      resolvedFaces.remove('emp_$cleanEmpCode');
    } else {
      hasFaceDescriptor =
          (faceDescriptor != null && faceDescriptor.isNotEmpty) ||
          empJson['has_face_descriptor'] == true ||
          empJson['hasFaceDescriptor'] == true;

      if (hasFaceDescriptor) {
        // الموظف لديه بصمة وجه مسجلة بالفعل في قاعدة البيانات ومحفوظة بنجاح
        // يتم تثبيتها وتأكيد تواجدها في خريطة البصمات لكلا المعرفين
        if (faceDescriptor != null && faceDescriptor.isNotEmpty) {
          resolvedFaces[empId] = faceDescriptor;
          if (empCode.isNotEmpty) resolvedFaces[empCode] = faceDescriptor;
          if (cleanEmpCode.isNotEmpty) {
            resolvedFaces['emp_$cleanEmpCode'] = faceDescriptor;
          }
          if (cleanEmpId.isNotEmpty) {
            resolvedFaces['emp_$cleanEmpId'] = faceDescriptor;
          }
          indexFaceDescriptor(empId, empCode, faceDescriptor);
        }

        isFaceResetApproved = false;

        // إذا كان هناك طلب تسجيل تمت الموافقة عليه وانتهى، لا يظهر كطلب معلق
        if (pendingBioReq != null &&
            (pendingBioReq['status'] == 'approved' ||
                pendingBioReq['status'] == 'completed')) {
          pendingBioReq = null;
        }
      } else {
        // البصمة غير مسجلة حالياً لأول مرة
        isFaceResetApproved = false;
      }
    }

    // 5.ب استخراج حالة الوردية الحية النشطة للموظف من السيرفر
    final Map<String, dynamic> rawActiveShifts = val['activeShifts'] is Map
        ? Map<String, dynamic>.from(val['activeShifts'] as Map)
        : {};

    final nowTime = DateTime.now();
    final todayStr =
        '${nowTime.year}-${nowTime.month.toString().padLeft(2, '0')}-${nowTime.day.toString().padLeft(2, '0')}';
    Map<String, dynamic>? activeShiftData;
    final possibleActiveKeys = [
      empId,
      cleanEmpId,
      'emp_$cleanEmpId',
      empCode,
      cleanEmpCode,
      'emp_$cleanEmpCode',
    ];

    for (final k in possibleActiveKeys) {
      if (rawActiveShifts.containsKey(k) && rawActiveShifts[k] is Map) {
        activeShiftData = Map<String, dynamic>.from(rawActiveShifts[k] as Map);
        break;
      }
    }

    if (activeShiftData == null) {
      for (final s in rawShifts) {
        if (s is Map) {
          final sEmpId =
              s['employeeId']?.toString().replaceAll('emp_', '').trim() ?? '';
          final sEmpCode =
              s['employeeCode']?.toString().replaceAll('emp_', '').trim() ?? '';
          final sDate = s['date']?.toString().trim() ?? '';
          final isMine =
              (sEmpId.isNotEmpty &&
                  (sEmpId == cleanEmpId || sEmpId == cleanEmpCode)) ||
              (sEmpCode.isNotEmpty &&
                  (sEmpCode == cleanEmpId || sEmpCode == cleanEmpCode));
          if (isMine && sDate == todayStr) {
            final tOut = s['timeOut'] ?? s['checkOut'] ?? '';
            final tIn = s['timeIn'] ?? s['checkIn'] ?? '';
            if (tIn.toString().isNotEmpty &&
                (tOut == null ||
                    tOut.toString().isEmpty ||
                    tOut.toString() == '--:--' ||
                    tOut.toString() == '—' ||
                    tOut.toString() == 'قيد العمل الآن')) {
              activeShiftData = Map<String, dynamic>.from(s);
              break;
            }
          }
        }
      }
    }

    final bool isShiftActive = activeShiftData != null;
    if (isShiftActive) {
      final aId =
          (activeShiftData['shiftId'] ??
                  activeShiftData['id'] ??
                  'active_shift_${DateTime.now().millisecondsSinceEpoch}')
              .toString();
      final hasOpenShift = attendanceRecords.any(
        (r) =>
            r.id == aId ||
            (r.date == (activeShiftData?['date'] ?? todayStr) &&
                (r.checkOut == '--:--' ||
                    r.checkOut.isEmpty ||
                    r.checkOut == '—' ||
                    r.checkOut == 'قيد العمل الآن')),
      );
      if (!hasOpenShift) {
        final openRecord = AttendanceRecord(
          id: aId,
          employeeId: empId,
          date: activeShiftData['date']?.toString() ?? todayStr,
          checkIn:
              activeShiftData['timeIn']?.toString() ??
              activeShiftData['checkIn']?.toString() ??
              activeShiftData['time']?.toString() ??
              '--:--',
          checkOut: '--:--',
          breakStart: activeShiftData['breakStart']?.toString(),
          breakEnd: activeShiftData['breakEnd']?.toString(),
          workedHours: 0.0,
          requiredHours: 8.0,
          delayMinutes: 0,
          overtimeMinutes: 0,
          status: AttendanceStatus.present,
          branchId: activeShiftData['branchId']?.toString() ?? '',
          branchName:
              activeShiftData['branchName']?.toString() ?? 'الفرع المعتمد',
          note: 'وردية جارية حالياً',
        );
        attendanceRecords.insert(0, openRecord);
      }
    }
    final seenShiftKeys = <String>{};
    final uniqueAttendanceRecords = <AttendanceRecord>[];
    for (final r in attendanceRecords) {
      final key = r.id.isNotEmpty
          ? r.id
          : '${r.date}_${r.checkIn}_${r.branchId}';
      if (seenShiftKeys.add(key)) {
        uniqueAttendanceRecords.add(r);
      }
    }
    uniqueAttendanceRecords.sort((a, b) {
      final cmp = b.date.compareTo(a.date);
      if (cmp != 0) return cmp;
      return b.checkIn.compareTo(a.checkIn);
    });
    final bool isOnBreak =
        activeShiftData?['isPaused'] == true ||
        activeShiftData?['isOnBreak'] == true;
    final String? activeShiftStartEpoch = activeShiftData?['startEpoch']
        ?.toString();
    final String? activeShiftTimeIn =
        activeShiftData?['timeIn']?.toString() ??
        activeShiftData?['checkIn']?.toString();
    final String? activeShiftBranchId = activeShiftData?['branchId']
        ?.toString();
    final String? activeShiftBranchName = activeShiftData?['branchName']
        ?.toString();

    final employeeSecondments = <Map<String, dynamic>>[];
    final rawSecondmentsList =
        val['secondments'] as List<dynamic>? ??
        orgSettings['secondments'] as List<dynamic>? ??
        [];
    for (final sec in rawSecondmentsList) {
      if (sec is Map) {
        final sId = sec['employeeId']?.toString().trim() ?? '';
        final sCode = sec['employeeCode']?.toString().trim() ?? '';
        if ((sId.isNotEmpty && sId == empId) ||
            (sCode.isNotEmpty && sCode == empCode)) {
          employeeSecondments.add(Map<String, dynamic>.from(sec));
        }
      }
    }

    return EmployeeDataSnapshot(
      user: user,
      leaves: leaves,
      loans: loans,
      swaps: swaps,
      permissions: perms,
      missedPunches: missed,
      resignations: resigns,
      attendanceRecords: uniqueAttendanceRecords,
      rosterItems: rosterItems,
      penalties: deduplicatedPenalties,
      lateIncidents: deduplicatedLateIncidents,
      adjustments: employeeAdjustments,
      evaluations: employeeEvaluations,
      secondments: employeeSecondments,
      complaints: complaints,
      delayTiers: delayTiers,
      disciplinaryPolicy: disciplinaryPolicy,
      bylawsSections: bylawsSections,
      bylawsText: bylawsText,
      orgSettings: orgSettings,
      salaries: employeeSalaries,
      allEmployees: allEmployeesList,
      allBranches: allBranchesList,
      activeRosterSchedule: activeRosterSchedule,
      hasFaceDescriptor: hasFaceDescriptor,
      faceDescriptor: faceDescriptor,
      isFaceResetApproved: isFaceResetApproved,
      pendingBiometricRequest: pendingBioReq,
      isLiveOnline: true,
      isShiftActive: isShiftActive,
      isOnBreak: isOnBreak,
      activeShiftData: activeShiftData,
      activeShiftStartEpoch: activeShiftStartEpoch,
      activeShiftTimeIn: activeShiftTimeIn,
      activeShiftBranchId: activeShiftBranchId,
      activeShiftBranchName: activeShiftBranchName,
      allFaceDescriptors: Map<String, dynamic>.from({
        ..._globalFaceDescriptors,
        ...resolvedFaces,
      }),
      ipRestrictions: ipRestrictions,
      activePayrollCycle: cycleRange,
      allActiveShifts: rawActiveShifts,
      allShifts: rawShifts,
      authoritativePayrollMonth:
          val['authoritativePayrollMonth']?.toString() ??
          (val['authoritativePayrollSummary'] is Map
              ? val['authoritativePayrollSummary']['month']?.toString()
              : null),
      authoritativePayrollSummary: val['authoritativePayrollSummary'] is Map
          ? Map<String, dynamic>.from(val['authoritativePayrollSummary'] as Map)
          : null,
      authoritativeTimeline: val['authoritativeTimeline'] is Map
          ? Map<String, dynamic>.from(val['authoritativeTimeline'] as Map)
          : null,
      pendingProfileUpdate: pendingProfileUpdate,
      acknowledgedPayslipMonths: (empJson['payslipAcknowledgments'] is List)
          ? (empJson['payslipAcknowledgments'] as List)
                .whereType<Map>()
                .map((a) => a['month']?.toString() ?? '')
                .where((m) => m.isNotEmpty)
                .toList()
          : const [],
    );
  }

  /// 🧬 حفظ أو تسجيل بصمة وجه الموظف الحقيقية في قاعدة البيانات السحابية (بمسار استهداف ذري واحد دون إعادة إرسال مصفوفة الموظفين كاملة)
  Future<bool> saveFaceDescriptorToServer({
    required String employeeId,
    required dynamic descriptor,
    String? employeeCode,
  }) async {
    try {
      dynamic parsedDescriptor = descriptor;
      if (descriptor is String &&
          (descriptor.trim().startsWith('[') ||
              descriptor.trim().startsWith('{'))) {
        try {
          parsedDescriptor = jsonDecode(descriptor);
        } catch (_) {}
      }

      final res = await _apiClient.post(
        '/faces',
        data: {
          'key': _storageKey,
          'employee_id': employeeId,
          if (employeeCode != null && employeeCode.trim().isNotEmpty)
            'employee_code': employeeCode.trim(),
          'descriptor': parsedDescriptor,
          'biometric_type': 'face',
        },
      );

      // 💾 حفظ وفهرسة فورية في الذاكرة الحية والمخزن المشفر المحلي (0ms Local-First)
      final strDescriptor = parsedDescriptor is String
          ? parsedDescriptor
          : jsonEncode(parsedDescriptor);
      indexFaceDescriptor(employeeId, employeeId, strDescriptor);
      try {
        final cleanId = employeeId.replaceAll('emp_', '').trim();
        await SecurityService.instance.write(
          'app_face_descriptor_$employeeId',
          strDescriptor,
        );
        if (cleanId.isNotEmpty) {
          await SecurityService.instance.write(
            'app_face_descriptor_$cleanId',
            strDescriptor,
          );
        }
      } catch (_) {}

      return res.statusCode == 200;
    } catch (_) {
      return false;
    }
  }

  /// 📸 رفع وتحديث الصورة الشخصية للموظف في قاعدة البيانات السحابية
  Future<String?> uploadProfilePhoto({
    required UserModel user,
    required Uint8List imageBytes,
    String mimeType = 'image/jpeg',
  }) async {
    try {
      final base64Image = base64Encode(imageBytes);
      final attId =
          'att_emp_${user.id}_photo_${DateTime.now().millisecondsSinceEpoch}';

      // 1. إرسال الصورة إلى جدول المرفقات مع تحديث photoUrl ذرياً بالخادم في طلب واحد دون تحميل/إعادة إرسال مصفوفة الموظفين
      final attRes = await _apiClient.post(
        '/attachments',
        data: {
          'key': _storageKey,
          'id': attId,
          'entity_type': 'employees',
          'entity_id': user.id,
          'employee_code': user.code,
          'field_name': 'photoUrl',
          'file_data': 'data:$mimeType;base64,$base64Image',
          'mime_type': mimeType,
        },
      );

      final returnedUrl =
          (attRes.statusCode == 200 &&
              attRes.data is Map &&
              attRes.data['url'] != null)
          ? attRes.data['url'].toString()
          : '/api/attachments?id=$attId&raw=1';

      return returnedUrl;
    } catch (e) {
      debugPrint('[ProfilePhoto] Error uploading profile photo: $e');
      return null;
    }
  }

  /// 📝 إرسال طلب تغيير البيانات الشخصية للإدارة العليا (لا يُعدّل ملف الموظف إلا عند الموافقة)
  Future<bool> submitProfileChangeRequest({
    required UserModel user,
    required Map<String, dynamic> currentData,
    required Map<String, dynamic> proposedChanges,
    String reason = 'طلب تحديث البيانات الشخصية من تطبيق الموظف',
  }) async {
    final reqId =
        'req_prof_${user.code}_${DateTime.now().millisecondsSinceEpoch}';
    final changedKeys = proposedChanges.keys.join('، ');
    return submitRequestToServer(
      user: user,
      requestType: 'profile_update',
      reqId: reqId,
      reason: reason,
      details: 'طلب تغيير بيانات شخصية ($changedKeys)',
      extraPayload: {
        'type': 'profile_update',
        'requestType': 'profile_update',
        'typeLabel': 'تغيير بيانات شخصية',
        'targetApproval': 'admin_only',
        'isDirectToAdmin': true,
        'currentData': currentData,
        'proposedChanges': proposedChanges,
      },
    );
  }

  /// 📁 رفع مستند شخصي للموظف في ملفه بالنظام وعلى Google Drive
  Future<Map<String, dynamic>> uploadEmployeeDocument({
    required UserModel user,
    required String title,
    required String fileName,
    required String mimeType,
    required Uint8List bytes,
    String? expiryDate,
    String? docId,
  }) async {
    final base64Str = base64Encode(bytes);
    final res = await _apiClient.post(
      '/employee/documents/upload',
      data: {
        'key': _storageKey,
        'employeeId': user.id,
        'employeeCode': user.code,
        if (docId != null && docId.isNotEmpty) 'docId': docId,
        'title': title.trim(),
        'fileName': fileName.trim(),
        'mimeType': mimeType,
        'fileData': 'data:$mimeType;base64,$base64Str',
        if (expiryDate != null && expiryDate.trim().isNotEmpty)
          'expiryDate': expiryDate.trim(),
      },
    );
    if (res.statusCode == 200 &&
        res.data is Map &&
        res.data['success'] == true) {
      return Map<String, dynamic>.from(res.data as Map);
    }
    final err = (res.data is Map && res.data['error'] != null)
        ? res.data['error'].toString()
        : 'تعذر رفع المستند';
    throw Exception(err);
  }

  /// 📑 إقرار الموظف الرقمي باستلام ومراجعة كشف الراتب
  Future<bool> acknowledgePayslip({
    required UserModel user,
    required String month,
    required double netSalary,
    String? branchId,
  }) async {
    try {
      final res = await _apiClient.post(
        '/employee/payslip-ack',
        data: {
          'key': _storageKey,
          'employeeId': user.id,
          'employeeCode': user.code,
          'month': month,
          'netSalary': netSalary,
          'branchId': branchId ?? '',
          'method': 'app_confirm',
        },
      );
      return res.statusCode == 200 && res.data?['success'] == true;
    } catch (_) {
      return false;
    }
  }

  /// 📸 رفع صورة توثيق الحضور البديل إلى جدول المرفقات بالسيرفر
  Future<String?> uploadAttendancePhoto({
    required UserModel user,
    required Uint8List imageBytes,
    String mimeType = 'image/jpeg',
  }) async {
    try {
      final nowEpoch = DateTime.now().millisecondsSinceEpoch;
      final attId = 'att_punch_${user.id}_$nowEpoch';
      final base64Data = base64Encode(imageBytes);

      final attRes = await _apiClient.post(
        '/attachments',
        data: {
          'id': attId,
          'entity_type': 'attendance_punch',
          'entity_id': user.id,
          'field_name': 'photo_punch',
          'file_name': 'punch_${user.code}_$nowEpoch.jpg',
          'mime_type': mimeType,
          'file_size': imageBytes.length,
          'file_data': 'data:$mimeType;base64,$base64Data',
          'key': _storageKey,
        },
      );

      return (attRes.statusCode == 200 &&
              attRes.data is Map &&
              attRes.data['url'] != null)
          ? attRes.data['url'].toString()
          : '/api/attachments?id=$attId&raw=1';
    } catch (e) {
      debugPrint('[AttendancePhoto] Error uploading photo: $e');
      return null;
    }
  }

  /// ⏱️ تسجيل بصمة حية ذكية موثقة بالسيرفر (حضور، انصراف، بريك) مع طابور أوفلاين فوري
  Future<bool> recordPunch({
    required UserModel user,
    required String
    actionType, // 'start_shift', 'stop_shift', 'break_start', 'break_end'
    required String branchId,
    String? branchName,
    String? punchType,
    String? photoUrl,
    String? requestId,
  }) async {
    final now = DateTime.now();
    final dateStr =
        '${now.year}-${now.month.toString().padLeft(2, '0')}-${now.day.toString().padLeft(2, '0')}';
    final timeStr =
        '${now.hour.toString().padLeft(2, '0')}:${now.minute.toString().padLeft(2, '0')}';
    final resolvedBranchName = branchName ?? user.branchName ?? 'الفرع';

    final isOnline = NetworkConnectivityService.instance.isOnline;

    if (isOnline) {
      try {
        final res = await _apiClient.post(
          'punches/record',
          data: {
            'employeeId': user.id,
            'employeeCode': user.code,
            'branchId': branchId,
            'branchName': resolvedBranchName,
            'actionType': actionType,
            'time': timeStr,
            'date': dateStr,
            'key': _storageKey,
            'source': 'kiosk',
            'verifyType': punchType == 'biometric_face'
                ? 'KIOSK_FACE'
                : 'KIOSK_PIN',
            'kioskDeviceName': 'تطبيق هاتف الأندرويد 📱',
            'deviceLocalEpoch': now.millisecondsSinceEpoch,
            'punchType': ?punchType,
            'photoUrl': ?photoUrl,
            'requestId': ?requestId,
          },
        );

        if (res.statusCode == 200 && res.data?['success'] == true) {
          debugPrint(
            '✅ [EmployeeRepo] تم تسجيل البصمة بالسيرفر مباشرة: $actionType',
          );
          // تحديث حالة الوردية المحلية المتطابقة مع السيرفر
          if (actionType == 'start_shift') {
            await ShiftPersistenceService.instance.recordLocalClockIn(
              employeeId: user.id,
              employeeCode: user.code,
              branchId: branchId,
              branchName: resolvedBranchName,
              timeStr: timeStr,
              dateStr: dateStr,
              startEpoch: now.millisecondsSinceEpoch,
              isPendingSync: false,
            );
          } else if (actionType == 'stop_shift') {
            await ShiftPersistenceService.instance.recordLocalClockOut(
              user.id,
              employeeCode: user.code,
            );
          } else if (actionType == 'break_start') {
            await ShiftPersistenceService.instance.recordLocalBreakToggle(
              employeeId: user.id,
              employeeCode: user.code,
              isOnBreak: true,
              timeStr: timeStr,
            );
          } else if (actionType == 'break_end') {
            await ShiftPersistenceService.instance.recordLocalBreakToggle(
              employeeId: user.id,
              employeeCode: user.code,
              isOnBreak: false,
              timeStr: timeStr,
            );
          }
          return true;
        }
      } catch (err) {
        if (err is DioException &&
            (err.response?.statusCode == 409 ||
                err.response?.data?['alreadyCheckedIn'] == true)) {
          debugPrint(
            '⚠️ [EmployeeRepo] 409 Conflict: الحركة مسجلة مسبقاً، تم تأكيد المعالجة بنجاح.',
          );
          return true;
        }
        debugPrint(
          '⚠️ [EmployeeRepo] تعذر إرسال البصمة أونلاين ($err) — سيتم حفظها في طابور الأوفلاين...',
        );
      }
    }

    // 📥 إذا كنا في وضع الأوفلاين أو تعذر الاتصال، يتم الإدراج في طابور الأوفلاين فوراً!
    await OfflineSyncEngine.instance.enqueuePunch(
      employeeId: user.id,
      employeeCode: user.code,
      employeeName: user.name,
      branchId: branchId,
      branchName: resolvedBranchName,
      actionType: actionType,
      timeStr: timeStr,
      dateStr: dateStr,
      punchType: punchType,
      photoUrl: photoUrl,
      requestId: requestId,
    );

    // 💾 وحفظ الحالة محلياً في الـ Persistent State Machine
    if (actionType == 'start_shift') {
      await ShiftPersistenceService.instance.recordLocalClockIn(
        employeeId: user.id,
        employeeCode: user.code,
        branchId: branchId,
        branchName: resolvedBranchName,
        timeStr: timeStr,
        dateStr: dateStr,
        startEpoch: now.millisecondsSinceEpoch,
        isPendingSync: true,
      );
    } else if (actionType == 'stop_shift') {
      await ShiftPersistenceService.instance.recordLocalClockOut(
        user.id,
        employeeCode: user.code,
      );
    } else if (actionType == 'break_start') {
      await ShiftPersistenceService.instance.recordLocalBreakToggle(
        employeeId: user.id,
        employeeCode: user.code,
        isOnBreak: true,
        timeStr: timeStr,
      );
    } else if (actionType == 'break_end') {
      await ShiftPersistenceService.instance.recordLocalBreakToggle(
        employeeId: user.id,
        employeeCode: user.code,
        isOnBreak: false,
        timeStr: timeStr,
      );
    }

    return true;
  }

  /// ⚡ استعلام فوري ذري عن حالة وردية الموظف بالسيرفر
  Future<Map<String, dynamic>?> probeShiftStatus(String employeeId) async {
    try {
      final res = await _apiClient.get(
        '/punches/probe-status/$employeeId',
        queryParameters: {'key': _storageKey},
      );
      if (res.statusCode == 200 && res.data is Map) {
        return Map<String, dynamic>.from(res.data as Map);
      }
    } catch (_) {}
    return null;
  }

  /// إرسال ومزامنة أي طلب مباشرة مع السيرفر المركزي وإشعار مدير الفرع والإدارة العليا
  Future<bool> submitRequestToServer({
    required UserModel user,
    required String requestType,
    required String reqId,
    required String reason,
    required String details,
    String? targetBranchId,
    String? targetBranchName,
    Map<String, dynamic>? extraPayload,
  }) async {
    final bId = targetBranchId ?? user.branchId ?? '';
    final bName = targetBranchName ?? user.branchName ?? '';

    final cleanedPayload = Map<String, dynamic>.from(extraPayload ?? {});
    if (requestType == 'leave' || reqId.startsWith('req_leave_')) {
      if (cleanedPayload['leaveType'] == null &&
          cleanedPayload['type'] != null &&
          cleanedPayload['type'] != 'leave') {
        cleanedPayload['leaveType'] = cleanedPayload['type'];
      }
      cleanedPayload['type'] = 'leave';
    }
    for (final dk in [
      'date',
      'startDate',
      'endDate',
      'punchDate',
      'shiftDate',
      'submissionDate',
      'lastWorkingDay',
      'requestedLastWorkingDate',
    ]) {
      final dv = cleanedPayload[dk];
      if (dv is String &&
          dv.length > 10 &&
          RegExp(r'^\d{4}-\d{2}-\d{2}').hasMatch(dv)) {
        cleanedPayload[dk] = dv.substring(0, 10);
      }
    }
    cleanedPayload['date'] ??=
        cleanedPayload['startDate'] ??
        cleanedPayload['punchDate'] ??
        cleanedPayload['shiftDate'] ??
        cleanedPayload['submissionDate'] ??
        DateTime.now().toIso8601String().split('T')[0];

    final normType = (cleanedPayload['type']?.toString() ?? requestType)
        .toLowerCase()
        .trim();
    const adminOnlyTypes = {
      'loan',
      'advance',
      'meds',
      'credit_medicine',
      'complaint',
      'evaluation_response',
      'eval_edit_request',
      'profile_update',
      'penalty_objection',
      'biometric_registration',
      'biometric_reset',
      'mobile_permission_unlock',
    };
    final jt = user.jobTitle.trim().toLowerCase();
    final isAdminOrMgr =
        user.isOwner ||
        user.isAdmin ||
        user.isBranchManagerAuthorized ||
        user.role == 'branch_manager' ||
        user.role == 'admin' ||
        user.role == 'owner' ||
        jt.contains('مدير') ||
        jt.contains('إداري') ||
        jt.contains('اداري');
    final isDirectToAdmin = adminOnlyTypes.contains(normType) || isAdminOrMgr;

    final requestBody = {
      'key': _storageKey,
      'request': {
        'id': reqId,
        'type': requestType,
        'employeeId': user.id,
        'employeeName': user.name,
        'employeeCode': user.code,
        'jobTitle': user.jobTitle,
        'branchId': bId,
        'branchName': bName,
        'targetRole': isDirectToAdmin ? 'admin' : 'both',
        'targetApproval': isDirectToAdmin ? 'admin_only' : 'both',
        'isDirectToAdmin': isDirectToAdmin,
        'status': 'pending',
        'reason': reason,
        'details': details,
        'createdAt': DateTime.now().toIso8601String(),
        'source': 'flutter_mobile_portal',
        ...cleanedPayload,
      },
      'notification': {
        'targetBranchId': bId,
        'targetRole': isDirectToAdmin ? 'admin' : 'both',
        'notifyAdmin': true,
        'notifyBranchManager': !isDirectToAdmin,
        'title': 'طلب جديد: $requestType من ${user.name}',
        'body': '$reason - فرع $bName',
        'createdAt': DateTime.now().toIso8601String(),
      },
    };

    final isOnline = NetworkConnectivityService.instance.isOnline;
    if (isOnline) {
      try {
        final res = await _apiClient.post(
          '/requests/submit',
          data: requestBody,
        );
        if (res.statusCode == 200 && res.data?['success'] == true) {
          return true;
        }
      } on DioException catch (err) {
        final code = err.response?.statusCode;
        final data = err.response?.data;
        if (code != null &&
            code >= 400 &&
            code < 500 &&
            code != 401 &&
            code != 408 &&
            code != 429) {
          final serverMsg = (data is Map && data['error'] != null)
              ? data['error'].toString()
              : 'رفض السيرفر الطلب لعدم مطابقة الضوابط (كود $code)';
          throw Exception(serverMsg);
        }
        debugPrint(
          '⚠️ [EmployeeRepo] تعذر إرسال الطلب أونلاين ($code): $err — جاري حفظه في طابور الأوفلاين...',
        );
      } catch (err) {
        debugPrint(
          '⚠️ [EmployeeRepo] فشل إرسال الطلب أونلاين: $err — جاري حفظه في طابور الأوفلاين...',
        );
      }
    }

    // 📥 حفظ الطلب في طابور الأوفلاين للمزامنة الفورية عند عودة الإنترنت
    await OfflineSyncEngine.instance.enqueueRequest(
      requestType: requestType,
      reqId: reqId,
      requestPayload: requestBody,
      title: 'طلب $requestType - ${user.name}',
    );

    return true;
  }

  /// 🛡️ جلب سريع ومباشر لصلاحيات الموظف المعتمدة من الخادم
  Future<
    ({
      PermissionModel permissions,
      String displayMode,
      Map<String, String> screenBlockModes,
      List<Map<String, dynamic>> activeTimedGrants,
      String? hash,
    })?
  >
  fetchAuthoritativePermissions(String employeeCode) async {
    final code = employeeCode.trim();
    if (code.isEmpty) return null;
    try {
      final res = await _apiClient
          .get('/employee/permissions', queryParameters: {'employeeCode': code})
          .timeout(const Duration(seconds: 4));
      if (res.statusCode == 200 &&
          res.data is Map &&
          res.data['success'] == true) {
        final data = Map<String, dynamic>.from(res.data as Map);
        final permsMap = data['permissions'] is Map
            ? Map<String, dynamic>.from(data['permissions'] as Map)
            : <String, dynamic>{};
        final blockModesRaw = data['screenBlockModes'] is Map
            ? (data['screenBlockModes'] as Map).map(
                (k, v) => MapEntry(k.toString(), v?.toString() ?? 'stealth'),
              )
            : <String, String>{};
        final grantsRaw = data['activeTimedGrants'] is List
            ? (data['activeTimedGrants'] as List)
                  .whereType<Map>()
                  .map((g) => Map<String, dynamic>.from(g))
                  .toList()
            : <Map<String, dynamic>>[];
        return (
          permissions: PermissionModel.fromMap(permsMap),
          displayMode: data['displayMode']?.toString() ?? 'hidden',
          screenBlockModes: blockModesRaw,
          activeTimedGrants: grantsRaw,
          hash: data['permissionsHash']?.toString(),
        );
      }
    } catch (_) {}
    return null;
  }
}

final employeeRepositoryProvider = Provider<EmployeeRepository>(
  (ref) => EmployeeRepository(),
);

/// 📦 وسيط مدخلات تفكيك لقطة البيانات في Worker Isolate خلفي
class ParseSnapshotWorkerArgs {
  final Map<String, dynamic> val;
  final String employeeCode;
  final Map<String, dynamic> allFaces;

  const ParseSnapshotWorkerArgs({
    required this.val,
    required this.employeeCode,
    required this.allFaces,
  });
}

Map<String, dynamic> _decodeJsonMapWorker(String rawJson) {
  return Map<String, dynamic>.from(json.decode(rawJson) as Map);
}

EmployeeDataSnapshot _parseSnapshotWorker(ParseSnapshotWorkerArgs args) {
  return EmployeeRepository.parseSnapshotForTest(
    val: args.val,
    employeeCode: args.employeeCode,
    allFaces: args.allFaces,
  );
}
