import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:pharma_employee_app/core/services/mobile_permission_service.dart';
import 'package:pharma_employee_app/core/services/payroll_calculation_service.dart';
import 'package:pharma_employee_app/core/services/security_service.dart';
import 'package:pharma_employee_app/core/services/shift_persistence_service.dart';
import 'package:pharma_employee_app/data/models/permission_model.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/data/repositories/auth_repository.dart';
import 'package:pharma_employee_app/data/repositories/employee_repository.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/employee_data_provider.dart';
import 'package:pharma_employee_app/presentation/screens/governance/employee_penalties_screen.dart';
import 'package:pharma_employee_app/presentation/widgets/bento_action_grid.dart';
import 'package:pharma_employee_app/presentation/widgets/hero_clock_in_card.dart';
import 'package:pharma_employee_app/presentation/widgets/navigation/enterprise_drawer.dart';
import 'package:pharma_employee_app/presentation/widgets/navigation/modern_bottom_bar.dart';
import 'package:pharma_employee_app/presentation/widgets/permission_gate.dart';

class _LiveTestAuthNotifier extends AuthNotifier {
  final UserModel initialUser;
  _LiveTestAuthNotifier(this.initialUser);

  @override
  AuthState build() => AuthState(
        isAuthenticated: true,
        isCheckingSession: false,
        user: initialUser,
      );

  @override
  void updateUser(UserModel updatedUser) {
    state = state.copyWith(user: updatedUser);
  }
}

class _LiveTestEmpNotifier extends EmployeeDataNotifier {
  final EmployeeDataSnapshot initialSnap;
  _LiveTestEmpNotifier(this.initialSnap);

  @override
  EmployeeDataState build() => EmployeeDataState(snapshot: initialSnap);
}

void main() {
  late Directory tempDir;

  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    tempDir = await Directory.systemTemp.createTemp('live_rbac_test_');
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

  group('Android Fingerprint Purge & Native Hygiene', () {
    test('AndroidManifest strips USE_BIOMETRIC & USE_FINGERPRINT via tools:node="remove"', () {
      final manifest = File('android/app/src/main/AndroidManifest.xml').readAsStringSync();
      expect(
        manifest,
        contains('android.permission.USE_BIOMETRIC" tools:node="remove"'),
      );
      expect(
        manifest,
        contains('android.permission.USE_FINGERPRINT" tools:node="remove"'),
      );
    });

    test('MainActivity extends FlutterActivity (not FlutterFragmentActivity) & pubspec excludes local_auth', () {
      final mainActivity = File(
        'android/app/src/main/kotlin/com/pharma/employee/pharma_employee_app/MainActivity.kt',
      ).readAsStringSync();
      expect(mainActivity, contains('class MainActivity : FlutterActivity()'));
      expect(mainActivity.contains('FlutterFragmentActivity'), isFalse);

      final pubspec = File('pubspec.yaml').readAsStringSync();
      expect(pubspec.contains('local_auth:'), isFalse);

      final loginSource = File('lib/presentation/screens/auth/login_screen.dart').readAsStringSync();
      expect(loginSource.contains('AutofillHints.username'), isFalse);
      expect(loginSource.contains('AutofillHints.password'), isFalse);

      final authRepoSource = File('lib/data/repositories/auth_repository.dart').readAsStringSync();
      expect(authRepoSource.contains('isBiometricsEnabled'), isFalse);
      expect(authRepoSource.contains('setBiometricsEnabled'), isFalse);
    });
  });

  group('0ms Instant Live RBAC Propagation (Without Restart)', () {
    const baseUser = UserModel(
      id: 'emp_live_1',
      code: '501',
      name: 'محمد صيدلي',
      jobTitle: 'صيدلي',
      branchId: 'br_1',
      branchName: 'الفرع الرئيسي',
      permissions: PermissionModel(),
    );

    test('parseSnapshotForTest applies effectivePermissions, mobileDisplayMode, and permissionsHash', () {
      final snap = EmployeeRepository.parseSnapshotForTest(
        val: {
          'user': {
            'id': 'emp_live_1',
            'code': '501',
            'name': 'محمد صيدلي',
            'branchId': 'br_1',
          },
          'effectivePermissions': {
            'canViewSalary': false,
            'canViewPenalties': false,
            'canStartEnd': false,
          },
          'mobileDisplayMode': 'stealth',
          'permissionsHash': 'hash_live_001',
          'branches': [
            {'id': 'br_1', 'name': 'الفرع الرئيسي'}
          ],
          'orgSettings': {
            'mobileAppPermissions': {
              'displayMode': 'stealth',
              'global': {'canViewSalary': false}
            }
          }
        },
        employeeCode: '501',
      );

      expect(snap.user.permissions.canViewSalary, isFalse);
      expect(snap.user.permissions.canViewPenalties, isFalse);
      expect(snap.user.permissions.canStartEnd, isFalse);
      expect(snap.user.mobileDisplayMode, 'stealth');
      expect(snap.user.permissionsHash, 'hash_live_001');
    });

    test('Logout sets explicit logout lock & blocks auto-relogin even if snapshot cached in Hive', () async {
      await ShiftPersistenceService.instance.cacheEmployeeSnapshot('555', {
        'user': {'id': 'e555', 'code': '555', 'name': 'Test 555', 'role': 'employee'},
      });
      await SecurityService.instance.write('jwt_token', 'fake_jwt_token');
      await SecurityService.instance.write('app_user_code', '555');

      final authRepo = AuthRepository();
      await authRepo.logout();

      expect(await ShiftPersistenceService.instance.isExplicitlyLoggedOut(), isTrue);
      expect(ShiftPersistenceService.instance.getCachedEmployeeSnapshotSync('555'), isNull);
      final restored = await authRepo.tryRestoreSessionFast();
      expect(restored, isNull);
    });

    test('Penalties deduplication shows grace & admin-waived lateness when includeGraceAndWaived is true while financialOnly stays 0', () {
      final raw = [
        {
          'id': 'late_grace_1',
          'date': '2026-12-02',
          'lateMinutes': 12,
          'deductionMinutes': 0,
          'penaltyAmount': 0,
          'actionType': 'grace',
          'categoryType': 'lateness',
        },
        {
          'id': 'late_waived_2',
          'date': '2026-12-03',
          'lateMinutes': 30,
          'deductionMinutes': 60,
          'penaltyAmount': 120,
          'waived': true,
          'status': 'cancelled',
          'cancellationReason': 'إعفاء بقرار الإدارة العليا',
          'categoryType': 'lateness',
        },
      ];

      final financialList = PayrollCalculationService.deduplicateAndNormalizePenalties(
        raw,
        financialOnly: true,
      );
      expect(financialList, isEmpty);

      final uiList = PayrollCalculationService.deduplicateAndNormalizePenalties(
        raw,
        financialOnly: false,
        includeGraceAndWaived: true,
      );
      expect(uiList.length, 2);
      expect(uiList[0]['isGraceAllowed'], isTrue);
      expect(uiList[1]['isWaived'], isTrue);
      expect(uiList[1]['financialAmount'], 0.0);
    });

    test('Snapshot branch parser preserves branch phones, whatsappPhone & address', () {
      final snap = EmployeeRepository.parseSnapshotForTest(
        employeeCode: '11',
        val: {
          'user': {'id': 'e11', 'code': '11', 'name': 'Emp 11', 'branchId': 'b1'},
          'branches': [
            {
              'id': 'b1',
              'name': 'فرع المداواة',
              'code': 'BR1',
              'phone': '01001122334',
              'phones': [
                {'number': '01001122334', 'type': 'mobile', 'label': 'موبايل'},
                {'number': '0223344556', 'type': 'landline', 'label': 'أرضي'}
              ],
              'whatsappPhone': '01122334455',
              'address': 'شارع التحرير',
            }
          ],
        },
      );
      expect(snap.allBranches.length, 1);
      final b = snap.allBranches.first;
      expect(b.address, 'شارع التحرير');
      expect(b.phones.length, 3);
      expect(b.toMap()['phones'], isNotEmpty);
    });

    testWidgets('updateMobilePermissionsInstant immediately updates snapshot.user.permissions, authProvider.user, and EmployeePenaltiesScreen', (tester) async {
      final initialSnap = EmployeeDataSnapshot(
        user: baseUser,
        orgSettings: const {
          'mobileAppPermissions': {
            'displayMode': 'locked',
            'global': {'canViewPenalties': true, 'canViewSalary': true},
          }
        },
      );

      final container = ProviderContainer(
        overrides: [
          authProvider.overrideWith(() => _LiveTestAuthNotifier(baseUser)),
          employeeDataProvider.overrideWith(() => _LiveTestEmpNotifier(initialSnap)),
        ],
      );
      addTearDown(container.dispose);

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MaterialApp(
            home: Directionality(
              textDirection: TextDirection.rtl,
              child: EmployeePenaltiesScreen(),
            ),
          ),
        ),
      );

      // قبل المنع: لا تظهر شاشة الحجب
      expect(find.byType(AccessDeniedScaffold), findsNothing);
      expect(container.read(authProvider).user?.permissions.canViewPenalties, isTrue);

      // إرسال تحديث لحظي بحظر الجزاءات والرواتب بوضع الإخفاء التام
      container.read(employeeDataProvider.notifier).updateMobilePermissionsInstant({
        'displayMode': 'stealth',
        'global': {
          'canViewPenalties': false,
          'canViewSalary': false,
        },
      });
      await tester.pump();

      // فوراً بدون إعادة تشغيل: تتحدث permissions في snapshot و authProvider وتُمنع الشاشة
      expect(container.read(employeeDataProvider).snapshot?.user.permissions.canViewPenalties, isFalse);
      expect(container.read(employeeDataProvider).snapshot?.user.permissions.canViewSalary, isFalse);
      expect(container.read(authProvider).user?.permissions.canViewPenalties, isFalse);
      expect(container.read(authProvider).user?.mobileDisplayMode, 'stealth');
      expect(find.byType(AccessDeniedScaffold), findsOneWidget);

      // إعادة التفعيل لحظياً: تعود الشاشة للعمل تلقائياً بدون إعادة تشغيل
      container.read(employeeDataProvider.notifier).updateMobilePermissionsInstant({
        'displayMode': 'stealth',
        'global': {
          'canViewPenalties': true,
          'canViewSalary': true,
        },
      });
      await tester.pump();

      expect(container.read(authProvider).user?.permissions.canViewPenalties, isTrue);
      expect(find.byType(AccessDeniedScaffold), findsNothing);
    });

    testWidgets('EnterpriseDrawer hides items in stealth/hidden mode and shows lock in locked mode', (tester) async {
      final deniedUserLocked = baseUser.copyWith(
        mobileDisplayMode: 'locked',
        permissions: const PermissionModel(canViewSalary: false, canViewPenalties: false),
      );

      await tester.pumpWidget(
        ProviderScope(
          child: MaterialApp(
            home: Directionality(
              textDirection: TextDirection.rtl,
              child: Scaffold(
                body: EnterpriseDrawer(
                  user: deniedUserLocked,
                  activeTab: 'dashboard',
                  onTabSelected: (_) {},
                  onLogout: () {},
                  orgSettings: const {
                    'mobileAppPermissions': {
                      'displayMode': 'locked',
                      'global': {'canViewSalary': false, 'canViewPenalties': false},
                    }
                  },
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pump();
      await tester.scrollUntilVisible(
        find.text('كشف الراتب ومسير الأجور'),
        200.0,
        scrollable: find.descendant(
          of: find.byType(EnterpriseDrawer),
          matching: find.byType(Scrollable),
        ),
      );
      await tester.pump();
      expect(find.text('كشف الراتب ومسير الأجور'), findsOneWidget);
      expect(find.byIcon(Icons.lock_rounded), findsWidgets);

      final deniedUserStealth = baseUser.copyWith(
        mobileDisplayMode: 'hidden',
        permissions: const PermissionModel(canViewSalary: false, canViewPenalties: false),
      );
      await tester.pumpWidget(
        ProviderScope(
          child: MaterialApp(
            home: Directionality(
              textDirection: TextDirection.rtl,
              child: Scaffold(
                body: EnterpriseDrawer(
                  user: deniedUserStealth,
                  activeTab: 'dashboard',
                  onTabSelected: (_) {},
                  onLogout: () {},
                  orgSettings: const {
                    'mobileAppPermissions': {
                      'displayMode': 'hidden',
                      'global': {'canViewSalary': false, 'canViewPenalties': false},
                    }
                  },
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pump();
      expect(find.text('كشف الراتب ومسير الأجور'), findsNothing);
      expect(MobilePermissionService.isStealthModeValue('hidden'), isTrue);
    });

    testWidgets('Per-permission screenBlockModes isolates locked vs stealth & HeroClockInCard renders dual attendance buttons', (tester) async {
      final splitUser = baseUser.copyWith(
        mobileDisplayMode: 'stealth',
        screenBlockModes: const {
          'canViewSalary': 'locked',
          'canViewPenalties': 'stealth',
          'canAccessKiosk': 'locked',
          'canStartEnd': 'locked',
        },
        permissions: const PermissionModel(
          canViewSalary: false,
          canViewPenalties: false,
          canStartEnd: true,
          canAccessKiosk: true,
        ),
      );

      // 1. Drawer shows salary as locked while completely hiding penalties
      await tester.pumpWidget(
        ProviderScope(
          child: MaterialApp(
            home: Directionality(
              textDirection: TextDirection.rtl,
              child: Scaffold(
                body: EnterpriseDrawer(
                  user: splitUser,
                  activeTab: 'dashboard',
                  onTabSelected: (_) {},
                  onLogout: () {},
                  orgSettings: const {
                    'mobileAppPermissions': {
                      'displayMode': 'stealth',
                      'global': {'canViewSalary': false, 'canViewPenalties': false},
                      'globalBlockModes': {
                        'canViewSalary': 'locked',
                        'canViewPenalties': 'stealth',
                      },
                    }
                  },
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pump();
      expect(find.text('سجل الجزاءات والمخالفات'), findsNothing);
      await tester.scrollUntilVisible(
        find.text('كشف الراتب ومسير الأجور'),
        200.0,
        scrollable: find.descendant(
          of: find.byType(EnterpriseDrawer),
          matching: find.byType(Scrollable),
        ),
      );
      expect(find.text('كشف الراتب ومسير الأجور'), findsOneWidget);

      // 2. HeroClockInCard renders phone 1-tap attendance AND Kiosk Face button below it
      bool kioskTapped = false;
      await tester.pumpWidget(
        MaterialApp(
          home: Directionality(
            textDirection: TextDirection.rtl,
            child: Scaffold(
              body: SingleChildScrollView(
                child: HeroClockInCard(
                  isShiftActive: false,
                  permissions: const PermissionModel(canStartEnd: true, canAccessKiosk: true),
                  canAccessKiosk: true,
                  isMultiBranch: false,
                  activeBranches: const [],
                  selectedBranchId: '',
                  onClockIn: () {},
                  onOpenBiometrics: () => kioskTapped = true,
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pump();
      expect(find.textContaining('بدء الوردية وتوثيق الحضور'), findsOneWidget);
      expect(find.textContaining('تسجيل الحضور ببصمة الوجه (كشك البصمة)'), findsOneWidget);
      expect(find.byIcon(Icons.face_retouching_natural_rounded), findsOneWidget);
      expect(find.byIcon(Icons.fingerprint_rounded), findsNothing);
      await tester.tap(find.textContaining('تسجيل الحضور ببصمة الوجه'));
      expect(kioskTapped, isTrue);

      // 3. Disabling Kiosk with stealth hides kiosk button while keeping phone attendance
      await tester.pumpWidget(
        MaterialApp(
          home: Directionality(
            textDirection: TextDirection.rtl,
            child: Scaffold(
              body: HeroClockInCard(
                isShiftActive: false,
                permissions: const PermissionModel(canStartEnd: true, canAccessKiosk: false),
                screenBlockModes: const {'canAccessKiosk': 'stealth'},
                canAccessKiosk: false,
                isMultiBranch: false,
                activeBranches: const [],
                selectedBranchId: '',
                onClockIn: () {},
                onOpenBiometrics: () {},
              ),
            ),
          ),
        ),
      );
      await tester.pump();
      expect(find.textContaining('بدء الوردية وتوثيق الحضور'), findsOneWidget);
      expect(find.textContaining('تسجيل الحضور ببصمة الوجه'), findsNothing);
      expect(find.textContaining('كشك البصمة ببصمة الوجه مقيد'), findsNothing);

      // 4. ModernBottomBar & BentoActionGrid respect per-permission screenBlockModes
      await tester.pumpWidget(
        MaterialApp(
          home: Directionality(
            textDirection: TextDirection.rtl,
            child: Scaffold(
              body: BentoActionGrid(
                permissions: const PermissionModel(canApplyLeave: true, canApplyLoan: false, canViewSalary: false),
                displayMode: 'stealth',
                screenBlockModes: const {'canViewSalary': 'locked', 'canApplyLoan': 'stealth'},
                onApplyLeave: () {},
              ),
              bottomNavigationBar: ModernBottomBar(
                currentIndex: 0,
                onIndexChanged: (_) {},
                permissions: const PermissionModel(canViewSalary: false, canAccessRequestsHub: false),
                displayMode: 'stealth',
                screenBlockModes: const {'canViewSalary': 'locked', 'canAccessRequestsHub': 'stealth'},
              ),
            ),
          ),
        ),
      );
      await tester.pump();
      expect(find.text('مفردات الراتب'), findsOneWidget);
      expect(find.text('سلفة / علاج'), findsNothing);
      expect(find.text('الرواتب'), findsOneWidget);
      expect(find.text('الطلبات'), findsNothing);
    });
  });
}
