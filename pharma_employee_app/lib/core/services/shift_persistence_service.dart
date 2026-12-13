import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'security_service.dart';

/// ⏱️ حالة الوردية المستدامة محلياً في الذاكرة المشفرة
class PersistentShiftState {
  final bool isShiftActive;
  final bool isOnBreak;
  final String? branchId;
  final String? branchName;
  final String? timeIn;
  final int? startEpoch;
  final String? breakStartTime;
  final int? pauseStartEpoch;
  final Map<String, dynamic>? activeShiftData;
  final bool isPendingSync;
  final int lastUpdatedEpoch;

  const PersistentShiftState({
    this.isShiftActive = false,
    this.isOnBreak = false,
    this.branchId,
    this.branchName,
    this.timeIn,
    this.startEpoch,
    this.breakStartTime,
    this.pauseStartEpoch,
    this.activeShiftData,
    this.isPendingSync = false,
    this.lastUpdatedEpoch = 0,
  });

  Map<String, dynamic> toMap() {
    return {
      'isShiftActive': isShiftActive,
      'isOnBreak': isOnBreak,
      'branchId': branchId,
      'branchName': branchName,
      'timeIn': timeIn,
      'startEpoch': startEpoch,
      'breakStartTime': breakStartTime,
      'pauseStartEpoch': pauseStartEpoch,
      'activeShiftData': activeShiftData,
      'isPendingSync': isPendingSync,
      'lastUpdatedEpoch': lastUpdatedEpoch,
    };
  }

  factory PersistentShiftState.fromMap(Map<dynamic, dynamic>? map) {
    if (map == null) return const PersistentShiftState();
    return PersistentShiftState(
      isShiftActive: map['isShiftActive'] == true,
      isOnBreak: map['isOnBreak'] == true,
      branchId: map['branchId']?.toString(),
      branchName: map['branchName']?.toString(),
      timeIn: map['timeIn']?.toString(),
      startEpoch: (map['startEpoch'] as num?)?.toInt(),
      breakStartTime: map['breakStartTime']?.toString(),
      pauseStartEpoch: (map['pauseStartEpoch'] as num?)?.toInt(),
      activeShiftData: map['activeShiftData'] is Map ? Map<String, dynamic>.from(map['activeShiftData'] as Map) : null,
      isPendingSync: map['isPendingSync'] == true,
      lastUpdatedEpoch: (map['lastUpdatedEpoch'] as num?)?.toInt() ?? 0,
    );
  }
}

/// 💾 خدمة استدامة حالة الوردية والبيانات غير المتصلة (Persistent Shift State & Snapshot Cache)
class ShiftPersistenceService {
  ShiftPersistenceService._();
  static final ShiftPersistenceService instance = ShiftPersistenceService._();

  static const String shiftBoxName = 'shift_state_box';
  static const String cacheBoxName = 'employee_cache_box';

  Box<Map>? _shiftBox;
  Box<String>? _cacheBox;
  bool _isInitialized = false;

  Future<void> initialize() async {
    if (_isInitialized && _shiftBox != null && _shiftBox!.isOpen) return;

    try {
      final cipherKey = await SecurityService.instance.getOrCreateMasterCipherKey();
      _shiftBox = await Hive.openBox<Map>(
        shiftBoxName,
        encryptionCipher: HiveAesCipher(cipherKey),
      );
      _cacheBox = await Hive.openBox<String>(
        cacheBoxName,
        encryptionCipher: HiveAesCipher(cipherKey),
      );
    } catch (e) {
      debugPrint('🛡️ [ShiftPersistenceService] Fallback to standard boxes: $e');
      _shiftBox = await Hive.openBox<Map>(shiftBoxName);
      _cacheBox = await Hive.openBox<String>(cacheBoxName);
    }

    _isInitialized = true;
    debugPrint('🚀 [ShiftPersistenceService] تم تهيئة محرك استدامة الورديات والكاش المحلي بنجاح.');
  }

  /// قراءة حالة الوردية المحفوظة محلياً لموظف معين (فحص متعدد المفاتيح للأمان التام)
  Future<PersistentShiftState> getShiftState(String employeeId, [String? employeeCode]) async {
    await initialize();
    return getShiftStateSync(employeeId, employeeCode);
  }

  /// ⚡ قراءة فورية متزامنة (0ms Synchronous) لحالة الوردية من الذاكرة الحية لضمان عدم حدوث أي وميض بالواجهة
  PersistentShiftState getShiftStateSync(String employeeId, [String? employeeCode]) {
    // 1. فحص بالمفتاح الأول (employeeId)
    final rawById = _shiftBox?.get('shift_$employeeId');
    if (rawById != null) {
      final s = PersistentShiftState.fromMap(rawById);
      if (s.isShiftActive) return s;
    }

    // 2. فحص بمفتاح كود الموظف (employeeCode)
    if (employeeCode != null && employeeCode.isNotEmpty) {
      final rawByCode = _shiftBox?.get('shift_$employeeCode');
      if (rawByCode != null) {
        final s = PersistentShiftState.fromMap(rawByCode);
        if (s.isShiftActive) return s;
      }
    }

    // 3. فحص الوردية العامة النشطة على هذا الجهاز (Device Global Active Shift Fallback)
    final globalRaw = _shiftBox?.get('current_active_shift');
    if (globalRaw != null) {
      final s = PersistentShiftState.fromMap(globalRaw);
      if (s.isShiftActive) return s;
    }

    // إذا وجدت حالة غير نشطة محفوظة
    if (rawById != null) return PersistentShiftState.fromMap(rawById);
    if (employeeCode != null) {
      final rawByCode = _shiftBox?.get('shift_$employeeCode');
      if (rawByCode != null) return PersistentShiftState.fromMap(rawByCode);
    }

    return const PersistentShiftState();
  }

  /// حفظ حالة الوردية في الذاكرة المشفرة مع التوزيع على كافة المفاتيح المحتملة
  Future<void> saveShiftState(
    String employeeId,
    PersistentShiftState state, {
    String? employeeCode,
  }) async {
    await initialize();
    final map = state.toMap();
    await _shiftBox?.put('shift_$employeeId', map);
    if (employeeCode != null && employeeCode.isNotEmpty && employeeCode != employeeId) {
      await _shiftBox?.put('shift_$employeeCode', map);
    }

    if (state.isShiftActive) {
      await _shiftBox?.put('current_active_shift', map);
    } else {
      await _shiftBox?.delete('current_active_shift');
    }
    debugPrint('💾 [ShiftPersistenceService] تم حفظ حالة الوردية للموظف $employeeId (كود: $employeeCode): Active=${state.isShiftActive}, Break=${state.isOnBreak}');
  }

  /// ⚡ تسجيل بدء وردية محلياً فوراً (حتى أوفلاين)
  Future<PersistentShiftState> recordLocalClockIn({
    required String employeeId,
    String? employeeCode,
    required String branchId,
    required String branchName,
    required String timeStr,
    required String dateStr,
    required int startEpoch,
    bool isPendingSync = true,
  }) async {
    await initialize();
    final shiftData = {
      'shiftId': 'shift_local_$startEpoch',
      'branchId': branchId,
      'branchName': branchName,
      'date': dateStr,
      'timeIn': timeStr,
      'startEpoch': startEpoch,
      'isPaused': false,
      'isOnBreak': false,
      'isLocalOffline': isPendingSync,
    };

    final newState = PersistentShiftState(
      isShiftActive: true,
      isOnBreak: false,
      branchId: branchId,
      branchName: branchName,
      timeIn: timeStr,
      startEpoch: startEpoch,
      activeShiftData: shiftData,
      isPendingSync: isPendingSync,
      lastUpdatedEpoch: DateTime.now().millisecondsSinceEpoch,
    );

    await saveShiftState(employeeId, newState, employeeCode: employeeCode);
    return newState;
  }

  /// ⚡ تبديل حالة الاستراحة (البريك) محلياً
  Future<PersistentShiftState> recordLocalBreakToggle({
    required String employeeId,
    String? employeeCode,
    required bool isOnBreak,
    required String timeStr,
  }) async {
    await initialize();
    final current = await getShiftState(employeeId, employeeCode);
    final now = DateTime.now();

    final currentData = current.activeShiftData != null
        ? Map<String, dynamic>.from(current.activeShiftData!)
        : <String, dynamic>{};

    currentData['isOnBreak'] = isOnBreak;
    currentData['isPaused'] = isOnBreak;
    if (isOnBreak) {
      currentData['breakStartTime'] = timeStr;
      currentData['pauseStartEpoch'] = now.millisecondsSinceEpoch;
    } else {
      currentData['breakEndTime'] = timeStr;
    }

    final newState = PersistentShiftState(
      isShiftActive: true,
      isOnBreak: isOnBreak,
      branchId: current.branchId,
      branchName: current.branchName,
      timeIn: current.timeIn,
      startEpoch: current.startEpoch,
      breakStartTime: isOnBreak ? timeStr : current.breakStartTime,
      pauseStartEpoch: isOnBreak ? now.millisecondsSinceEpoch : null,
      activeShiftData: currentData,
      isPendingSync: true,
      lastUpdatedEpoch: now.millisecondsSinceEpoch,
    );

    await saveShiftState(employeeId, newState, employeeCode: employeeCode);
    return newState;
  }

  /// ⚡ تسجيل إنهاء الوردية محلياً
  Future<PersistentShiftState> recordLocalClockOut(
    String employeeId, {
    String? employeeCode,
  }) async {
    await initialize();
    final newState = PersistentShiftState(
      isShiftActive: false,
      isOnBreak: false,
      branchId: null,
      branchName: null,
      timeIn: null,
      startEpoch: null,
      activeShiftData: null,
      isPendingSync: false,
      lastUpdatedEpoch: DateTime.now().millisecondsSinceEpoch,
    );

    await saveShiftState(employeeId, newState, employeeCode: employeeCode);
    return newState;
  }

  /// 📦 حفظ كاش كامل لبيانات الموظف الخام من السيرفر (معزول بكود الموظف فقط لمنع تسرب الجلسات)
  Future<void> cacheEmployeeSnapshot(String employeeCode, Map<String, dynamic> rawSnapshotMap) async {
    await initialize();
    try {
      if (employeeCode.trim().isEmpty) return;
      final jsonStr = jsonEncode(rawSnapshotMap);
      await _cacheBox?.put('snapshot_${employeeCode.trim()}', jsonStr);
      debugPrint('📦 [ShiftPersistenceService] تم تحديث كاش بيانات الموظف $employeeCode بنجاح.');
    } catch (e) {
      debugPrint('⚠️ [ShiftPersistenceService] فشل كتابة كاش الموظف: $e');
    }
  }

  /// 📦 استرجاع كاش بيانات الموظف الخام عند انقطاع الإنترنت التام
  Future<Map<String, dynamic>?> getCachedEmployeeSnapshot(String employeeCode) async {
    await initialize();
    return getCachedEmployeeSnapshotSync(employeeCode);
  }

  static const String _explicitLogoutKey = 'session_explicitly_logged_out';

  Future<void> setExplicitlyLoggedOut(bool loggedOut) async {
    await initialize();
    try {
      await _cacheBox?.put(_explicitLogoutKey, loggedOut ? 'true' : 'false');
      await _cacheBox?.flush();
    } catch (e) {
      debugPrint('⚠️ [ShiftPersistenceService] تعذر تحديث حالة الخروج: $e');
    }
  }

  bool isExplicitlyLoggedOutSync() {
    try {
      return _cacheBox?.get(_explicitLogoutKey) == 'true';
    } catch (_) {
      return false;
    }
  }

  Future<bool> isExplicitlyLoggedOut() async {
    await initialize();
    return isExplicitlyLoggedOutSync();
  }

  /// 🧹 مسح كاش الجلسة المشتركة بالكامل عند تسجيل الخروج الصريح مع الحفاظ على بيانات ربط الصيدلية
  Future<void> clearSessionCacheOnLogout() async {
    await initialize();
    try {
      await _cacheBox?.put(_explicitLogoutKey, 'true');
      await _shiftBox?.delete('current_active_shift');
      if (_cacheBox != null) {
        final snapshotKeys = _cacheBox!.keys
            .where((k) => k.toString().startsWith('snapshot_'))
            .toList();
        if (snapshotKeys.isNotEmpty) {
          await _cacheBox!.deleteAll(snapshotKeys);
        }
      }
      await _shiftBox?.flush();
      await _cacheBox?.flush();
      debugPrint('🧹 [ShiftPersistenceService] تم تطهير كاش الجلسة النشطة بالكامل وتفعيل قفل الخروج الصريح.');
    } catch (e) {
      debugPrint('⚠️ [ShiftPersistenceService] تعذر مسح كاش الجلسة عند الخروج: $e');
    }
  }

  /// 🧹 مسح كاش الموظف النشط عند تسجيل الخروج التام
  Future<void> clearUserCache() => clearSessionCacheOnLogout();

  /// ⚡ قراءة فورية متزامنة (0ms Synchronous) لكاش بيانات الموظف المعزول بكوده فقط
  Map<String, dynamic>? getCachedEmployeeSnapshotSync(String employeeCode) {
    if (employeeCode.trim().isEmpty) return null;
    final String? jsonStr = _cacheBox?.get('snapshot_${employeeCode.trim()}');

    if (jsonStr == null || jsonStr.trim().isEmpty) return null;
    try {
      final decoded = jsonDecode(jsonStr);
      if (decoded is Map<String, dynamic>) {
        return decoded;
      } else if (decoded is Map) {
        return Map<String, dynamic>.from(decoded);
      }
    } catch (e) {
      debugPrint('⚠️ [ShiftPersistenceService] خطأ في قراءة كاش الموظف: $e');
    }
    return null;
  }

  /// ⚡ تحديث فوري لكاش إعدادات المنظومة وصلاحيات الموبايل في الذاكرة المشفرة
  void updateCachedOrgSettingsSync(String employeeCode, Map<String, dynamic> newOrgSettings) {
    try {
      final snap = getCachedEmployeeSnapshotSync(employeeCode);
      if (snap != null) {
        snap['orgSettings'] = newOrgSettings;
        final jsonStr = jsonEncode(snap);
        if (employeeCode.isNotEmpty) {
          _cacheBox?.put('snapshot_$employeeCode', jsonStr);
        }
        _cacheBox?.put('snapshot_last_active', jsonStr);
      }
    } catch (e) {
      debugPrint('⚠️ [ShiftPersistenceService] Error updating cached orgSettings: $e');
    }
  }
}

