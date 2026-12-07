import 'dart:async';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:path_provider/path_provider.dart';

import '../network/api_client.dart';
import 'device_provisioning_service.dart';
import 'security_service.dart';
import 'version_migration_service.dart';

class AppUpdateManifest {
  final String latestVersion;
  final int latestVersionCode;
  final int minSupportedCode;
  final String downloadUrl;
  final String sha256Checksum;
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
    this.sha256Checksum = '',
    this.fileSize = 0,
    this.mandatoryUpdate = false,
    required this.releaseNotes,
    this.releaseDate = '',
  });

  factory AppUpdateManifest.fromMap(Map<String, dynamic> map) {
    return AppUpdateManifest(
      latestVersion:
          map['latest_version']?.toString() ??
          map['latestVersion']?.toString() ??
          '1.2.85',
      latestVersionCode:
          int.tryParse(
            (map['latest_version_code'] ?? map['versionCode'] ?? '0')
                .toString(),
          ) ??
          0,
      minSupportedCode:
          int.tryParse(
            (map['min_supported_code'] ?? map['minSupportedCode'] ?? '0')
                .toString(),
          ) ??
          0,
      downloadUrl:
          map['download_url']?.toString() ??
          map['downloadUrl']?.toString() ??
          '/downloads/pharmacy-employee-portal.apk',
      sha256Checksum:
          map['sha256_checksum']?.toString() ??
          map['sha256Checksum']?.toString() ??
          '',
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

class AppUpdateStatusInfo {
  final AppUpdateManifest manifest;
  final int currentVersionCode;
  final bool hasUpdate;
  final bool isReadyToInstall;
  final bool isDownloading;
  final bool isPaused;
  final int downloadedBytes;
  final int totalBytes;
  final int percent;
  final String? localApkPath;
  final String? error;

  const AppUpdateStatusInfo({
    required this.manifest,
    required this.currentVersionCode,
    required this.hasUpdate,
    this.isReadyToInstall = false,
    this.isDownloading = false,
    this.isPaused = false,
    this.downloadedBytes = 0,
    this.totalBytes = 0,
    this.percent = 0,
    this.localApkPath,
    this.error,
  });

  int get latestVersionCode => manifest.latestVersionCode;
}

class AppUpdateService {
  AppUpdateService._({ApiClient? apiClient})
      : _apiClient = apiClient ?? ApiClient.instance;

  factory AppUpdateService({ApiClient? apiClient}) {
    if (apiClient == null) return instance;
    return AppUpdateService._(apiClient: apiClient);
  }

  static final AppUpdateService instance = AppUpdateService._();

  static const MethodChannel _methodChannel = MethodChannel(
    'com.pharma.employee/updater',
  );
  static const EventChannel _eventChannel = EventChannel(
    'com.pharma.employee/updater_progress',
  );
  static const MethodChannel _installerChannel = MethodChannel(
    'com.pharma.employee/package_installer',
  );

  final ApiClient _apiClient;
  final Dio _dio = Dio(
    BaseOptions(
      connectTimeout: const Duration(seconds: 30),
      receiveTimeout: const Duration(minutes: 10),
      responseType: ResponseType.stream,
    ),
  );

  // الإصدار الحالي للتطبيق المحمول الموحد (v1.2.85 Build 68)
  static const int currentVersionCode = 68;
  static const String currentVersionName = '1.2.85';

  AppUpdateManifest? _lastManifest;
  AppUpdateManifest? get lastManifest => _lastManifest;

  static Future<Map<String, dynamic>> getAppVersionInfo() async {
    try {
      final res = await _methodChannel.invokeMethod<Map>('getAppVersionInfo');
      if (res != null) {
        return Map<String, dynamic>.from(res);
      }
    } catch (_) {}
    return {
      'versionName': currentVersionName,
      'versionCode': currentVersionCode,
    };
  }

  Stream<Map<String, dynamic>> watchDownloadProgress() {
    return _eventChannel.receiveBroadcastStream().map((event) {
      if (event is Map) return Map<String, dynamic>.from(event);
      return <String, dynamic>{};
    });
  }

  /// فحص توفر تحديث جديد للتطبيق عبر السيرفر (للاستدعاء الساكن بالواجهات)
  static Future<AppUpdateManifest?> checkForUpdateManifest() =>
      instance._checkUpdateManifestInternal();

  Future<AppUpdateManifest?> _checkUpdateManifestInternal() async {
    try {
      final res = await _apiClient.get(
        '/app/update-manifest',
        queryParameters: {
          'platform': 'android',
          'current_version_code': currentVersionCode,
        },
      );

      if (res.statusCode == 200 &&
          res.data is Map &&
          (res.data['success'] == true || res.data['latest_version_code'] != null)) {
        final manifest = AppUpdateManifest.fromMap(
          Map<String, dynamic>.from(res.data as Map),
        );
        _lastManifest = manifest;

        if (manifest.latestVersionCode > currentVersionCode) {
          return manifest;
        }
      }
    } catch (e) {
      debugPrint('ℹ️ [AppUpdateService] ملاحظة فحص التحديثات: $e');
    }
    return null;
  }

  Future<AppUpdateStatusInfo?> checkForUpdate({
    int? currentVersionCode,
    Directory? updatesDirOverride,
  }) async {
    try {
      final vInfo = currentVersionCode == null ? await getAppVersionInfo() : null;
      final curCode = currentVersionCode ??
          (int.tryParse(
                vInfo?['versionCode']?.toString() ?? '${AppUpdateService.currentVersionCode}',
              ) ??
              AppUpdateService.currentVersionCode);

      final res = await _apiClient
          .get('/app/update-manifest')
          .timeout(const Duration(seconds: 6));
      if (res.statusCode != 200 || res.data is! Map) return null;

      final manifest = AppUpdateManifest.fromMap(
        Map<String, dynamic>.from(res.data as Map),
      );
      if (manifest.latestVersionCode <= 0) return null;
      _lastManifest = manifest;

      final hasUpdate = manifest.latestVersionCode > curCode;
      if (!hasUpdate) {
        return AppUpdateStatusInfo(
          manifest: manifest,
          currentVersionCode: curCode,
          hasUpdate: false,
        );
      }

      // فحص هل ملف الـ APK المكتمل موجود محلياً بالفعل ومتطابق (تثبيت فوري بدون إعادة تحميل)
      String? updatesPath = updatesDirOverride?.path;
      if (updatesPath == null) {
        try {
          updatesPath =
              await _methodChannel.invokeMethod<String>('getUpdatesDirectory');
        } catch (_) {}
      }

      if (updatesPath != null && updatesPath.isNotEmpty) {
        final apkFile = File(
          '$updatesPath/update_v${manifest.latestVersionCode}.apk',
        );
        if (await apkFile.exists()) {
          final validSize =
              manifest.fileSize <= 0 || await apkFile.length() == manifest.fileSize;
          bool validSha = true;
          if (manifest.sha256Checksum.trim().isNotEmpty) {
            final digest = await sha256.bind(apkFile.openRead()).first;
            validSha = digest.toString().toLowerCase() ==
                manifest.sha256Checksum.trim().toLowerCase();
          }
          if (validSize && validSha) {
            return AppUpdateStatusInfo(
              manifest: manifest,
              currentVersionCode: curCode,
              hasUpdate: true,
              isReadyToInstall: true,
              downloadedBytes: await apkFile.length(),
              totalBytes: await apkFile.length(),
              percent: 100,
              localApkPath: apkFile.path,
            );
          }
        }
      }

      // فحص حالة التحميل المستمرة أو المتوقفة من الخدمة الأصلية (Resumable state)
      Map<String, dynamic> nativeState = {};
      try {
        final raw = await _methodChannel.invokeMethod<Map>('getDownloadStatus');
        if (raw != null) nativeState = Map<String, dynamic>.from(raw);
      } catch (_) {}

      final savedVCode =
          int.tryParse(nativeState['versionCode']?.toString() ?? '0') ?? 0;
      final savedStatus = nativeState['status']?.toString() ?? 'idle';
      if (savedVCode == manifest.latestVersionCode) {
        final apkPath = nativeState['apkPath']?.toString() ?? '';
        final dlBytes =
            int.tryParse(nativeState['downloadedBytes']?.toString() ?? '0') ??
                0;
        final totBytes =
            int.tryParse(nativeState['totalBytes']?.toString() ?? '0') ??
                manifest.fileSize;
        final pct =
            int.tryParse(nativeState['percent']?.toString() ?? '0') ?? 0;

        return AppUpdateStatusInfo(
          manifest: manifest,
          currentVersionCode: curCode,
          hasUpdate: true,
          isReadyToInstall: savedStatus == 'completed' && apkPath.isNotEmpty,
          isDownloading: savedStatus == 'downloading',
          isPaused: savedStatus == 'paused',
          downloadedBytes: dlBytes,
          totalBytes: totBytes,
          percent: pct,
          localApkPath: apkPath.isNotEmpty ? apkPath : null,
          error: nativeState['error']?.toString(),
        );
      }

      return AppUpdateStatusInfo(
        manifest: manifest,
        currentVersionCode: curCode,
        hasUpdate: true,
        totalBytes: manifest.fileSize,
      );
    } catch (e) {
      debugPrint('📲 [AppUpdateService] checkForUpdate error: $e');
      return null;
    }
  }

  Future<bool> startOrResumeBackgroundDownload(AppUpdateManifest manifest) async {
    try {
      String downloadUrl = manifest.downloadUrl;
      if (!downloadUrl.startsWith('http://') &&
          !downloadUrl.startsWith('https://')) {
        downloadUrl =
            '${ApiClient.origin}${downloadUrl.startsWith('/') ? '' : '/'}$downloadUrl';
      }
      final res =
          await _methodChannel.invokeMethod<bool>('startBackgroundDownload', {
        'url': downloadUrl,
        'versionCode': manifest.latestVersionCode,
        'versionName': manifest.latestVersion,
        'sha256': manifest.sha256Checksum,
        'fileSize': manifest.fileSize,
      });
      return res == true;
    } catch (e) {
      debugPrint('📲 [AppUpdateService] startBackgroundDownload error: $e');
      return false;
    }
  }

  Future<bool> installReadyApk(
    String apkPath, {
    required int nextVersionCode,
  }) async {
    await VersionMigrationService.purgeBeforeInstallingUpdate(
      nextVersionCode: nextVersionCode,
    );
    final res = await _methodChannel.invokeMethod<bool>('installApk', {
      'apkPath': apkPath,
    });
    return res == true;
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
          if (len == expectedSize) {
            final expectedSha = lastManifest?.sha256Checksum.trim() ?? '';
            if (expectedSha.isEmpty) return apkFile;
            final digest = await sha256.bind(apkFile.openRead()).first;
            if (digest.toString().toLowerCase() == expectedSha.toLowerCase()) {
              return apkFile;
            }
          }
          try {
            await apkFile.delete();
          } catch (_) {}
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

    String fullUrl = downloadUrl;
    if (!fullUrl.startsWith('http://') && !fullUrl.startsWith('https://')) {
      final origin = ApiClient.origin;
      fullUrl = '$origin${fullUrl.startsWith('/') ? '' : '/'}$fullUrl';
    }

    debugPrint(
      '📥 [AppUpdateService] بدء تنزيل التحديث من: $fullUrl (حزمة: $fileName)',
    );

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
                    return filePath;
                  }
                }
                break;
              } else if (status == 'failed') {
                final reason = res['reason'];
                throw Exception(
                  'تعذر اكتمال التنزيل عبر نظام أندرويد (رمز السبب: $reason).',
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
          onProgress(receivedBytes / totalBytes, receivedBytes, totalBytes);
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
        'لم يكتمل تنزيل حزمة التحديث بالكامل ($receivedBytes من $totalBytes بايت).',
      );
    }

    if (receivedBytes < 5 * 1024 * 1024) {
      if (await file.exists()) {
        try {
          await file.delete();
        } catch (_) {}
      }
      throw Exception(
        'ملف التحديث غير صالح أو تالف (الحجم: $receivedBytes بايت).',
      );
    }

    return savePath;
  }

  /// 🧹 التطهير الانتقائي الآمن لذاكرة وبيانات التطبيق مع استثناء بيانات الاقتران بالمؤسسة
  Future<void> purgeAppCacheExceptProvisioning() async {
    debugPrint('🧹 [AppUpdateService] بدء التطهير الانتقائي لذاكرة التطبيق...');
    try {
      final prov = DeviceProvisioningService.instance;
      final isProv = await prov.isProvisioned();
      final compInfo = await prov.getProvisionedCompany();
      final fp = await prov.getOrCreateDeviceFingerprint();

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

      final sec = SecurityService.instance;
      await sec.delete('app_auth_token');
      await sec.delete('jwt_token');
      await sec.delete('app_user_pass');
      await sec.delete('app_user_code');
      await sec.delete('app_cached_user_profile');
      await sec.delete('offline_shift_data');
      await sec.delete('active_clock_in_timestamp');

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
      }
    } catch (e) {
      debugPrint('⚠️ [AppUpdateService] خطأ أثناء التطهير الانتقائي: $e');
    }
  }

  /// إطلاق معالج تثبيت حزمة الأندرويد المحدثة
  Future<bool> installApk(String filePath) async {
    try {
      await purgeAppCacheExceptProvisioning();
      await VersionMigrationService.purgeBeforeInstallingUpdate(
        nextVersionCode:
            lastManifest?.latestVersionCode ?? (currentVersionCode + 1),
      );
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
