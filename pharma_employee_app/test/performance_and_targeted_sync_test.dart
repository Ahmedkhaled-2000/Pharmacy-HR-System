import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:image/image.dart' as img;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:pharma_employee_app/core/network/api_client.dart';
import 'package:pharma_employee_app/core/services/app_realtime_socket_service.dart';
import 'package:pharma_employee_app/core/services/branch_network_auth_service.dart';
import 'package:pharma_employee_app/core/services/face_embedding_service.dart';
import 'package:pharma_employee_app/core/services/security_service.dart';
import 'package:pharma_employee_app/data/models/branch_model.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/data/repositories/employee_repository.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/employee_data_provider.dart';
import 'package:pharma_employee_app/presentation/screens/kiosk/biometric_kiosk_screen.dart';

class _RecordingAdapter implements HttpClientAdapter {
  final List<String> paths = [];
  final List<Map<String, dynamic>> payloads = [];

  @override
  void close({bool force = false}) {}

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    paths.add('${options.method} ${options.path}');
    if (options.data is Map) {
      payloads.add(Map<String, dynamic>.from(options.data as Map));
    }

    if (options.path.endsWith('/faces')) {
      return ResponseBody.fromString(
        jsonEncode({'success': true}),
        200,
        headers: {
          Headers.contentTypeHeader: ['application/json; charset=utf-8'],
        },
      );
    }
    if (options.path.endsWith('/attachments')) {
      final id = options.data is Map ? options.data['id'] : 'att_test';
      return ResponseBody.fromString(
        jsonEncode({'success': true, 'id': id, 'url': '/api/attachments?id=$id&raw=1'}),
        200,
        headers: {
          Headers.contentTypeHeader: ['application/json; charset=utf-8'],
        },
      );
    }

    return ResponseBody.fromString(
      jsonEncode({'success': true}),
      200,
      headers: {
        Headers.contentTypeHeader: ['application/json; charset=utf-8'],
      },
    );
  }
}

class _KioskAuthNotifier extends AuthNotifier {
  final UserModel initialUser;
  _KioskAuthNotifier(this.initialUser);

  @override
  AuthState build() => AuthState(
        isAuthenticated: true,
        isCheckingSession: false,
        user: initialUser,
      );
}

class _IdleEmpDataNotifier extends EmployeeDataNotifier {
  final UserModel fixedUser;
  _IdleEmpDataNotifier(this.fixedUser);

  @override
  EmployeeDataState build() => EmployeeDataState(
        snapshot: EmployeeDataSnapshot(user: fixedUser),
      );

  @override
  Future<void> loadData([String? employeeCode]) async {}

  @override
  Future<void> refresh({bool force = false}) async {}
}

void main() {
  late Directory tempDir;

  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    tempDir = await Directory.systemTemp.createTemp('perf_sync_test_');
    Hive.init(tempDir.path);
    FlutterSecureStorage.setMockInitialValues({});
    SharedPreferences.setMockInitialValues({});
    SecurityService.instance.setFallbackActiveForTesting(true);
    await SecurityService.instance.write('__test_init__', '1');
  });

  tearDownAll(() async {
    try {
      await Hive.close().timeout(const Duration(seconds: 2));
    } catch (_) {}
    try {
      if (tempDir.existsSync()) {
        tempDir.deleteSync(recursive: true);
      }
    } catch (_) {}
  });

  group('Task 8: Performance, Isolate Face AI & Targeted Sync Tests', () {
    test('prepareMultiFaceTensorsAsync decodes, aligns, and builds 3 BGR planar Float32List tensors cleanly in Isolate', () async {
      final sample = img.Image(width: 240, height: 240, numChannels: 3);
      for (int y = 0; y < 240; y++) {
        for (int x = 0; x < 240; x++) {
          sample.setPixelRgb(x, y, x % 255, y % 255, (x + y) % 255);
        }
      }
      final pngBytes = Uint8List.fromList(img.encodePng(sample));

      final tensors = await FaceEmbeddingService.instance.prepareMultiFaceTensorsAsync(
        imageBytes: pngBytes,
        boundingBox: const math.Rectangle<num>(40, 40, 160, 160),
        landmarks5: const [
          math.Point<double>(95, 110),
          math.Point<double>(145, 110),
        ],
      );

      expect(tensors.length, 3);
      const expectedLen = 3 * 112 * 112;
      for (final t in tensors) {
        expect(t.length, expectedLen);
        expect(t.every((v) => v >= -1.0001 && v <= 1.0001), isTrue);
      }
    });

    test('FaceEmbeddingService initialize supports cooldown/forceRetry recovery after failure', () async {
      final svc = FaceEmbeddingService.instance;
      svc.resetInitializationStateForTesting();

      // In test assets mode, model asset is absent so initial attempt sets isInitFailed=true
      final first = await svc.initialize();
      expect(first, isFalse);
      expect(svc.isInitFailed, isTrue);

      // Immediate call within 5s cooldown stays false cleanly, while forceRetry re-attempts without throwing
      final withinCooldown = await svc.initialize();
      expect(withinCooldown, isFalse);

      final forced = await svc.initialize(forceRetry: true);
      expect(forced, isFalse);
      expect(svc.isInitFailed, isTrue);
    });

    test('saveFaceDescriptorToServer & uploadProfilePhoto use single targeted calls with zero /settings/slice clobber', () async {
      final recorder = _RecordingAdapter();
      final mockApi = ApiClient();
      mockApi.dio.httpClientAdapter = recorder;
      final repo = EmployeeRepository(apiClient: mockApi);

      final descriptor = List<double>.filled(512, 0.025);
      final faceSaved = await repo.saveFaceDescriptorToServer(
        employeeId: 'emp_102',
        employeeCode: '102',
        descriptor: descriptor,
      );
      expect(faceSaved, isTrue);
      expect(recorder.paths.any((p) => p.contains('faces')), isTrue);
      expect(recorder.paths.any((p) => p.contains('settings')), isFalse);
      expect(recorder.payloads.last['employee_code'], '102');

      recorder.paths.clear();
      recorder.payloads.clear();

      final testUser = UserModel(
        id: 'emp_102',
        code: '102',
        name: 'صبري',
        jobTitle: 'صيدلي',
        branchId: 'b_1',
        branchName: 'الفرع الرئيسي',
        branches: const [BranchModel(id: 'b_1', name: 'الفرع الرئيسي', code: 'B1')],
      );
      final photoUrl = await repo.uploadProfilePhoto(
        user: testUser,
        imageBytes: Uint8List.fromList([1, 2, 3, 4]),
      );
      expect(photoUrl, contains('/api/attachments?id='));
      expect(recorder.paths.any((p) => p.contains('attachments')), isTrue);
      expect(recorder.paths.any((p) => p.contains('settings')), isFalse);
      expect(recorder.payloads.last['employee_code'], '102');
      expect(recorder.payloads.last['field_name'], 'photoUrl');
    });

    testWidgets('BiometricKioskScreen ValueListenableBuilder clock ticks cleanly without rebuild errors', (
      tester,
    ) async {
      final kioskOwner = UserModel(
        id: 'owner_master',
        code: 'saif',
        name: 'سيف',
        jobTitle: 'مالك',
        role: 'owner',
        branchId: 'b_1',
        branchName: 'الفرع الرئيسي',
        branches: const [BranchModel(id: 'b_1', name: 'الفرع الرئيسي', code: 'B1')],
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authProvider.overrideWith(() => _KioskAuthNotifier(kioskOwner)),
            employeeDataProvider.overrideWith(() => _IdleEmpDataNotifier(kioskOwner)),
          ],
          child: MaterialApp(
            localizationsDelegates: const [
              GlobalMaterialLocalizations.delegate,
              GlobalWidgetsLocalizations.delegate,
              GlobalCupertinoLocalizations.delegate,
            ],
            supportedLocales: const [Locale('ar', 'EG')],
            locale: const Locale('ar', 'EG'),
            home: Directionality(
              textDirection: TextDirection.rtl,
              child: BiometricKioskScreen(
                initialIpAuthResult: const IpAuthResult(
                  isAuthorized: true,
                  reason: 'test',
                  message: 'ok',
                ),
              ),
            ),
          ),
        ),
      );

      await tester.pump(const Duration(milliseconds: 200));
      // Advance 2 full clock ticks (2 seconds) verifying ValueNotifier handles 1-Hz updates cleanly
      await tester.pump(const Duration(seconds: 1));
      await tester.pump(const Duration(seconds: 1));
      expect(find.text('كشك البصمة والدوام الذكي'), findsOneWidget);
      expect(tester.takeException(), isNull);

      AppRealtimeSocketService.instance.disconnect();
      await tester.pumpWidget(const SizedBox.shrink());
      for (int i = 0; i < 6; i++) {
        await tester.pump(const Duration(seconds: 5));
      }
    });
  });
}
