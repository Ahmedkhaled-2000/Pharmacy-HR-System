import 'dart:async';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../services/security_service.dart';

class ApiClient {
  static const String defaultOrigin = 'https://pharmasystem.net';
  static const String defaultBaseUrl = '$defaultOrigin/api/';

  static String _activeOrigin = defaultOrigin;
  static String _activeBaseUrl = defaultBaseUrl;

  static String get origin => _activeOrigin;
  static String get baseUrl => _activeBaseUrl;

  static const List<String> _warmKeys = [
    'provisioned_api_base_url',
    'jwt_token',
    'app_auth_token',
    'provisioned_company_id',
    'provisioned_company_code',
    'device_fingerprint',
  ];

  static const List<String> _sessionKeys = [
    'jwt_token',
    'app_auth_token',
  ];

  static final Map<String, String?> _cachedHeaders = {};
  static bool _memoryCacheWarmed = false;
  static final ValueNotifier<String?> serverPermissionsHashNotifier =
      ValueNotifier<String?>(null);

  /// قراءة القيمة المخزنة في الذاكرة السريعة بدون استدعاء Keystore
  static String? cachedHeaderValue(String key) => _cachedHeaders[key];

  /// تحديث فوري لقيمة في ذاكرة الهيدر عند تسجيل الدخول أو ربط المؤسسة
  static void updateCachedHeader(String key, String? value) {
    if (value == null || value.trim().isEmpty) {
      _cachedHeaders.remove(key);
    } else {
      _cachedHeaders[key] = value.trim();
      if (key == 'provisioned_api_base_url') {
        final migrated = migrateLegacyOrigin(value.trim());
        _cachedHeaders[key] = migrated;
        updateBaseUrl(migrated);
      }
    }
  }

  static String migrateLegacyOrigin(String url) {
    var clean = url.trim();
    if (clean.isEmpty) return clean;
    final legacyIpOrSslip = RegExp(
      r'^https?://(?:169[\.\-]58[\.\-]214[\.\-]20|63[\.\-]183[\.\-]147[\.\-]199)(?:\.sslip\.io)?(?::\d+)?',
      caseSensitive: false,
    );
    if (legacyIpOrSslip.hasMatch(clean)) {
      clean = clean.replaceFirst(legacyIpOrSslip, defaultOrigin);
    }
    final legacyPharmacore = RegExp(
      r'^https?://(?:([a-z0-9-]+)\.)?pharmacore\.site(?::\d+)?',
      caseSensitive: false,
    );
    final m = legacyPharmacore.firstMatch(clean);
    if (m != null) {
      final sub = m.group(1);
      final host = (sub != null && sub.isNotEmpty && sub.toLowerCase() != 'www')
          ? '$sub.pharmasystem.net'
          : 'pharmasystem.net';
      clean = clean.replaceRange(m.start, m.end, 'https://$host');
    }
    return _normalizeHttpsUrl(clean);
  }

  static String _normalizeHttpsUrl(String url) {
    var sanitized = url.trim();
    if (sanitized.startsWith('http://') &&
        !sanitized.contains('localhost') &&
        !sanitized.contains('127.0.0.1') &&
        !sanitized.contains('192.168.') &&
        !sanitized.contains('10.')) {
      sanitized = 'https://${sanitized.substring(7)}';
    }
    return sanitized;
  }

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
          if (!_memoryCacheWarmed) {
            await warmUpMemoryCache();
          }

          final savedApiUrl = _cachedHeaders['provisioned_api_base_url'] ??
              await _readKeySafe('provisioned_api_base_url');
          if (savedApiUrl != null && savedApiUrl.trim().isNotEmpty) {
            final sanitized = migrateLegacyOrigin(savedApiUrl);
            if (sanitized != savedApiUrl.trim()) {
              unawaited(SecurityService.instance.write('provisioned_api_base_url', sanitized));
            }
            _cachedHeaders['provisioned_api_base_url'] = sanitized;
            updateBaseUrl(sanitized);
          }

          // 🛡️ توحيد وضمان توجيه الرابط إلى مسار الـ API الصحيح دائماً
          final guaranteedBase = _activeBaseUrl.endsWith('/')
              ? _activeBaseUrl
              : '$_activeBaseUrl/';
          options.baseUrl = guaranteedBase;
          if (!options.path.startsWith('http://') &&
              !options.path.startsWith('https://')) {
            options.path = sanitizePath(options.path);
          }

          final token = _cachedHeaders['jwt_token'] ??
              _cachedHeaders['app_auth_token'] ??
              await _readKeySafe('jwt_token');
          if (token != null && token.isNotEmpty) {
            options.headers['Authorization'] = 'Bearer $token';
          }

          // 🏢 تضمين سياق المؤسسة وبصمة الجهاز تلقائياً لكافة استدعاءات الـ API
          final compId = _cachedHeaders['provisioned_company_id'] ??
              await _readKeySafe('provisioned_company_id');
          if (compId != null && compId.isNotEmpty) {
            options.headers['X-Company-Id'] = compId;
          }

          final compCode = _cachedHeaders['provisioned_company_code'] ??
              await _readKeySafe('provisioned_company_code');
          if (compCode != null && compCode.isNotEmpty) {
            options.headers['X-Company-Code'] = compCode;
          }

          final deviceFp = _cachedHeaders['device_fingerprint'] ??
              await _readKeySafe('device_fingerprint');
          if (deviceFp != null && deviceFp.isNotEmpty) {
            options.headers['X-Device-Fingerprint'] = deviceFp;
          }

          return handler.next(options);
        },
        onResponse: (response, handler) {
          final srvHash = response.headers.value('x-permissions-hash');
          if (srvHash != null &&
              srvHash.trim().isNotEmpty &&
              serverPermissionsHashNotifier.value != srvHash.trim()) {
            serverPermissionsHashNotifier.value = srvHash.trim();
          }
          return handler.next(response);
        },
        onError: (DioException error, handler) async {
          if (error.response?.statusCode == 401) {
            await invalidateSessionMemoryCache();
            await SecurityService.instance.delete('jwt_token');
          } else if (error.response?.statusCode == 403) {
            final data = error.response?.data;
            if (data is Map &&
                (data['device_blocked'] == true ||
                    data['device_wiped'] == true)) {
              await invalidateSessionMemoryCache();
              await SecurityService.instance.delete('jwt_token');
              if (data['device_wiped'] == true) {
                _cachedHeaders.clear();
                await SecurityService.instance.deleteAll();
              }
            }
          }
          return handler.next(error);
        },
      ),
    );
  }

  /// 🚀 تدفئة الذاكرة السريعة (RAM) بالتوازي مرة واحدة بدلاً من قراءات متسلسلة في كل طلب
  Future<void> warmUpMemoryCache() async {
    final values = await Future.wait(_warmKeys.map(_readKeySafe));
    for (int i = 0; i < _warmKeys.length; i++) {
      final k = _warmKeys[i];
      final v = values[i];
      if (v != null && v.trim().isNotEmpty) {
        if (k == 'provisioned_api_base_url') {
          final migrated = migrateLegacyOrigin(v);
          _cachedHeaders[k] = migrated;
          if (migrated != v.trim()) {
            unawaited(SecurityService.instance.write(k, migrated));
          }
        } else {
          _cachedHeaders[k] = v.trim();
        }
      }
    }
    final apiUrl = _cachedHeaders['provisioned_api_base_url'];
    if (apiUrl != null && apiUrl.isNotEmpty) {
      updateBaseUrl(apiUrl);
    }
    _memoryCacheWarmed = true;
  }

  /// 🧹 مسح مفاتيح الجلسة فقط من الذاكرة السريعة عند تسجيل الخروج مع الإبقاء الصارم على ربط المؤسسة
  Future<void> invalidateSessionMemoryCache() async {
    for (final k in _sessionKeys) {
      _cachedHeaders.remove(k);
    }
  }

  Future<String?> _readKeySafe(String key) async {
    final val = await SecurityService.instance.readWithTimeout(
      key,
      timeout: const Duration(milliseconds: 900),
      storageOverride: storage,
    );
    if (val != null && val.trim().isNotEmpty) {
      _cachedHeaders[key] = val.trim();
      return val.trim();
    }
    try {
      final fallback = await SecurityService.instance.readWithTimeout(
        key,
        timeout: const Duration(milliseconds: 900),
      );
      if (fallback != null && fallback.trim().isNotEmpty) {
        _cachedHeaders[key] = fallback.trim();
        return fallback.trim();
      }
    } catch (_) {}
    return null;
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
