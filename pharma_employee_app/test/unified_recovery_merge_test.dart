import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/data/models/permission_model.dart';

void main() {
  group('Unified Recovery Merge Parity Tests', () {
    test(
      'UserModel preserves unifiedAccess workspace flags AND fail-closed RBAC fields',
      () {
        final user = UserModel.fromMap({
          'id': 'emp_11',
          'name': 'ندى اشرف محمود احمد',
          'code': '11',
          'role': 'employee',
          'mobileDisplayMode': 'locked',
          'permissionsHash': 'abc1234567890def',
          'wageMode': 'fixed_salary',
          'fixedSalaryConfig': {'logic': 'fixed_full'},
          'unifiedAccess': {
            'isEnabled': true,
            'permissions': {
              'outstockHandling': {
                'enabled': true,
                'role': 'procurement_manager',
              },
            },
          },
          'permissions': {'canViewSalary': false, 'canAccessKiosk': true},
        });

        expect(user.isProcurementManager, isTrue);
        expect(user.canSwitchWorkspace, isTrue);
        expect(user.wageMode, equals('fixed_salary'));
        expect(user.mobileDisplayMode, equals('locked'));
        expect(user.permissionsHash, equals('abc1234567890def'));
        expect(user.permissions.canViewSalary, isFalse);
        expect(user.permissions.canAccessKiosk, isTrue);

        final roundTrip = UserModel.fromMap(user.toMap());
        expect(roundTrip.isProcurementManager, isTrue);
        expect(roundTrip.mobileDisplayMode, equals('locked'));
        expect(roundTrip.permissionsHash, equals('abc1234567890def'));
        expect(roundTrip.permissions.canViewSalary, isFalse);
      },
    );

    test('PermissionModel.restrictedFallback locks sensitive permissions fail-closed', () {
      const restricted = PermissionModel.restrictedFallback();
      expect(restricted.canViewSalary, isFalse);
      expect(restricted.canAccessKiosk, isFalse);
      expect(restricted.canStartEnd, isFalse);
      expect(restricted.canApplyLeave, isFalse);
      expect(restricted.canViewProfile, isTrue);
    });
  });
}
