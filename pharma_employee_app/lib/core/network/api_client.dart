import 'package:dio/dio.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../services/security_service.dart';

class ApiClient {
  static const String defaultOrigin = 'https://169-58-214-20.sslip.io';
  static const String defaultBaseUrl = '$defaultOrigin/api/';

  static String _activeOrigin = defaultOrigin;
  static String _activeBaseUrl = defaultBaseUrl;

  static String get origin => _activeOrigin;
  static String get baseUrl => _activeBaseUrl;

  /// 🛡️ دالة تطهير وتوحيد المسارات لمنع مشكلة إسقاط /api/ بواسطة محرك حل الـ URIs في Dio
  static String sanitizePath(String path) {
    var p = path.trim();
    if (p.startsWith('http://') || p.startsWith('https://')) return p;
    while (p.startsWith('/')) {
      p = p.substring(1);
    }
    if (p.startsWith('api/')) {
      p = p.substring(4);
    }
    while (p.startsWith('/')) {
      p = p.substring(1);
    }
    return p;
  }

  /// تحديث عنوان السيرفر والـ API للـ VPS الخاص بالمؤسسة المربوطة مع ضمان لاحقة /api/
  static void updateBaseUrl(String newUrl) {
    var clean = newUrl.trim();
    if (clean.isEmpty) return;
    while (clean.endsWith('/')) {
      clean = clean.substring(0, clean.length - 1);
    }

    // 🛡️ ترقية الروابط العامة إلى HTTPS تلقائياً لمنع حظر ClearText في بيئة أندرويد
    if (clean.startsWith('http://') &&
        !clean.contains('localhost') &&
        !clean.contains('127.0.0.1') &&
        !clean.contains('192.168.') &&
        !clean.contains('10.')) {
      clean = 'https://${clean.substring(7)}';
    } else if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
      clean = 'https://$clean';
    }

    if (clean.endsWith('/api')) {
      _activeOrigin = clean.substring(0, clean.length - 4);
      _activeBaseUrl = '$clean/';
    } else {
      _activeOrigin = clean;
      _activeBaseUrl = '$clean/api/';
    }
  }

  static final ApiClient instance = ApiClient();

  final Dio dio;
  final FlutterSecureStorage storage;

  ApiClient({Dio? dioInstance, FlutterSecureStorage? storageInstance})
    : dio =
          dioInstance ??
          Dio(
            BaseOptions(
              baseUrl: _activeBaseUrl.endsWith('/')
                  ? _activeBaseUrl
                  : '$_activeBaseUrl/',
              connectTimeout: const Duration(seconds: 15),
              receiveTimeout: const Duration(seconds: 30),
              headers: {
                'Content-Type': 'application/json',
                'x-app-version': '2.5.0',
                'x-kiosk-device': 'android_mobile_app',
              },
            ),
          ),
      storage = storageInstance ?? SecurityService.instance.secureStorage {
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) async {
          // 🌐 التوجيه الديناميكي للـ VPS الخاص بالمؤسسة المربوطة في كل طلب مع الشفاء الذاتي والترقية لـ HTTPS
          try {
            final savedApiUrl = await SecurityService.instance.read(
              'provisioned_api_base_url',
            );
            if (savedApiUrl != null && savedApiUrl.trim().isNotEmpty) {
              var sanitized = savedApiUrl.trim();
              if (sanitized.startsWith('http://') &&
                  !sanitized.contains('localhost') &&
                  !sanitized.contains('127.0.0.1') &&
                  !sanitized.contains('192.168.') &&
                  !sanitized.contains('10.')) {
                sanitized = 'https://${sanitized.substring(7)}';
                try {
                  await SecurityService.instance.write(
                    'provisioned_api_base_url',
                    sanitized,
                  );
                } catch (_) {}
              }
              updateBaseUrl(sanitized);
            }
          } catch (_) {}

          // 🛡️ توحيد وضمان توجيه الرابط إلى مسار الـ API الصحيح دائماً
          final guaranteedBase = _activeBaseUrl.endsWith('/')
              ? _activeBaseUrl
              : '$_activeBaseUrl/';
          options.baseUrl = guaranteedBase;
          if (!options.path.startsWith('http://') &&
              !options.path.startsWith('https://')) {
            options.path = sanitizePath(options.path);
          }

          final token = await SecurityService.instance.read('jwt_token');
          if (token != null && token.isNotEmpty) {
            options.headers['Authorization'] = 'Bearer $token';
          }

          // 🏢 تضمين سياق المؤسسة وبصمة الجهاز تلقائياً لكافة استدعاءات الـ API
          final compId = await SecurityService.instance.read(
            'provisioned_company_id',
          );
          if (compId != null && compId.isNotEmpty) {
            options.headers['X-Company-Id'] = compId;
          }

          final compCode = await SecurityService.instance.read(
            'provisioned_company_code',
          );
          if (compCode != null && compCode.isNotEmpty) {
            options.headers['X-Company-Code'] = compCode;
          }

          final deviceFp = await SecurityService.instance.read(
            'device_fingerprint',
          );
          if (deviceFp != null && deviceFp.isNotEmpty) {
            options.headers['X-Device-Fingerprint'] = deviceFp;
          }

          return handler.next(options);
        },
        onError: (DioException error, handler) async {
          if (error.response?.statusCode == 401) {
            await SecurityService.instance.delete('jwt_token');
          } else if (error.response?.statusCode == 403) {
            final data = error.response?.data;
            if (data is Map &&
                (data['device_blocked'] == true ||
                    data['device_wiped'] == true)) {
              await SecurityService.instance.delete('jwt_token');
              if (data['device_wiped'] == true) {
                await SecurityService.instance.deleteAll();
              }
            }
          }
          return handler.next(error);
        },
      ),
    );
  }

  Future<Response> get(
    String path, {
    Map<String, dynamic>? queryParameters,
  }) async {
    return dio.get(sanitizePath(path), queryParameters: queryParameters);
  }

  Future<Response> post(String path, {dynamic data}) async {
    return dio.post(sanitizePath(path), data: data);
  }

  Future<Response> put(String path, {dynamic data}) async {
    return dio.put(sanitizePath(path), data: data);
  }

  Future<Response> delete(String path, {dynamic data}) async {
    return dio.delete(sanitizePath(path), data: data);
  }
}
