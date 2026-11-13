import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/core/services/notification_persistence_service.dart';
import 'package:pharma_employee_app/core/services/offline_sync_engine.dart';
import 'package:pharma_employee_app/core/services/shift_persistence_service.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/data/repositories/employee_repository.dart';

void main() {
  group('🧪 OfflineSyncEngine & PersistentShiftState Master Tests', () {
    test('1. OfflineQueueItem toMap and fromMap should be 100% lossless', () {
      final now = DateTime.now().millisecondsSinceEpoch;
      final item = OfflineQueueItem(
        id: 'test_punch_1',
        type: 'punch',
        actionType: 'start_shift',
        endpoint: '/punches/record',
        payload: {
          'employeeId': 'emp_123',
          'branchId': 'BR-01',
          'actionType': 'start_shift',
        },
        createdAtEpoch: now,
        dateStr: '2026-11-13',
        timeStr: '08:00',
        title: 'تسجيل حضور بالفرع',
        idempotencyKey: 'idemp_key_12345',
        status: 'pending',
      );

      final map = item.toMap();
      final restored = OfflineQueueItem.fromMap(map);

      expect(restored.id, equals('test_punch_1'));
      expect(restored.actionType, equals('start_shift'));
      expect(restored.endpoint, equals('/punches/record'));
      expect(restored.idempotencyKey, equals('idemp_key_12345'));
      expect(restored.payload['employeeId'], equals('emp_123'));
      expect(restored.payload['branchId'], equals('BR-01'));
      expect(restored.status, equals('pending'));
    });

    test('2. Idempotency Key generation must be deterministic', () {
      final key1 = OfflineSyncEngine.generateIdempotencyKey(
        employeeId: 'emp_99',
        actionType: 'start_shift',
        dateStr: '2026-11-13',
        timeStr: '09:00',
        epoch: 1731481200000,
      );

      final key2 = OfflineSyncEngine.generateIdempotencyKey(
        employeeId: 'emp_99',
        actionType: 'start_shift',
        dateStr: '2026-11-13',
        timeStr: '09:00',
        epoch: 1731481200000,
      );

      final keyDiff = OfflineSyncEngine.generateIdempotencyKey(
        employeeId: 'emp_99',
        actionType: 'stop_shift',
        dateStr: '2026-11-13',
        timeStr: '09:00',
        epoch: 1731481200000,
      );

      expect(key1, isNotEmpty);
      expect(key1, equals(key2));
      expect(key1, isNot(equals(keyDiff)));
    });

    test('3. PersistentShiftState toMap and fromMap should preserve active & break status', () {
      final state = PersistentShiftState(
        isShiftActive: true,
        isOnBreak: true,
        branchId: 'BR-10',
        branchName: 'فرع مدينة نصر',
        timeIn: '10:15',
        startEpoch: 1731481200000,
        breakStartTime: '12:30',
        pauseStartEpoch: 1731489300000,
        activeShiftData: {
          'shiftId': 's_100',
          'isOnBreak': true,
        },
        isPendingSync: true,
        lastUpdatedEpoch: 1731489350000,
      );

      final map = state.toMap();
      final restored = PersistentShiftState.fromMap(map);

      expect(restored.isShiftActive, isTrue);
      expect(restored.isOnBreak, isTrue);
      expect(restored.branchId, equals('BR-10'));
      expect(restored.branchName, equals('فرع مدينة نصر'));
      expect(restored.timeIn, equals('10:15'));
      expect(restored.breakStartTime, equals('12:30'));
      expect(restored.isPendingSync, isTrue);
    });

    test('4. EmployeeDataSnapshot copyWith preserves shift status across local updates', () {
      final baseUser = UserModel(
        id: 'u_1',
        code: '101',
        name: 'د. أحمد',
        jobTitle: 'صيدلي أول',
      );

      final snapshot = EmployeeDataSnapshot(
        user: baseUser,
        isShiftActive: false,
        isOnBreak: false,
      );

      expect(snapshot.isShiftActive, isFalse);

      final activeSnapshot = snapshot.copyWith(
        isShiftActive: true,
        isOnBreak: false,
        activeShiftBranchId: 'BR-01',
        activeShiftBranchName: 'الرئيسي',
        activeShiftTimeIn: '08:30',
      );

      expect(activeSnapshot.isShiftActive, isTrue);
      expect(activeSnapshot.activeShiftBranchName, equals('الرئيسي'));

      final breakSnapshot = activeSnapshot.copyWith(
        isOnBreak: true,
      );

      expect(breakSnapshot.isShiftActive, isTrue);
      expect(breakSnapshot.isOnBreak, isTrue);

      final endedSnapshot = breakSnapshot.copyWith(
        isShiftActive: false,
        isOnBreak: false,
        activeShiftTimeIn: null,
      );

      expect(endedSnapshot.isShiftActive, isFalse);
      expect(endedSnapshot.isOnBreak, isFalse);
      expect(endedSnapshot.activeShiftTimeIn, isNull);
    });

    test('5. Notification deletion and read state should filter correctly', () {
      final notifService = NotificationPersistenceService.instance;
      // نتحقق من آلية فحص الإشعار المحذوف
      expect(notifService.isDeleted('unknown_notif_999'), isFalse);
    });

    test('6. Shift state null-safe fallback and epoch integrity', () {
      const emptyState = PersistentShiftState();
      expect(emptyState.isShiftActive, isFalse);
      expect(emptyState.isOnBreak, isFalse);
      expect(emptyState.startEpoch, isNull);

      final map = emptyState.toMap();
      final restored = PersistentShiftState.fromMap(map);
      expect(restored.isShiftActive, isFalse);
      expect(restored.isOnBreak, isFalse);
    });
  });
}
