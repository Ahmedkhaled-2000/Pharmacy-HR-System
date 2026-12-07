import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:pharma_employee_app/core/services/payroll_calculation_service.dart';
import 'package:pharma_employee_app/core/services/period_cycle_service.dart';
import 'package:pharma_employee_app/core/services/security_service.dart';
import 'package:pharma_employee_app/data/models/permission_model.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/data/repositories/employee_repository.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/employee_data_provider.dart';
import 'package:pharma_employee_app/presentation/providers/requests_provider.dart';
import 'package:pharma_employee_app/presentation/screens/governance/employee_penalties_screen.dart';
import 'package:pharma_employee_app/presentation/screens/ledger/salary_ledger_screen.dart';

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

  final activeMonth = PeriodCycleService.getActivePayrollMonth(null);
  final activeCycle = PeriodCycleService.getCycleDateRange(activeMonth, null);

  group('Step 4: Employee Bonus Deduplication 1:1 with Upper Management', () {
    test('deduplicateAdjustments merges adj_bonus_<id>, req_<id>, and semantic matches into single +250.00', () {
      final rawAdjustments = [
        {
          'id': 'adj_bonus_req_901',
          'requestId': 'req_901',
          'type': 'bonus',
          'amount': 250,
          'reason': 'للتطور في العمل',
          'date': activeCycle.startDateStr,
          'status': 'approved',
        },
        // Duplicate via distinct id but matching reason/date/amount
        {
          'id': 'adj_manual_copy',
          'type': 'bonus',
          'amount': 250.0,
          'reason': ' للتطور   في العمل ',
          'date': activeCycle.startDateStr,
        },
      ];

      final extraRequests = [
        {
          'id': 'req_901',
          'type': 'adjustment',
          'subType': 'bonus',
          'status': 'approved',
          'amount': 250,
          'reason': 'للتطور في العمل',
          'date': activeCycle.startDateStr,
        },
        {
          'id': 'req_902',
          'type': 'bonus',
          'status': 'pending',
          'amount': 150,
          'reason': 'طلب غير معتمد',
          'date': activeCycle.startDateStr,
        },
      ];

      final clean = PayrollCalculationService.deduplicateAdjustments(
        rawAdjustments,
        extraRequests: extraRequests,
      );

      expect(clean.length, 1);
      expect(clean.first['amount'], 250);
    });

    test('computePayroll sums deduplicated bonus once (+250.00 not +500.00)', () {
      const user = UserModel(
        id: 'emp_102',
        code: '102',
        name: 'صبري إبراهيم',
        jobTitle: 'مساعد صيدلي',
        branchId: 'b1',
        branchName: 'قناة السويس',
        monthlySalary: 650,
        permissions: PermissionModel(canViewSalary: true),
      );

      final calc = PayrollCalculationService.computePayroll(
        user: user,
        records: const [],
        adjustments: [
          {
            'id': 'adj_bonus_req_901',
            'requestId': 'req_901',
            'type': 'bonus',
            'amount': 250,
            'reason': 'للتطور في العمل',
            'date': activeCycle.startDateStr,
          },
          {
            'id': 'req_901',
            'type': 'adjustment',
            'subType': 'bonus',
            'status': 'approved',
            'amount': 250,
            'reason': 'للتطور في العمل',
            'date': activeCycle.startDateStr,
          },
        ],
        targetMonth: activeMonth,
      );

      expect(calc.totalBonuses, 250.00);
    });
  });

  group('Step 5: Lateness Repeat Count & Upper Management Deduction Parity', () {
    test('deduplicateAndNormalizePenalties prevents req_late_inc_* + late_inc_* double charge (-6.26 not -12.52) and drops 0.00 grace rows', () {
      final combinedRaw = [
        // Case from req_late_inc_* (has rich ruleTitle & occurrenceNumber)
        {
          'id': 'req_late_inc_777',
          'incidentId': '777',
          'categoryType': 'lateness',
          'date': activeCycle.startDateStr,
          'lateMinutes': 12,
          'deductionMinutes': 15,
          'occurrenceNumber': 4,
          'tierName': 'فئة 11 إلى 15 دقيقة',
          'penaltyAmount': 6.26,
          'ruleTitle': 'جزاء تأخير: فئة 11 إلى 15 دقيقة (12 دقيقة - المرة 4)',
        },
        // Duplicate raw incident from lateIncidents (has shift/punch times)
        {
          'id': 'late_inc_777',
          'categoryType': 'lateness',
          'date': activeCycle.startDateStr,
          'lateMinutes': 12.0,
          'deductionMinutes': 15,
          'scheduledStartTime': '00:00',
          'actualPunchInTime': '00:12',
          'penaltyAmount': 6.26,
          'ruleTitle': 'تأخير عن الشيفت (12.0 دقيقة)',
        },
        // Duplicate with completely unrelated id but exact same date + lateMinutes + amount
        {
          'id': 'req_late_legacy_copy',
          'categoryType': 'lateness',
          'date': activeCycle.startDateStr,
          'lateMinutes': 12,
          'deductionMinutes': 15,
          'penaltyAmount': 6.26,
        },
        // 0.00 Grace incident (must not pollute deductions)
        {
          'id': 'late_inc_grace_1',
          'categoryType': 'lateness',
          'date': activeCycle.startDateStr,
          'lateMinutes': 10,
          'deductionMinutes': 0,
          'occurrenceNumber': 1,
          'actionType': 'grace',
          'penaltyAmount': 0.0,
        },
        // Exempted incident (must be excluded)
        {
          'id': 'late_inc_exempt_2',
          'categoryType': 'lateness',
          'date': activeCycle.startDateStr,
          'lateMinutes': 25,
          'deductionMinutes': 30,
          'penaltyAmount': 16.83,
          'status': 'permission_exempt',
        },
      ];

      final normalized = PayrollCalculationService.deduplicateAndNormalizePenalties(
        combinedRaw,
        financialOnly: true,
      );

      expect(normalized.length, 1);
      final single = normalized.first;
      expect(single['penaltyAmount'], 6.26);
      expect(single['occurrenceNumber'], 4);
      expect(single['scheduledStartTime'], '00:00');
      expect(single['actualPunchInTime'], '00:12');
      expect(single['ruleTitle'].toString(), contains('المرة 4'));

      const user = UserModel(
        id: 'emp_102',
        code: '102',
        name: 'صبري إبراهيم',
        jobTitle: 'مساعد صيدلي',
        branchId: 'b1',
        branchName: 'قناة السويس',
        monthlySalary: 650,
        permissions: PermissionModel(canViewSalary: true),
      );
      final calc = PayrollCalculationService.computePayroll(
        user: user,
        records: const [],
        penalties: combinedRaw,
        targetMonth: activeMonth,
      );
      expect(calc.totalLatenessDeductions, 6.26);
      expect(calc.totalPenalties, 6.26);
    });

    testWidgets('SalaryLedgerScreen & EmployeePenaltiesScreen show +250.00, -6.26, and المرة 4 without duplicates or overflow', (tester) async {
      const user = UserModel(
        id: 'emp_102',
        code: '102',
        name: 'صبري إبراهيم',
        jobTitle: 'مساعد صيدلي',
        branchId: 'b1',
        branchName: 'قناة السويس',
        monthlySalary: 650,
        permissions: PermissionModel(
          canViewSalary: true,
          canViewBylaws: true,
        ),
      );

      final snap = EmployeeDataSnapshot(
        user: user,
        adjustments: [
          {
            'id': 'adj_bonus_req_901',
            'requestId': 'req_901',
            'type': 'bonus',
            'amount': 250,
            'reason': 'للتطور في العمل',
            'date': activeCycle.startDateStr,
          },
          {
            'id': 'req_901',
            'type': 'adjustment',
            'subType': 'bonus',
            'status': 'approved',
            'amount': 250,
            'reason': 'للتطور في العمل',
            'date': activeCycle.startDateStr,
          },
        ],
        penalties: [
          {
            'id': 'req_late_inc_777',
            'categoryType': 'lateness',
            'date': activeCycle.startDateStr,
            'lateMinutes': 12,
            'deductionMinutes': 15,
            'occurrenceNumber': 4,
            'tierName': 'فئة 11 إلى 15 دقيقة',
            'penaltyAmount': 6.26,
            'ruleTitle': 'جزاء تأخير: فئة 11 إلى 15 دقيقة (12 دقيقة - المرة 4)',
          },
          {
            'id': 'late_inc_777',
            'categoryType': 'lateness',
            'date': activeCycle.startDateStr,
            'lateMinutes': 12.0,
            'deductionMinutes': 15,
            'penaltyAmount': 6.26,
            'ruleTitle': 'تأخير عن الشيفت (12.0 دقيقة)',
          },
        ],
      );

      final errors = <FlutterErrorDetails>[];
      final oldOnError = FlutterError.onError;
      FlutterError.onError = (d) => errors.add(d);

      try {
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
                child: EmployeePenaltiesScreen(),
              ),
            ),
          ),
        );
        await tester.pump();

        expect(find.textContaining('المرة 4'), findsWidgets);
        expect(find.textContaining('6.26'), findsWidgets);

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
                child: SalaryLedgerScreen(),
              ),
            ),
          ),
        );
        await tester.pump();

        expect(find.textContaining('250.00'), findsWidgets);
        expect(find.textContaining('500.00'), findsNothing);
        expect(find.textContaining('12.52'), findsNothing);
        expect(errors, isEmpty);
      } finally {
        FlutterError.onError = oldOnError;
      }
    });
  });
}
