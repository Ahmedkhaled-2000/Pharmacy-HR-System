import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:dio/dio.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:pharma_employee_app/core/network/api_client.dart';
import 'package:pharma_employee_app/core/services/app_update_service.dart';
import 'package:pharma_employee_app/core/services/security_service.dart';
import 'package:pharma_employee_app/core/services/version_migration_service.dart';

class _FakeUpdateManifestAdapter implements HttpClientAdapter {
  final String apkSha256;
  final int apkSize;

  _FakeUpdateManifestAdapter({
    required this.apkSha256,
    required this.apkSize,
  });

  @override
  void close({bool force = false}) {}

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final jsonPayload = jsonEncode({
      'success': true,
      'latest_version': '1.2.71',
      'latest_version_code': 53,
      'min_supported_code': 40,
      'download_url': 'https://169-58-214-20.sslip.io/downloads/latest.apk',
      'sha256_checksum': apkSha256,
      'file_size': apkSize,
      'mandatory_update': false,
      'release_notes': 'تحديث شامل للأداء والرواتب والتحديث بالخلفية',
    });
    return ResponseBody.fromString(
      jsonPayload,
      200,
      headers: {
        Headers.contentTypeHeader: ['application/json; charset=utf-8'],
      },
    );
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Directory tempDir;

  setUpAll(() async {
    tempDir = await Directory.systemTemp.createTemp('updater_migration_test_');
    Hive.init(tempDir.path);
    const MethodChannel pathChannel = MethodChannel('plugins.flutter.io/path_provider');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(pathChannel, (_) async => tempDir.path);
    SharedPreferences.setMockInitialValues({'installed_version_code': 52});
    FlutterSecureStorage.setMockInitialValues({});
  });

  tearDownAll(() async {
    try {
      await Hive.close();
      if (tempDir.existsSync()) tempDir.deleteSync(recursive: true);
    } catch (_) {}
  });

  group('Task 5: Version Migration Cache Purge & Resumable Updater', () {
    test(
      'VersionMigrationService.purgeOldCachesIfUpgraded purges old caches on version bump while keeping provisioning & offline outbox',
      () async {
        final sec = SecurityService.instance;
        await sec.write('is_device_provisioned', 'true');
        await sec.write('provisioned_company_id', 'comp_99');
        await sec.write('provisioned_company_code', 'PH99');
        await sec.write('provisioned_company_name', 'صيدليات النخبة');
        await sec.write('provisioned_api_base_url', 'https://example.org/api/');
        await sec.write('device_fingerprint', 'PHARMA-AND-FIXED');

        SharedPreferences.setMockInitialValues({'installed_version_code': 52});

        final shiftBox = await Hive.openBox<Map>('shift_state_box');
        await shiftBox.put('shift_101', {'isShiftActive': true});

        final cacheBox = await Hive.openBox<String>('employee_cache_box');
        await cacheBox.put('snapshot_101', '{"stale":true}');

        final outboxBox = await Hive.openBox<Map>('offline_outbox_box');
        await outboxBox.put('pending_punch_1', {'status': 'pending'});

        final staleApk = File('${tempDir.path}/old_update_v52.apk')
          ..writeAsBytesSync([1, 2, 3, 4]);

        final didPurge = await VersionMigrationService.purgeOldCachesIfUpgraded(
          currentVersionCode: 53,
          extraTempDirs: [tempDir],
        );

        expect(didPurge, isTrue);
        expect(staleApk.existsSync(), isFalse);
        expect((await Hive.openBox<Map>('shift_state_box')).isEmpty, isTrue);
        expect((await Hive.openBox<String>('employee_cache_box')).isEmpty, isTrue);
        expect(
          (await Hive.openBox<Map>('offline_outbox_box')).containsKey('pending_punch_1'),
          isTrue,
        );

        expect(await sec.read('is_device_provisioned'), equals('true'));
        expect(await sec.read('provisioned_company_id'), equals('comp_99'));
        expect(await sec.read('provisioned_company_code'), equals('PH99'));
        expect(await sec.read('provisioned_api_base_url'), equals('https://example.org/api/'));
        expect(await sec.read('device_fingerprint'), equals('PHARMA-AND-FIXED'));
        final prefsAfter = await SharedPreferences.getInstance();
        expect(prefsAfter.getInt('installed_version_code'), equals(53));

        // تشغيل ثانٍ لنفس الإصدار لا يعيد المسح
        final secondRun = await VersionMigrationService.purgeOldCachesIfUpgraded(
          currentVersionCode: 53,
          extraTempDirs: [tempDir],
        );
        expect(secondRun, isFalse);
      },
    );

    test('AppUpdateService detects readyToInstall when valid downloaded APK already exists locally', () async {
      final apkBytes = utf8.encode('FAKE_VALID_APK_BINARY_PAYLOAD_V53');
      final shaHex = sha256.convert(apkBytes).toString();
      final cachedApkFile = File('${tempDir.path}/update_v53.apk')
        ..writeAsBytesSync(apkBytes);

      final dio = Dio(BaseOptions(baseUrl: 'https://169-58-214-20.sslip.io/api/'));
      dio.httpClientAdapter = _FakeUpdateManifestAdapter(
        apkSha256: shaHex,
        apkSize: apkBytes.length,
      );
      final client = ApiClient(dioInstance: dio, storageInstance: const FlutterSecureStorage());
      await client.warmUpMemoryCache();

      final svc = AppUpdateService(apiClient: client);
      final info = await svc.checkForUpdate(
        currentVersionCode: 52,
        updatesDirOverride: tempDir,
      );

      expect(info, isNotNull);
      expect(info!.hasUpdate, isTrue);
      expect(info.latestVersionCode, equals(53));
      expect(info.isReadyToInstall, isTrue);
      expect(info.localApkPath, equals(cachedApkFile.path));
    });
  });
}
