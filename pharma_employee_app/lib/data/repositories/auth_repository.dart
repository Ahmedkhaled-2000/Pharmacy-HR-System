import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../core/network/api_client.dart';
import '../../core/services/app_realtime_socket_service.dart';
import '../../core/services/network_connectivity_service.dart';
import '../../core/services/notification_persistence_service.dart';
import '../../core/services/security_service.dart';
import '../../core/services/shift_persistence_service.dart';
import '../models/user_model.dart';
import 'employee_repository.dart';

class AuthRepository {
  final SecurityService _securityService;
  final EmployeeRepository _employeeRepo;
  final ApiClient _apiClient;

  AuthRepository({
    FlutterSecureStorage? storage,
    SecurityService? securityService,
    EmployeeRepository? employeeRepo,
    ApiClient? apiClient,
  }) : _securityService = securityService ?? SecurityService.instance,
       _employeeRepo = employeeRepo ?? EmployeeRepository(),
       _apiClient = apiClient ?? ApiClient();

  static const String _keyToken = 'app_auth_token';
  static const String _keyUserCode = 'app_user_code';
  static const String _keyUserPass = 'app_user_pass';
  static const String _keyCachedUserProfile = 'app_cached_user_profile';
  static const String _keyExplicitLogout = 'session_explicitly_logged_out';

  Future<void> _setExplicitLogoutFlag(bool loggedOut) async {
    try {
      await ShiftPersistenceService.instance.setExplicitlyLoggedOut(loggedOut);
    } catch (_) {}
    try {
      final prefs = await SharedPreferences.getInstance()
          .timeout(const Duration(milliseconds: 800));
      await prefs.setBool(_keyExplicitLogout, loggedOut);
    } catch (_) {}
  }

  Future<bool> _isExplicitlyLoggedOut() async {
    try {
      if (await ShiftPersistenceService.instance.isExplicitlyLoggedOut()) {
        return true;
      }
    } catch (_) {}
    try {
      final prefs = await SharedPreferences.getInstance()
          .timeout(const Duration(milliseconds: 800));
      if (prefs.getBool(_keyExplicitLogout) == true) {
        return true;
      }
    } catch (_) {}
    return false;
  }

  /// فك تشفير بيانات الموظف المحفوظة محلياً بسرعة فائقة دون انتظار الشبكة
  static UserModel? parseCachedUser(String? raw) {
    if (raw == null || raw.trim().isEmpty) return null;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map<String, dynamic>) {
        return UserModel.fromMap(decoded);
      } else if (decoded is Map) {
        return UserModel.fromMap(Map<String, dynamic>.from(decoded));
      }
    } catch (_) {}
    return null;
  }

  static const Duration _ioTimeout = Duration(milliseconds: 1200);

  Future<String?> _readSafe(String key, {SecurityTimeoutScope? scope}) {
    return _securityService.readWithTimeout(
      key,
      timeout: _ioTimeout,
      scope: scope,
    );
  }

  Future<void> _writeSafe(String key, String value) {
    return _securityService.write(key, value, timeout: _ioTimeout);
  }

  Future<void> _deleteSafe(String key) {
    return _securityService.delete(key);
  }

  /// استعادة الجلسة والملف الشخصي فورياً من الذاكرة المحلية (< 10ms)
  Future<UserModel?> tryRestoreSessionFast({SecurityTimeoutScope? scope}) async {
    if (await _isExplicitlyLoggedOut()) {
      return null;
    }
    try {
      final jwt = (await _readSafe('jwt_token', scope: scope))?.trim() ?? '';
      final appTok = (await _readSafe(_keyToken, scope: scope))?.trim() ?? '';
      if (jwt.isEmpty && appTok.isEmpty) {
        return null;
      }
    } catch (_) {}

    try {
      final cachedJson = await _readSafe(_keyCachedUserProfile, scope: scope);
      final user = parseCachedUser(cachedJson);
      if (user != null && user.id.isNotEmpty) {
        return user;
      }
    } catch (_) {}
    if (scope?.isCancelled == true) return null;

    // 🛡️ استرجاع بديل فائق الأمان من كاش الموظف المعزول في Hive
    try {
      final storedCode = await _readSafe(_keyUserCode, scope: scope) ?? '';
      if (storedCode.isEmpty || scope?.isCancelled == true) return null;
      final cachedSnapMap = ShiftPersistenceService.instance
          .getCachedEmployeeSnapshotSync(storedCode);
      if (cachedSnapMap != null) {
        final snap = EmployeeRepository.parseSnapshotForTest(
          val: cachedSnapMap,
          employeeCode: storedCode,
        );
        if (snap.user.id.isNotEmpty) {
          await _writeSafe(
            _keyCachedUserProfile,
            jsonEncode(snap.user.toMap()),
          );
          return snap.user;
        }
      }
    } catch (_) {}

    return null;
  }

  /// تطهير وتوحيد الأرقام العربية والإنجليزية
  static String toStdDigits(String input) {
    const arabic = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
    const persian = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
    var result = input.trim();
    for (int i = 0; i < 10; i++) {
      result = result.replaceAll(arabic[i], '$i').replaceAll(persian[i], '$i');
    }
    return result;
  }

  Future<UserModel> login({
    required String username,
    required String password,
    String role = 'auto',
  }) async {
    final userCode = toStdDigits(username.trim());
    final userPass = toStdDigits(password.trim());
    if (userCode.isEmpty) {
      throw Exception('يرجى إدخال كود الموظف أو اسم المستخدم');
    }
    if (userPass.isEmpty) {
      throw Exception('يرجى إدخال كلمة المرور');
    }

    // 🛡️ دعم الدخول الأوفلاين الموثوق: إذا كان الهاتف غير متصل بالإنترنت، نسمح بالدخول من الكاش للمستخدم المسجل سابقاً
    if (!NetworkConnectivityService.instance.isOnline) {
      final savedCode = await _securityService.read(_keyUserCode);
      final savedPass = await _securityService.read(_keyUserPass);
      if (savedCode != null &&
          savedCode.toLowerCase() == userCode.toLowerCase() &&
          (savedPass == null || savedPass.isEmpty || savedPass == userPass)) {
        debugPrint(
          '📴 [AuthRepo] تسجيل دخول محلي أوفلاين موثق للموظف $userCode',
        );
        final cached = await tryRestoreSessionFast();
        if (cached != null) return cached;

        final snap = await _employeeRepo.fetchEmployeeData(
          employeeCode: userCode,
        );
        return snap.user;
      }
    }

    UserModel? authenticatedUser;

    // 1. التحقق الصارم من صحة الحساب وكلمة المرور عبر نقطة الدخول الرسمية
    try {
      final res = await _apiClient.post(
        '/auth/login',
        data: {'username': userCode, 'password': userPass, 'role': 'auto'},
      );

      final data = res.data;
      if (res.statusCode != 200 || data == null || data['success'] != true) {
        final errMsg = data?['error']?.toString() ?? 'بيانات الدخول غير صحيحة';
        throw Exception(errMsg);
      }

      final token = data['token']?.toString();
      if (token != null && token.isNotEmpty) {
        await _writeSafe('jwt_token', token);
        ApiClient.updateCachedHeader('jwt_token', token);
      }

      // 👤 بناء واستعادة بروفايل الموظف فورياً ومباشرة من استجابة الدخول الرسمية
      if (data['user'] is Map) {
        try {
          authenticatedUser = UserModel.fromMap(
            Map<String, dynamic>.from(data['user']),
          );
        } catch (e) {
          debugPrint(
            '⚠️ [AuthRepo] تعذر تحليل كائن الموظف من استجابة الدخول: $e',
          );
        }
      }
    } on DioException catch (dioErr) {
      // إذا كان الخطأ متعلقاً بانقطاع الشبكة أو تعذر الاتصال، نفحص إمكانية الدخول الأوفلاين أولاً
      if (dioErr.type == DioExceptionType.connectionTimeout ||
          dioErr.type == DioExceptionType.receiveTimeout ||
          dioErr.type == DioExceptionType.connectionError ||
          dioErr.type == DioExceptionType.badCertificate) {
        final savedCode = await _securityService.read(_keyUserCode);
        final savedPass = await _securityService.read(_keyUserPass);
        if (savedCode != null &&
            savedCode.toLowerCase() == userCode.toLowerCase() &&
            (savedPass == null || savedPass.isEmpty || savedPass == userPass)) {
          debugPrint(
            '📴 [AuthRepo] تم التحويل للدخول الأوفلاين بسبب تعذر الوصول للسيرفر للموظف $userCode',
          );
          final cached = await tryRestoreSessionFast();
          if (cached != null) return cached;
          final snap = await _employeeRepo.fetchEmployeeData(
            employeeCode: userCode,
          );
          return snap.user;
        }

        // إذا كان خطأ اتصال حقيقي، لا نضلل المستخدم برسالة كلمة مرور خاطئة
        throw Exception(
          'تعذر الاتصال بسيرفر الصيدليات. يرجى التحقق من اتصال الإنترنت والمحاولة مرة أخرى.',
        );
      }

      // معالجة أخطاء الاستجابة من السيرفر
      String msg = 'بيانات الدخول غير صحيحة: تأكد من كود الموظف وكلمة المرور';
      if (dioErr.response?.data is Map &&
          dioErr.response?.data['error'] != null) {
        msg = dioErr.response!.data['error'].toString();
      } else if (dioErr.response?.statusCode == 401) {
        msg = 'بيانات الدخول غير صحيحة: تأكد من كود الموظف وكلمة المرور';
      } else if (dioErr.response?.statusCode == 403) {
        msg = 'تم إيقاف هذا الحساب أو حظر الجهاز من قبل الإدارة';
      } else if (dioErr.response?.statusCode != null &&
          dioErr.response!.statusCode! >= 500) {
        msg = 'حدث خطأ مؤقت في خادم الصيدليات. يرجى المحاولة بعد قليل';
      }
      throw Exception(msg);
    }

    await _writeSafe(_keyUserCode, userCode);
    await _writeSafe(_keyUserPass, userPass);
    await _setExplicitLogoutFlag(false);

    if (authenticatedUser != null && authenticatedUser.id.isNotEmpty) {
      try {
        await _writeSafe(
          _keyCachedUserProfile,
          jsonEncode(authenticatedUser.toMap()),
        );
      } catch (_) {}
      // حسابات الفروع المباشرة لا تملك بيانات HR snapshot، فلا نضيع وقت الدخول بطلبها
      if (authenticatedUser.isDirectBranchTerminal) {
        return authenticatedUser;
      }
    }

    // 2. محاولة جلب البيانات المعتمدة الكاملة للموظف من السيرفر بالخلفية دون تعطيل عملية الدخول
    try {
      final snapshot = await _employeeRepo
          .fetchEmployeeData(employeeCode: userCode)
          .timeout(const Duration(seconds: 4));

      final finalUser =
          (snapshot.user.unifiedAccess == null &&
              authenticatedUser?.unifiedAccess != null)
          ? snapshot.user.copyWith(
              unifiedAccess: authenticatedUser!.unifiedAccess,
              outstockRole:
                  snapshot.user.outstockRole ?? authenticatedUser.outstockRole,
              isOwner: snapshot.user.isOwner || authenticatedUser.isOwner,
            )
          : snapshot.user;

      try {
        await _writeSafe(
          _keyCachedUserProfile,
          jsonEncode(finalUser.toMap()),
        );
      } catch (_) {}
      return finalUser;
    } catch (snapErr) {
      debugPrint(
        'ℹ️ [AuthRepo] تم الدخول بالملف المعتمد واستكمال المزامنة الخلفية: $snapErr',
      );
      if (authenticatedUser != null && authenticatedUser.id.isNotEmpty) {
        final authPerms =
            await _employeeRepo.fetchAuthoritativePermissions(userCode);
        if (authPerms != null) {
          authenticatedUser = authenticatedUser.copyWith(
            permissions: authPerms.permissions,
            mobileDisplayMode: authPerms.displayMode,
            permissionsHash: authPerms.hash,
          );
          try {
            await _writeSafe(
              _keyCachedUserProfile,
              jsonEncode(authenticatedUser.toMap()),
            );
          } catch (_) {}
        }
        return authenticatedUser;
      }
      rethrow;
    }
  }

  Future<UserModel?> tryRestoreSession({SecurityTimeoutScope? scope}) async {
    if (await _isExplicitlyLoggedOut()) {
      return null;
    }
    // 1. استعادة سريعة وفورية من الكاش المحلي (Instant Restore < 10ms)
    final cached = await tryRestoreSessionFast(scope: scope);
    if (cached != null || scope?.isCancelled == true) return cached;

    // 2. محاولة الاستعادة من السيرفر أو الكاش المحلي الموسع
    try {
      final code = await _readSafe(_keyUserCode, scope: scope);
      if (code == null || code.trim().isEmpty || scope?.isCancelled == true) {
        return null;
      }
      final snapshot = await _employeeRepo
          .fetchEmployeeData(employeeCode: code.trim())
          .timeout(
            const Duration(seconds: 4),
            onTimeout: () =>
                throw TimeoutException('استجابة السيرفر تجاوزت المهلة المحددة'),
          );
      if (snapshot.user.id.isNotEmpty) {
        final finalUser = snapshot.user;
        await _writeSafe(
          _keyCachedUserProfile,
          jsonEncode(finalUser.toMap()),
        );
        return finalUser;
      }
    } catch (_) {
      return await tryRestoreSessionFast();
    }
    return null;
  }

  Future<UserModel?> refreshAuthoritativePermissions(UserModel current) async {
    final code = current.code.isNotEmpty ? current.code : current.id;
    if (code.trim().isEmpty || current.isDirectBranchTerminal) return null;
    try {
      final authPerms =
          await _employeeRepo.fetchAuthoritativePermissions(code.trim());
      if (authPerms == null) return null;
      final updated = current.copyWith(
        permissions: authPerms.permissions,
        mobileDisplayMode: authPerms.displayMode,
        screenBlockModes: authPerms.screenBlockModes,
        activeTimedGrants: authPerms.activeTimedGrants,
        permissionsHash: authPerms.hash,
      );
      await _writeSafe(
        _keyCachedUserProfile,
        jsonEncode(updated.toMap()),
      );
      return updated;
    } catch (_) {
      return null;
    }
  }

  Future<void> logout() async {
    // 1. تثبيت قفل الخروج الصريح قبل أي عمليات حذف غير متزامنة لمنع عودة الجلسة
    await _setExplicitLogoutFlag(true);
    try {
      AppRealtimeSocketService.instance.disconnect(clearSession: true);
    } catch (_) {}
    try {
      await NotificationPersistenceService.instance.reset();
    } catch (_) {}
    try {
      await _apiClient.invalidateSessionMemoryCache();
    } catch (_) {}
    try {
      await ShiftPersistenceService.instance.clearSessionCacheOnLogout();
    } catch (_) {}

    try {
      await Future.wait([
        _deleteSafe(_keyToken).catchError((_) {}),
        _deleteSafe('jwt_token').catchError((_) {}),
        _deleteSafe(_keyUserCode).catchError((_) {}),
        _deleteSafe(_keyUserPass).catchError((_) {}),
        _deleteSafe(_keyCachedUserProfile).catchError((_) {}),
      ]).timeout(
        const Duration(milliseconds: 2500),
        onTimeout: () {
          debugPrint('⏱️ [AuthRepo] Logout KeyStore cleanup timed out cleanly (logout lock retained)');
          return [];
        },
      );
    } catch (e) {
      debugPrint('🛡️ [AuthRepo] Error during logout cleanup: $e');
    }
  }

  Future<String?> getStoredUserCode() async {
    return await _securityService.read(_keyUserCode);
  }

  Future<String?> getStoredUserPassword() async {
    return await _securityService.read(_keyUserPass);
  }

  Future<void> saveCachedUser(UserModel user) async {
    try {
      await _securityService.write(
        _keyCachedUserProfile,
        jsonEncode(user.toMap()),
      );
    } catch (_) {}
  }
}
