import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:pharma_employee_app/core/services/security_service.dart';
import 'package:pharma_employee_app/data/models/permission_model.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/data/repositories/employee_repository.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/employee_data_provider.dart';
import 'package:pharma_employee_app/presentation/providers/requests_provider.dart';
import 'package:pharma_employee_app/presentation/screens/governance/electronic_biometrics_screen.dart';
import 'package:pharma_employee_app/presentation/screens/governance/employee_penalties_screen.dart';
import 'package:pharma_employee_app/presentation/screens/kiosk/biometric_kiosk_screen.dart';
import 'package:pharma_employee_app/presentation/screens/ledger/attendance_history_screen.dart';
import 'package:pharma_employee_app/presentation/screens/ledger/monthly_roster_screen.dart';
import 'package:pharma_employee_app/presentation/screens/ledger/salary_ledger_screen.dart';
import 'package:pharma_employee_app/presentation/screens/requests/requests_hub_screen.dart';
import 'package:pharma_employee_app/presentation/widgets/bento_action_grid.dart';
import 'package:pharma_employee_app/presentation/widgets/hero_clock_in_card.dart';
import 'package:pharma_employee_app/presentation/widgets/navigation/modern_bottom_bar.dart';

class _TestAuthNotifier extends AuthNotifier {
  final UserModel fixedUser;
  _TestAuthNotifier(this.fixedUser);

  @override
  AuthState build() => AuthState(
        isAuthenticated: true,
        isCheckingSession: false,
        user: fixedUser,
      );
}

class _TestEmpDataNotifier extends EmployeeDataNotifier {
  final EmployeeDataSnapshot fixedSnapshot;
  _TestEmpDataNotifier(this.fixedSnapshot);

  @override
  EmployeeDataState build() => EmployeeDataState(snapshot: fixedSnapshot);

  @override
  Future<void> loadData([String? employeeCode]) async {}

  @override
  Future<void> refresh({bool force = false}) async {}
}

class _TestRequestsNotifier extends RequestsNotifier {
  @override
  RequestsState build() => const RequestsState();

  @override
  Future<void> loadServerRequests([String? employeeCode]) async {}
}

void main() {
  setUpAll(() {
    TestWidgetsFlutterBinding.ensureInitialized();
    SharedPreferences.setMockInitialValues({});
    SecurityService.instance.setFallbackActiveForTesting(true);
  });

  group('PermissionModel Fail-Closed & Hierarchical Resolution', () {
    test('restrictedFallback fails closed on sensitive features', () {
      const fallback = PermissionModel.restrictedFallback();
      expect(fallback.canViewSalary, isFalse);
      expect(fallback.canViewShifts, isFalse);
      expect(fallback.canViewRoster, isFalse);
      expect(fallback.canAccessKiosk, isFalse);
      expect(fallback.canApplyLeave, isFalse);
      expect(fallback.canApplyLoan, isFalse);
      expect(fallback.canApplyPermission, isFalse);
      expect(fallback.canApplySwap, isFalse);
      expect(fallback.canManualShift, isFalse);
      expect(fallback.hasAnyRequestAccess, isFalse);
    });

    test('resolveHierarchical applies server effectivePermissions & empOverrides strictly', () {
      final resolved = PermissionModel.resolveHierarchical(
        empJson: {
          'id': 'emp_205',
          'code': '205',
          'branchId': 'branch_1',
          'permissions': {
            'canViewSalary': true,
            'canApplyLeave': true,
          },
        },
        orgSettings: {
          'mobileAppPermissions': {
            'global': {
              'salary': false,
              'requests': false,
              'kiosk': false,
              'shifts': true,
            },
            'branches': {
              'branch_1': {
                'kiosk': true,
              },
            },
            'employees': {
              'emp_205': {
                'canApplyLeave': false,
              },
            },
          },
          'empPermissions': {
            'emp_205': {
              'canViewSalary': false,
            },
          },
        },
        effectivePermissionsOverride: {
          'canViewSalary': false,
          'canApplyLeave': false,
          'canApplyLoan': false,
          'canApplyPermission': false,
          'canApplySwap': false,
          'canManualShift': false,
          'canApplyResignation': false,
          'canViewShifts': true,
          'canAccessKiosk': true,
        },
      );

      expect(resolved.canViewSalary, isFalse);
      expect(resolved.canApplyLeave, isFalse);
      expect(resolved.hasAnyRequestAccess, isFalse);
      expect(resolved.canViewShifts, isTrue);
      expect(resolved.canAccessKiosk, isTrue);
    });

    test('UserModel.toMap -> fromMap round-trip preserves revoked false flags across reinstall/restart', () {
      const revokedPerms = PermissionModel(
        canViewSalary: false,
        canViewShifts: false,
        canViewRoster: false,
        canAccessKiosk: false,
        canApplyLeave: false,
        canApplyPermission: false,
        canApplyLoan: false,
        canApplySwap: false,
        canManualShift: false,
        canApplyResignation: false,
        canViewProfile: false,
      );

      const original = UserModel(
        id: 'emp_99',
        code: '99',
        name: 'سالم التجريبي',
        jobTitle: 'صيدلي',
        branchId: 'b1',
        branchName: 'الفرع الرئيسي',
        mobileDisplayMode: 'locked',
        permissionsHash: 'hash_v2_99',
        permissions: revokedPerms,
      );

      final roundTripped = UserModel.fromMap(original.toMap());
      expect(roundTripped.mobileDisplayMode, 'locked');
      expect(roundTripped.permissionsHash, 'hash_v2_99');
      expect(roundTripped.permissions.canViewSalary, isFalse);
      expect(roundTripped.permissions.canViewShifts, isFalse);
      expect(roundTripped.permissions.canAccessKiosk, isFalse);
      expect(roundTripped.permissions.hasAnyRequestAccess, isFalse);
    });
  });

  group('Screen & Navigation Guards (Zero Bypass)', () {
    const revokedUser = UserModel(
      id: 'emp_300',
      code: '300',
      name: 'موظف محظور الصلاحيات',
      jobTitle: 'صيدلي',
      branchId: 'b1',
      branchName: 'فرع 1',
      mobileDisplayMode: 'hidden',
      permissions: PermissionModel(
        canViewSalary: false,
        canViewShifts: false,
        canViewRoster: false,
        canAccessKiosk: false,
        canApplyLeave: false,
        canApplyPermission: false,
        canApplyLoan: false,
        canApplySwap: false,
        canManualShift: false,
        canApplyResignation: false,
        canViewBylaws: false,
        canViewPenalties: false,
        canViewEvaluations: false,
        canViewProfile: false,
        canViewSettings: false,
        canAccessRequestsHub: false,
      ),
    );

    Widget wrapScreen(Widget child, {UserModel? userOverride}) {
      final activeUser = userOverride ?? revokedUser;
      final snap = EmployeeDataSnapshot(user: activeUser);
      return ProviderScope(
        overrides: [
          authProvider.overrideWith(() => _TestAuthNotifier(activeUser)),
          employeeDataProvider.overrideWith(() => _TestEmpDataNotifier(snap)),
          requestsProvider.overrideWith(() => _TestRequestsNotifier()),
        ],
        child: MaterialApp(
          home: Directionality(
            textDirection: TextDirection.rtl,
            child: child,
          ),
        ),
      );
    }

    testWidgets('SalaryLedgerScreen renders AccessDeniedScaffold when canViewSalary is false', (tester) async {
      await tester.pumpWidget(wrapScreen(const SalaryLedgerScreen()));
      await tester.pump();
      expect(find.byIcon(Icons.lock_person_rounded), findsOneWidget);
      expect(find.textContaining('تم تقييد الوصول'), findsOneWidget);
    });

    testWidgets('RequestsHubScreen renders AccessDeniedScaffold when all requests revoked', (tester) async {
      await tester.pumpWidget(wrapScreen(const RequestsHubScreen()));
      await tester.pump();
      expect(find.byIcon(Icons.lock_person_rounded), findsOneWidget);
    });

    testWidgets('AttendanceHistoryScreen renders AccessDeniedScaffold when canViewShifts is false', (tester) async {
      await tester.pumpWidget(wrapScreen(const AttendanceHistoryScreen()));
      await tester.pump();
      expect(find.byIcon(Icons.lock_person_rounded), findsOneWidget);
    });

    testWidgets('MonthlyRosterScreen renders AccessDeniedScaffold when canViewRoster is false', (tester) async {
      await tester.pumpWidget(wrapScreen(const MonthlyRosterScreen()));
      await tester.pump();
      expect(find.byIcon(Icons.lock_person_rounded), findsOneWidget);
    });

    testWidgets('BiometricKioskScreen renders AccessDeniedScaffold when canAccessKiosk is false', (tester) async {
      await tester.pumpWidget(wrapScreen(const BiometricKioskScreen()));
      await tester.pump();
      expect(find.byIcon(Icons.lock_person_rounded), findsOneWidget);
    });

    testWidgets('ModernBottomBar hides revoked tabs in hidden mode and locks them in locked mode', (tester) async {
      await tester.pumpWidget(
        wrapScreen(
          Scaffold(
            bottomNavigationBar: ModernBottomBar(
              currentIndex: 0,
              onIndexChanged: (_) {},
              permissions: revokedUser.permissions,
              displayMode: 'hidden',
            ),
          ),
        ),
      );
      expect(find.text('الرواتب'), findsNothing);
      expect(find.text('سجل البصمات'), findsNothing);
      expect(find.text('الطلبات'), findsNothing);
      expect(find.text('الملف'), findsNothing);
      expect(find.text('الرئيسية'), findsOneWidget);

      await tester.pumpWidget(
        wrapScreen(
          Scaffold(
            bottomNavigationBar: ModernBottomBar(
              currentIndex: 0,
              onIndexChanged: (_) {},
              permissions: revokedUser.permissions,
              displayMode: 'locked',
            ),
          ),
        ),
      );
      expect(find.byIcon(Icons.lock_outline_rounded), findsNWidgets(4));
    });

    testWidgets('BentoActionGrid hides revoked action cards completely', (tester) async {
      await tester.pumpWidget(
        wrapScreen(
          Scaffold(
            body: SingleChildScrollView(
              child: BentoActionGrid(
                permissions: revokedUser.permissions,
              ),
            ),
          ),
        ),
      );
      expect(find.byType(SizedBox), findsWidgets);
      expect(find.text('طلب إجازة'), findsNothing);
      expect(find.text('كشف المستحقات'), findsNothing);
    });

    test('Mobile RBAC global denial overrides legacy emp.permissions=true defaults', () {
      final resolved = PermissionModel.resolveHierarchical(
        empJson: {
          'id': 'emp_700',
          'code': '700',
          'branchId': 'branch_x',
          'canAccessKiosk': true,
          'canLivePunch': true,
          'permissions': {
            'canAccessKiosk': true,
            'canLivePunch': true,
            'canManualShift': true,
            'canViewSalary': true,
            'canApplyLeave': true,
          },
        },
        orgSettings: {
          'mobileAppPermissions': {
            'global': {
              'canAccessKiosk': false,
              'canLivePunch': false,
              'canManualShift': false,
              'canViewSalary': false,
              'canApplyLeave': false,
            },
          },
        },
      );

      expect(resolved.canAccessKiosk, isFalse);
      expect(resolved.canLivePunch, isFalse);
      expect(resolved.canManualShift, isFalse);
      expect(resolved.canViewSalary, isFalse);
      expect(resolved.canApplyLeave, isFalse);
    });

    testWidgets('HeroClockInCard respects canAccessKiosk & canStartEnd in hidden and locked modes', (tester) async {
      const noPunchPerms = PermissionModel(
        canAccessKiosk: false,
        canStartEnd: false,
        canLivePunch: false,
      );

      await tester.pumpWidget(
        wrapScreen(
          Scaffold(
            body: HeroClockInCard(
              isShiftActive: false,
              activeElapsedStr: '00:00:00',
              permissions: noPunchPerms,
              displayMode: 'hidden',
              isMultiBranch: false,
              activeBranches: const [],
              selectedBranchId: '',
            ),
          ),
        ),
      );
      expect(find.textContaining('كشك البصمة'), findsNothing);
      expect(find.textContaining('مقيد من الإدارة'), findsNothing);

      await tester.pumpWidget(
        wrapScreen(
          Scaffold(
            body: HeroClockInCard(
              isShiftActive: false,
              activeElapsedStr: '00:00:00',
              permissions: noPunchPerms,
              displayMode: 'locked',
              isMultiBranch: false,
              activeBranches: const [],
              selectedBranchId: '',
            ),
          ),
        ),
      );
      expect(find.textContaining('تسجيل الحضور عبر الهاتف مقيد من الإدارة العليا'), findsOneWidget);
      expect(find.textContaining('كشك البصمة ببصمة الوجه مقيد من الإدارة العليا'), findsOneWidget);
    });

    testWidgets('EmployeePenaltiesScreen renders AccessDeniedScaffold when canViewBylaws is false', (tester) async {
      await tester.pumpWidget(wrapScreen(const EmployeePenaltiesScreen()));
      await tester.pump();
      expect(find.byIcon(Icons.lock_person_rounded), findsOneWidget);
    });
  });

  group('Registered Face Descriptor Recovery (Fast Snapshot + SQL)', () {
    test('Recovers face_descriptor from val[user] even when trimmedEmployees omits face_descriptor and allFaces is empty', () {
      final snap = EmployeeRepository.parseSnapshotForTest(
        val: {
          'user': {
            'id': 'emp_1789143997322',
            'code': '102',
            'name': 'صبري إبراهيم',
            'branchId': 'b1',
            'has_face_descriptor': true,
            'hasFaceDescriptor': true,
            'face_descriptor': [[0.11, -0.22, 0.33, 0.44]],
            'face_registered_at': '2026-11-15T20:34:20.000Z',
          },
          'employees': [
            {
              'id': 'emp_1789143997322',
              'code': '102',
              'name': 'صبري إبراهيم',
              'has_face_descriptor': true,
            },
          ],
          'branches': [
            {'id': 'b1', 'name': 'الفرع الرئيسي'},
          ],
        },
        employeeCode: '102',
        allFaces: const {},
      );

      expect(snap.hasFaceDescriptor, isTrue);
      expect(snap.faceDescriptor, isNotNull);
      expect(snap.isFaceResetApproved, isFalse);
      expect(snap.allFaceDescriptors['102'], isNotNull);
    });

    test('SQL face_registered_at newer than stale biometricFaceResetAt keeps face active (case emp 1149)', () {
      final snap = EmployeeRepository.parseSnapshotForTest(
        val: {
          'user': {
            'id': 'emp_1789340155101_iwns1',
            'code': '1149',
            'name': 'موظف 1149',
            'branchId': 'b1',
            'has_face_descriptor': true,
            'face_descriptor': [0.21, 0.42, -0.15],
            'biometricFaceResetAt': '2026-09-15T07:12:44.837Z',
            'face_registered_at': '2026-09-17T23:42:49.179Z',
          },
          'employees': [],
          'branches': [{'id': 'b1', 'name': 'الفرع'}],
        },
        employeeCode: '1149',
      );

      expect(snap.hasFaceDescriptor, isTrue);
      expect(snap.isFaceResetApproved, isFalse);
    });

    testWidgets('ElectronicBiometricsScreen displays certified active card and hides enroll button when canEnrollBiometric=false', (tester) async {
      const user = UserModel(
        id: 'emp_102',
        code: '102',
        name: 'صبري إبراهيم',
        jobTitle: 'صيدلي',
        branchId: 'b1',
        branchName: 'الفرع',
        permissions: PermissionModel(
          canLivePunch: true,
          canEnrollBiometric: false,
        ),
      );
      final snap = EmployeeDataSnapshot(
        user: user,
        hasFaceDescriptor: true,
        faceDescriptor: '[0.1,0.2,0.3]',
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authProvider.overrideWith(() => _TestAuthNotifier(user)),
            employeeDataProvider.overrideWith(() => _TestEmpDataNotifier(snap)),
            requestsProvider.overrideWith(() => _TestRequestsNotifier()),
          ],
          child: const MaterialApp(
            home: Directionality(
              textDirection: TextDirection.rtl,
              child: ElectronicBiometricsScreen(),
            ),
          ),
        ),
      );
      await tester.pump();

      expect(find.textContaining('معتمدة ونشطة'), findsOneWidget);
      expect(find.textContaining('بصمة الوجه غير مسجلة حالياً'), findsNothing);
      expect(find.text('إعادة تعيين'), findsNothing);
    });
  });
}
