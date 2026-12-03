import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../core/network/api_client.dart';
import '../../core/services/app_realtime_socket_service.dart';
import '../../core/services/network_connectivity_service.dart';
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
  static const String _keyBiometricsEnabled = 'app_biometrics_enabled';
  static const String _keyCachedUserProfile = 'app_cached_user_profile';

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

  /// استعادة الجلسة والملف الشخصي فورياً من الذاكرة المحلية (< 10ms)
  Future<UserModel?> tryRestoreSessionFast() async {
    // 0. 🚀 الفحص اللحظي الفوري من كاش الموظف النشط في الذاكرة (0ms Instant Hive Sync)
    try {
      final rawSnapMap = ShiftPersistenceService.instance
          .getCachedEmployeeSnapshotSync('');
      if (rawSnapMap != null) {
        final snap = EmployeeRepository.parseSnapshotForTest(
          val: rawSnapMap,
          employeeCode: '',
        );
        if (snap.user.id.isNotEmpty) {
          return snap.user;
        }
      }
    } catch (_) {}

    try {
      final cachedJson = await _securityService.read(_keyCachedUserProfile);
      final user = parseCachedUser(cachedJson);
      if (user != null && user.id.isNotEmpty) {
        return user;
      }
    } catch (_) {}

    // 🛡️ استرجاع بديل فائق الأمان من كاش الموظف في Hive
    try {
      final storedCode = await _securityService.read(_keyUserCode) ?? '';
      if (storedCode.isNotEmpty) {
        final cachedSnapMap = ShiftPersistenceService.instance
            .getCachedEmployeeSnapshotSync(storedCode);
        if (cachedSnapMap != null) {
          final snap = EmployeeRepository.parseSnapshotForTest(
            val: cachedSnapMap,
            employeeCode: storedCode,
          );
          if (snap.user.id.isNotEmpty) {
            // حفظ الملف الشخصي لسرعة الاسترجاع القادم
            await _securityService.write(
              _keyCachedUserProfile,
              jsonEncode(snap.user.toMap()),
            );
            return snap.user;
          }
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
        await _securityService.write('jwt_token', token);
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

    await _securityService.write(_keyUserCode, userCode);
    await _securityService.write(_keyUserPass, userPass);

    if (authenticatedUser != null && authenticatedUser.id.isNotEmpty) {
      try {
        await _securityService.write(
          _keyCachedUserProfile,
          jsonEncode(authenticatedUser.toMap()),
        );
      } catch (_) {}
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
        await _securityService.write(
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
        return authenticatedUser;
      }
      rethrow;
    }
  }

  Future<UserModel?> tryRestoreSession() async {
    // 1. استعادة سريعة وفورية من الكاش المحلي (Instant Restore < 10ms)
    final cached = await tryRestoreSessionFast();
    if (cached != null) return cached;

    // 2. محاولة الاستعادة من السيرفر أو الكاش المحلي الموسع
    try {
      final code = await _securityService.read(_keyUserCode);
      if (code == null || code.trim().isEmpty) return null;
      final snapshot = await _employeeRepo
          .fetchEmployeeData(employeeCode: code.trim())
          .timeout(
            const Duration(milliseconds: 1500),
            onTimeout: () =>
                throw TimeoutException('استجابة السيرفر تجاوزت المهلة المحددة'),
          );
      if (snapshot.user.id.isNotEmpty) {
        final finalUser =
            (snapshot.user.unifiedAccess == null &&
                cached?.unifiedAccess != null)
            ? snapshot.user.copyWith(
                unifiedAccess: cached!.unifiedAccess,
                outstockRole: snapshot.user.outstockRole ?? cached.outstockRole,
                isOwner: snapshot.user.isOwner || cached.isOwner,
              )
            : snapshot.user;

        await _securityService.write(
          _keyCachedUserProfile,
          jsonEncode(finalUser.toMap()),
        );
        return finalUser;
      }
    } catch (_) {
      // في حالة الفشل نكرر الاستعادة السريعة
      return await tryRestoreSessionFast();
    }
    return null;
  }

  Future<void> logout() async {
    try {
      AppRealtimeSocketService.instance.disconnect();
    } catch (_) {}

    try {
      await Future.wait([
        _securityService.delete(_keyToken),
        _securityService.delete('jwt_token'),
        _securityService.delete(_keyUserCode),
        _securityService.delete(_keyUserPass),
        _securityService.delete(_keyCachedUserProfile),
        ShiftPersistenceService.instance.clearUserCache(),
      ]).timeout(
        const Duration(milliseconds: 2000),
        onTimeout: () {
          debugPrint('⏱️ [AuthRepo] Logout cleanup safely timed out');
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

  Future<bool> isBiometricsEnabled() async {
    final val = await _securityService.read(_keyBiometricsEnabled);
    return val == 'true';
  }

  Future<void> setBiometricsEnabled(bool enabled) async {
    await _securityService.write(
      _keyBiometricsEnabled,
      enabled ? 'true' : 'false',
    );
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
