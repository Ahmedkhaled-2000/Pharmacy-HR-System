import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:pharma_employee_app/core/network/api_client.dart';
import 'package:pharma_employee_app/core/services/network_connectivity_service.dart';
import 'package:pharma_employee_app/core/services/security_service.dart';
import 'package:pharma_employee_app/core/services/shift_persistence_service.dart';
import 'package:pharma_employee_app/data/repositories/employee_repository.dart';

class _HangingSecureStorage extends FlutterSecureStorage {
  const _HangingSecureStorage();

  @override
  Future<String?> read({
    required String key,
    AppleOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) {
    // محاكاة توقف Android Keystore إلى الأبد
    return Completer<String?>().future;
  }

  @override
  Future<void> write({
    required String key,
    required String? value,
    AppleOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) {
    return Completer<void>().future;
  }
}

class _CountingDioAdapter implements HttpClientAdapter {
  int snapshotRequests = 0;

  @override
  void close({bool force = false}) {}

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    if (options.path.contains('dashboard-snapshot')) {
      snapshotRequests++;
      await Future.delayed(const Duration(milliseconds: 60));
      final payload = jsonEncode({
        'value': {
          'employees': [
            {
              'id': 'emp_102',
              'code': '102',
              'name': 'صبري إبراهيم خليل',
              'jobTitle': 'مساعد صيدلي',
              'branchId': 'b_1',
              'branchName': 'صيدلية سعيد بكري - قناة السويس',
            }
          ],
          'shifts': [],
          'branches': [
            {'id': 'b_1', 'name': 'صيدلية سعيد بكري - قناة السويس'}
          ],
          'activeShifts': {},
        }
      });
      return ResponseBody.fromString(
        payload,
        200,
        headers: {
          Headers.contentTypeHeader: ['application/json; charset=utf-8'],
        },
      );
    }
    return ResponseBody.fromString('{}', 200);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Directory tempDir;

  setUpAll(() async {
    tempDir = await Directory.systemTemp.createTemp('startup_resilience_test_');
    Hive.init(tempDir.path);
    const MethodChannel pathChannel = MethodChannel('plugins.flutter.io/path_provider');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(pathChannel, (_) async => tempDir.path);
    const MethodChannel prefsChannel = MethodChannel('plugins.flutter.io/shared_preferences');
    final Map<String, Object> fakePrefs = {};
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(prefsChannel, (call) async {
      if (call.method == 'getAll') {
        return fakePrefs;
      }
      if (call.method.startsWith('set')) {
        final args = call.arguments as Map;
        fakePrefs[args['key'] as String] = args['value'] as Object;
        return true;
      }
      if (call.method == 'remove') {
        final args = call.arguments as Map;
        fakePrefs.remove(args['key'] as String);
        return true;
      }
      return null;
    });
    FlutterSecureStorage.setMockInitialValues({});
    await ShiftPersistenceService.instance.initialize();
  });

  tearDownAll(() async {
    try {
      await Hive.close();
      if (tempDir.existsSync()) tempDir.deleteSync(recursive: true);
    } catch (_) {}
  });

  group('Task 1: Startup Resilience & Low-End Device Performance', () {
    test('SecurityService.readWithTimeout returns quickly with fallback when Keystore hangs', () async {
      final sec = SecurityService.instance;
      await sec.write('provisioned_company_code', 'COMP-777');

      final sw = Stopwatch()..start();
      final val = await sec.readWithTimeout(
        'provisioned_company_code',
        timeout: const Duration(milliseconds: 120),
        storageOverride: const _HangingSecureStorage(),
      );
      sw.stop();

      expect(sw.elapsedMilliseconds, lessThan(450));
      expect(val, equals('COMP-777'));
    });

    test('ApiClient warms memory cache and invalidates only session keys on logout', () async {
      FlutterSecureStorage.setMockInitialValues({
        'jwt_token': 'secret_jwt_123',
        'provisioned_api_base_url': 'https://example.org/api/',
        'provisioned_company_id': 'comp_1',
        'provisioned_company_code': 'C001',
        'device_fingerprint': 'PHARMA-FP-1',
      });
      await SecurityService.instance.write('jwt_token', 'secret_jwt_123');
      await SecurityService.instance.write('provisioned_company_id', 'comp_1');

      final dio = Dio();
      final client = ApiClient(
        dioInstance: dio,
        storageInstance: const FlutterSecureStorage(),
      );

      await client.warmUpMemoryCache();
      expect(ApiClient.cachedHeaderValue('jwt_token'), equals('secret_jwt_123'));
      expect(ApiClient.cachedHeaderValue('provisioned_company_id'), equals('comp_1'));

      await client.invalidateSessionMemoryCache();
      expect(ApiClient.cachedHeaderValue('jwt_token'), isNull);
      expect(ApiClient.cachedHeaderValue('provisioned_company_id'), equals('comp_1'));
      expect(ApiClient.cachedHeaderValue('provisioned_company_code'), equals('C001'));
    });

    test('EmployeeRepository.fetchEmployeeData deduplicates concurrent in-flight calls', () async {
      final dio = Dio(BaseOptions(baseUrl: 'https://169-58-214-20.sslip.io/api/'));
      final countingAdapter = _CountingDioAdapter();
      dio.httpClientAdapter = countingAdapter;

      final client = ApiClient(
        dioInstance: dio,
        storageInstance: const FlutterSecureStorage(),
      );
      await client.warmUpMemoryCache();
      NetworkConnectivityService.instance.isOnlineNotifier.value = true;

      final repo = EmployeeRepository(apiClient: client);
      final results = await Future.wait([
        repo.fetchEmployeeData(employeeCode: '102'),
        repo.fetchEmployeeData(employeeCode: '102'),
      ]);

      expect(countingAdapter.snapshotRequests, equals(1));
      expect(results[0].user.code, equals('102'));
      expect(results[1].user.code, equals('102'));
    });
  });
}
