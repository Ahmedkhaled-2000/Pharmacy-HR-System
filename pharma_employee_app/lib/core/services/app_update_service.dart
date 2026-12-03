import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:path_provider/path_provider.dart';

import '../network/api_client.dart';
import 'device_provisioning_service.dart';
import 'security_service.dart';

class AppUpdateManifest {
  final String latestVersion;
  final int latestVersionCode;
  final int minSupportedCode;
  final String downloadUrl;
  final int fileSize;
  final bool mandatoryUpdate;
  final String releaseNotes;
  final String releaseDate;

  // 🛡️ فحص صارم: التحديث متاح حصرياً إذا كان كود السيرفر أكبر من كود التطبيق المثبت
  bool get hasUpdate => latestVersionCode > AppUpdateService.currentVersionCode;

  const AppUpdateManifest({
    required this.latestVersion,
    required this.latestVersionCode,
    this.minSupportedCode = 1,
    required this.downloadUrl,
    this.fileSize = 0,
    this.mandatoryUpdate = false,
    required this.releaseNotes,
    required this.releaseDate,
  });

  factory AppUpdateManifest.fromMap(Map<String, dynamic> map) {
    return AppUpdateManifest(
      latestVersion:
          map['latest_version']?.toString() ??
          map['latestVersion']?.toString() ??
          '1.2.72',
      latestVersionCode:
          int.tryParse(
            (map['latest_version_code'] ?? map['versionCode'] ?? '54')
                .toString(),
          ) ??
          54,
      minSupportedCode:
          int.tryParse(
            (map['min_supported_code'] ?? map['minSupportedCode'] ?? '1')
                .toString(),
          ) ??
          1,
      downloadUrl:
          map['download_url']?.toString() ??
          map['downloadUrl']?.toString() ??
          '/downloads/pharmacy-employee-portal.apk',
      fileSize:
          int.tryParse(
            (map['file_size'] ?? map['fileSize'] ?? '0').toString(),
          ) ??
          0,
      mandatoryUpdate:
          map['mandatory_update'] == true ||
          map['mandatoryUpdate'] == true ||
          map['forceUpdate'] == true,
      releaseNotes:
          map['release_notes']?.toString() ??
          map['releaseNotes']?.toString() ??
          'تحديثات شاملة لتحسين استقرار النظام وأمان البصمة.',
      releaseDate:
          map['release_date']?.toString() ??
          map['releaseDate']?.toString() ??
          DateTime.now().toIso8601String(),
    );
  }
}

class AppUpdateService {
  AppUpdateService._();
  static final AppUpdateService instance = AppUpdateService._();

  static const MethodChannel _installerChannel = MethodChannel(
    'com.pharma.employee/package_installer',
  );

  final ApiClient _apiClient = ApiClient();
  final Dio _dio = Dio(
    BaseOptions(
      connectTimeout: const Duration(seconds: 30),
      receiveTimeout: const Duration(minutes: 10),
      responseType: ResponseType.stream,
    ),
  );

  // الإصدار الحالي للتطبيق المكتبي والمحمول (v1.2.81 Build 63)
  static const int currentVersionCode = 63;
  static const String currentVersionName = '1.2.81';

  AppUpdateManifest? _lastManifest;
  AppUpdateManifest? get lastManifest => _lastManifest;

  /// فحص توفر تحديث جديد للتطبيق عبر السيرفر (دالة مساعدة ساكنة)
  static Future<AppUpdateManifest?> checkForUpdate() =>
      instance._checkUpdateInternal();

  /// فحص توفر تحديث جديد للتطبيق عبر السيرفر
  Future<AppUpdateManifest?> _checkUpdateInternal() async {
    try {
      final res = await _apiClient.get(
        '/app/update-manifest',
        queryParameters: {
          'platform': 'android',
          'current_version_code': currentVersionCode,
        },
      );

      if (res.statusCode == 200 &&
          res.data != null &&
          res.data['success'] == true) {
        final manifest = AppUpdateManifest.fromMap(
          Map<String, dynamic>.from(res.data as Map),
        );

        _lastManifest = manifest;

        // 🛡️ فحص صارم: فقط إذا كان كود السيرفر أكبر من كود التطبيق المثبت
        if (manifest.latestVersionCode > currentVersionCode) {
          return manifest;
        }
      }
    } catch (e) {
      debugPrint('ℹ️ [AppUpdateService] ملاحظة فحص التحديثات: $e');
    }
    return null;
  }

  /// 📦 فحص هل توجد حزمة APK مكتملة التحميل مسبقاً لهذا الإصدار
  Future<File?> getCachedApkFile({
    int? targetVersionCode,
    int? expectedSize,
  }) async {
    try {
      final code =
          targetVersionCode ??
          lastManifest?.latestVersionCode ??
          (currentVersionCode + 1);
      final tempDir = await getTemporaryDirectory();
      final apkFile = File('${tempDir.path}/pharmacy_update_$code.apk');
      if (await apkFile.exists()) {
        final len = await apkFile.length();
        if (expectedSize != null && expectedSize > 0) {
          if (len >= expectedSize * 0.98) {
            return apkFile;
          }
        } else if (len > 10 * 1024 * 1024) {
          return apkFile;
        }
      }
    } catch (_) {}
    return null;
  }

  /// تنزيل حزمة الـ APK مع استمرارية التنزيل بالخلفية عبر محرك Android DownloadManager الأصلي
  Future<String> downloadApk({
    required String downloadUrl,
    required void Function(double progress, int receivedBytes, int totalBytes)
    onProgress,
    int? targetVersionCode,
    CancelToken? cancelToken,
  }) async {
    final code =
        targetVersionCode ??
        lastManifest?.latestVersionCode ??
        (currentVersionCode + 1);
    final fileName = 'pharmacy_update_$code.apk';

    // تكوين الرابط المباشر
    String fullUrl = downloadUrl;
    if (!fullUrl.startsWith('http://') && !fullUrl.startsWith('https://')) {
      final origin = ApiClient.origin;
      fullUrl = '$origin${fullUrl.startsWith('/') ? '' : '/'}$fullUrl';
    }

    debugPrint(
      '📥 [AppUpdateService] بدء تنزيل التحديث من: $fullUrl (حزمة: $fileName)',
    );

    // 1. محاولة التنزيل عبر محرك نظام أندرويد الأصلي (Android System DownloadManager)
    // يضمن استمرار التحميل بنسبة 100% في الخلفية حتى مع إغلاق الشاشة أو مغادرة التطبيق
    if (Platform.isAndroid) {
      try {
        final downloadId = await _installerChannel.invokeMethod<num>(
          'startNativeDownload',
          {
            'url': fullUrl,
            'title':
                'تحديث منظومة الصيدليات v${lastManifest?.latestVersion ?? currentVersionName}',
            'description':
                'جارٍ تنزيل حزمة التحديث في الخلفية بأمان وسرعة عالية...',
            'fileName': fileName,
          },
        );

        if (downloadId != null && downloadId.toInt() > 0) {
          final id = downloadId.toInt();
          debugPrint(
            '🤖 [NativeDownloadManager] تم تسجيل مهمة التنزيل بالنظام بنجاح: ID=$id',
          );

          while (true) {
            if (cancelToken?.isCancelled == true) {
              await _installerChannel.invokeMethod('cancelDownload', {
                'downloadId': id,
              });
              throw Exception('تم إلغاء تنزيل التحديث بناء على طلب المستخدم.');
            }

            await Future.delayed(const Duration(milliseconds: 400));
            final res = await _installerChannel
                .invokeMapMethod<String, dynamic>('queryDownloadStatus', {
                  'downloadId': id,
                  'fileName': fileName,
                });

            if (res != null) {
              final status = res['status']?.toString();
              final bytesDownloaded =
                  (res['bytesDownloaded'] as num?)?.toInt() ?? 0;
              final bytesTotal = (res['bytesTotal'] as num?)?.toInt() ?? 0;
              final progress = bytesTotal > 0
                  ? (bytesDownloaded / bytesTotal)
                  : 0.0;
              onProgress(progress, bytesDownloaded, bytesTotal);

              if (status == 'successful') {
                final filePath = res['filePath']?.toString();
                if (filePath != null && filePath.isNotEmpty) {
                  final f = File(filePath);
                  if (await f.exists() &&
                      (await f.length()) > 5 * 1024 * 1024) {
                    debugPrint(
                      '✅ [NativeDownloadManager] اكتمل التنزيل بنجاح: $filePath (${await f.length()} بايت)',
                    );
                    return filePath;
                  }
                }
                break;
              } else if (status == 'failed') {
                final reason = res['reason'];
                throw Exception(
                  'تعذر اكتمال التنزيل عبر نظام أندرويد (رمز السبب: $reason). جاري التحويل للمسار الاحتياطي.',
                );
              }
            }
          }
        }
      } catch (e) {
        debugPrint(
          '⚠️ [AppUpdateService] تحذير التنزيل الأصلي، التحويل للمسار المتدفق: $e',
        );
      }
    }

    // 2. المسار البديل الآمن (Dio In-App Stream Fallback)
    final tempDir = await getTemporaryDirectory();
    final savePath = '${tempDir.path}/$fileName';
    final file = File(savePath);
    if (await file.exists()) {
      try {
        await file.delete();
      } catch (_) {}
    }

    final response = await _dio.get<ResponseBody>(
      fullUrl,
      options: Options(
        responseType: ResponseType.stream,
        headers: {'Connection': 'keep-alive', 'Accept-Encoding': 'identity'},
      ),
      cancelToken: cancelToken,
    );

    final totalBytes =
        int.tryParse(
          response.headers.value(HttpHeaders.contentLengthHeader) ?? '0',
        ) ??
        0;

    final sink = file.openWrite();
    int receivedBytes = 0;

    try {
      await response.data!.stream.listen((chunk) {
        sink.add(chunk);
        receivedBytes += chunk.length;
        if (totalBytes > 0) {
          final progress = receivedBytes / totalBytes;
          onProgress(progress, receivedBytes, totalBytes);
        } else {
          onProgress(0.0, receivedBytes, totalBytes);
        }
      }, cancelOnError: true).asFuture();
    } finally {
      await sink.flush();
      await sink.close();
    }

    if (totalBytes > 0 && receivedBytes < totalBytes) {
      if (await file.exists()) {
        try {
          await file.delete();
        } catch (_) {}
      }
      throw Exception(
        'لم يكتمل تنزيل حزمة التحديث بالكامل ($receivedBytes من $totalBytes بايت). يرجى التحقق من اتصال الإنترنت والمحاولة مرة أخرى.',
      );
    }

    if (receivedBytes < 5 * 1024 * 1024) {
      if (await file.exists()) {
        try {
          await file.delete();
        } catch (_) {}
      }
      throw Exception(
        'ملف التحديث غير صالح أو تالف (الحجم: $receivedBytes بايت). يرجى إعادة المحاولة.',
      );
    }

    debugPrint(
      '✅ [AppUpdateService] اكتمل تنزيل التحديث في: $savePath (الحجم: $receivedBytes بايت)',
    );
    return savePath;
  }

  /// 🧹 التطهير الانتقائي الآمن لذاكرة وبيانات التطبيق مع استثناء بيانات الاقتران بالمؤسسة
  /// (يمسح جميع بيانات الكاش والمخلفات ما عدا الاتصال بكود المنظومة أو المؤسسة)
  Future<void> purgeAppCacheExceptProvisioning() async {
    debugPrint('🧹 [AppUpdateService] بدء التطهير الانتقائي لذاكرة التطبيق...');

    try {
      // 1. الاحتفاظ بنسخة احتياطية مشفرة من بيانات الاقتران والربط بالمؤسسة
      final prov = DeviceProvisioningService.instance;
      final isProv = await prov.isProvisioned();
      final compInfo = await prov.getProvisionedCompany();
      final fp = await prov.getOrCreateDeviceFingerprint();

      // 2. تفريغ ومسح صناديق Hive المحلية
      try {
        await Hive.close();
        final appDir = await getApplicationDocumentsDirectory();
        final hiveDir = Directory('${appDir.path}/hive');
        if (await hiveDir.exists()) {
          await hiveDir.delete(recursive: true);
        }
      } catch (hiveErr) {
        debugPrint('⚠️ [AppUpdateService] خطأ تفريغ Hive: $hiveErr');
      }

      // 3. مسح كاش الجلسات والملفات الشخصية من SecurityService
      final sec = SecurityService.instance;
      await sec.delete('app_auth_token');
      await sec.delete('jwt_token');
      await sec.delete('app_user_pass');
      await sec.delete('app_user_code');
      await sec.delete('app_cached_user_profile');
      await sec.delete('offline_shift_data');
      await sec.delete('active_clock_in_timestamp');

      // 4. إعادة ترسيخ وحفظ بيانات المؤسسة المعتمدة (Zero Loss of Org Pairing)
      if (isProv && compInfo != null) {
        await sec.write(DeviceProvisioningService.keyIsProvisioned, 'true');
        await sec.write(DeviceProvisioningService.keyCompanyId, compInfo.id);
        await sec.write(
          DeviceProvisioningService.keyCompanyCode,
          compInfo.code,
        );
        await sec.write(
          DeviceProvisioningService.keyCompanyName,
          compInfo.name,
        );
        if (compInfo.apiBaseUrl != null) {
          await sec.write(
            DeviceProvisioningService.keyApiBaseUrl,
            compInfo.apiBaseUrl!,
          );
        }
        if (fp.isNotEmpty) {
          await sec.write(DeviceProvisioningService.keyDeviceFingerprint, fp);
        }
        debugPrint(
          '🏢 [AppUpdateService] تم تثبيت اقتران المؤسسة بنجاح 100%: ${compInfo.name}',
        );
      }
    } catch (e) {
      debugPrint('⚠️ [AppUpdateService] خطأ أثناء التطهير الانتقائي: $e');
    }
  }

  /// إطلاق معالج تثبيت حزمة الأندرويد المحدثة
  Future<bool> installApk(String filePath) async {
    try {
      // تنفيذ التطهير الانتقائي قبل التثبيت مباشرة وفق طلب المستخدم الصارم
      await purgeAppCacheExceptProvisioning();

      final res = await _installerChannel.invokeMethod<bool>('installApk', {
        'filePath': filePath,
      });
      return res == true;
    } on PlatformException catch (pe) {
      debugPrint(
        '❌ [AppUpdateService] فشل تثبيت الحزمة عبر Android Intent: $pe',
      );
      return false;
    } catch (e) {
      debugPrint('❌ [AppUpdateService] خطأ عام أثناء التثبيت: $e');
      return false;
    }
  }
}
