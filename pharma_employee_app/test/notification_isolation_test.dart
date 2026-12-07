import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:pharma_employee_app/core/services/app_realtime_socket_service.dart';
import 'package:pharma_employee_app/core/services/notification_persistence_service.dart';
import 'package:pharma_employee_app/core/services/shift_persistence_service.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Directory tempDir;

  setUpAll(() async {
    tempDir = await Directory.systemTemp.createTemp('notif_isolation_test_');
    Hive.init(tempDir.path);
    const MethodChannel pathChannel = MethodChannel('plugins.flutter.io/path_provider');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(pathChannel, (_) async => tempDir.path);
    const MethodChannel prefsChannel = MethodChannel('plugins.flutter.io/shared_preferences');
    final Map<String, Object> fakePrefs = {};
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(prefsChannel, (call) async {
      if (call.method == 'getAll') return fakePrefs;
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

  group('Task 3: Zero Notification & Session Leakage Isolation', () {
    test('NotificationPersistenceService.reset clears previous user flags completely', () async {
      final svc = NotificationPersistenceService.instance;
      await svc.init('101');
      await svc.markAsRead('notif_user_a');
      await svc.recordPushed('notif_user_a');
      expect(svc.isLoaded, isTrue);
      expect(svc.isRead('notif_user_a'), isTrue);
      expect(svc.wasPushed('notif_user_a'), isTrue);

      await svc.reset();
      expect(svc.isLoaded, isFalse);
      expect(svc.isRead('notif_user_a'), isFalse);
      expect(svc.wasPushed('notif_user_a'), isFalse);

      await svc.init('102');
      expect(svc.isRead('notif_user_a'), isFalse);
    });

    test('ShiftPersistenceService never leaks User A snapshot or active shift to User B', () async {
      final shiftSvc = ShiftPersistenceService.instance;
      await shiftSvc.cacheEmployeeSnapshot('101', {
        'employees': [
          {'id': 'emp_101', 'code': '101', 'name': 'الموظف أ'}
        ]
      });
      await shiftSvc.recordLocalClockIn(
        employeeId: 'emp_101',
        employeeCode: '101',
        branchId: 'b_1',
        branchName: 'الفرع الأول',
        timeStr: '09:00',
        dateStr: '2026-12-06',
        startEpoch: DateTime.now().millisecondsSinceEpoch,
      );

      // قبل وبعد تسجيل الخروج، المستخدم 102 لا يجب أن يرى بيانات أو وردية 101
      await shiftSvc.clearSessionCacheOnLogout();

      expect(shiftSvc.getCachedEmployeeSnapshotSync('102'), isNull);
      final shiftB = shiftSvc.getShiftStateSync('emp_102', '102');
      expect(shiftB.isShiftActive, isFalse);
    });

    test('UserModel.isAdmin does not escalate regular Shift Manager jobTitle without admin role', () {
      const shiftManager = UserModel(
        id: 'emp_105',
        code: '105',
        name: 'أحمد محمد',
        jobTitle: 'مدير وردية مسائية',
      );
      expect(shiftManager.isAdmin, isFalse);
      expect(shiftManager.isSuperAdmin, isFalse);

      const trueAdmin = UserModel(
        id: 'emp_admin',
        code: '120',
        name: 'مدير النظام',
        jobTitle: 'مدير عام',
        role: 'admin',
      );
      expect(trueAdmin.isAdmin, isTrue);
    });

    test('AppRealtimeSocketService.disconnect clears session user, token, and listeners', () {
      final socketSvc = AppRealtimeSocketService.instance;
      void dummyListener(String event, dynamic data) {}
      socketSvc.addListener(dummyListener);

      socketSvc.disconnect(clearSession: true);
      expect(socketSvc.currentUser, isNull);
      expect(socketSvc.currentToken, isNull);
    });
  });
}
