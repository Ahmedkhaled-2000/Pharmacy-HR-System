import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';

import '../network/api_client.dart';
import 'security_service.dart';

class ProvisionedCompanyInfo {
  final String id;
  final String code;
  final String name;
  final String? subdomain;
  final String brandColor;
  final String? apiBaseUrl;
  final Map<String, dynamic>? policies;

  const ProvisionedCompanyInfo({
    required this.id,
    required this.code,
    required this.name,
    this.subdomain,
    this.brandColor = '#0d9488',
    this.apiBaseUrl,
    this.policies,
  });

  factory ProvisionedCompanyInfo.fromMap(
    Map<String, dynamic> map, {
    String? fallbackApiBaseUrl,
  }) {
    return ProvisionedCompanyInfo(
      id: map['id']?.toString() ?? '',
      code: map['code']?.toString() ?? '',
      name: map['name']?.toString() ?? 'مؤسسة غير معروفة',
      subdomain: map['subdomain']?.toString(),
      brandColor:
          map['primaryBrandColor']?.toString() ??
          map['brand_color']?.toString() ??
          '#0d9488',
      apiBaseUrl:
          map['apiBaseUrl']?.toString() ??
          map['vps_server_url']?.toString() ??
          fallbackApiBaseUrl,
      policies: map['androidFleetPolicies'] is Map
          ? Map<String, dynamic>.from(map['androidFleetPolicies'])
          : (map['android_fleet_policies'] is Map
                ? Map<String, dynamic>.from(map['android_fleet_policies'])
                : null),
    );
  }

  Map<String, dynamic> toMap() => {
    'id': id,
    'code': code,
    'name': name,
    'subdomain': subdomain,
    'brandColor': brandColor,
    'apiBaseUrl': apiBaseUrl,
    'policies': policies,
  };
}

class DeviceProvisioningService {
  static final DeviceProvisioningService instance =
      DeviceProvisioningService._();
  DeviceProvisioningService._();

  final SecurityService _securityService = SecurityService.instance;

  static const String keyIsProvisioned = 'is_device_provisioned';
  static const String keyCompanyId = 'provisioned_company_id';
  static const String keyCompanyCode = 'provisioned_company_code';
  static const String keyCompanyName = 'provisioned_company_name';
  static const String keyCompanySubdomain = 'provisioned_subdomain';
  static const String keyBrandColor = 'provisioned_brand_color';
  static const String keyApiBaseUrl = 'provisioned_api_base_url';
  static const String keyDeviceFingerprint = 'device_fingerprint';
  static const String keyPoliciesJson = 'provisioned_policies_json';

  /// فحص هل تم تهيئة وربط الجهاز بمؤسسة مسبقاً
  Future<bool> isProvisioned({SecurityTimeoutScope? scope}) async {
    try {
      final val = await _securityService.read(keyIsProvisioned, scope: scope);
      if (scope?.isCancelled == true) return false;
      final compId = await _securityService.read(keyCompanyId, scope: scope);
      return val == 'true' && compId != null && compId.isNotEmpty;
    } catch (e) {
      debugPrint('⚠️ [DeviceProvisioningService] خطأ فحص حالة التهيئة: $e');
      return false;
    }
  }

  /// الحصول على البصمة الفريدة للجهاز، وتوليدها لأول مرة إن لم توجد
  Future<String> getOrCreateDeviceFingerprint() async {
    try {
      var fp = await _securityService.read(keyDeviceFingerprint);
      if (fp == null || fp.trim().isEmpty) {
        final rnd = Random();
        final randPart = rnd
            .nextInt(0xFFFFFF)
            .toRadixString(16)
            .padLeft(6, '0');
        final timePart = DateTime.now().millisecondsSinceEpoch.toRadixString(
          16,
        );
        fp = 'PHARMA-AND-$timePart-$randPart'.toUpperCase();
        await _securityService.write(keyDeviceFingerprint, fp);
      }
      return fp;
    } catch (_) {
      return 'PHARMA-AND-DEFAULT-DEV';
    }
  }

  /// استرجاع بيانات المؤسسة المربوطة بالجهاز
  Future<ProvisionedCompanyInfo?> getProvisionedCompany({
    SecurityTimeoutScope? scope,
  }) async {
    try {
      final isProv = await isProvisioned(scope: scope);
      if (!isProv || scope?.isCancelled == true) return null;

      final id = await _securityService.read(keyCompanyId, scope: scope) ?? '';
      final code = await _securityService.read(keyCompanyCode, scope: scope) ?? '';
      final name = await _securityService.read(keyCompanyName, scope: scope) ?? '';
      final subdomain = await _securityService.read(keyCompanySubdomain, scope: scope);
      final brandColor =
          await _securityService.read(keyBrandColor, scope: scope) ?? '#0d9488';
      final rawApiBaseUrl = await _securityService.read(keyApiBaseUrl, scope: scope);
      final apiBaseUrl = (rawApiBaseUrl != null && rawApiBaseUrl.trim().isNotEmpty)
          ? ApiClient.migrateLegacyOrigin(rawApiBaseUrl)
          : rawApiBaseUrl;
      if (rawApiBaseUrl != null && apiBaseUrl != null && apiBaseUrl != rawApiBaseUrl.trim()) {
        await _securityService.write(keyApiBaseUrl, apiBaseUrl);
      }
      final rawPolicies = await _securityService.read(keyPoliciesJson, scope: scope);

      Map<String, dynamic>? policies;
      if (rawPolicies != null && rawPolicies.isNotEmpty) {
        try {
          policies = Map<String, dynamic>.from(jsonDecode(rawPolicies));
        } catch (_) {}
      }

      return ProvisionedCompanyInfo(
        id: id,
        code: code,
        name: name,
        subdomain: subdomain,
        brandColor: brandColor,
        apiBaseUrl: apiBaseUrl,
        policies: policies,
      );
    } catch (e) {
      debugPrint(
        '⚠️ [DeviceProvisioningService] خطأ قراءة بيانات المؤسسة المربوطة: $e',
      );
      return null;
    }
  }

  /// ربط الجهاز بمؤسسة عبر كود الاقتران أو الـ QR Code
  Future<ProvisionedCompanyInfo> pairDevice({
    required String rawPairingInput,
    String? customBaseUrl,
  }) async {
    final cleanInput = rawPairingInput.trim();
    if (cleanInput.isEmpty) {
      throw Exception('يرجى إدخال كود الربط أو مسح رمز QR صالح');
    }

    String pairingCode = cleanInput;
    String? detectedServerUrl;

    // استخراج الكود وعنوان الـ VPS إذا كان الإدخال عبارة عن كائن JSON (QR Payload)
    if (cleanInput.startsWith('{') && cleanInput.endsWith('}')) {
      try {
        final parsed = jsonDecode(cleanInput);
        if (parsed is Map) {
          if (parsed['pin'] != null) {
            pairingCode = parsed['pin'].toString();
          } else if (parsed['pairingCode'] != null) {
            pairingCode = parsed['pairingCode'].toString();
          } else if (parsed['code'] != null) {
            pairingCode = parsed['code'].toString();
          }

          if (parsed['srv'] != null &&
              parsed['srv'].toString().trim().isNotEmpty) {
            detectedServerUrl = parsed['srv'].toString().trim();
          } else if (parsed['serverUrl'] != null &&
              parsed['serverUrl'].toString().trim().isNotEmpty) {
            detectedServerUrl = parsed['serverUrl'].toString().trim();
          } else if (parsed['server'] != null &&
              parsed['server'].toString().trim().isNotEmpty) {
            detectedServerUrl = parsed['server'].toString().trim();
          }
        }
      } catch (_) {}
    } else if (cleanInput.contains('code=') || cleanInput.contains('pin=')) {
      final uri = Uri.tryParse(cleanInput);
      if (uri != null) {
        if (uri.queryParameters['code'] != null) {
          pairingCode = uri.queryParameters['code']!;
        } else if (uri.queryParameters['pin'] != null) {
          pairingCode = uri.queryParameters['pin']!;
        }
        if (uri.queryParameters['host'] != null) {
          detectedServerUrl = 'https://${uri.queryParameters['host']!}';
        } else if (uri.scheme.startsWith('http')) {
          detectedServerUrl =
              '${uri.scheme}://${uri.host}${uri.hasPort ? ':${uri.port}' : ''}';
        }
      }
    }

    // تحديد عنوان السيرفر والـ IP المستهدف للاتصال
    String targetServer =
        (customBaseUrl != null && customBaseUrl.trim().isNotEmpty)
        ? customBaseUrl.trim()
        : (detectedServerUrl ?? ApiClient.origin);

    if (!targetServer.startsWith('http://') &&
        !targetServer.startsWith('https://')) {
      targetServer = 'https://$targetServer';
    }
    if (targetServer.endsWith('/')) {
      targetServer = targetServer.substring(0, targetServer.length - 1);
    }
    final targetApiBaseUrl = targetServer.endsWith('/api')
        ? targetServer
        : '$targetServer/api';

    final fingerprint = await getOrCreateDeviceFingerprint();

    String detectedModel = 'Pharma OS Android Mobile';
    try {
      if (Platform.isAndroid) {
        final osVer = Platform.operatingSystemVersion;
        detectedModel = 'Android ($osVer)';
      } else if (Platform.isIOS) {
        detectedModel = 'Apple iOS Device';
      }
    } catch (_) {}

    final dio = Dio(
      BaseOptions(
        baseUrl: targetApiBaseUrl,
        connectTimeout: const Duration(seconds: 10),
        receiveTimeout: const Duration(seconds: 10),
        headers: {
          'Content-Type': 'application/json',
          'x-device-fingerprint': fingerprint,
          'x-app-version': '2.5.0',
        },
      ),
    );

    try {
      final res = await dio.post(
        '/provision/pair',
        data: {
          'pairingCode': pairingCode,
          'qrData': cleanInput.startsWith('{') ? cleanInput : null,
          'deviceFingerprint': fingerprint,
          'deviceModel': detectedModel,
          'appVersion': '2.5.0',
        },
      );

      final data = res.data;
      if (res.statusCode != 200 || data == null || data['success'] != true) {
        final err =
            data?['error']?.toString() ??
            'فشل ربط الجهاز. تأكد من كود الربط وصلاحيته';
        throw Exception(err);
      }

      final compMap = data['company'];
      if (compMap == null || compMap is! Map) {
        throw Exception('استجابة غير صالحة من خادم الربط');
      }

      String finalApiBaseUrl =
          data['api_base_url']?.toString() ??
          data['company']?['vps_server_url']?.toString() ??
          targetApiBaseUrl;

      // 🛡️ ترقية الروابط العامة إلى HTTPS تلقائياً لمنع مشاكل ClearText في أندرويد
      if (finalApiBaseUrl.startsWith('http://') &&
          !finalApiBaseUrl.contains('localhost') &&
          !finalApiBaseUrl.contains('127.0.0.1') &&
          !finalApiBaseUrl.contains('192.168.') &&
          !finalApiBaseUrl.contains('10.')) {
        finalApiBaseUrl = 'https://${finalApiBaseUrl.substring(7)}';
      }

      if (!finalApiBaseUrl.endsWith('/api')) {
        finalApiBaseUrl = '$finalApiBaseUrl/api';
      }

      final companyInfo = ProvisionedCompanyInfo.fromMap(
        Map<String, dynamic>.from(compMap),
        fallbackApiBaseUrl: finalApiBaseUrl,
      );

      // حفظ بيانات الربط محلياً بشكل آمن ودائم
      await _securityService.write(keyIsProvisioned, 'true');
      await _securityService.write(keyCompanyId, companyInfo.id);
      await _securityService.write(keyCompanyCode, companyInfo.code);
      await _securityService.write(keyCompanyName, companyInfo.name);
      if (companyInfo.subdomain != null) {
        await _securityService.write(
          keyCompanySubdomain,
          companyInfo.subdomain!,
        );
      }
      await _securityService.write(keyBrandColor, companyInfo.brandColor);
      await _securityService.write(keyApiBaseUrl, finalApiBaseUrl);
      if (companyInfo.policies != null) {
        await _securityService.write(
          keyPoliciesJson,
          jsonEncode(companyInfo.policies),
        );
      }

      // تحديث ApiClient فورياً ليعمل بالرابط الجديد
      ApiClient.updateBaseUrl(finalApiBaseUrl);

      return companyInfo;
    } on DioException catch (dioErr) {
      String msg =
          'تعذر الاتصال بخادم الربط ($targetApiBaseUrl). تأكد من عنوان الخادم والاتصال بالإنترنت';
      if (dioErr.response?.data is Map &&
          dioErr.response?.data['error'] != null) {
        msg = dioErr.response!.data['error'].toString();
      }
      throw Exception(msg);
    }
  }

  /// إلغاء ربط الجهاز وإعادته لوضع التهيئة الأولي (تتطلب تصريح المدير)
  Future<void> unpairDevice() async {
    await _securityService.delete(keyIsProvisioned);
    await _securityService.delete(keyCompanyId);
    await _securityService.delete(keyCompanyCode);
    await _securityService.delete(keyCompanyName);
    await _securityService.delete(keyCompanySubdomain);
    await _securityService.delete(keyBrandColor);
    await _securityService.delete(keyApiBaseUrl);
    await _securityService.delete(keyPoliciesJson);
    await _securityService.delete('jwt_token');
    await _securityService.delete('app_auth_token');
    await _securityService.delete('app_cached_user_profile');
    ApiClient.updateBaseUrl(ApiClient.defaultBaseUrl);
  }
}
