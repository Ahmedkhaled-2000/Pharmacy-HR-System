import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/core/services/mobile_permission_service.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/data/models/permission_model.dart';

void main() {
  group('MobilePermissionService Unit Tests (Cascading RBAC)', () {
    const normalUser = UserModel(
      id: 'emp_101',
      code: '101',
      name: 'أحمد الصيدلي',
      jobTitle: 'صيدلي ثان',
      branchId: 'branch_A',
      permissions: PermissionModel(),
    );

    const branchBUser = UserModel(
      id: 'emp_102',
      code: '102',
      name: 'محمود كاشير',
      jobTitle: 'كاشير',
      branchId: 'branch_B',
      permissions: PermissionModel(),
    );

    const superAdminUser = UserModel(
      id: 'owner_1',
      code: '00',
      name: 'سيف الدين - المالك',
      jobTitle: 'المالك السيادي',
      branchId: 'branch_HQ',
      permissions: PermissionModel(),
    );

    final mockOrgSettings = {
      'mobileAppPermissions': {
        'displayMode': 'locked',
        'global': {
          'dashboard': true,
          'salary': true,
          'requests': true,
          'loans': true,
          'kiosk': false, // معطل عام للجميع
          'penalties': false, // معطل عام للجميع
        },
        'branches': {
          'branch_A': {
            'kiosk': true, // مفعل استثنائياً لفرع A فقط
            'salary': false, // معطل لفرع A فقط
          },
        },
        'employees': {
          'emp_101': {
            'salary': true, // مفعل استثنائياً للموظف 101 رغم حظر فرعه
            'loans': false, // معطل استثنائياً للموظف 101 رغم السماح العام
          },
        },
      },
    };

    test('1. SuperAdmin / Owner bypasses all restrictions unconditionally', () {
      expect(
        MobilePermissionService.canAccess(
          'kiosk',
          user: superAdminUser,
          orgSettings: mockOrgSettings,
        ),
        isTrue,
      );
      expect(
        MobilePermissionService.canAccess(
          'penalties',
          user: superAdminUser,
          orgSettings: mockOrgSettings,
        ),
        isTrue,
      );
    });

    test('2. Global policy is applied when no branch or employee override exists', () {
      // موظف الفرع B ليس له استثناء ولا لفرعه استثناء على penalties
      expect(
        MobilePermissionService.canAccess(
          'penalties',
          user: branchBUser,
          orgSettings: mockOrgSettings,
        ),
        isFalse,
      );

      // موظف الفرع B ليس له استثناء على loans (مسموح عام)
      expect(
        MobilePermissionService.canAccess(
          'loans',
          user: branchBUser,
          orgSettings: mockOrgSettings,
        ),
        isTrue,
      );
    });

    test('3. Branch override takes precedence over Global policy', () {
      // kiosk معطل عاماً، لكنه مفعل لفرع A
      // emp_101 في فرع A وليس له استثناء على kiosk -> يرث من الفرع (مسموح)
      expect(
        MobilePermissionService.canAccess(
          'kiosk',
          user: normalUser,
          orgSettings: mockOrgSettings,
        ),
        isTrue,
      );

      // emp_102 في فرع B وليس لفرع B استثناء على kiosk -> يرث من العام (معطل)
      expect(
        MobilePermissionService.canAccess(
          'kiosk',
          user: branchBUser,
          orgSettings: mockOrgSettings,
        ),
        isFalse,
      );
    });

    test('4. Employee override takes highest precedence over Branch and Global policy', () {
      // salary معطل في فرع A، لكن emp_101 لديه استثناء بالسماح -> مسموح!
      expect(
        MobilePermissionService.canAccess(
          'salary',
          user: normalUser,
          orgSettings: mockOrgSettings,
        ),
        isTrue,
      );

      // loans مسموح عاماً ومسموح لفرع A، لكن emp_101 لديه استثناء بالحظر -> معطل!
      expect(
        MobilePermissionService.canAccess(
          'loans',
          user: normalUser,
          orgSettings: mockOrgSettings,
        ),
        isFalse,
      );
    });

    test('5. Stealth mode and default fallback detection', () {
      expect(
        MobilePermissionService.isStealthMode(mockOrgSettings),
        isFalse,
      );

      final stealthSettings = {
        'mobileAppPermissions': {'displayMode': 'stealth'}
      };
      expect(
        MobilePermissionService.isStealthMode(stealthSettings),
        isTrue,
      );

      // شاشة غير معرّفة تعود إلى true كافتراضي
      expect(
        MobilePermissionService.canAccess(
          'unknown_future_screen',
          user: normalUser,
          orgSettings: mockOrgSettings,
        ),
        isTrue,
      );
    });

    test('6. Screen title and icon resolution for all 20 screens', () {
      final screens = [
        'dashboard',
        'kiosk',
        'biometrics',
        'shifts',
        'roster',
        'salary',
        'adjustments',
        'loans',
        'requests',
        'leaves',
        'permissions',
        'missedPunches',
        'swaps',
        'resignations',
        'bylaws',
        'penalties',
        'evaluations',
        'branches',
        'profile',
        'settings'
      ];

      for (final s in screens) {
        final title = MobilePermissionService.getScreenTitle(s);
        final icon = MobilePermissionService.getScreenIcon(s);
        expect(title.isNotEmpty, isTrue);
        expect(icon.isNotEmpty, isTrue);
      }
    });

    test('7. Instant In-Memory Permission Revocation and Dynamic Live Re-evaluation', () {
      final dynamicSettings = Map<String, dynamic>.from(mockOrgSettings);

      // Initially, emp_101 has access to salary
      expect(
        MobilePermissionService.canAccess('salary', user: normalUser, orgSettings: dynamicSettings),
        isTrue,
      );

      // Senior management revokes salary in real-time
      final updatedMobilePerms = {
        'displayMode': 'locked',
        'global': {'salary': false},
        'employees': {
          'emp_101': {'salary': false},
        },
      };

      dynamicSettings['mobileAppPermissions'] = updatedMobilePerms;

      // Re-evaluate immediately without app restart
      expect(
        MobilePermissionService.canAccess('salary', user: normalUser, orgSettings: dynamicSettings),
        isFalse,
      );
    });

    test('8. Explicit employee override takes precedence even over SuperAdmin / Owner (code 00)', () {
      final overrideForOwnerSettings = {
        'mobileAppPermissions': {
          'displayMode': 'locked',
          'global': {
            'kiosk': true,
          },
          'employees': {
            'owner_1': {'kiosk': false}, // استثناء صريح بالتعطيل لكود 00 / المالك بالمعرف
          },
        },
      };

      expect(
        MobilePermissionService.canAccess(
          'kiosk',
          user: superAdminUser,
          orgSettings: overrideForOwnerSettings,
        ),
        isFalse,
      );

      // فحص المطابقة بكود الموظف '00' مباشرة
      final overrideByCodeSettings = {
        'mobileAppPermissions': {
          'displayMode': 'locked',
          'global': {
            'kiosk': true,
          },
          'employees': {
            '00': {'kiosk': false},
          },
        },
      };

      expect(
        MobilePermissionService.canAccess(
          'kiosk',
          user: superAdminUser,
          orgSettings: overrideByCodeSettings,
        ),
        isFalse,
      );
    });

    test('9. Unified Access permissions correctly resolve for Employee with Outstock & Branch Manager', () {
      const ahmedKhaledUser = UserModel(
        id: 'emp_1789278305966',
        code: '00',
        name: 'احمد خالد',
        jobTitle: 'صيدلي أول',
        branchId: 'branch_1789240173448',
        unifiedAccess: {
          'isEnabled': true,
          'permissions': {
            'branchManager': {
              'enabled': true,
              'assignedBranchId': 'branch_1789278073821',
            },
            'outstockHandling': {
              'role': 'branch',
              'enabled': true,
              'assignedBranchId': 'branch_1789240173448',
            },
            'hrPersonalPortal': {'enabled': true},
          },
        },
      );

      expect(ahmedKhaledUser.isPharmacyOutstockAuthorized, isTrue);
      expect(ahmedKhaledUser.isBranchManagerAuthorized, isTrue);
      expect(ahmedKhaledUser.isProcurementManager, isFalse);
      expect(ahmedKhaledUser.isCosmeticsOfficer, isFalse);
    });

    test('10. Procurement Manager & Cosmetics Officer permissions resolve from Unified Access', () {
      const procUser = UserModel(
        id: 'emp_proc_1',
        code: '201',
        name: 'مدير المشتريات',
        unifiedAccess: {
          'isEnabled': true,
          'permissions': {
            'outstockHandling': {
              'role': 'procurement_manager',
              'enabled': true,
            },
          },
        },
      );

      expect(procUser.isProcurementManager, isTrue);
      expect(procUser.isCosmeticsOfficer, isFalse);

      const cosmeticsUser = UserModel(
        id: 'emp_cosm_1',
        code: '202',
        name: 'مسؤول التجميل',
        unifiedAccess: {
          'isEnabled': true,
          'permissions': {
            'outstockHandling': {
              'role': 'cosmetics_officer',
              'enabled': true,
            },
          },
        },
      );

      expect(cosmeticsUser.isCosmeticsOfficer, isTrue);
      expect(cosmeticsUser.isProcurementManager, isFalse);
    });

    test('11. Stealth/hidden normalization and canonical/legacy parity', () {
      expect(
        MobilePermissionService.isStealthMode({
          'mobileAppPermissions': {'displayMode': 'hidden'}
        }),
        isTrue,
      );
      expect(
        MobilePermissionService.isStealthModeValue('hidden'),
        isTrue,
      );
      expect(
        MobilePermissionService.isStealthModeValue('stealth'),
        isTrue,
      );
      expect(
        MobilePermissionService.isStealthModeValue('locked'),
        isFalse,
      );

      final canonicalCfg = {
        'mobileAppPermissions': {
          'displayMode': 'stealth',
          'global': {
            'canViewSalary': false,
            'canViewPenalties': false,
            'canAccessRequestsHub': false,
            'canViewDashboard': false,
            'canViewSettings': false,
          },
          'employees': {
            '101': {'canViewSalary': true}
          },
        }
      };

      expect(
        MobilePermissionService.canAccess(
          'salary',
          user: normalUser,
          orgSettings: canonicalCfg,
        ),
        isTrue,
      );
      expect(
        MobilePermissionService.canAccess(
          'penalties',
          user: normalUser,
          orgSettings: canonicalCfg,
        ),
        isFalse,
      );
      expect(
        MobilePermissionService.canAccess(
          'requests',
          user: normalUser,
          orgSettings: canonicalCfg,
        ),
        isFalse,
      );
      expect(
        MobilePermissionService.canAccess(
          'dashboard',
          user: normalUser,
          orgSettings: canonicalCfg,
        ),
        isFalse,
      );
      expect(
        MobilePermissionService.canAccess(
          'settings',
          user: normalUser,
          orgSettings: canonicalCfg,
        ),
        isFalse,
      );
    });
  });
}
