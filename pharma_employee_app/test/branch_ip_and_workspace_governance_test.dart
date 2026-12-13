import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/core/services/branch_network_auth_service.dart';
import 'package:pharma_employee_app/data/models/branch_model.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';

void main() {
  group('1. Branch Router IP Restriction & Geofencing Tests', () {
    final branchManar = BranchModel(
      id: 'branch_manar',
      name: 'منار الكومي',
      ipRestrictionEnabled: true,
      allowedIps: const [
        BranchAllowedIp(ip: '197.35.120.10', label: 'راوتر وي'),
      ],
    );

    final branchSaaed = BranchModel(
      id: 'branch_saaed',
      name: 'صيدلية سعيد بكري',
      ipRestrictionEnabled: true,
      allowedIps: const [
        BranchAllowedIp(ip: '197.35.150.25', label: 'راوتر فودافون'),
      ],
    );

    final branchFree = BranchModel(
      id: 'branch_free',
      name: 'فرع تجريبي',
      ipRestrictionEnabled: false,
      allowedIps: const [],
    );

    test(
      'Authorized when phone IP matches target branch router IP exactly',
      () {
        final res = BranchNetworkAuthService.checkBranchAuthorization(
          targetBranch: branchManar,
          currentIp: '197.35.120.10',
          allBranches: [branchManar, branchSaaed],
        );

        expect(res.isAuthorized, isTrue);
      },
    );

    test('Blocked with cross-branch warning when phone IP belongs to a different branch', () {
      final res = BranchNetworkAuthService.checkBranchAuthorization(
        targetBranch: branchManar,
        currentIp: '197.35.150.25', // IP of branchSaaed
        allBranches: [branchManar, branchSaaed],
      );

      expect(res.isAuthorized, isFalse);
      expect(res.detectedBranchName, equals('صيدلية سعيد بكري'));
    });

    test('Always authorized when target branch has ipRestrictionEnabled set to false', () {
      final res = BranchNetworkAuthService.checkBranchAuthorization(
        targetBranch: branchFree,
        currentIp: '156.212.100.99',
        allBranches: [branchManar, branchSaaed, branchFree],
      );

      expect(res.isAuthorized, isTrue);
    });
  });

  group(
    '2. Dedicated OutStock Branch Login & Zero-HR Portal Leakage Tests',
    () {
      test('Dedicated branch account (e.g. اختبار) is recognized as Direct Branch Terminal', () {
        final user = UserModel.fromMap({
          'id': 'branch_1789278073821',
          'name': 'اختبار',
          'code': '0',
          'role': 'outstock_branch',
          'outstockRole': 'outstock_branch',
          'branches': [
            {'id': 'branch_1789278073821', 'name': 'اختبار'},
          ],
        });

        expect(user.isDirectBranchTerminal, isTrue);
        expect(user.isOutstockBranch, isTrue);
        expect(user.canSwitchWorkspace, isFalse);
        expect(user.role, equals('outstock_branch'));
      });

      test('Regular employee without outstock authorization does NOT become direct branch terminal', () {
        final user = UserModel.fromMap({
          'id': 'emp_1795113540978_n20d5',
          'name': 'أحمد خالد',
          'code': '11',
          'jobTitle': 'صيدلي أول',
          'role': 'employee',
        });

        expect(user.isHumanEmployee, isTrue);
        expect(user.isDirectBranchTerminal, isFalse);
        expect(user.isOutstockBranch, isFalse);
        expect(user.canSwitchWorkspace, isTrue);
      });

      test('Employee with granted Pharmacy authorization has access to BOTH HR Portal & Pharmacy Hub', () {
        final user = UserModel.fromMap({
          'id': 'emp_1795113540978_n20d5',
          'name': 'أحمد خالد',
          'code': '11',
          'jobTitle': 'صيدلي أول',
          'role': 'employee',
          'outstockRole': 'branch',
          'branchId': 'branch_1789278073821',
          'branchName': 'اختبار',
          'unifiedAccess': {
            'isEnabled': true,
            'assignedRole': 'branch',
            'permissions': {
              'outstockHandling': {
                'enabled': true,
                'role': 'branch',
                'assignedBranchId': 'branch_1789278073821',
              },
            },
          },
        });

        expect(user.isHumanEmployee, isTrue);
        expect(user.isDirectBranchTerminal, isFalse);
        expect(user.isOutstockBranch, isFalse);
        expect(user.canSwitchWorkspace, isTrue);
        expect(user.isPharmacyOutstockAuthorized, isTrue);
      });
    },
  );
}
