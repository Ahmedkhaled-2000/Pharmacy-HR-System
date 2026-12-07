import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/core/services/period_cycle_service.dart';
import 'package:pharma_employee_app/core/services/security_service.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:pharma_employee_app/data/models/attendance_model.dart';
import 'package:pharma_employee_app/data/models/branch_model.dart';
import 'package:pharma_employee_app/data/models/permission_model.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/data/repositories/employee_repository.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/employee_data_provider.dart';
import 'package:pharma_employee_app/presentation/providers/requests_provider.dart';
import 'package:pharma_employee_app/presentation/screens/governance/employee_penalties_screen.dart';
import 'package:pharma_employee_app/presentation/screens/ledger/attendance_history_screen.dart';
import 'package:pharma_employee_app/presentation/screens/ledger/employee_adjustments_screen.dart';
import 'package:pharma_employee_app/presentation/screens/ledger/monthly_roster_screen.dart';
import 'package:pharma_employee_app/presentation/screens/ledger/salary_ledger_screen.dart';
import 'package:pharma_employee_app/presentation/screens/profile/profile_screen.dart';
import 'package:pharma_employee_app/presentation/screens/requests/requests_hub_screen.dart';
import 'package:pharma_employee_app/presentation/screens/settings/app_settings_screen.dart';
import 'package:pharma_employee_app/presentation/widgets/bento_action_grid.dart';
import 'package:pharma_employee_app/presentation/widgets/navigation/enterprise_drawer.dart';
import 'package:pharma_employee_app/presentation/widgets/navigation/modern_bottom_bar.dart';
import 'package:pharma_employee_app/presentation/widgets/navigation/notification_sheet.dart';

class _FakeAuthNotifier extends AuthNotifier {
  final UserModel fixedUser;
  _FakeAuthNotifier(this.fixedUser);

  @override
  AuthState build() => AuthState(
        isAuthenticated: true,
        isCheckingSession: false,
        user: fixedUser,
      );
}

class _FakeEmployeeDataNotifier extends EmployeeDataNotifier {
  final EmployeeDataSnapshot fixedSnapshot;
  _FakeEmployeeDataNotifier(this.fixedSnapshot);

  @override
  EmployeeDataState build() => EmployeeDataState(snapshot: fixedSnapshot);

  @override
  Future<void> loadData([String? employeeCode]) async {}

  @override
  Future<void> refresh({bool force = false}) async {}
}

class _FakeRequestsNotifier extends RequestsNotifier {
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

  final activeMonth = PeriodCycleService.getActivePayrollMonth(null);
  final cycle = PeriodCycleService.getCycleDateRange(activeMonth, null);
  final sampleDate = cycle.startDateStr;

  const longBranchName = 'المدينه الجامعيه - عزبه سعد الفرع الرئيسي الممتد';

  const testUser = UserModel(
    id: 'emp_102',
    code: '102',
    name: 'د. صبري إبراهيم خليل عبد الرحمن',
    jobTitle: 'صيدلي أول ومسئول شفتات متعددة',
    branchId: 'b_1',
    branchName: longBranchName,
    isMultiBranch: true,
    branches: [
      BranchModel(id: 'b_1', name: longBranchName, code: 'B1'),
      BranchModel(id: 'b_2', name: 'فرع قناة السويس المركزي بورسعيد', code: 'B2'),
    ],
    permissions: PermissionModel(
      canApplyLeave: true,
      canApplySwap: true,
      canApplyLoan: true,
      canViewSalary: true,
      canViewBylaws: true,
    ),
  );

  final snapshot = EmployeeDataSnapshot(
    user: testUser,
    attendanceRecords: [
      AttendanceRecord(
        id: 'shift_test_1',
        employeeId: 'emp_102',
        date: sampleDate,
        checkIn: '07:20',
        checkOut: '16:53',
        workedHours: 9.55,
        requiredHours: 9.0,
        regularHours: 9.0,
        overtimeHours: 0.55,
        isOvertimeApproved: true,
        overtimeStatus: 'approved',
        delayMinutes: 0,
        overtimeMinutes: 33,
        status: AttendanceStatus.present,
        branchId: 'b_1',
        branchName: longBranchName,
      ),
    ],
    allBranches: testUser.branches,
  );

  Widget wrapTightRtl(Widget child) {
    return ProviderScope(
      overrides: [
        authProvider.overrideWith(() => _FakeAuthNotifier(testUser)),
        employeeDataProvider.overrideWith(() => _FakeEmployeeDataNotifier(snapshot)),
        requestsProvider.overrideWith(() => _FakeRequestsNotifier()),
      ],
      child: MaterialApp(
        home: MediaQuery(
          data: const MediaQueryData(
            size: Size(320, 640),
            textScaler: TextScaler.linear(1.3),
            padding: EdgeInsets.only(bottom: 24),
          ),
          child: Directionality(
            textDirection: TextDirection.rtl,
            child: child,
          ),
        ),
      ),
    );
  }

  Future<List<FlutterErrorDetails>> pumpAndCollectErrors(
    WidgetTester tester,
    Widget widget,
  ) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });

    final captured = <FlutterErrorDetails>[];
    final prevOnError = FlutterError.onError;
    FlutterError.onError = (details) {
      captured.add(details);
    };
    try {
      await tester.pumpWidget(wrapTightRtl(widget));
      await tester.pump(const Duration(milliseconds: 200));
    } finally {
      FlutterError.onError = prevOnError;
    }
    return captured;
  }

  group('Task 6: Attendance History Overlap & App-Wide Tight Viewport Tests (320dp, 1.3x)', () {
    testWidgets(
      'AttendanceHistoryScreen places branch name strictly BELOW date and has zero overflow on 320x640 @1.3x',
      (WidgetTester tester) async {
        final errors = await pumpAndCollectErrors(
          tester,
          const AttendanceHistoryScreen(),
        );

        expect(
          errors.map((e) => e.exceptionAsString()).join('\n'),
          isEmpty,
          reason: 'Expected zero RenderFlex overflow errors in AttendanceHistoryScreen',
        );

        final dateFinder = find.text(sampleDate);
        final branchFinder = find.text(longBranchName);
        expect(dateFinder, findsOneWidget);
        expect(branchFinder, findsOneWidget);

        final dateRect = tester.getRect(dateFinder);
        final branchRect = tester.getRect(branchFinder);

        // اسم الفرع يجب أن يكون أسفل التاريخ رأسياً بدون أي تداخل أفقي أو تراكب
        expect(
          branchRect.top,
          greaterThanOrEqualTo(dateRect.bottom - 1.0),
          reason: 'Branch name (${branchRect.top}) must appear below date (${dateRect.bottom})',
        );
        expect(branchRect.overlaps(dateRect), isFalse);
      },
    );

    testWidgets('ModernBottomBar wraps with SafeArea and has zero overflow on 320dp @1.3x', (tester) async {
      final errors = await pumpAndCollectErrors(
        tester,
        Scaffold(
          body: const SizedBox.expand(),
          bottomNavigationBar: ModernBottomBar(
            currentIndex: 1,
            onIndexChanged: (_) {},
          ),
        ),
      );
      expect(find.byType(SafeArea), findsWidgets);
      expect(errors.map((e) => e.exceptionAsString()).join('\n'), isEmpty);
    });

    testWidgets('SalaryLedgerScreen has zero overflow on 320dp @1.3x', (tester) async {
      final errors = await pumpAndCollectErrors(tester, const SalaryLedgerScreen());
      expect(errors.map((e) => e.toString()).join('\n---\n'), isEmpty);
    });

    testWidgets('BentoActionGrid has zero overflow on 320dp @1.3x', (tester) async {
      final errors = await pumpAndCollectErrors(
        tester,
        Scaffold(
          body: SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: BentoActionGrid(permissions: testUser.permissions),
          ),
        ),
      );
      expect(errors.map((e) => e.toString()).join('\n---\n'), isEmpty);
    });

    testWidgets('ProfileScreen and AppSettingsScreen have zero overflow on 320dp @1.3x', (tester) async {
      final profileErrors = await pumpAndCollectErrors(
        tester,
        ProfileScreen(user: testUser),
      );
      expect(profileErrors.map((e) => e.toString()).join('\n---\n'), isEmpty);

      final settingsErrors = await pumpAndCollectErrors(
        tester,
        const AppSettingsScreen(),
      );
      expect(settingsErrors.map((e) => e.toString()).join('\n---\n'), isEmpty);
    });

    testWidgets('MonthlyRoster, Adjustments, Penalties, RequestsHub, NotificationSheet, Drawer zero overflow @320dp', (tester) async {
      for (final entry in <String, Widget>{
        'MonthlyRosterScreen': const MonthlyRosterScreen(),
        'EmployeeAdjustmentsScreen': const EmployeeAdjustmentsScreen(),
        'EmployeePenaltiesScreen': const EmployeePenaltiesScreen(),
        'RequestsHubScreen': const RequestsHubScreen(),
        'NotificationSheet': const Scaffold(body: NotificationSheet(notifications: [])),
        'EnterpriseDrawer': Scaffold(
          body: EnterpriseDrawer(
            user: testUser,
            activeTab: 'dashboard',
            onTabSelected: (_) {},
            onLogout: () {},
          ),
        ),
      }.entries) {
        final errs = await pumpAndCollectErrors(tester, entry.value);
        expect(
          errs.map((e) => e.toString()).join('\n---\n'),
          isEmpty,
          reason: 'Overflow in ${entry.key}',
        );
      }
      await tester.pumpWidget(const SizedBox.shrink());
      for (int i = 0; i < 4; i++) {
        await tester.pump(const Duration(seconds: 5));
      }
    });
  });
}
