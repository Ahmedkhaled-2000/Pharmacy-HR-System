import 'package:dio/dio.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../services/security_service.dart';

class ApiClient {
  static const String defaultOrigin = 'https://169-58-214-20.sslip.io';
  static const String defaultBaseUrl = '$defaultOrigin/api';

  static String _activeOrigin = defaultOrigin;
  static String _activeBaseUrl = defaultBaseUrl;

  static String get origin => _activeOrigin;
  static String get baseUrl => _activeBaseUrl;

  /// تحديث عنوان السيرفر والـ API للـ VPS الخاص بالمؤسسة المربوطة
  static void updateBaseUrl(String newUrl) {
    var clean = newUrl.trim();
    if (clean.isEmpty) return;
    if (clean.endsWith('/')) {
      clean = clean.substring(0, clean.length - 1);
    }
    if (clean.endsWith('/api')) {
      _activeBaseUrl = clean;
      _activeOrigin = clean.substring(0, clean.length - 4);
    } else {
      _activeOrigin = clean;
      _activeBaseUrl = '$clean/api';
    }
  }

  final Dio dio;
  final FlutterSecureStorage storage;

  ApiClient({Dio? dioInstance, FlutterSecureStorage? storageInstance})
    : dio =
          dioInstance ??
          Dio(
            BaseOptions(
              baseUrl: _activeBaseUrl,
              connectTimeout: const Duration(seconds: 8),
              receiveTimeout: const Duration(seconds: 8),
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
          // 🌐 التوجيه الديناميكي للـ VPS الخاص بالمؤسسة المربوطة في كل طلب
          try {
            final savedApiUrl = await storage.read(key: 'provisioned_api_base_url');
            if (savedApiUrl != null && savedApiUrl.trim().isNotEmpty) {
              updateBaseUrl(savedApiUrl);
              options.baseUrl = _activeBaseUrl;
            } else {
              options.baseUrl = _activeBaseUrl;
            }
          } catch (_) {
            options.baseUrl = _activeBaseUrl;
          }

          final token = await storage.read(key: 'jwt_token');
          if (token != null && token.isNotEmpty) {
            options.headers['Authorization'] = 'Bearer $token';
          }

          // 🏢 تضمين سياق المؤسسة وبصمة الجهاز تلقائياً لكافة استدعاءات الـ API
          final compId = await storage.read(key: 'provisioned_company_id');
          if (compId != null && compId.isNotEmpty) {
            options.headers['X-Company-Id'] = compId;
          }

          final compCode = await storage.read(key: 'provisioned_company_code');
          if (compCode != null && compCode.isNotEmpty) {
            options.headers['X-Company-Code'] = compCode;
          }

          final deviceFp = await storage.read(key: 'device_fingerprint');
          if (deviceFp != null && deviceFp.isNotEmpty) {
            options.headers['X-Device-Fingerprint'] = deviceFp;
          }

          return handler.next(options);
        },
        onError: (DioException error, handler) async {
          if (error.response?.statusCode == 401) {
            await storage.delete(key: 'jwt_token');
          } else if (error.response?.statusCode == 403) {
            final data = error.response?.data;
            if (data is Map && (data['device_blocked'] == true || data['device_wiped'] == true)) {
              await storage.delete(key: 'jwt_token');
              if (data['device_wiped'] == true) {
                await storage.deleteAll();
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
    return dio.get(path, queryParameters: queryParameters);
  }

  Future<Response> post(String path, {dynamic data}) async {
    return dio.post(path, data: data);
  }
}
